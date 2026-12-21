// Structured logging + error tracking (UPDATE 7a/7b).
//
//  - One JSON log line per Worker request: {level, route, method, status,
//    duration_ms, cache, profile_id, upstream, upstream_status, error_id}.
//    Never PII: no email, tokens, IPs or OAuth codes (profile_id is fine).
//  - Rows land in the bounded D1 table ops_logs via ctx.waitUntil (24 h
//    retention, nightly prune, hard cap ~50k rows). NO Cloudflare Logpush —
//    it needs an external bucket destination and Niva runs bucket-free.
//  - Every error gets an error_id; occurrences aggregate into error_events
//    and /api/ops/metrics reads the top-10. No stack traces in responses.

import type { Env } from "../env";
import { sha256Hex, uuid } from "../util";

export interface RequestLog {
  route: string;
  method: string;
  status: number;
  duration_ms: number;
  cache?: "hit" | "miss" | "stale" | "n/a";
  profile_id?: string | null;
  upstream?: string | null;
  upstream_status?: number | null;
  error_id?: string | null;
  level?: "info" | "warn" | "error";
}

export function consoleLogLine(fields: Record<string, unknown>): void {
  // Workers observability picks up console output; one compact JSON line each.
  console.log(JSON.stringify(fields));
}

export function logRequest(env: Env, execCtx: ExecutionContext | null, entry: RequestLog): void {
  const line = {
    level: entry.level ?? (entry.status >= 500 ? "error" : "info"),
    route: entry.route,
    method: entry.method,
    status: entry.status,
    duration_ms: entry.duration_ms,
    cache: entry.cache ?? "n/a",
    profile_id: entry.profile_id ?? null,
    upstream: entry.upstream ?? null,
    upstream_status: entry.upstream_status ?? null,
    error_id: entry.error_id ?? null,
    t: Date.now(),
  };
  consoleLogLine(line);
  const write = env.DB.prepare("INSERT INTO ops_logs (id, ts, route, level, fields_json) VALUES (?, ?, ?, ?, ?)")
    .bind(uuid(), Date.now(), entry.route, line.level, JSON.stringify(line).slice(0, 2000))
    .run()
    .catch(() => {
      /* logging must never break a request */
    });
  if (execCtx) execCtx.waitUntil(write);
}

// ------------------------------------------------------------------ errors

export async function recordError(
  env: Env,
  route: string,
  message: string,
  errorId: string,
): Promise<void> {
  const messageHash = await sha256Hex(`${route}:${message}`.slice(0, 300));
  await env.DB.prepare(
    `INSERT INTO error_events (error_id, route, message_hash, count, first_seen, last_seen)
     VALUES (?, ?, ?, 1, ?, ?)
     ON CONFLICT(error_id) DO UPDATE SET
       count = count + 1,
       last_seen = excluded.last_seen`,
  )
    .bind(errorId, route, messageHash, Date.now(), Date.now())
    .run()
    .catch(() => {
      /* error aggregation is best-effort */
    });
}

export function newErrorId(): string {
  return uuid().slice(0, 8);
}

// ------------------------------------------------------------------ ops maintenance (crons)

/** Nightly prune: ops_logs older than 24 h (bounded table), trim error_events. */
export async function pruneOpsTables(env: Env): Promise<{ logs: number; errors: number }> {
  const cutoff = Date.now() - 24 * 3600 * 1000;
  const logs = await env.DB.prepare("DELETE FROM ops_logs WHERE ts < ?").bind(cutoff).run();
  // Keep error_events bounded: drop anything not seen in 7 days.
  const errors = await env.DB.prepare("DELETE FROM error_events WHERE last_seen < ?").bind(Date.now() - 7 * 24 * 3600 * 1000).run();
  const cap = await env.DB.prepare("SELECT COUNT(*) AS n FROM ops_logs").first<{ n: number }>();
  if ((cap?.n ?? 0) > 50_000) {
    await env.DB.prepare(
      "DELETE FROM ops_logs WHERE id IN (SELECT id FROM ops_logs ORDER BY ts ASC LIMIT ?)",
    )
      .bind((cap?.n ?? 0) - 50_000)
      .run();
  }
  return { logs: logs.meta?.changes ?? 0, errors: errors.meta?.changes ?? 0 };
}

// ------------------------------------------------------------------ metrics

export interface OpsMetrics {
  requests_24h: number;
  error_rate_24h: number;
  top_errors: { error_id: string; route: string; count: number; last_seen: number }[];
  cache_hits_24h: number;
  upstream_429_24h: number;
  playback_starts_24h: number;
}

export async function computeOpsMetrics(env: Env): Promise<OpsMetrics> {
  const since = Date.now() - 24 * 3600 * 1000;
  const [totals, errors, hits, rateLimited, plays] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS n FROM ops_logs WHERE ts > ?").bind(since).first<{ n: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM ops_logs WHERE ts > ? AND level = 'error'").bind(since).first<{ n: number }>(),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM ops_logs WHERE ts > ? AND fields_json LIKE '%"cache":"hit"%'`).bind(since).first<{ n: number }>(),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM ops_logs WHERE ts > ? AND fields_json LIKE '%"status":429%'`).bind(since).first<{ n: number }>(),
    // Playback starts = signed stream tokens issued (the canonical "play" event).
    env.DB.prepare(`SELECT COUNT(*) AS n FROM ops_logs WHERE ts > ? AND route = '/niva.v1.Api/GetStreamToken' AND status = 200`).bind(since).first<{ n: number }>(),
  ]);
  const top = await env.DB.prepare(
    "SELECT error_id, route, count, last_seen FROM error_events WHERE last_seen > ? ORDER BY count DESC, last_seen DESC LIMIT 10",
  )
    .bind(since)
    .all<{ error_id: string; route: string; count: number; last_seen: number }>();

  const total = totals?.n ?? 0;
  const errs = errors?.n ?? 0;
  return {
    requests_24h: total,
    error_rate_24h: total > 0 ? Math.round((errs / total) * 1000) / 1000 : 0,
    top_errors: top.results ?? [],
    cache_hits_24h: hits?.n ?? 0,
    upstream_429_24h: rateLimited?.n ?? 0,
    playback_starts_24h: plays?.n ?? 0,
  };
}
