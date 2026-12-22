import { syncLibrary } from "./drive/sync";
import { requireUser } from "./auth/session";
// Niva Worker entry — routing for auth, RPC, WebSocket, streaming, internal,
// the UPDATE 1–13 API surface, and the scheduled handler (kv sweep, ops prune,
// Trakt sync, nightly Drive backup, leaving-soon auto-download).
// Static assets (the official website) are served by the ASSETS binding for
// every path that is not an API route.

import { handleRepoSetup } from "./api/repo-setup";
import type { Env } from "./env";
import { handleAdminCreateUser, handleAdminOverview, handleAdminSettings, handleAdminUserAction, handleAdminUsers, handleAuthConfig } from "./api/admin";
import { ConnectError, connectErrorResponse, connectHttpStatus, json, preflight, withCors } from "./http";
// Service connects only (v6): Google = Drive storage (/auth/drive), GitHub =
// runner token (/auth/github/connect). OAuth LOGIN was removed — the platform
// sign-in is username + password (POST /api/auth/login|signup).
import { handleConnectStatus, handleGithubDisconnect, handleGithubToken } from "./auth/providers";
import { handleLogout, handleRefresh, handleSession } from "./auth/session";
import { handleConnect } from "./rpc/connect";
import "./rpc/api"; // registers the original 17 unary RPCs
import "./rpc/api-v2"; // registers the UPDATE 1–13 RPCs
import "./rpc/api-catalog"; // registers the v10 IMDb-catalog RPCs
import "./rpc/api-recs-v49"; // v49 — recommendation intelligence + onboarding
import { handleJobsWs } from "./ws/hub";
import { handleStream } from "./stream";
import { handleInternalUpdate } from "./internal";
import { handleDriveSession, handleDriveStatus, handleDriveDisconnect, handleDriveToken } from "./drive";
import { JobHub } from "./durable/job-hub";
import { verifyJwt } from "./auth/jwt";

// UPDATE routes
import { handleWatchProgress, handleTimeMachine, handleTimeMachineRestore } from "./api/watch";
import { handleSkipLookup, handleScenesLookup, handleParentsLookup, handleScreenwiseLookup, handleSceneSync } from "./api/skip";
import { handleIncoming, handleCalendar } from "./api/simkl";
import { handleComing } from "./api/coming";
import { handleDecide, handleDiscover, handleFamilyRow, handlePlaylistSuggest, seedMoodsIfAbsent } from "./api/recs";
import {
  handleImportLetterboxd,
  handleImportTrakt,
  handleTraktConnect,
  handleTraktConfirm,
  handleTraktDisconnect,
  handleTraktStatus,
  handleTraktSync,
  handleTraktWebhook,
  traktSyncProfile,
} from "./api/import";
import {
  handleListSessions,
  handleRevokeSession,
  handleRevokeAllSessions,
  handleExport,
  handleOpsMetrics,
  handleOpsBackup,
  handleEncryptedBackup,
} from "./api/account";
import {
  handleSharedPlaylist,
  handlePublicProfile,
  handleReport,
  handleAdminReports,
  handleAdminResolveReport,
  handleYearInReview,
  handleYearInReviewShare,
  handleYearInReviewShared,
} from "./api/public";
import {
  handleJobsFallback,
  handleHandoffCreate,
  handleHandoffClaim,
  handleDictLookup,
  handleVocabSet,
  handleVocabExport,
  handleSubtitlePairs,
  handleTranscriptSearch,
  handleListNotifications,
  handleNotificationsRead,
  handleFlags,
} from "./api/tools";
import { logRequest, newErrorId, pruneOpsTables, recordError } from "./lib/ops";
import { sweepExpiredKv } from "./lib/kv";
import { runNightlyBackup } from "./ops/backup";
import { handleCleanup } from "./api/cleanup";
import { handleKeys, handlePasswordAuth, handleRunnerKey, handleRunnerAi, handleAiSettings } from "./api/credentials";
import { RateLimitError, rateLimitResponse } from "./lib/ratelimit";
import type { UserRow } from "./env";
import { withEdgeCache } from "./lib/edge-cache"; // v49 — Cache API for public GETs
import { handleOpsDiagnostics } from "./api/diagnostics"; // v49 — resource report
import { hourlyEnrichment, nightlyEnrichment } from "./jobs/enrich"; // v49 — background enrichment

