// Imports (UPDATE 5f): Letterboxd CSV (one-way) + Trakt (bidirectional).
//
//  - Letterboxd: POST /api/import/letterboxd accepts multipart CSV or a raw
//    text/csv body. URI → imdb_id when the export contains a tt… id, else
//    IMDb Suggestion by Name+Year. Creates watch_history (completed) and
//    title_ratings rows; unknown titles go to title_wanted. Idempotent.
//  - Trakt: device flow connect, one-time import, ongoing bidirectional sync
//    (10-minute push cron, 30-minute pull cron, webhook for completions).
//    Tokens are sealed with sealSecret/openSecret (AES-256-GCM, key derived
//    from JWT_SECRET — same helpers as the Drive layer).
//  - Rate limits: import 5/h (letterboxd), 10/h (trakt), sync 30/h.

import type { Env, UserRow } from "../env";
import { ConnectError, json } from "../http";
import { requireUser } from "../auth/session";
import { ownProfile, applyWatchProgress } from "./watch";
import { enforceRateLimit } from "../lib/ratelimit";
import { imdbSuggest } from "../lib/meta";
import { openSecret, sealSecret } from "../drive";
import { kvDel, kvGet, kvPut } from "../lib/kv";
import { sha256Hex, timingSafeEq } from "../util";

const TRAKT = "https://api.trakt.tv";
const TRAKT_STALE_AFTER_MS = 5 * 60 * 1000;

// ------------------------------------------------------------------ CSV parsing (zero deps)

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += c;
    }
  }
  row.push(cell);
  if (row.some((v) => v.length > 0)) rows.push(row);
  return rows;
}

function extractMultipartFile(req: Request, contentType: string, body: string): string | null {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (!m) return null;
  const boundary = `--${m[1] ?? m[2]}`;
  const parts = body.split(boundary);
  for (const part of parts) {
    const idx = part.indexOf("\r\n\r\n");
    if (idx === -1) continue;
    const headers = part.slice(0, idx).toLowerCase();
    if (headers.includes("name=") || headers.includes("filename=")) {
      return part.slice(idx + 4).replace(/\r\n$/, "");
    }
  }
  return null;
}

// ------------------------------------------------------------------ POST /api/import/letterboxd

