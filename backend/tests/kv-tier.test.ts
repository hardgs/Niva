// v49 — the two-tier kv layer (real Workers KV + D1 fallback) and the
// onboarding state machine + recommendation snapshot behavior on real SQL.

import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { fakeD1, fakeEnv } from "./helpers";
import { kvGet, kvPut, kvDel, sweepExpiredKv } from "../src/lib/kv";
import { recommend, coldStartRecommendations, invalidateSnapshots, pruneSnapshots } from "../src/recs/engine";
import { ensureTasteProfile } from "../src/recs/engine";
import { saveTasteProfile } from "../src/recs/taste";
import type { Env } from "../src/env";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

// ------------------------------------------------------------------ fake KV namespace

interface FakeKvOptions {
  /** Simulate quota exhaustion on every put. */
  quotaExhausted?: boolean;
  /** Simulate the namespace being unreachable. */
  broken?: boolean;
}

function fakeKv(opts: FakeKvOptions = {}) {
  const store = new Map<string, { value: unknown; expiresAt: number }>();
  return {
    store,
    async get(key: string): Promise<unknown> {
      if (opts.broken) throw new Error("kv unreachable");
      const hit = store.get(key);
      if (!hit) return null;
      if (hit.expiresAt <= Date.now()) {
        store.delete(key);
        return null;
      }
      return hit.value;
    },
    async put(key: string, value: string, kvOpts?: { expirationTtl?: number }): Promise<void> {
      if (opts.broken) throw new Error("kv unreachable");
      if (opts.quotaExhausted) throw new Error("429 Too Many Requests: quota exceeded");
      const ttl = Math.max(60, kvOpts?.expirationTtl ?? 86400);
      store.set(key, { value: JSON.parse(value), expiresAt: Date.now() + ttl * 1000 });
    },
    async delete(key: string): Promise<void> {
      if (opts.broken) throw new Error("kv unreachable");
      store.delete(key);
    },
  };
}