export { JobHub }; // Durable Object export (UPDATE 8)

async function serveAsset(req: Request, env: Env): Promise<Response> {
  const res = await env.ASSETS.fetch(req);
  if (res.status !== 404) return res;
  // SPA fallback: unknown extension-less paths get the app shell.
  const url = new URL(req.url);
  if (!url.pathname.includes(".") && (req.method === "GET" || req.method === "HEAD")) {
    return env.ASSETS.fetch(new Request(`${url.origin}/index.html`));
  }
  return res;
}

/** /ws/jobs → JobHub DO (UPDATE 8). The token is verified EXACTLY like the
 *  legacy hub did (?token= for browsers, Authorization for native clients)
 *  before any DO is touched — the DO itself trusts the Worker. Falls back to
 *  the stateless polling hub when the DO binding is unavailable. */
async function handleJobs(req: Request, env: Env, execCtx: ExecutionContext, url: URL): Promise<Response> {
  const token =
    url.searchParams.get("token") ??
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
    "";
  const payload = token ? await verifyJwt(token, env.JWT_SECRET) : null;
  if (!payload) {
    return json({ code: "unauthenticated", message: "invalid or expired token" }, 401);
  }
  if (env.JOB_HUB) {
    try {
      const stub = env.JOB_HUB.get(env.JOB_HUB.idFromName(payload.sub));
      return await stub.fetch(req);
    } catch {
      /* fall through to the polling hub (it re-verifies on its own) */
    }
  }
  return handleJobsWs(req, env, execCtx);
}