export async function handleImportLetterboxd(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const { user } = await requireUser(env, req);
  await enforceRateLimit(env, "/api/import/letterboxd", user.id);

  const body = (await req.text()).slice(0, 4_000_000);
  if (!body) return json({ code: "invalid_argument", message: "empty body" }, 400);
  const contentType = req.headers.get("content-type") ?? "";
  const csv = contentType.includes("multipart/form-data") ? extractMultipartFile(req, contentType, body) : body;
  if (!csv) return json({ code: "invalid_argument", message: "could not find a file part in the multipart body" }, 400);

  const rows = parseCsv(csv);
  if (rows.length < 2) return json({ code: "invalid_argument", message: "CSV needs a header row and at least one entry" }, 400);

  const header = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name: string): number => header.indexOf(name.toLowerCase());
  const iDate = col("date");
  const iName = col("name");
  const iYear = col("year");
  const iUri = col("letterboxd uri");
  const iRating = col("rating");
  const iWatched = col("watched date");
  if (iName === -1) return json({ code: "invalid_argument", message: "CSV is missing the Name column" }, 400);

  const url = new URL(req.url);
  const profileId = await ownProfile(env, user, url.searchParams.get("profile_id") ?? "");
  const dryRun = url.searchParams.get("dry_run") === "1";

  let imported = 0;
  let rated = 0;
  let wanted = 0;
  const report: { name: string; status: string }[] = [];

  for (const row of rows.slice(1, 2000)) {
    const name = (row[iName] ?? "").trim();
    if (!name) continue;
    const year = Number(row[iYear] ?? 0) || 0;
    const uri = iUri >= 0 ? row[iUri] ?? "" : "";

    let imdbId = /tt\d+/.exec(uri)?.[0] ?? "";
    if (!imdbId) {
      const suggestions = await imdbSuggest(env, `${name} ${year || ""}`.trim());
      imdbId = suggestions[0]?.imdbId ?? "";
    }

    let titleId = "";
    if (imdbId) {
      const existing = await env.DB.prepare("SELECT id FROM titles WHERE imdb_id = ?").bind(imdbId).first<{ id: string }>();
      if (existing) titleId = existing.id;
    }
    if (!titleId) {
      const byName = await env.DB.prepare("SELECT id FROM titles WHERE name = ? AND year = ?").bind(name, year).first<{ id: string }>();
      if (byName) titleId = byName.id;
    }

    if (!titleId) {
      wanted++;
      report.push({ name, status: "wanted" });
      if (!dryRun) {
        await env.DB.prepare(
          "INSERT INTO title_wanted (user_id, imdb_id, title, year, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, title) DO UPDATE SET imdb_id = excluded.imdb_id, year = excluded.year",
        )
          .bind(user.id, imdbId, name, year, Date.now())
          .run();
      }
      continue;
    }

    const watchedAt = iWatched >= 0 && row[iWatched] ? Date.parse(row[iWatched]) : iDate >= 0 ? Date.parse(row[iDate]) : NaN;
    const at = Number.isFinite(watchedAt) ? watchedAt : Date.now();
    if (!dryRun) {
      await applyWatchProgress(env, user, {
        profileId,
        titleId,
        positionSeconds: 1,
        durationSeconds: 1,
        eventAt: at,
        eventId: `letterboxd-${user.id}-${titleId}`,
      });
      await env.DB.prepare(
        "UPDATE watch_history SET completed_at = COALESCE(completed_at, ?), progress_fraction = 1, watch_count = MAX(watch_count, 1) WHERE profile_id = ? AND title_id = ?",
      )
        .bind(at, profileId, titleId)
        .run();
    }
    imported++;

    const ratingRaw = iRating >= 0 ? parseFloat(row[iRating]) : NaN;
    if (Number.isFinite(ratingRaw) && ratingRaw > 0) {
      const rating = Math.min(5, Math.max(1, Math.round(ratingRaw)));
      rated++;
      if (!dryRun) {
        await env.DB.prepare(
          `INSERT INTO title_ratings (user_id, profile_id, title_id, rating, rated_at, source) VALUES (?, ?, ?, ?, ?, 'import')
           ON CONFLICT(profile_id, title_id) DO UPDATE SET rating = excluded.rating, rated_at = excluded.rated_at`,
        )
          .bind(user.id, profileId, titleId, rating, at)
          .run();
      }
    }
  }

  return json({ imported, rated, wanted, dryRun, report: report.slice(0, 50) });
}

// ------------------------------------------------------------------ Trakt helpers

interface TraktTokens {
  access: string;
  refresh: string;
  expiresAt: number;
}

async function traktSeal(env: Env, userId: string, tokens: TraktTokens): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO oauth_tokens (user_id, provider, encrypted_access, encrypted_refresh, expires_at, updated_at)
     VALUES (?, 'trakt', ?, ?, ?, ?)
     ON CONFLICT(user_id, provider) DO UPDATE SET encrypted_access = excluded.encrypted_access, encrypted_refresh = excluded.encrypted_refresh, expires_at = excluded.expires_at, updated_at = excluded.updated_at`,
  )
    .bind(userId, await sealSecret(env.JWT_SECRET, tokens.access), await sealSecret(env.JWT_SECRET, tokens.refresh), tokens.expiresAt, Date.now())
    .run();
}

export async function getTraktTokens(env: Env, userId: string): Promise<TraktTokens | null> {
  const row = await env.DB.prepare("SELECT * FROM oauth_tokens WHERE user_id = ? AND provider = 'trakt'").bind(userId).first<{
    encrypted_access: string;
    encrypted_refresh: string | null;
    expires_at: number | null;
  }>();
  if (!row) return null;
  try {
    return {
      access: await openSecret(env.JWT_SECRET, row.encrypted_access),
      refresh: row.encrypted_refresh ? await openSecret(env.JWT_SECRET, row.encrypted_refresh) : "",
      expiresAt: row.expires_at ?? 0,
    };
  } catch {
    return null; // JWT_SECRET changed — user reconnects
  }
}

async function traktHeaders(env: Env, userId: string, tokens: TraktTokens): Promise<Record<string, string> | null> {
  let access = tokens.access;
  if (tokens.expiresAt && tokens.expiresAt - 60_000 < Date.now() && tokens.refresh && env.TRAKT_CLIENT_SECRET) {
    try {
      const res = await fetch(`${TRAKT}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          refresh_token: tokens.refresh,
          client_id: env.TRAKT_CLIENT_ID,
          client_secret: env.TRAKT_CLIENT_SECRET,
          redirect_uri: "urn:ietf:wg:oauth:2.0:oob",
          grant_type: "refresh_token",
        }),
      });
      const data = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
      if (res.ok && data.access_token) {
        access = data.access_token;
        await traktSeal(env, userId, { access, refresh: data.refresh_token ?? tokens.refresh, expiresAt: Date.now() + (data.expires_in ?? 7776000) * 1000 });
      }
    } catch {
      /* fall through with the stale token */
    }
  }
  return {
    authorization: `Bearer ${access}`,
    "trakt-api-key": env.TRAKT_CLIENT_ID ?? "",
    "content-type": "application/json",
  };
}