describe("two-tier kv (D1 source of truth, KV best-effort)", () => {
  it("writes mirror to BOTH tiers; reads prefer KV", async () => {
    const { db, sqlite } = fakeD1();
    const env = fakeEnv(db) as Env;
    const kv = fakeKv();
    env.KV = kv as unknown as KVNamespace;
    await kvPut(env, "v2:tmdb:movie:1", { title: "Inception" }, { ttlSeconds: 3600 });
    // KV got a raw (non-envelope) copy; D1 got the envelope.
    expect(kv.store.get("v2:tmdb:movie:1")).toBeDefined();
    const d1Row = sqlite.prepare("SELECT value FROM kv WHERE key = ?").get("v2:tmdb:movie:1") as { value: string };
    expect(JSON.parse(d1Row.value).v).toEqual({ title: "Inception" });
    // KV-first read works.
    await expect(kvGet(env, "v2:tmdb:movie:1")).resolves.toEqual({ title: "Inception" });
  });

  it("D1 survives KV deletion: a KV miss falls back to the D1 envelope", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db) as Env;
    const kv = fakeKv();
    env.KV = kv as unknown as KVNamespace;
    await kvPut(env, "v2:tmdb:movie:2", { title: "Dune" }, { ttlSeconds: 3600 });
    kv.store.delete("v2:tmdb:movie:2"); // KV loses the row
    await expect(kvGet(env, "v2:tmdb:movie:2")).resolves.toEqual({ title: "Dune" });
  });

  it("KV quota errors NEVER fail the write (D1 stays authoritative)", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db) as Env;
    env.KV = fakeKv({ quotaExhausted: true }) as unknown as KVNamespace;
    await expect(kvPut(env, "v2:tmdb:movie:3", { ok: true }, { ttlSeconds: 3600 })).resolves.toBeUndefined();
    await expect(kvGet(env, "v2:tmdb:movie:3")).resolves.toEqual({ ok: true });
  });

  it("KV outages degrade silently — reads fall through to D1", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db) as Env;
    const kv = fakeKv({ broken: true });
    env.KV = kv as unknown as KVNamespace;
    await kvPut(env, "v2:tmdb:movie:4", { ok: 4 }, { ttlSeconds: 3600 });
    await expect(kvGet(env, "v2:tmdb:movie:4")).resolves.toEqual({ ok: 4 });
    await expect(kvGet(env, "v2:tmdb:movie:4")).resolves.toEqual({ ok: 4 }); // D1 still serves
  });

  it("non-eligible keys (locks, flags) stay D1-only even with KV bound", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db) as Env;
    const kv = fakeKv();
    env.KV = kv as unknown as KVNamespace;
    await kvPut(env, "v1:lock:v2:tmdb:movie:5", "1");
    await kvPut(env, "v1:flags:global", { flag_a: true });
    expect(kv.store.size).toBe(0);
  });

  it("expired KV rows are re-served from D1 until their own exp passes", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db) as Env;
    const kv = fakeKv();
    env.KV = kv as unknown as KVNamespace;
    await kvPut(env, "v2:tmdb:movie:6", { ok: 6 }, { ttlSeconds: 60 });
    await vi.advanceTimersByTimeAsync(61_000);
    // KV expired it; D1 envelope also expired → miss + lazy delete.
    await expect(kvGet(env, "v2:tmdb:movie:6")).resolves.toBeNull();
  });

  it("kvDel clears both tiers; sweep still keeps legacy raw rows", async () => {
    const { db, sqlite, rows } = fakeD1();
    const env = fakeEnv(db) as Env;
    const kv = fakeKv();
    env.KV = kv as unknown as KVNamespace;
    await kvPut(env, "v2:tmdb:movie:7", { ok: 7 }, { ttlSeconds: 3600 });
    await kvDel(env, "v2:tmdb:movie:7");
    expect(kv.store.has("v2:tmdb:movie:7")).toBe(false);
    const gone = sqlite.prepare("SELECT value FROM kv WHERE key = ?").get("v2:tmdb:movie:7");
    expect(gone).toBeUndefined();
    rows.set("drive_refresh_token", { value: "v1.abc", updated_at: Date.now() });
    const swept = await sweepExpiredKv(env);
    expect(swept).toBe(0);
    expect(rows.has("drive_refresh_token")).toBe(true);
  });
});

// ------------------------------------------------------------------ onboarding + snapshots (real SQL)

const FP_A = JSON.stringify({
  v: 2,
  genres: [{ id: "27", name: "Horror" }],
  keywords: [{ id: "101", name: "haunted house" }],
  director: { id: "500", name: "James Wan" },
  creators: [],
  cast: [{ id: "600", name: "Vera Farmiga" }],
  lang: "en", decade: 2010, runtime: "standard", countries: ["US"], type: "movie",
});

const FP_B = JSON.stringify({
  v: 2,
  genres: [{ id: "878", name: "Science Fiction" }],
  keywords: [{ id: "102", name: "space" }],
  director: { id: "501", name: "Denis Villeneuve" },
  creators: [],
  cast: [{ id: "601", name: "Rebecca Ferguson" }],
  lang: "en", decade: 2020, runtime: "long", countries: ["US"], type: "movie",
});

function seedTitles(sqlite: import("node:sqlite").DatabaseSync): void {
  const insert = sqlite.prepare(
    "INSERT INTO titles (id, name, year, kind, releases, created_at, imdb_id, fingerprint) VALUES (?, ?, ?, ?, '[]', ?, ?, ?)",
  );
  insert.run("t1", "The Conjuring", 2013, "movie", Date.now() - 1000, "tt0499448", FP_A);
  insert.run("t2", "Arrival", 2016, "movie", Date.now() - 900, "tt2543164", FP_B);
  insert.run("t3", "The Conjuring 2", 2016, "movie", Date.now() - 800, "tt3065204", FP_A);
  insert.run("t4", "Dune", 2021, "movie", Date.now() - 700, "tt8367814", FP_B);
}

