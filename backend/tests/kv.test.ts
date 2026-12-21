// UPDATE 0 — kv helper: TTL expiry, lazy delete, incr windows, isEnabled
// default-off, size guard, sweep.

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { fakeD1, fakeEnv } from "./helpers";
import { FLAGS_KEY, KV_MAX_BYTES, KvPayloadTooLarge, isEnabled, kvDel, kvGet, kvIncr, kvPut, setFlag, sweepExpiredKv } from "../src/lib/kv";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("kvPut / kvGet", () => {
  it("round-trips JSON values", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db);
    await kvPut(env, "v1:test:one", { hello: "world" });
    expect(await kvGet(env, "v1:test:one")).toEqual({ hello: "world" });
  });

  it("returns null for missing keys", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db);
    expect(await kvGet(env, "v1:nope")).toBeNull();
  });

  it("keeps legacy raw rows working (sealed Drive token)", async () => {
    const { db, rows } = fakeD1();
    const env = fakeEnv(db);
    rows.set("drive_refresh_token", { value: "v1.abc.def", updated_at: Date.now() });
    expect(await kvGet<string>(env, "drive_refresh_token")).toBe("v1.abc.def");
  });

  it("treats expired rows as a miss and deletes them lazily", async () => {
    const { db, rows } = fakeD1();
    const env = fakeEnv(db);
    await kvPut(env, "v1:test:exp", "gone", { ttlSeconds: 60 });
    expect(await kvGet(env, "v1:test:exp")).toBe("gone");
    vi.advanceTimersByTime(61_000);
    expect(await kvGet(env, "v1:test:exp")).toBeNull();
    expect(rows.has("v1:test:exp")).toBe(false); // lazily deleted
  });

  it("refuses payloads above the D1 statement budget with a typed error", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db);
    const big = "x".repeat(KV_MAX_BYTES + 10);
    await expect(kvPut(env, "v1:big", big)).rejects.toBeInstanceOf(KvPayloadTooLarge);
  });
});

describe("kvIncr", () => {
  it("counts within a window and resets when the window key changes", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db);
    expect(await kvIncr(env, "v1:ratelimit:r:u:1", { ttlSeconds: 3600 })).toBe(1);
    expect(await kvIncr(env, "v1:ratelimit:r:u:1", { ttlSeconds: 3600 })).toBe(2);
    expect(await kvIncr(env, "v1:ratelimit:r:u:1", { ttlSeconds: 3600 })).toBe(3);
    // New window id → fresh bucket.
    expect(await kvIncr(env, "v1:ratelimit:r:u:2", { ttlSeconds: 3600 })).toBe(1);
  });
});

describe("isEnabled (feature flags)", () => {
  it("defaults OFF when the flag key or the flag itself is absent", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db);
    expect(await isEnabled(env, "flag_usenet_enabled")).toBe(false);
    await kvPut(env, FLAGS_KEY, { other_flag: true });
    expect(await isEnabled(env, "flag_usenet_enabled")).toBe(false);
  });

  it("reads flags from v1:flags:global and setFlag writes them", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db);
    await setFlag(env, "flag_usenet_enabled", true);
    expect(await isEnabled(env, "flag_usenet_enabled")).toBe(true);
    await setFlag(env, "flag_usenet_enabled", false);
    expect(await isEnabled(env, "flag_usenet_enabled")).toBe(false);
  });
});

describe("sweepExpiredKv", () => {
  it("deletes expired envelope rows in batches and keeps raw rows", async () => {
    const { db, rows } = fakeD1();
    const env = fakeEnv(db);
    await kvPut(env, "v1:expired", "a", { ttlSeconds: 60 });
    await kvPut(env, "v1:alive", "b", { ttlSeconds: 3600 });
    await kvPut(env, "v1:forever", "c"); // no TTL
    rows.set("drive_refresh_token", { value: "v1.abc.def", updated_at: Date.now() }); // raw legacy
    vi.advanceTimersByTime(61_000);

    const deleted = await sweepExpiredKv(env);
    expect(deleted).toBe(1);
    expect(rows.has("v1:expired")).toBe(false);
    expect(rows.has("v1:alive")).toBe(true);
    expect(rows.has("v1:forever")).toBe(true);
    expect(rows.has("drive_refresh_token")).toBe(true);
  });
});