async function route(req: Request, env: Env, url: URL, execCtx: ExecutionContext, userId: string): Promise<Response> {
  const path = url.pathname;
  const method = req.method;

  // Liveness probe.
  if (path === "/healthz") return withCors(json({ status: "ok", t: Date.now() }));

  // ---- service connect flows (official provider pages, per account) ------
  //   /auth/drive                  -> Google Drive storage (owner, drive.file)
  //   /auth/github/connect         -> GitHub runner token (per account)
  // OAuth LOGIN routes (/auth/google, /auth/github) were removed: the
  // platform sign-in is username + password only (POST /api/auth/login).

  // ---- Google Drive storage (owner connects once) -----------------------
  if (path === "/api/drive" && method === "GET") return withCors(await handleDriveStatus(req, env));

  // ---- connected-services status + disconnect (Settings page) ------------
  // v17: Drive is PER USER — every account connects/disconnects its own
  // storage, exactly like the GitHub runner token.
  if (path === "/api/connect" && method === "GET") return withCors(await handleConnectStatus(req, env));
  if (path === "/api/connect/github/token" && method === "POST") return withCors(await handleGithubToken(req, env));
  if (path === "/api/connect/drive/token" && method === "POST") return withCors(await handleDriveToken(req, env));
  if (path === "/api/connect/github/setup" && method === "POST") return withCors(await handleRepoSetup(req, env));
  if (path === "/api/connect/github/disconnect" && method === "POST") {
    return withCors(await handleGithubDisconnect(req, env));
  }
  if (path === "/api/connect/drive/disconnect" && method === "POST") {
    return withCors(await handleDriveDisconnect(req, env));
  }

  // ---- session REST ----------------------------------------------------
  if (path === "/api/session" && (method === "GET" || method === "POST")) {
    return withCors(await handleSession(req, env));
  }
  if ((path === "/api/auth/login" || path === "/api/auth/signup") && method === "POST") {
    return withCors(await handlePasswordAuth(req, env, url, path.endsWith("signup")));
  }
  if (path === "/api/cleanup" && (method === "GET" || method === "POST")) return withCors(await handleCleanup(req, env));
  if (path === "/api/library/sync") return json({ ids: await syncLibrary(env, (await requireUser(env, req)).user.id) });
  if (path === "/api/ai") return handleAiSettings(req, env);
  if (path === "/api/keys" && (method === "GET" || method === "POST")) return withCors(await handleKeys(req, env));
  if (path === "/internal/ai" && method === "POST") return handleRunnerAi(req, env);
  if (path === "/internal/user-key" && method === "POST") return handleRunnerKey(req, env);
  if (path === "/api/refresh" && method === "POST") {
    return withCors(await handleRefresh(req, env));
  }
  if (path === "/api/logout" && method === "POST") {
    return withCors(await handleLogout(req, env));
  }

  // ---- watch sync (UPDATE 3a) -------------------------------------------
  if (path === "/watch-progress" && (method === "PUT" || method === "POST")) {
    return withCors(await handleWatchProgress(req, env));
  }

  // ---- skip / scenes / parents / screenwise (UPDATE 3c/3d/3f) ------------
  let m: RegExpExecArray | null;
  if ((m = /^\/api\/skip\/(tt\d+)$/.exec(path)) && method === "GET") {
    return withCors(await handleSkipLookup(req, env, url, m[1]));
  }
  if ((m = /^\/api\/scenes\/(tt\d+)$/.exec(path)) && method === "GET") {
    return withCors(await handleScenesLookup(req, env, m[1]));
  }
  if ((m = /^\/api\/parents\/(tt\d+)$/.exec(path)) && method === "GET") {
    return withCors(await handleParentsLookup(req, env, m[1]));
  }
  if ((m = /^\/api\/screenwise\/(tt\d+)$/.exec(path)) && method === "GET") {
    return withCors(await handleScreenwiseLookup(req, env, m[1]));
  }

  // ---- simkl incoming + calendar (UPDATE 3e/3i) ---------------------------
  if (path === "/api/incoming" && method === "GET") return withCors(await handleIncoming(req, env, url));
  if (path === "/api/calendar" && method === "GET") return withCors(await handleCalendar(req, env, url));

  // ---- worldwide coming (v16: keyless TVMaze + optional Trakt movies) ----
  if (path === "/api/coming" && method === "GET") {
    // v49 — keyless public payload: edge-cached 10 min + SWR so a popular
    // deployment costs ~144 upstream TVMaze hits/day instead of one per view.
    return withCors(
      await withEdgeCache(req, execCtx, { ttl: 600, vary: url.searchParams.get("days") ?? "" }, () => handleComing(req, env, url)),
    );
  }

  // ---- discovery + recs (UPDATE 5) ----------------------------------------
  if (path === "/api/decide" && method === "POST") return withCors(await handleDecide(req, env));
  if (path === "/api/discover" && method === "GET") return withCors(await handleDiscover(req, env, url));
  if (path === "/api/family/row" && method === "GET") return withCors(await handleFamilyRow(req, env));
  if (path === "/api/playlists/suggest" && method === "POST") return withCors(await handlePlaylistSuggest(req, env));

  // ---- imports + Trakt (UPDATE 5f) ----------------------------------------
  if (path === "/api/import/letterboxd" && method === "POST") return withCors(await handleImportLetterboxd(req, env));
  if (path === "/api/import/trakt" && method === "POST") return withCors(await handleImportTrakt(req, env));
  if (path === "/api/trakt/connect" && method === "POST") return withCors(await handleTraktConnect(req, env));
  if (path === "/api/trakt/connect/confirm" && method === "POST") return withCors(await handleTraktConfirm(req, env));
  if (path === "/api/trakt/disconnect" && method === "POST") return withCors(await handleTraktDisconnect(req, env));
  if (path === "/api/trakt/status" && method === "GET") return withCors(await handleTraktStatus(req, env));
  if (path === "/api/trakt/sync" && method === "POST") return withCors(await handleTraktSync(req, env));
  if (path === "/api/trakt/webhook" && method === "POST") return withCors(await handleTraktWebhook(req, env));

  // ---- account / ops (UPDATE 7) -------------------------------------------
  if (path === "/api/sessions" && method === "GET") return withCors(await handleListSessions(req, env));
  if (path === "/api/sessions/revoke-all" && method === "POST") return withCors(await handleRevokeAllSessions(req, env));
  if ((m = /^\/api\/sessions\/([^/]+)\/revoke$/.exec(path)) && method === "POST") {
    return withCors(await handleRevokeSession(req, env, m[1]));
  }
  if (path === "/api/export" && method === "GET") return withCors(await handleExport(req, env));
  if (path === "/api/ops/metrics" && method === "GET") return withCors(await handleOpsMetrics(req, env));
  if (path === "/api/ops/backup" && method === "GET") return withCors(await handleOpsBackup(req, env, url));
  if (path === "/api/backup/encrypted" && method === "POST") return withCors(await handleEncryptedBackup(req, env));

  // ---- time machine (UPDATE 13b) ------------------------------------------
  if (path === "/api/time-machine" && method === "GET") return withCors(await handleTimeMachine(req, env, url));
  if (path === "/api/time-machine/restore" && method === "POST") return withCors(await handleTimeMachineRestore(req, env));

  // ---- year in review (UPDATE 13a) ----------------------------------------
  if (path === "/api/year-in-review" && method === "GET") return withCors(await handleYearInReview(req, env, url));
  if (path === "/api/year-in-review/share" && method === "POST") return withCors(await handleYearInReviewShare(req, env));
  if (path === "/api/year-in-review/shared" && method === "GET") return withCors(await handleYearInReviewShared(req, env, url));

  // ---- moderation (UPDATE 13c) --------------------------------------------
  if (path === "/api/report" && method === "POST") return withCors(await handleReport(req, env));
  if (path === "/api/admin/overview" && method === "GET") return withCors(await handleAdminOverview(req, env));
  if (path === "/api/admin/users" && method === "GET") return withCors(await handleAdminUsers(req, env));
  if (path === "/api/admin/users/create" && method === "POST") return withCors(await handleAdminCreateUser(req, env));
  if ((m = /^\/api\/admin\/users\/([^/]+)\/(approve|disable|enable|reset-password)$/.exec(path)) && method === "POST") {
    return withCors(await handleAdminUserAction(req, env, m[1], m[2]));
  }
  if (path === "/api/admin/settings" && (method === "GET" || method === "POST")) return withCors(await handleAdminSettings(req, env));
  if (path === "/api/auth/config" && method === "GET") {
    // v49 — public config, same for every visitor: Cache API (edge) with a
    // short TTL. Auth/session routes stay no-store forever.
    return withCors(
      await withEdgeCache(req, execCtx, { ttl: 300 }, () => handleAuthConfig(env)),
    );
  }
  if (path === "/api/admin/reports" && method === "GET") return withCors(await handleAdminReports(req, env));
  if ((m = /^\/api\/admin\/reports\/([^/]+)\/resolve$/.exec(path)) && method === "POST") {
    return withCors(await handleAdminResolveReport(req, env, m[1]));
  }

  // ---- public profiles + shared playlists (UPDATE 13c / 2b) ----------------
  if ((m = /^\/u\/([a-z0-9_-]+)$/.exec(path)) && method === "GET") return withCors(await handlePublicProfile(req, env, m[1]));
  if ((m = /^\/p\/([A-Za-z2-7]{20,32})$/.exec(path)) && method === "GET") return withCors(await handleSharedPlaylist(req, env, m[1]));

  // ---- player tools (UPDATE 6/8/10/11/12) ----------------------------------
  if (path === "/api/jobs" && method === "GET") return withCors(await handleJobsFallback(req, env, url));
  if (path === "/api/handoff/create" && method === "POST") return withCors(await handleHandoffCreate(req, env));
  if (path === "/api/handoff/claim" && method === "POST") return withCors(await handleHandoffClaim(req, env));
  if (path === "/api/dict/lookup" && method === "GET") return withCors(await handleDictLookup(req, env, url));
  if (path === "/api/vocab" && method === "POST") return withCors(await handleVocabSet(req, env));
  if (path === "/api/vocab/export" && method === "GET") return withCors(await handleVocabExport(req, env, url));
  if (path === "/api/subtitle-pairs" && method === "GET") return withCors(await handleSubtitlePairs(req, env, url));
  if (path === "/api/transcript-search" && method === "GET") return withCors(await handleTranscriptSearch(req, env, url));
  if (path === "/api/notifications" && method === "GET") return withCors(await handleListNotifications(req, env, url));
  if (path === "/api/notifications/read" && method === "POST") return withCors(await handleNotificationsRead(req, env));
  if (path === "/api/flags" && method === "GET") {
    // v49 — public flags are cacheable at the edge for a minute.
    return withCors(
      await withEdgeCache(req, execCtx, { ttl: 120 }, () => handleFlags(req, env)),
    );
  }

  // ---- Connect-JSON RPC ------------------------------------------------
  if (path.startsWith("/niva.v1.Api/")) {
    return await handleConnect(req, env, url, execCtx);
  }

  // ---- WebSocket job hub (UPDATE 8: routed through the DO) -------------
  if (path === "/ws/jobs") {
    return handleJobs(req, env, execCtx, url);
  }

  // ---- Drive streaming (HMAC token + Range) ---------------------------------
  if (path.startsWith("/stream/")) {
    return await handleStream(req, env, url);
  }

  // ---- runner callbacks (HMAC) ------------------------------------------
  if (path === "/internal/drive-session") {
    return await handleDriveSession(req, env);
  }
  if (path === "/internal/job-update") {
    return await handleInternalUpdate(req, env, execCtx);
  }
  if (path === "/internal/scene-sync") {
    return await handleSceneSync(req, env);
  }
  if (path === "/internal/transcript-sync") {
    return await handleTranscriptSync(req, env);
  }

  // ---- static website ----------------------------------------------------
  if (method === "GET" || method === "HEAD") {
    return await serveAsset(req, env);
  }

  return connectErrorResponse("not_found", "route not found");
}

