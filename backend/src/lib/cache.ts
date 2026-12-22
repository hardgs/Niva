// API cache layer (UPDATE 4) — D1 kv-backed getOrFetch with SWR, single-flight
// dedupe and stampede protection. No Cloudflare KV, no Cache API dependency.
//
//  - Fresh value           → served immediately.
//  - Expired + swr         → stale served, revalidation in background (waitUntil).
//  - In-flight duplicate   → deduped through a per-isolate Promise map.
//  - Cross-isolate stampede→ a D1 lock row (`v1:lock:<key>`) taken with
//                             INSERT … ON CONFLICT DO UPDATE … WHERE (a real
//                             atomic test-and-set — D1 has a single writer per
//                             database; there is no `nx` flag here).
//  - Upstream 429/error    → stale served (up to 7 days), else the error passes.
//  - Payload > 90 KB       → passed through uncached with a log line.
//
//  Never-cache list (assertCacheableRoute throws): auth, oauth, session,
//  admin, ws, stream, internal, simkl incoming.

import type { Env } from "../env";
import { kvDel, kvPut, KvPayloadTooLarge } from "./kv";
import { kvEligible, kvGet as twoTierGet } from "./kv";
import { sleep } from "../util";

export const MAX_STALE_MS = 7 * 24 * 3600 * 1000; // serve stale up to 7 days
const LOCK_STALE_MS = 30_000; // locks older than 30 s are dead
const NAMESPACE_CONCURRENCY = 10; // e.g. max 10 skipdb fetches per isolate

const NEVER_CACHE_PREFIXES = ["/auth/", "/ws/", "/stream/", "/internal/"];
const NEVER_CACHE_ROUTES = new Set([
  "/api/session",
  "/api/refresh",
  "/api/logout",
  "/api/incoming",
  "/api/export",
]);

/** Throws when called with a route that must never be cached. */
export function assertCacheableRoute(route: string): void {
  if (
    NEVER_CACHE_PREFIXES.some((p) => route.startsWith(p)) ||
    NEVER_CACHE_ROUTES.has(route) ||
    route.startsWith("/api/ops") ||
    route.startsWith("/api/admin")
  ) {
    throw new Error(`route ${route} must never be cached`);
  }
}

/** Marks an upstream response as rate-limited so callers can prefer stale. */
export class UpstreamRateLimited extends Error {
  constructor(
    message: string,
    public retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "UpstreamRateLimited";
  }
}

// ------------------------------------------------------------------ internals

const MISS = Symbol("cache-miss");
const inflight = new Map<string, Promise<unknown>>();
const semaphores = new Map<string, { active: number; queue: (() => void)[] }>();

async function withNamespaceSlot<T>(namespace: string, fn: () => Promise<T>): Promise<T> {
  let s = semaphores.get(namespace);
  if (!s) {
    s = { active: 0, queue: [] };
    semaphores.set(namespace, s);
  }
  if (s.active >= NAMESPACE_CONCURRENCY) {
    await new Promise<void>((resolve) => s!.queue.push(resolve));
  }
  s.active++;
  try {
    return await fn();
  } finally {
    s.active--;
    const next = s.queue.shift();
    if (next) next();
  }
}

interface CacheEnvelope {
  v: unknown;
  exp: number | null;
}

/** Reads a cache row. `maxStaleMs = 0` → only fresh values; larger values also
 *  accept recently-expired rows (stale-serve window). */
async function readCache<T>(env: Env, key: string, maxStaleMs: number): Promise<T | typeof MISS> {
  const row = await env.DB.prepare("SELECT value FROM kv WHERE key = ?").bind(key).first<{ value: string }>();
  const raw = row?.value;
  if (!raw) return MISS;
  let parsed: Partial<CacheEnvelope>;
  try {
    parsed = JSON.parse(raw) as Partial<CacheEnvelope>;
  } catch {
    return MISS;
  }
  if (parsed === null || typeof parsed !== "object" || !("v" in parsed)) return MISS;
  const exp = parsed.exp ?? null;
  if (exp !== null && Date.now() >= exp + maxStaleMs) return MISS;
  return parsed.v as T;
}

