// UPDATE 4 — cache layer: caching, single-flight, stampede lock, never-cache
// list, size passthrough.

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { fakeD1, fakeEnv } from "./helpers";
import { assertCacheableRoute, getOrFetch } from "../src/lib/cache";
import { KvPayloadTooLarge, kvPut } from "../src/lib/kv";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("getOrFetch", () => {
  it("caches a value after the first fetch", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db);
    let calls = 0;
    const fetchFn = async () => {
      calls++;
      return { n: calls };
    };
    const first = await getOrFetch(env, "v1:title:tt1", 3600, fetchFn);
    const second = await getOrFetch(env, "v1:title:tt1", 3600, fetchFn);
    expect(calls).toBe(1);
    expect(second).toEqual(first);
  });

  it("serves a fresh value before TTL expiry and refetches after", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db);
    let calls = 0;
    const fetchFn = async () => ++calls;
    expect(await getOrFetch(env, "v1:search:q1", 60, fetchFn)).toBe(1);
    vi.advanceTimersByTime(30_000);
    expect(await getOrFetch(env, "v1:search:q1", 60, fetchFn)).toBe(1); // still fresh
    vi.advanceTimersByTime(31_000);
    expect(await getOrFetch(env, "v1:search:q1", 60, fetchFn)).toBe(2); // expired → refetch
  });

  it("serves stale (within 7 days) when the upstream fails", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db);
    let ok = true;
    const fetchFn = async (): Promise<number> => {
      if (!ok) throw new Error("upstream 429");
      return 42;
    };
    await getOrFetch(env, "v1:top:week", 60, fetchFn);
    vi.advanceTimersByTime(61_000);
    ok = false;
    // Expired 1 s ago but inside the 7-day stale window → stale served.
    expect(await getOrFetch(env, "v1:top:week", 60, fetchFn)).toBe(42);
  });

  it("dedupes concurrent in-flight requests for the same key", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db);
    let calls = 0;
    const fetchFn = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return { calls };
    };
    const all = Promise.all([
      getOrFetch(env, "v1:recs:p1:s1", 3600, fetchFn),
      getOrFetch(env, "v1:recs:p1:s1", 3600, fetchFn),
      getOrFetch(env, "v1:recs:p1:s1", 3600, fetchFn),
    ]);
    await vi.advanceTimersByTimeAsync(100);
    const [a, b, c] = await all;
    expect(calls).toBe(1);
    expect(a).toEqual(b);
    expect(b).toEqual(c);
  });

  it("passes through uncached when the payload exceeds the D1 budget", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db);
    const big = "y".repeat(95_000);
    const result = await getOrFetch(env, "v1:title:big", 3600, async () => big);
    expect(result).toBe(big);
    // Nothing cached: a second call refetches (no kvPut happened).
    const again = await getOrFetch(env, "v1:title:big", 3600, async () => `${big}2`);
    expect(again).toBe(`${big}2`);
  });

  it("gives two profiles different cache keys (personalized rows)", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db);
    await kvPut(env, "v1:recs:p1:seed", { profile: "p1" });
    await kvPut(env, "v1:recs:p2:seed", { profile: "p2" });
    expect(await getOrFetch(env, "v1:recs:p1:seed", 60, async () => null)).toEqual({ profile: "p1" });
    expect(await getOrFetch(env, "v1:recs:p2:seed", 60, async () => null)).toEqual({ profile: "p2" });
  });
});

describe("never-cache list", () => {
  it("throws for auth, oauth, session, admin, ws, stream, internal and simkl incoming", () => {
    for (const route of ["/auth/google", "/api/session", "/api/refresh", "/api/incoming", "/api/ops/metrics", "/api/admin/reports", "/ws/jobs", "/stream/x", "/internal/job-update"]) {
      expect(() => assertCacheableRoute(route)).toThrow(/must never be cached/);
    }
  });

  it("allows cacheable routes", () => {
    expect(() => assertCacheableRoute("/api/discover")).not.toThrow();
    expect(() => assertCacheableRoute("/niva.v1.Api/ListTitles")).not.toThrow();
  });

  it("getOrFetch refuses never-cache keys", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db);
    await expect(getOrFetch(env, "v1:oauth:token", 60, async () => 1)).rejects.toThrow(/never-cache/);
  });
});

describe("size guard interplay", () => {
  it("KvPayloadTooLarge is the typed passthrough signal", () => {
    const err = new KvPayloadTooLarge("v1:x", 100_000);
    expect(err).toBeInstanceOf(Error);
    expect(err.key).toBe("v1:x");
    expect(err.bytes).toBe(100_000);
  });
});