// POST /internal/transcript-sync — runner pushes ASR chunks into the FTS index.
async function handleTranscriptSync(req: Request, env: Env): Promise<Response> {
  const { hmacB64u, timingSafeEq, uuid } = await import("./util");
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const raw = await req.text();
  const sig = req.headers.get("x-niva-signature") ?? "";
  if (!sig || !timingSafeEq(sig, await hmacB64u(env.INTERNAL_HMAC_SECRET, raw))) {
    return json({ code: "unauthenticated", message: "bad signature" }, 401);
  }
  let body: { titleId?: string; season?: number | null; episode?: number | null; chunks?: { startMs?: number; endMs?: number; text?: string }[] };
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ code: "invalid_argument", message: "body is not valid JSON" }, 400);
  }
  if (!body.titleId || !Array.isArray(body.chunks) || body.chunks.length === 0) {
    return json({ code: "invalid_argument", message: "titleId and chunks[] are required" }, 400);
  }
  // Replace previous rows for this title/episode, then insert fresh ones.
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare("DELETE FROM transcripts WHERE title_id = ? AND COALESCE(season, 0) = ? AND COALESCE(episode, 0) = ?")
      .bind(body.titleId, body.season ?? 0, body.episode ?? 0),
  ];
  body.chunks.slice(0, 200).forEach((chunk, i) => {
    const text = String(chunk.text ?? "").slice(0, 8000);
    if (!text) return;
    stmts.push(
      env.DB.prepare(
        "INSERT INTO transcripts (title_id, season, episode, chunk_id, start_ms, end_ms, text) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).bind(body.titleId!, body.season ?? null, body.episode ?? null, i, Math.max(0, Math.trunc(Number(chunk.startMs) || 0)), Math.max(0, Math.trunc(Number(chunk.endMs) || 0)), text),
    );
  });
  await env.DB.batch(stmts);
  return json({ ok: true, id: uuid() });
}

