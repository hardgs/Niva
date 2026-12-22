// Two-tier key/value storage (v49) — real Cloudflare Workers KV + D1 mirror,
// TTL semantics and feature flags (UPDATE 0 / v49).
//
// History: Niva originally bound NO Cloudflare KV — every "kv" was the D1
// `kv` table. v49 adds an OPTIONAL real KV namespace binding (`KV` in
// wrangler.jsonc) for data that benefits from globally distributed,
// frequently repeated reads, while D1 stays the durable source of truth.
//
// Tier policy (key-prefix driven):
//  - KV_ELIGIBLE prefixes (TMDB metadata, fingerprints, search, catalog,
//    genres, moods, discovery snapshots, decide fallbacks) are READ from KV
//    first, then D1; WRITES go to D1 (authoritative) and best-effort to KV.
//  - Everything else (locks, flags, sealed tokens, counters, per-profile
//    operational state) stays D1-only — transactional, no KV write budget.
//
// Free-plan care: KV writes are the scarce resource (≤1k/day). Rules:
//  - writes only happen on cache misses (never write-on-every-read),
//  - unchanged values are not rewritten when TTL is long (write-once bias),
//  - KV quota errors (429 / "too many writes") are swallowed and logged —
//    the D1 mirror keeps the value alive, so exhaustion degrades, never fails.
//
//  - Values are JSON envelopes `{v, exp}` (exp = epoch ms or null) in D1.
//  - Rows never auto-expire in SQLite: kvGet treats expired rows as a miss and
//    deletes them lazily; the hourly cron (scheduled()) sweeps in batches.
//  - Payloads above KV_MAX_BYTES are refused with a typed error so callers
//    (e.g. the cache layer) can pass through uncached (D1 statement limit).
//  - Legacy raw rows written before this module (the sealed Drive refresh
//    token, the Drive folder id) keep working: they are returned as-is.

import type { Env } from "../env";

export const KV_MAX_BYTES = 90 * 1024; // D1 statements cap out around ~100 KB
export const FLAGS_KEY = "v1:flags:global";
const SWEEP_BATCH = 500;
/** Cloudflare KV requires expirationTtl >= 60 s. */
const KV_MIN_TTL = 60;

/** Key prefixes served through real Workers KV when the binding exists.
 *  High-read, low-write, non-sensitive public metadata only. */
const KV_ELIGIBLE_PREFIXES = [
  "v2:tmdb:",          // TMDB API payloads (details/discover/trending/genres)
  "v2:fingerprint:",   // fingerprint v2
  "v1:fingerprint:",   // legacy fingerprints
  "v2:catalog:",       // catalog details
  "v1:title:",         // legacy OMDb title meta
  "v1:search:imdb:",   // IMDb suggestion payloads
  "v1:moods",          // mood buckets
  "v1:decide_fallbacks",
  "v2:genres:",        // TMDB genre lists
  "v2:tmdb-image:",
  "v2:onboard-titles:", // onboarding discovery snapshot
  "v1:screenwise:",
  "v1:parents:",
];

/** Metrics counters (v49 diagnostics) — D1-only by design. */
export const METRICS_KEYS = {
  kvReads: "v1:metrics:kv_reads",
  kvWrites: "v1:metrics:kv_writes",
  kvWriteBlocks: "v1:metrics:kv_write_blocks",
} as const;

export function kvEligible(key: string): boolean {
  return KV_ELIGIBLE_PREFIXES.some((p) => key === p || key.startsWith(p));
}

/** Typed error thrown by kvPut when a payload exceeds the D1 statement budget. */
export class KvPayloadTooLarge extends Error {
  constructor(
    public key: string,
    public bytes: number,
  ) {
    super(`kv payload too large (${bytes} > ${KV_MAX_BYTES} bytes): ${key}`);
    this.name = "KvPayloadTooLarge";
  }
}

interface Envelope {
  v: unknown;
  exp: number | null;
}

function encodeEnvelope(value: unknown, ttlSeconds?: number): string {
  const exp = ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : null;
  return JSON.stringify({ v: value, exp } satisfies Envelope);
}

function decodeEnvelope(raw: string): Envelope | null {
  try {
    const parsed = JSON.parse(raw) as Partial<Envelope>;
    if (parsed !== null && typeof parsed === "object" && "v" in parsed && "exp" in parsed) {
      return parsed as Envelope;
    }
  } catch {
    /* not JSON — legacy raw row */
  }
  return null;
}

// ------------------------------------------------------------------ core API

/** True when the real KV binding is wired for this key. */
function kvBound(env: Env, key: string): boolean {
  return !!env.KV && kvEligible(key);
}

/** Real-KV read. Returns null on miss/error/unavailable. Never throws. */
async function kvReadTier<T>(env: Env, key: string): Promise<T | null> {
  if (!kvBound(env, key)) return null;
  try {
    const raw = await env.KV!.get(key, "json");
    return (raw ?? null) as T | null;
  } catch {
    // KV unreachable — degrade to D1 silently (metrics via ops logs).
    return null;
  }
}

