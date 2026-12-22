// v49 — edge cache (Cache API) behavior: freshness windows, SWR refresh
// scheduling, no-store for non-200, and the internal-header hygiene (the
// `x-niva-cached-at` stamp must NEVER reach a client, on hits or misses).

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { withEdgeCache, type EdgeCacheOpts } from "../src/lib/edge-cache";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-22T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

/** Minimal in-memory Cache stand-in for `caches.default`. */
function fakeCache() {
  const store = new Map<string, Response>();
  const cache: Cache = {
    async match(req: Request) {
      const hit = store.get(req.url);
      return hit ? hit.clone() : undefined;
    },
    async put(req: Request, res: Response) {
      store.set(req.url, res.clone());
    },
    async delete() {
      return false;
    },
  } as unknown as Cache;
  return { cache, store };
}

function fakeCaches(cache: Cache) {
  (globalThis as { caches?: CacheStorage }).caches = {
    default: cache,
  } as unknown as CacheStorage;
}

function get(path = "/api/flags") {
  return new Request(`https://niva.example.workers.dev${path}`, { method: "GET" });
}

const originOk = (body = "ok", status = 200) => vi.fn(async () => new Response(body, { status }));
const opts = (over: Partial<EdgeCacheOpts> = {}): EdgeCacheOpts => ({ ttl: 600, ...over });

describe("withEdgeCache", () => {
  it("stores a 200 and serves it on the next call without calling origin", async () => {
    const { cache } = fakeCache();
    fakeCaches(cache);
    const origin = originOk("hello");
    const first = await withEdgeCache(get(), null, opts(), origin);
    expect(first.status).toBe(200);
    const second = await withEdgeCache(get(), null, opts(), origin);
    expect(second.status).toBe(200);
    expect(origin).toHaveBeenCalledTimes(1);
  });

  it("never leaks the x-niva-cached-at stamp — not on a hit, not on a miss", async () => {
    const { cache } = fakeCache();
    fakeCaches(cache);
    const miss = await withEdgeCache(get(), null, opts(), originOk());
    expect(miss.headers.has("x-niva-cached-at")).toBe(false);
    const hit = await withEdgeCache(get(), null, opts(), originOk());
    expect(hit.headers.has("x-niva-cached-at")).toBe(false); // v49 fix
  });

  it("marks responses with the derived Cache-Control", async () => {
    const { cache } = fakeCache();
    fakeCaches(cache);
    const res = await withEdgeCache(get(), null, opts({ ttl: 120, swr: 60 }), originOk());
    expect(res.headers.get("cache-control")).toBe("public, max-age=120, stale-while-revalidate=60");
  });

  it("does not cache non-200 origin responses (no-store + pass-through)", async () => {
    const { cache, store } = fakeCache();
    fakeCaches(cache);
    const res = await withEdgeCache(get(), null, opts(), async () => new Response("boom", { status: 502 }));
    expect(res.status).toBe(502);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(store.size).toBe(0);
  });

  it("serves stale within the SWR window and schedules a background refresh", async () => {
    const { cache } = fakeCache();
    fakeCaches(cache);
    const origin = originOk("fresh");
    await withEdgeCache(get(), null, opts({ ttl: 100, swr: 500 }), origin);
    vi.advanceTimersByTime(150 * 1000); // now stale, still inside the SWR window
    const waits: Promise<unknown>[] = [];
    const res = await withEdgeCache(get(), { waitUntil: (p) => void waits.push(p) }, opts({ ttl: 100, swr: 500 }), origin);
    expect(res.status).toBe(200);
    expect(origin).toHaveBeenCalledTimes(2); // second call happened in background revalidation
    expect(waits.length).toBe(1);
    await Promise.all(waits);
  });

  it("bypasses the cache entirely for non-GET/HEAD", async () => {
    const { cache, store } = fakeCache();
    fakeCaches(cache);
    const origin = originOk();
    const res = await withEdgeCache(new Request("https://niva.example.workers.dev/api/decide", { method: "POST" }), null, opts(), origin);
    expect(res.status).toBe(200);
    expect(origin).toHaveBeenCalledTimes(1);
    expect(store.size).toBe(0);
  });
});