// ------------------------------------------------------------------ scheduled (UPDATE 0/7/3h)

async function runScheduled(env: Env, cron: string, execCtx?: ExecutionContext): Promise<void> {
  if (cron === "0 * * * *") {
    // Hourly: kv TTL sweep + ops table prune (24 h retention, ~50k cap).
    const swept = await sweepExpiredKv(env);
    const pruned = await pruneOpsTables(env);
    console.log(JSON.stringify({ level: "info", cron, swept, pruned }));
    // v49 FIX: the hourly enrichment batch (jobs/enrich.ts) was imported but
    // never invoked — fingerprints/TMDB metadata never backfilled in the
    // background, so request-path scoring stayed on stale/missing data.
    await hourlyEnrichment(env, execCtx).catch(() => {});
    return;
  }
  if (cron === "*/15 * * * *") {
    // Every 15 minutes: Trakt push + pull for connected users.
    const users = await env.DB.prepare("SELECT user_id FROM oauth_tokens WHERE provider = 'trakt'").all<{ user_id: string }>();
    let synced = 0;
    for (const { user_id } of users.results ?? []) {
      const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user_id).first<UserRow>();
      if (!user) continue;
      const result = await traktSyncProfile(env, user, "").catch(() => ({ pushed: 0, pulled: 0 }));
      synced += result.pushed + result.pulled;
    }
    console.log(JSON.stringify({ level: "info", cron, traktSynced: synced }));
    return;
  }
  if (cron === "30 2 * * *") {
    // Nightly: D1 → Drive backup (30 daily + 12 monthly) + leaving-soon queue
    // + re-dispatch of quota-stalled uploads (Drive's 750 GB/day cap resets)
    // + sweep of expired session_handoffs (v12 fix — claim deletes its own
    // row, but abandoned codes used to pile up forever). One statement.
    const backup = await runNightlyBackup(env).catch((err) => {
      console.log(JSON.stringify({ level: "warn", cron, backup: "failed", error: String(err).slice(0, 200) }));
      return null;
    });
    const queued = await queueLeavingSoonDownloads(env);
    const requeued = await requeueQuotaStalledJobs(env);
    const handoffsSwept = await env.DB
      .prepare("DELETE FROM session_handoffs WHERE expires_at < ?")
      .bind(Date.now())
      .run()
      .then((r) => r.meta?.changes ?? 0)
      .catch(() => 0);
    // v47: retention for the tables that grew forever (production-readiness
    // gap — sessions stacked one dead row per rotation, refresh_tokens and
    // notifications and pending_downloads were never swept, orphaned job_logs
    // survived their job).
    const retention = await runRetentionSweep(env).catch(() => null);
    console.log(JSON.stringify({ level: "info", cron, backup: backup?.name ?? "skipped", rows: backup?.rows ?? 0, queued, requeued, handoffsSwept, retention }));
    // v49 FIX: the nightly enrichment entry (enrich batch + snapshot prune +
    // snapshot refresh for active profiles, jobs/enrich.ts) was imported
    // but never invoked — “wired into the 02:30 cron” was the comment, the
    // call was missing. Personalized shelves now actually refresh nightly.
    await nightlyEnrichment(env, execCtx).catch(() => {});
  }
}

