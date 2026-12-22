// v49 admin diagnostics — the Free-plan resource report.
//
// GET /api/ops/diagnostics (ADMIN_TOKEN) returns ONE JSON document:
//   - cache hit ratio + error rate (from the ops_logs sampling, 24 h)
//   - metadata provider status (TMDB token present? recent errors?)
//   - recommendation compute volume + latency (sampled counters)
//   - snapshot freshness (profiles with a home snapshot vs active profiles)
//   - database query efficiency: EXPLAIN QUERY PLAN on the hot queries +
//     table sizes, so a missing index shows up as a scan step
//   - kv tier status (real KV binding present)
//
// Cheap by design: a handful of COUNT/EXPLAIN statements, no table scans
// beyond the bounded ops_logs aggregates the metrics module already does.

import type { Env } from "../env";
import { json } from "../http";
import { adminOk } from "./account";
import { computeOpsMetrics } from "../lib/ops";
import { readMetrics } from "../lib/metrics";
import { tmdbEnabled } from "../lib/tmdb";

interface QueryPlanRow { detail: string }

const HOT_QUERIES: { name: string; sql: string }[] = [
  {
    name: "home_rows_history",
    sql: "SELECT h.profile_id FROM watch_history h WHERE h.profile_id = 'x' AND h.updated_at > 1 ORDER BY h.updated_at DESC LIMIT 200",
  },
  {
    name: "recs_library_scan",
    sql: "SELECT t.id FROM titles t WHERE t.fingerprint IS NULL ORDER BY t.created_at DESC LIMIT 20",
  },
  {
    name: "title_by_imdb",
    sql: "SELECT t.id FROM titles t WHERE t.imdb_id = 'tt0000001'",
  },
  {
    name: "snapshot_lookup",
    sql: "SELECT s.items FROM rec_snapshots s WHERE s.profile_id = 'x' AND s.shelf = 'home' AND s.key = 'y'",
  },
];

async function dbAudit(env: Env): Promise<Record<string, unknown>> {
  const plans: Record<string, unknown>[] = [];
  for (const q of HOT_QUERIES) {
    try {
      const res = await env.DB.prepare(`EXPLAIN QUERY PLAN ${q.sql}`).all<QueryPlanRow>();
      const details = (res.results ?? []).map((r) => r.detail);
      const scans = details.filter((d) => /SCAN/i.test(d) && !/USING INDEX/i.test(d));
      plans.push({ name: q.name, fullScan: scans.length > 0, plan: details.slice(0, 4) });
    } catch {
      plans.push({ name: q.name, fullScan: null, plan: ["explain failed"] });
    }
  }
  const tables: Record<string, number> = {};
  for (const t of ["titles", "watch_history", "title_ratings", "rec_snapshots", "profile_taste", "onboarding_state", "kv", "ops_logs"]) {
    const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<{ n: number }>().catch(() => null);
    tables[t] = row?.n ?? -1;
  }
  const indexes = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%'",
  )
    .all<{ name: string }>()
    .catch(() => ({ results: [] as { name: string }[] }));
  return { plans, tables, indexes: (indexes.results ?? []).map((r) => r.name) };
}

export async function handleOpsDiagnostics(req: Request, env: Env): Promise<Response> {
  if (!adminOk(req, env)) return json({ code: "permission_denied", message: "admin token required" }, 403);
  const [ops, metrics, db, freshness] = await Promise.all([
    computeOpsMetrics(env).catch(() => null),
    readMetrics(env).catch(() => null),
    dbAudit(env),
    env.DB
      .prepare(
        `SELECT
           (SELECT COUNT(DISTINCT profile_id) FROM rec_snapshots WHERE shelf = 'home') AS snapshotted,
           (SELECT COUNT(*) FROM onboarding_state WHERE completed = 1) AS onboarded`,
      )
      .first<{ snapshotted: number; onboarded: number }>()
      .catch(() => null),
  ]);
  return json(
    {
      cacheHitRate24h: ops && ops.requests_24h > 0 ? Math.round((ops.cache_hits_24h / ops.requests_24h) * 1000) / 1000 : 0,
      errorRate24h: ops?.error_rate_24h ?? null,
      upstream429_24h: ops?.upstream_429_24h ?? null,
      playbackStarts24h: ops?.playback_starts_24h ?? null,
      tmdb: {
        configured: tmdbEnabled(env),
        callsToday: metrics?.today.tmdbCalls ?? 0,
        errorsToday: metrics?.today.tmdbErrors ?? 0,
        callsYesterday: metrics?.yesterday.tmdbCalls ?? 0,
      },
      recommendations: {
        computesToday: metrics?.today.recComputes ?? 0,
        computeMsToday: metrics?.today.recComputeMs ?? 0,
        onboardedProfiles: freshness?.onboarded ?? 0,
        profilesWithHomeSnapshot: freshness?.snapshotted ?? 0,
      },
      kvTier: { realKvBound: !!env.KV },
      database: db,
      generatedAt: Date.now(),
    },
    200,
    { "cache-control": "no-store" },
  );
}
