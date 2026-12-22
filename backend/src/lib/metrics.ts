// v49 resource metrics — sampled, cheap counters for Free-plan discipline.
//
// What is tracked (D1 kv counters, day-keyed, swept by the hourly cron):
//   tmdb_calls / tmdb_errors      — upstream provider budget
//   kv_writes / kv_write_blocked  — real-KV write quota consumption
//   rec_computes / rec_compute_ms — recommendation compute volume
//
// Sampling: counters increment on 1-of-N events (N=10 for tmdb, N=1 for
// rec computes which are rare) so the counter writes themselves never
// become a meaningful D1 write load. All writes are fire-and-forget —
// metrics can never break a request.

import type { Env } from "../env";
import { kvGet, kvPut } from "./kv";

const SAMPLE_TMDB = 10; // count 1 real call in 10

function dayKey(name: string): string {
  return `v1:metrics:${name}:${Math.floor(Date.now() / 86400_000)}`;
}

async function incr(env: Env, name: string, by = 1, ttlDays = 8): Promise<void> {
  const key = dayKey(name);
  try {
    const cur = (await kvGet<number>(env, key)) ?? 0;
    await kvPut(env, key, cur + by, { ttlSeconds: ttlDays * 86400 });
  } catch {
    /* metrics are best-effort */
  }
}

/** Sampled TMDB call counter (1-in-10). */
export function metricTmdbCall(env: Env): void {
  if (Math.random() * SAMPLE_TMDB < 1) void incr(env, "tmdb_calls", SAMPLE_TMDB);
}

export function metricTmdbError(env: Env): void {
  void incr(env, "tmdb_errors");
}

export function metricRecCompute(env: Env, ms: number): void {
  void incr(env, "rec_computes");
  void incr(env, "rec_compute_ms", Math.max(1, Math.round(ms)));
}

export interface DayMetrics {
  day: string;
  tmdbCalls: number;
  tmdbErrors: number;
  recComputes: number;
  recComputeMs: number;
}

/** Reads today's (and yesterday's) sampled counters. */
export async function readMetrics(env: Env): Promise<{ today: DayMetrics; yesterday: DayMetrics }> {
  const read = async (day: number): Promise<DayMetrics> => {
    const g = async (name: string): Promise<number> => {
      const v = await kvGet<number>(env, `v1:metrics:${name}:${day}`).catch(() => null);
      return typeof v === "number" && Number.isFinite(v) ? v : 0;
    };
    return {
      day: new Date(day * 86400_000).toISOString().slice(0, 10),
      tmdbCalls: await g("tmdb_calls"),
      tmdbErrors: await g("tmdb_errors"),
      recComputes: await g("rec_computes"),
      recComputeMs: await g("rec_compute_ms"),
    };
  };
  const today = Math.floor(Date.now() / 86400_000);
  return { today: await read(today), yesterday: await read(today - 1) };
}

/** Sweeps counters older than 8 days (hourly cron). */
export async function sweepMetrics(env: Env): Promise<number> {
  const cutoff = (Math.floor(Date.now() / 86400_000) - 8) * 86400_000;
  const res = await env.DB.prepare(
    `DELETE FROM kv WHERE key LIKE 'v1:metrics:%' AND updated_at < ?`,
  )
    .bind(cutoff)
    .run()
    .catch(() => null);
  return res?.meta?.changes ?? 0;
}