/** v47 nightly retention: every DELETE is bounded and idempotent. Sessions
 *  and refresh tokens survive expiry/revocation by 30 days (audit trail);
 *  done pending-downloads, read notifications and orphaned job_logs go at
 *  once. Column names verified against migrations 0001/0005/0007. */
async function runRetentionSweep(env: Env): Promise<Record<string, number>> {
  const boundary = Date.now() - 30 * 86400_000;
  const deadSessions = Date.now() - 90 * 86400_000;
  const sessions = env.DB
    .prepare("DELETE FROM sessions WHERE (revoked_at IS NOT NULL AND revoked_at < ?1) OR last_seen_at < ?2")
    .bind(boundary, deadSessions)
    .run().then((r) => r.meta?.changes ?? 0).catch(() => 0);
  const tokens = env.DB
    .prepare("DELETE FROM refresh_tokens WHERE expires_at < ?1 OR (revoked_at IS NOT NULL AND revoked_at < ?1)")
    .bind(boundary)
    .run().then((r) => r.meta?.changes ?? 0).catch(() => 0);
  const pend = env.DB
    .prepare("DELETE FROM pending_downloads WHERE status != 'pending' AND created_at < ?")
    .bind(boundary)
    .run().then((r) => r.meta?.changes ?? 0).catch(() => 0);
  const notes = env.DB
    .prepare("DELETE FROM notifications WHERE read_at IS NOT NULL AND read_at < ?")
    .bind(boundary)
    .run().then((r) => r.meta?.changes ?? 0).catch(() => 0);
  const logs = env.DB
    .prepare("DELETE FROM job_logs WHERE job_id NOT IN (SELECT id FROM jobs)")
    .run().then((r) => r.meta?.changes ?? 0).catch(() => 0);
  return {
    sessions: await sessions,
    refreshTokens: await tokens,
    pendingDownloads: await pend,
    readNotifications: await notes,
    orphanJobLogs: await logs,
  };
}