async function seedBehavior(env: Env, profileId: string): Promise<void> {
  const db = env.DB;
  await db.prepare("INSERT INTO title_ratings (user_id, profile_id, title_id, rating, rated_at, source) VALUES (?, ?, ?, ?, ?, ?)")
    .bind("u1", profileId, "t1", 5, Date.now(), "manual").run();
  await db.prepare("INSERT INTO watch_history (user_id, profile_id, title_id, season_key, episode_key, season, episode, file, position_seconds, duration_seconds, progress_fraction, updated_at, completed_at, last_watched_at, watch_count, manual_mark_watched) VALUES (?, ?, ?, 0, 0, NULL, NULL, 'f.mkv', 0, 100, 1, ?, ?, ?, 1, 1)")
    .bind("u1", profileId, "t2", Date.now(), Date.now(), Date.now()).run();
  await db.prepare("INSERT INTO watchlist (user_id, profile_id, title_id, added_at) VALUES (?, ?, ?, ?)")
    .bind("u1", profileId, "t4", Date.now()).run();
}

describe("taste profile rebuild from real behavior", () => {
  it("builds a vector from ratings + watch + watchlist with no upstream calls", async () => {
    const { db, sqlite } = fakeD1();
    const env = fakeEnv(db);
    seedTitles(sqlite);
    await seedBehavior(env, "p1");
    const obRow = await db.prepare("SELECT 1").first();
    expect(obRow).toBeDefined();
    const vector = await ensureTasteProfile(env, "p1", false, null);
    expect(vector.genres["27"].w).toBeGreaterThan(0);      // 5★ horror
    expect(vector.genres["878"].w).toBeGreaterThan(0);     // completed sci-fi
    expect(vector.confidence).toBeGreaterThan(0);
    expect(vector.onboardingDone).toBe(false);
  });

  it("profile isolation: two profiles never share a vector", async () => {
    const { db, sqlite } = fakeD1();
    const env = fakeEnv(db);
    seedTitles(sqlite);
    await seedBehavior(env, "pA");
    const vA = await ensureTasteProfile(env, "pA", false, null);
    const vB = await ensureTasteProfile(env, "pB", false, null);
    expect(Object.keys(vB.genres)).toHaveLength(0);
    expect(Object.keys(vA.genres).length).toBeGreaterThan(0);
  });
});