async function fetchAndStore<T>(env: Env, key: string, ttl: number, fetchFn: () => Promise<T>, ns: string): Promise<T> {
  return withNamespaceSlot(ns, async () => {
    const lockKey = `v1:lock:${key}`;
    const staleCutoff = Date.now() - LOCK_STALE_MS; // locks older than 30 s are dead
    const res = await env.DB.prepare(
      `INSERT INTO kv (key, value, updated_at) VALUES (?, '1', ?)
       ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at
       WHERE kv.updated_at < ?`, // take over a stale lock
    )
      .bind(lockKey, Date.now(), staleCutoff)
      .run();
    const weHoldLock = (res.meta?.changes ?? 0) > 0; // 0 = fresh lock owned elsewhere
    if (!weHoldLock) {
      await sleep(200 + Math.random() * 400);
      const cached = await readCache<T>(env, key, 0);
      if (cached !== MISS) return cached;
      // lock expired between our check and read — fall through and fetch
    }
    try {
      const v = await fetchFn();
      try {
        await kvPut(env, key, v, { ttlSeconds: ttl });
      } catch (err) {
        if (err instanceof KvPayloadTooLarge) {
          // > 90 KB — pass through uncached (D1 statement limit).
          console.log(JSON.stringify({ level: "warn", msg: "cache passthrough (too large)", key, bytes: err.bytes }));
        } else {
          throw err;
        }
      }
      return v;
    } finally {
      await kvDel(env, lockKey).catch(() => {
        /* lock release is best-effort; it expires after 30 s anyway */
      });
    }
  });
}

// ------------------------------------------------------------------ public API

export interface CacheOpts {
  /** Serve stale + revalidate in the background (title, search, recs, top,
   *  screenwise, parents, scenes). */
  swr?: boolean;
  /** execCtx.waitUntil — required for background SWR writes. */
  waitUntil?: (p: Promise<unknown>) => void;
  /** Concurrency-bounded namespace (default: first two key segments). */
  namespace?: string;
  /** Stale-serve window (default 7 days). */
  maxStaleMs?: number;
}

export async function getOrFetch<T>(
  env: Env,
  key: string,
  ttl: number,
  fetchFn: () => Promise<T>,
  opts: CacheOpts = {},
): Promise<T> {
  if (/:auth:|:oauth:|:session:|:admin:/.test(key)) {
    throw new Error(`key ${key} belongs to a never-cache namespace`);
  }
  const existing = inflight.get(key);
  if (existing) return existing as Promise<T>;

  const p = (async () => {
    const ns = opts.namespace ?? key.split(":").slice(0, 2).join(":");
    const staleWindow = opts.maxStaleMs ?? MAX_STALE_MS;

    // 0. v49 — real-KV tier first for eligible keys: KV auto-expires rows at
    //    their TTL, so any hit is fresh by construction and costs zero D1
    //    reads. Only on a KV miss do we consult the D1 envelope below.
    if (kvEligible(key)) {
      const fast = await twoTierGet<T>(env, key);
      if (fast !== null && fast !== undefined) return fast;
    }

    // 1. Fresh value.
    const fresh = await readCache<T>(env, key, 0);
    if (fresh !== MISS) return fresh;

    // 2. Stale value present → SWR serves it and revalidates in background.
    const stale = await readCache<T>(env, key, staleWindow);
    if (stale !== MISS && opts.swr) {
      const revalidate = fetchAndStore(env, key, ttl, fetchFn, ns).catch(() => {
        /* keep serving stale — next request retries */
      });
      if (opts.waitUntil) opts.waitUntil(revalidate);
      return stale;
    }

    // 3. Miss → stampede-protected fetch; on upstream failure serve stale.
    try {
      return await fetchAndStore(env, key, ttl, fetchFn, ns);
    } catch (err) {
      if (stale !== MISS) {
        console.log(
          JSON.stringify({ level: "warn", route: "cache", upstream: ns, status: 429, stale_served: true, key }),
        );
        return stale;
      }
      throw err;
    }
  })();

  inflight.set(key, p);
  p.finally(() => inflight.delete(key)).catch(() => {
    /* handled by the caller */
  });
  return p as Promise<T>;
}

/** Personalized keys must never collide between profiles. */
export function profileKey(ns: string, profileId: string, id: string): string {
  return `${ns}:${profileId}:${id}`;
}