/** Drive 403 upload-quota jobs are reported back as "queued" with a quota
 *  detail — retryable-next-day, never an instant failure (DRIVE REALITY).
 *  The nightly cron re-dispatches them once the window resets. */
async function requeueQuotaStalledJobs(env: Env): Promise<number> {
  const stalled = await env.DB.prepare(
    "SELECT id, kind, payload FROM jobs WHERE status = 'queued' AND detail LIKE '%quota%' AND updated_at < ? LIMIT 20",
  )
    .bind(Date.now() - 12 * 3600 * 1000)
    .all<{ id: string; kind: string; payload: string }>();
  const { dispatchJob } = await import("./jobs/pipeline");
  let n = 0;
  for (const job of stalled.results ?? []) {
    await env.DB.prepare("UPDATE jobs SET detail = 'quota window reset — retrying', updated_at = ? WHERE id = ?").bind(Date.now(), job.id).run();
    await dispatchJob(env, { id: job.id, kind: job.kind, payload: job.payload });
    n++;
  }
  return n;
}

/** Leaving-soon auto-download (UPDATE 3h): titles leaving within 30 days that
 *  the profile watchlisted / favorited / watched recently. Native clients poll
 *  ListPendingDownloads. Quota is enforced client-side at claim time. */
async function queueLeavingSoonDownloads(env: Env): Promise<number> {
  const soon = await env.DB.prepare(
    "SELECT id FROM titles WHERE leaving_soon_at IS NOT NULL AND leaving_soon_at > ? AND leaving_soon_at < ? LIMIT 100",
  )
    .bind(Date.now(), Date.now() + 30 * 86400_000)
    .all<{ id: string }>();
  let queued = 0;
  for (const t of soon.results ?? []) {
    const profiles = await env.DB.prepare(
      `SELECT DISTINCT p.id FROM profiles p
        WHERE p.id IN (
          SELECT profile_id FROM watchlist WHERE title_id = ?
          UNION SELECT profile_id FROM favorites WHERE title_id = ?
          UNION SELECT profile_id FROM watch_history WHERE title_id = ? AND updated_at > ?
        )`,
    )
      .bind(t.id, t.id, t.id, Date.now() - 30 * 86400_000)
      .all<{ id: string }>();
    for (const p of profiles.results ?? []) {
      const { kvGet, kvPut } = await import("./lib/kv");
      const optedIn = await kvGet<boolean>(env, `v1:profile:${p.id}:auto_download_leaving`);
      if (optedIn !== true) continue;
      // v12 fix: ON CONFLICT DO NOTHING never fired (the table's only key is
      // the random id), so the nightly cron stacked one duplicate row per day
      // for the whole 30-day leaving window. Check for a pending row first.
      const existing = await env.DB.prepare(
        "SELECT id FROM pending_downloads WHERE profile_id = ? AND title_id = ? AND status = 'pending' LIMIT 1",
      )
        .bind(p.id, t.id)
        .first<{ id: string }>();
      if (!existing) {
        await env.DB.prepare(
          "INSERT INTO pending_downloads (id, profile_id, title_id, reason, created_at) VALUES (?, ?, ?, 'leaving_soon', ?)",
        )
          .bind(crypto.randomUUID(), p.id, t.id, Date.now())
          .run()
          .catch(() => {
            /* duplicate — fine */
          });
        await env.DB.prepare(
          "INSERT INTO notifications (id, profile_id, kind, title_id, payload, created_at) VALUES (?, ?, 'leaving_soon', ?, ?, ?)",
        )
          .bind(crypto.randomUUID(), p.id, t.id, JSON.stringify({ auto: true }), Date.now())
          .run()
          .catch(() => {
            /* duplicate — fine */
          });
      }
      queued++;
    }
  }
  return queued;
}