export function traktLastSyncKey(profileId: string): string {
  return `v1:profile:${profileId}:trakt_last_sync`;
}

// ------------------------------------------------------------------ Device flow connect

// POST /api/trakt/connect — start the device flow.
export async function handleTraktConnect(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const { user } = await requireUser(env, req);
  if (!env.TRAKT_CLIENT_ID) return json({ code: "failed_precondition", message: "TRAKT_CLIENT_ID secret is not set" }, 400);
  const res = await fetch(`${TRAKT}/oauth/device/code`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_id: env.TRAKT_CLIENT_ID }),
  });
  const data = (await res.json().catch(() => ({}))) as { device_code?: string; user_code?: string; verification_url?: string; expires_in?: number; interval?: number };
  if (!res.ok || !data.device_code) return json({ code: "unavailable", message: "Trakt device flow failed to start" }, 502);
  await kvPut(env, `v1:trakt:device:${user.id}`, { deviceCode: data.device_code }, { ttlSeconds: Math.min(data.expires_in ?? 600, 900) });
  return json({
    userCode: data.user_code,
    verificationUrl: data.verification_url,
    expiresIn: data.expires_in ?? 600,
    interval: data.interval ?? 5,
  });
}

// POST /api/trakt/connect/confirm — poll for the token after the user entered the code.
export async function handleTraktConfirm(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const { user } = await requireUser(env, req);
  if (!env.TRAKT_CLIENT_ID || !env.TRAKT_CLIENT_SECRET) {
    return json({ code: "failed_precondition", message: "Trakt secrets are not set" }, 400);
  }
  const device = await kvGet<{ deviceCode: string }>(env, `v1:trakt:device:${user.id}`);
  if (!device?.deviceCode) return json({ code: "failed_precondition", message: "no pending device flow — start at /api/trakt/connect" }, 400);
  const res = await fetch(`${TRAKT}/oauth/device/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code: device.deviceCode,
      client_id: env.TRAKT_CLIENT_ID,
      client_secret: env.TRAKT_CLIENT_SECRET,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !data.access_token) {
    return json({ connected: false, pending: data.error === "slow_down" || data.error === "authorization_pending" });
  }
  await traktSeal(env, user.id, {
    access: data.access_token,
    refresh: data.refresh_token ?? "",
    expiresAt: Date.now() + (data.expires_in ?? 7776000) * 1000,
  });
  // v12: remember this account's Trakt slug so webhook scrobbles can be
  // attributed to the right Niva user (see handleTraktWebhook).
  try {
    const me = await fetch(`${TRAKT}/users/me`, {
      headers: { authorization: `Bearer ${data.access_token}`, "trakt-api-key": env.TRAKT_CLIENT_ID ?? "" },
      signal: AbortSignal.timeout(8_000),
    });
    if (me.ok) {
      const profile = (await me.json()) as { ids?: { slug?: string } };
      if (profile.ids?.slug) await kvPut(env, `v1:trakt:slug:${user.id}`, profile.ids.slug);
    }
  } catch {
    /* slug caching is best-effort */
  }
  await kvDel(env, `v1:trakt:device:${user.id}`);
  return json({ connected: true });
}

// POST /api/trakt/disconnect — revoke + clear, local history untouched.
export async function handleTraktDisconnect(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const { user } = await requireUser(env, req);
  const tokens = await getTraktTokens(env, user.id);
  if (tokens && env.TRAKT_CLIENT_ID) {
    await fetch(`${TRAKT}/oauth/revoke`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: tokens.access, client_id: env.TRAKT_CLIENT_ID, client_secret: env.TRAKT_CLIENT_SECRET }),
    }).catch(() => {
      /* revoke is best-effort */
    });
  }
  await env.DB.prepare("DELETE FROM oauth_tokens WHERE user_id = ? AND provider = 'trakt'").bind(user.id).run();
  // v12 fix: only clear THIS user's sync watermarks — the unscoped LIKE
  // delete reset every other user's watermark too (full re-pull on next sync).
  const profiles = await env.DB.prepare("SELECT id FROM profiles WHERE user_id = ?").bind(user.id).all<{ id: string }>();
  for (const p of profiles.results ?? []) {
    await kvDel(env, traktLastSyncKey(p.id)).catch(() => {
      /* already gone — fine */
    });
  }
  await kvDel(env, `v1:trakt:slug:${user.id}`).catch(() => {
    /* already gone — fine */
  });
  return json({ connected: false });
}

// GET /api/trakt/status
export async function handleTraktStatus(req: Request, env: Env): Promise<Response> {
  const { user } = await requireUser(env, req);
  const tokens = await getTraktTokens(env, user.id);
  const url = new URL(req.url);
  const profileId = url.searchParams.get("profile_id") ?? "";
  const lastSync = await kvGet<number>(env, traktLastSyncKey(profileId));
  return json({ connected: tokens !== null, lastSyncAt: lastSync ?? null });
}

// ------------------------------------------------------------------ Import + sync

interface TraktHistoryItem {
  watched_at?: string;
  movie?: { title?: string; year?: number; ids?: { imdb?: string } };
  show?: { title?: string; ids?: { imdb?: string } };
  episode?: { season?: number; number?: number };
}

async function applyTraktItem(env: Env, user: UserRow, profileId: string, item: TraktHistoryItem): Promise<void> {
  const watchedAt = Date.parse(item.watched_at ?? "");
  const at = Number.isFinite(watchedAt) ? watchedAt : Date.now();
  const imdbId = item.movie?.ids?.imdb ?? item.show?.ids?.imdb ?? "";
  const name = item.movie?.title ?? item.show?.title ?? "";
  if (!imdbId && !name) return;
  const titleId = await resolveTitleId(env, imdbId, name, item.movie?.year ?? 0);
  if (!titleId) {
    if (name) {
      await env.DB.prepare(
        "INSERT INTO title_wanted (user_id, imdb_id, title, year, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, title) DO NOTHING",
      )
        .bind(user.id, imdbId, name, item.movie?.year ?? 0, Date.now())
        .run();
    }
    return;
  }
  await applyWatchProgress(env, user, {
    profileId,
    titleId,
    season: item.episode?.season ?? null,
    episode: item.episode?.number ?? null,
    positionSeconds: 1,
    durationSeconds: 1,
    eventAt: at,
    eventId: `trakt-${imdbId || titleId}-${item.episode?.season ?? 0}x${item.episode?.number ?? 0}-${at}`,
  });
  await env.DB.prepare(
    "UPDATE watch_history SET completed_at = COALESCE(completed_at, ?), progress_fraction = 1 WHERE profile_id = ? AND title_id = ?",
  )
    .bind(at, profileId, titleId)
    .run();
}

async function resolveTitleId(env: Env, imdbId: string, name: string, year: number): Promise<string> {
  if (imdbId) {
    const row = await env.DB.prepare("SELECT id FROM titles WHERE imdb_id = ?").bind(imdbId).first<{ id: string }>();
    if (row) return row.id;
  }
  if (name) {
    const row = await env.DB.prepare("SELECT id FROM titles WHERE name = ? AND year = ?").bind(name, year).first<{ id: string }>();
    if (row) return row.id;
  }
  return "";
}

// POST /api/import/trakt?dry_run=1 — one-time import.
export async function handleImportTrakt(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const { user } = await requireUser(env, req);
  await enforceRateLimit(env, "/api/import/trakt", user.id);
  const tokens = await getTraktTokens(env, user.id);
  if (!tokens) return json({ code: "failed_precondition", message: "connect Trakt first (/api/trakt/connect)" }, 400);
  const headers = await traktHeaders(env, user.id, tokens);
  if (!headers) return json({ code: "unauthenticated", message: "Trakt token expired" }, 401);

  const url = new URL(req.url);
  const profileId = await ownProfile(env, user, url.searchParams.get("profile_id") ?? "");
  const dryRun = url.searchParams.get("dry_run") === "1";

  const res = await fetch(`${TRAKT}/sync/history?page=1&limit=200`, { headers });
  if (!res.ok) return json({ code: "unavailable", message: `Trakt history failed (HTTP ${res.status})` }, 502);
  const history = (await res.json()) as TraktHistoryItem[];
  const ratingsRes = await fetch(`${TRAKT}/sync/ratings?limit=200`, { headers });
  const ratings = ratingsRes.ok ? ((await ratingsRes.json()) as { movie?: { title?: string; year?: number; ids?: { imdb?: string } }; rating?: number; rated_at?: string }[]) : [];

  if (dryRun) return json({ historyCount: history.length, ratingsCount: ratings.length, dryRun: true });

  let imported = 0;
  for (const item of history.slice(0, 200)) {
    await applyTraktItem(env, user, profileId, item);
    imported++;
  }
  let rated = 0;
  for (const r of ratings.slice(0, 200)) {
    const titleId = await resolveTitleId(env, r.movie?.ids?.imdb ?? "", r.movie?.title ?? "", r.movie?.year ?? 0);
    if (!titleId || !r.rating) continue;
    await env.DB.prepare(
      `INSERT INTO title_ratings (user_id, profile_id, title_id, rating, rated_at, source) VALUES (?, ?, ?, ?, ?, 'import')
       ON CONFLICT(profile_id, title_id) DO UPDATE SET rating = excluded.rating`,
    )
      .bind(user.id, profileId, titleId, Math.min(5, Math.max(1, Math.round(r.rating / 2))), Date.parse(r.rated_at ?? "") || Date.now())
      .run();
    rated++;
  }
  return json({ imported, rated });
}

// POST /api/trakt/sync — manual bidirectional sync (cron uses the same core).
export async function handleTraktSync(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const { user } = await requireUser(env, req);
  await enforceRateLimit(env, "/api/trakt/sync", user.id);
  const url = new URL(req.url);
  const profileId = await ownProfile(env, user, url.searchParams.get("profile_id") ?? "");
  const result = await traktSyncProfile(env, user, profileId);
  return json(result);
}

/** Push pending Niva events, pull Trakt deltas. Batches events per call
 *  (Trakt /sync/history accepts an array; ~1000 req/5 min is plenty). */
export async function traktSyncProfile(env: Env, user: UserRow, profileId: string): Promise<{ pushed: number; pulled: number }> {
  const tokens = await getTraktTokens(env, user.id);
  if (!tokens) return { pushed: 0, pulled: 0 };
  const headers = await traktHeaders(env, user.id, tokens);
  if (!headers) return { pushed: 0, pulled: 0 };

  const lastSync = (await kvGet<number>(env, traktLastSyncKey(profileId))) ?? 0;
  const since = lastSync > 0 ? lastSync : Date.now() - 30 * 86400_000;

  // Push: Niva events newer than the last sync.
  const pending = await env.DB.prepare(
    `SELECT e.title_id, e.season, e.episode, e.event_at, e.progress_fraction, t.name AS title_name, t.year AS title_year, t.imdb_id AS imdb_id
       FROM watch_history_events e LEFT JOIN titles t ON t.id = e.title_id
      WHERE e.profile_id = ? AND e.event_at > ? AND e.progress_fraction >= 0.9
      ORDER BY e.event_at ASC LIMIT 200`,
  )
    .bind(profileId, since)
    .all<{ title_id: string; season: number | null; episode: number | null; event_at: number; imdb_id: string | null }>();
  let pushed = 0;
  // v12 fix: items without an imdb id map to neither movie nor show — Trakt
  // rejects the WHOLE batch (400) and pushed silently stays 0 forever.
  const pushable = (pending.results ?? []).filter((e) => !!e.imdb_id);
  if (pushable.length > 0) {
    const body = pushable.map((e) => ({
      watched_at: new Date(e.event_at).toISOString(),
      movie: !e.season ? { ids: { imdb: e.imdb_id as string } } : undefined,
      show: e.season ? { ids: { imdb: e.imdb_id as string }, season: e.season, episode: { number: e.episode ?? 1 } } : undefined,
    }));
    // Retry on 429 with Retry-After, exponential backoff on 5xx (single retry).
    const res = await fetchWithRetry(`${TRAKT}/sync/history`, { method: "POST", headers, body: JSON.stringify(body) });
    if (res.ok) pushed = body.length;
  }

  // Pull: Trakt items newer than the last sync.
  let pulled = 0;
  const pull = await fetchWithRetry(
    `${TRAKT}/sync/history?start_at=${encodeURIComponent(new Date(since).toISOString())}&limit=200`,
    { headers },
  );
  if (pull.ok) {
    const items = (await pull.json()) as TraktHistoryItem[];
    for (const item of items.slice(0, 200)) {
      const watchedAt = Date.parse(item.watched_at ?? "");
      if (!Number.isFinite(watchedAt) || watchedAt <= since) continue; // last-write-wins, same rule as UPDATE 3a
      await applyTraktItem(env, user, profileId, item);
      pulled++;
    }
  }

  await kvPut(env, traktLastSyncKey(profileId), Date.now());
  return { pushed, pulled };
}

async function fetchWithRetry(url: string, init: RequestInit, attempts = 2): Promise<Response> {
  for (let i = 0; i < attempts; i++) {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
    if (res.status === 429 || res.status >= 500) {
      const retryAfter = Number(res.headers.get("retry-after")) || 1;
      if (i < attempts - 1) {
        await new Promise((r) => setTimeout(r, Math.min(retryAfter, 5) * 1000 * (i + 1)));
        continue;
      }
    }
    return res;
  }
  return new Response(null, { status: 503 });
}

// POST /api/trakt/webhook — Trakt scrobbles land here (signature: SHA256 hex
// of the raw body with the client secret).
export async function handleTraktWebhook(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const raw = await req.text();
  const signature = req.headers.get("x-signature") ?? "";
  if (!env.TRAKT_CLIENT_SECRET || !signature) return json({ code: "unauthenticated", message: "missing signature" }, 401);
  const expected = await sha256Hex(raw + env.TRAKT_CLIENT_SECRET);
  if (!timingSafeEq(signature.toLowerCase(), expected)) {
    return json({ code: "unauthenticated", message: "bad signature" }, 401);
  }
  // Malformed JSON must not surface as a 500 — Trakt retries, but a stray
  // probe hitting the signed route should just get a clean 400.
  let event: { action?: string; user?: { ids?: { slug?: string } }; movie?: TraktHistoryItem["movie"]; show?: TraktHistoryItem["show"]; episode?: TraktHistoryItem["episode"]; watched_at?: string };
  try {
    event = JSON.parse(raw) as typeof event;
  } catch {
    return json({ code: "invalid_argument", message: "malformed JSON body" }, 400);
  }
  if (event.action !== "scrobble" && event.action !== "watch") return json({ ok: true, ignored: true });

  // Map to a Niva user. v12 fix: the pre-v12 loop applied the scrobble to
  // the FIRST user whose library resolved the title — with 2+ connected
  // accounts one person's scrobbles landed in someone else's history. The
  // slug (cached at connect time) now selects the account; servers with a
  // single connected account (or legacy rows without a cached slug) keep
  // the old behavior, minus the cross-user contamination.
  const users = await env.DB.prepare("SELECT user_id FROM oauth_tokens WHERE provider = 'trakt'").all<{ user_id: string }>();
  const connected = users.results ?? [];
  const eventSlug = event.user?.ids?.slug ?? "";
  const slugOwners = new Map<string, string>();
  for (const { user_id } of connected) {
    const slug = await kvGet<string>(env, `v1:trakt:slug:${user_id}`);
    if (slug) slugOwners.set(slug, user_id);
  }
  let targetUser: string | null = null;
  if (eventSlug && slugOwners.has(eventSlug)) {
    targetUser = slugOwners.get(eventSlug) ?? null;
  } else if (!eventSlug && slugOwners.size === 0 && connected.length === 1) {
    targetUser = connected[0].user_id; // single-account legacy server
  }
  if (!targetUser) return json({ ok: true, ignored: true, reason: "no matching trakt account" });
  const tokens = await getTraktTokens(env, targetUser);
  if (!tokens) return json({ ok: true, ignored: true });
  const userRow = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(targetUser).first<UserRow>();
  if (!userRow) return json({ ok: true, ignored: true });
  const imdbId = event.movie?.ids?.imdb ?? event.show?.ids?.imdb ?? "";
  const name = event.movie?.title ?? event.show?.title ?? "";
  if (!imdbId && !name) return json({ ok: true, ignored: true });
  const titleId = await resolveTitleId(env, imdbId, name, event.movie?.year ?? 0);
  if (!titleId) return json({ ok: true, ignored: true });
  await applyWatchProgress(env, userRow, {
    profileId: "",
    titleId,
    season: event.episode?.season ?? null,
    episode: event.episode?.number ?? null,
    positionSeconds: 1,
    durationSeconds: 1,
    eventAt: Date.parse(event.watched_at ?? "") || Date.now(),
    eventId: `trakt-hook-${imdbId || titleId}-${event.watched_at ?? Date.now()}`,
  });
  return json({ ok: true });
}