describe("recommend() — snapshot semantics", () => {
  it("cold profile → not personalized", async () => {
    const { db, sqlite } = fakeD1();
    const env = fakeEnv(db);
    seedTitles(sqlite);
    const rec = await recommend(env, { profileId: "pX", profile: { id: "pX", kind: "adult" }, shelf: "home", snapshotOnly: true }, undefined as unknown as ExecutionContext);
    expect(rec.personalized).toBe(false);
    expect(rec.items).toEqual([]);
  });

  it("snapshotOnly never computes: empty snapshot → honest non-personalized result", async () => {
    const { db, sqlite } = fakeD1();
    const env = fakeEnv(db);
    seedTitles(sqlite);
    await seedBehavior(env, "p1");
    // No snapshot row yet; snapshotOnly must NOT compute synchronously.
    const rec = await recommend(env, { profileId: "p1", profile: { id: "p1", kind: "adult" }, shelf: "home", snapshotOnly: true }, undefined as unknown as ExecutionContext);
    expect(rec.personalized).toBe(false);
    expect(rec.items).toEqual([]);
  });

  it("computes, stores and serves a personalized snapshot; watched + suppressed titles excluded", async () => {
    const { db, sqlite } = fakeD1();
    const env = fakeEnv(db);
    seedTitles(sqlite);
    await seedBehavior(env, "p1");
    await db.prepare("INSERT INTO profile_suppressions (profile_id, title_id, created_at) VALUES ('p1', 't3', ?)").bind(Date.now()).run();
    const rec = await recommend(env, { profileId: "p1", profile: { id: "p1", kind: "adult" }, shelf: "home" }, undefined as unknown as ExecutionContext);
    expect(rec.personalized).toBe(true);
    expect(rec.items.length).toBeGreaterThan(0);
    const ids = rec.items.map((i) => i.titleId);
    expect(ids).toContain("t1");   // rated 5★ (not watched) → legitimately recommended
    expect(ids).toContain("t4");   // watchlisted → eligible
    expect(ids).not.toContain("t2"); // completed → excluded
    expect(ids).not.toContain("t3"); // suppressed → excluded
    // Snapshot round-trip: a second snapshotOnly call now serves from cache.
    const rec2 = await recommend(env, { profileId: "p1", profile: { id: "p1", kind: "adult" }, shelf: "home", snapshotOnly: true }, undefined as unknown as ExecutionContext);
    expect(rec2.personalized).toBe(true);
    expect(rec2.items.map((i) => i.titleId)).toEqual(ids);
    // Reasons are real text, never empty.
    for (const item of rec.items) expect(item.reason.length).toBeGreaterThan(0);
  });

  it("invalidation drops snapshots so preference changes re-rank", async () => {
    const { db, sqlite } = fakeD1();
    const env = fakeEnv(db);
    seedTitles(sqlite);
    await seedBehavior(env, "p1");
    await recommend(env, { profileId: "p1", profile: { id: "p1", kind: "adult" }, shelf: "home" }, undefined as unknown as ExecutionContext);
    await invalidateSnapshots(env, "p1");
    const rec = await recommend(env, { profileId: "p1", profile: { id: "p1", kind: "adult" }, shelf: "home", snapshotOnly: true }, undefined as unknown as ExecutionContext);
    expect(rec.personalized).toBe(false);
  });

  it("pruneSnapshots removes stale rows", async () => {
    const { db, sqlite } = fakeD1();
    const env = fakeEnv(db);
    seedTitles(sqlite);
    await seedBehavior(env, "p1");
    await recommend(env, { profileId: "p1", profile: { id: "p1", kind: "adult" }, shelf: "home" }, undefined as unknown as ExecutionContext);
    await vi.advanceTimersByTimeAsync(15 * 86400_000);
    const pruned = await pruneSnapshots(env);
    expect(pruned).toBeGreaterThan(0);
  });
});

describe("cold start from onboarding answers", () => {
  it("ranks library titles by the stated preferences without TMDB or history", async () => {
    const { db, sqlite } = fakeD1();
    const env = fakeEnv(db);
    seedTitles(sqlite);
    const items = await coldStartRecommendations(env, "p1", {
      genres: ["27"], genreNames: { "27": "Horror" }, watchType: "movies",
    }, undefined as unknown as ExecutionContext);
    expect(items.length).toBeGreaterThan(0);
    const horrorFirst = items.findIndex((i) => i.titleId === "t1" || i.titleId === "t3");
    const scifi = items.findIndex((i) => i.titleId === "t2" || i.titleId === "t4");
    expect(horrorFirst).toBeGreaterThanOrEqual(0);
    if (scifi >= 0) expect(horrorFirst).toBeLessThan(scifi);
    // Every item carries an honest reason string.
    for (const it of items) expect(it.reason.length).toBeGreaterThan(0);
  });

  it("disliked genres are excluded from the cold start shelf", async () => {
    const { db, sqlite } = fakeD1();
    const env = fakeEnv(db);
    seedTitles(sqlite);
    const items = await coldStartRecommendations(env, "p1", {
      genres: ["878"], dislikedGenres: ["27"], genreNames: { "878": "Science Fiction", "27": "Horror" },
    }, undefined as unknown as ExecutionContext);
    const ids = items.map((i) => i.titleId);
    expect(ids).not.toContain("t1");
    expect(ids).not.toContain("t3");
    expect(ids).toContain("t4");
  });
});