export default {
  async fetch(req: Request, env: Env, execCtx: ExecutionContext): Promise<Response> {
    if (req.method === "OPTIONS") return preflight();

    const url = new URL(req.url);
    const startedAt = Date.now();
    let userId = "";
    try {
      // Cheap best-effort subject extraction for logging (never the token).
      const auth = req.headers.get("authorization") ?? "";
      if (auth.startsWith("Bearer ")) {
        const parts = auth.slice(7).split(".");
        if (parts.length === 3) {
          try {
            const claims = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
            if (typeof claims.sub === "string") userId = claims.sub;
          } catch {
            /* not a JWT — fine */
          }
        }
      }
    } catch {
      /* logging only */
    }

    try {
      const res = await route(req, env, url, execCtx, userId);
      // One structured JSON log line per request (UPDATE 7a). Streaming,
      // static assets and the health probe are excluded — only API surface
      // traffic lands in the bounded ops_logs table.
      const isStaticAsset =
        (req.method === "GET" || req.method === "HEAD") && /\.[a-z0-9]{1,8}$/i.test(url.pathname);
      if (!url.pathname.startsWith("/stream/") && !isStaticAsset && url.pathname !== "/healthz") {
        logRequest(env, execCtx, {
          route: url.pathname,
          method: req.method,
          status: res.status,
          duration_ms: Date.now() - startedAt,
          profile_id: userId || null,
        });
      }
      return res;
    } catch (err) {
      const errorId = newErrorId();
      if (err instanceof RateLimitError) {
        const res = rateLimitResponse(err);
        logRequest(env, execCtx, { route: url.pathname, method: req.method, status: 429, duration_ms: Date.now() - startedAt, profile_id: userId || null, error_id: errorId });
        return withCors(res);
      }
      if (err instanceof ConnectError) {
        // v12 fix: log the REAL mapped status (HTTP_STATUS[err.code]) — this
        // line used to hardcode 400 even for 401/403/404 ConnectErrors.
        logRequest(env, execCtx, { route: url.pathname, method: req.method, status: connectHttpStatus(err.code), duration_ms: Date.now() - startedAt, profile_id: userId || null });
        return withCors(connectErrorResponse(err.code, err.message));
      }
      const message = err instanceof Error ? err.message : "internal error";
      execCtx.waitUntil(recordError(env, url.pathname, message.slice(0, 200), errorId).catch(() => {}));
      logRequest(env, execCtx, {
        route: url.pathname,
        method: req.method,
        status: 500,
        duration_ms: Date.now() - startedAt,
        profile_id: userId || null,
        error_id: errorId,
        level: "error",
      });
      return json({ code: "internal", message: "internal error", error_id: errorId }, 500);
    }
  },

  async scheduled(event: ScheduledEvent, env: Env, execCtx: ExecutionContext): Promise<void> {
    execCtx.waitUntil(
      (async () => {
        // First run seeds the mood buckets (UPDATE 5e) — idempotent.
        await seedMoodsIfAbsent(env).catch(() => {});
        await runScheduled(env, event.cron, execCtx).catch((err) => {
          console.log(JSON.stringify({ level: "error", cron: event.cron, error: String(err).slice(0, 300) }));
        });
      })(),
    );
  },
};

export type { Env };