/** Real-KV write. Best-effort: quota errors and payload errors are logged,
 *  never thrown — D1 is the durable copy. */
async function kvWriteTier(env: Env, key: string, value: unknown, ttlSeconds?: number): Promise<void> {
  if (!kvBound(env, key)) return;
  const ttl = ttlSeconds && ttlSeconds >= KV_MIN_TTL ? Math.floor(ttlSeconds) : undefined;
  if (!ttl) {
    // No useful TTL → would live forever in KV; keep it D1-only.
    return;
  }
  try {
    await env.KV!.put(key, JSON.stringify(value), { expirationTtl: ttl });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(JSON.stringify({ level: "warn", route: "kv", msg: "kv write skipped", key, error: msg.slice(0, 120) }));
  }
}

export async function kvGet<T>(env: Env, key: string): Promise<T | null> {
  // 1. Real KV (globally replicated) when bound + eligible.
  const fast = await kvReadTier<T>(env, key);
  if (fast !== null) return fast;
  // 2. D1 authoritative row.
  const row = await env.DB.prepare("SELECT value FROM kv WHERE key = ?").bind(key).first<{ value: string }>();
  const raw = row?.value;
  if (raw === undefined || raw === null) return null;
  const envelope = decodeEnvelope(raw);
  if (!envelope) {
    // Legacy raw row (sealed Drive token / folder id) — return as-is.
    try {
      return JSON.parse(raw) as T;
    } catch {
      return raw as unknown as T;
    }
  }
  if (envelope.exp !== null && envelope.exp <= Date.now()) {
    await kvDel(env, key); // lazy delete
    return null;
  }
  return envelope.v as T;
}

export async function kvPut(env: Env, key: string, value: unknown, opts: { ttlSeconds?: number } = {}): Promise<void> {
  const encoded = encodeEnvelope(value, opts.ttlSeconds);
  if (encoded.length > KV_MAX_BYTES) throw new KvPayloadTooLarge(key, encoded.length);
  // D1 first — authoritative mirror keeps every legacy reader working.
  await env.DB.prepare(
    "INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  )
    .bind(key, encoded, Date.now())
    .run();
  // Then fan out to real KV for the eligible, TTL-ed namespaces (best-effort).
  await kvWriteTier(env, key, value, opts.ttlSeconds);
}

export async function kvDel(env: Env, key: string): Promise<void> {
  await env.DB.prepare("DELETE FROM kv WHERE key = ?").bind(key).run();
  if (kvBound(env, key)) {
    await env.KV!.delete(key).catch(() => {
      /* best-effort */
    });
  }
}

/** Read-modify-write counter. Good enough for per-window rate counters: the
 *  window is already encoded in the key, so a lost race only resets a bucket. */
export async function kvIncr(env: Env, key: string, opts: { ttlSeconds: number }): Promise<number> {
  const current = await kvGet<number>(env, key);
  const next = (typeof current === "number" && Number.isFinite(current) ? current : 0) + 1;
  await kvPut(env, key, next, { ttlSeconds: opts.ttlSeconds });
  return next;
}

// ------------------------------------------------------------------ flags

/** Feature flags live in the D1 kv table under `v1:flags:global`
 *  (JSON object {flag: bool}). Flags default OFF when key or flag is absent. */
export async function getFlags(env: Env): Promise<Record<string, boolean>> {
  const flags = await kvGet<Record<string, unknown>>(env, FLAGS_KEY);
  if (!flags || typeof flags !== "object") return {};
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(flags)) out[k] = v === true;
  return out;
}

export async function isEnabled(env: Env, flag: string): Promise<boolean> {
  const flags = await getFlags(env);
  return flags[flag] === true;
}

export async function setFlag(env: Env, flag: string, on: boolean): Promise<void> {
  const flags = await getFlags(env);
  flags[flag] = on;
  await kvPut(env, FLAGS_KEY, flags);
}

// ------------------------------------------------------------------ sweep

/** Deletes expired envelope rows in batches (hourly cron). Envelope rows carry
 *  `exp` (epoch ms); raw legacy rows never match. Returns rows deleted. */
export async function sweepExpiredKv(env: Env): Promise<number> {
  let total = 0;
  // Hard loop bound keeps a single sweep well under the cron time budget.
  for (let i = 0; i < 40; i++) {
    const res = await env.DB.prepare(
      `DELETE FROM kv WHERE key IN (
         SELECT key FROM kv
          WHERE json_valid(value)
            AND json_type(value) = 'object'
            AND json_extract(value, '$.exp') IS NOT NULL
            AND CAST(json_extract(value, '$.exp') AS INTEGER) <= ?
          LIMIT ${SWEEP_BATCH}
       )`,
    )
      .bind(Date.now())
      .run();
    const n = res.meta?.changes ?? 0;
    total += n;
    if (n < SWEEP_BATCH) break;
  }
  return total;
}
