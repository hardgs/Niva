// Watch-time sync (UPDATE 3a) + Time Machine (UPDATE 13b).
//
//  Contract: PUT /watch-progress (or the UpdateWatchPosition RPC — same core).
//  The Worker inserts the event (idempotent on event_id), upserts watch_history
//  only when event_at > row.updated_at, and returns the canonical row plus any
//  events the client missed. Conflict rule: last-write-wins per
//  (profile_id, title_id, season, episode) by event_at — older events are
//  logged to watch_history_events for audit, not applied.

import type { Env, UserRow } from "../env";
import { ConnectError, json } from "../http";
import { uuid } from "../util";
import { requireUser } from "../auth/session";
import { WATCHED_FRACTION, applyRewatch } from "../lib/watch";
import { ensureDefaultProfile } from "../lib/profiles";

export interface WatchEventInput {
  profileId?: string;
  titleId?: string;
  season?: number | null;
  episode?: number | null;
  positionSeconds?: number;
  durationSeconds?: number;
  eventAt?: number;
  eventId?: string;
  deviceId?: string;
  sinceEventAt?: number;
}

function keyOf(season: number | null | undefined, episode: number | null | undefined): { s: number; e: number; sk: number; ek: number } {
  const s = Number.isFinite(season as number) ? Math.trunc(season as number) : 0;
  const e = Number.isFinite(episode as number) ? Math.trunc(episode as number) : 0;
  return { s, e, sk: s || 0, ek: e || 0 };
}

export async function ownProfile(env: Env, user: UserRow, profileId: string): Promise<string> {
  // v53: no profile id means the account's default profile — never "" — so
  // rows stay namespaced under a real profile from day one.
  if (!profileId) return ensureDefaultProfile(env, user);
  const row = await env.DB.prepare("SELECT id FROM profiles WHERE id = ? AND user_id = ?").bind(profileId, user.id).first();
  if (!row) throw new ConnectError("invalid_argument", "unknown profile for this user");
  return profileId;
}

export interface WatchProgressResult {
  row: Record<string, unknown> | null;
  missedEvents: Record<string, unknown>[];
  deduplicated: boolean;
}

export async function applyWatchProgress(env: Env, user: UserRow, input: WatchEventInput): Promise<WatchProgressResult> {
  const titleId = String(input.titleId ?? "");
  if (!titleId) throw new ConnectError("invalid_argument", "titleId is required");
  const position = Number(input.positionSeconds);
  if (!Number.isFinite(position) || position < 0) throw new ConnectError("invalid_argument", "positionSeconds must be >= 0");
  const duration = Number.isFinite(Number(input.durationSeconds)) ? Number(input.durationSeconds) : 0;
  const profileId = await ownProfile(env, user, String(input.profileId ?? ""));
  const { s, e, sk, ek } = keyOf(input.season, input.episode);
  const eventAt = Number.isFinite(Number(input.eventAt)) ? Number(input.eventAt) : Date.now();
  const eventId = String(input.eventId ?? uuid());
  const deviceId = String(input.deviceId ?? "").slice(0, 64);
  const now = Date.now();
  const fraction = duration > 0 ? Math.min(position / duration, 1) : 0;

  // 1. Append-only event log — idempotent on event_id (offline queue retries
  //    are safe: the server answers 200 OK with the current row).
  const inserted = await env.DB.prepare(
    `INSERT INTO watch_history_events (id, profile_id, title_id, season, episode, position_seconds, progress_fraction, event_at, device_id, event_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(event_id) DO NOTHING`,
  )
    .bind(uuid(), profileId, titleId, s || null, e || null, position, fraction, eventAt, deviceId, eventId)
    .run();
  const deduplicated = (inserted.meta?.changes ?? 0) === 0;

  // 2. Upsert canonical row only when this event is newer (last-write-wins).
  if (!deduplicated) {
    const existing = await env.DB.prepare(
      "SELECT * FROM watch_history WHERE profile_id = ? AND title_id = ? AND season_key = ? AND episode_key = ?",
    )
      .bind(profileId, titleId, sk, ek)
      .first<{
        updated_at: number;
        completed_at: number | null;
        watch_count: number;
        progress_fraction: number;
      }>();

    if (!existing) {
      await env.DB.prepare(
        `INSERT INTO watch_history (user_id, profile_id, title_id, season_key, episode_key, season, episode, position_seconds, duration_seconds, progress_fraction, updated_at, last_watched_at, watch_count, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
        .bind(user.id, profileId, titleId, sk, ek, s || null, e || null, position, duration, fraction, eventAt, eventAt, fraction >= WATCHED_FRACTION ? eventAt : null)
        .run();
    } else if (eventAt > existing.updated_at) {
      if (fraction >= WATCHED_FRACTION && existing.completed_at !== null) {
        // Rewatch: bump count, keep the first completed_at (lib/watch.ts).
        const bumped = { watch_count: existing.watch_count, completed_at: existing.completed_at, last_watched_at: eventAt };
        applyRewatch(bumped, eventAt);
        await env.DB.prepare(
          `UPDATE watch_history SET position_seconds = ?, duration_seconds = ?, progress_fraction = ?, updated_at = ?, last_watched_at = ?, watch_count = ?, completed_at = ? WHERE profile_id = ? AND title_id = ? AND season_key = ? AND episode_key = ?`,
        )
          // v12 fix: duration_seconds is REAL NOT NULL — binding `duration || null`
          // failed the constraint on every ping that carried duration 0.
          .bind(position, duration, fraction, eventAt, bumped.last_watched_at, bumped.watch_count, bumped.completed_at, profileId, titleId, sk, ek)
          .run();
      } else {
        await env.DB.prepare(
          `UPDATE watch_history SET position_seconds = ?, duration_seconds = ?, progress_fraction = ?, updated_at = ?, last_watched_at = ?, completed_at = COALESCE(completed_at, ?) WHERE profile_id = ? AND title_id = ? AND season_key = ? AND episode_key = ?`,
        )
          .bind(position, duration, fraction, eventAt, eventAt, fraction >= WATCHED_FRACTION ? eventAt : null, profileId, titleId, sk, ek)
          .run();
      }
    }
  }

  const row = await env.DB.prepare(
    "SELECT * FROM watch_history WHERE profile_id = ? AND title_id = ? AND season_key = ? AND episode_key = ?",
  )
    .bind(profileId, titleId, sk, ek)
    .first();

  // 3. Missed events (client asked "what happened since …"?).
  const since = Number.isFinite(Number(input.sinceEventAt)) ? Number(input.sinceEventAt) : 0;
  const missed = await env.DB.prepare(
    "SELECT event_id, position_seconds, progress_fraction, event_at, device_id FROM watch_history_events WHERE profile_id = ? AND title_id = ? AND event_at > ? ORDER BY event_at ASC LIMIT 100",
  )
    .bind(profileId, titleId, since)
    .all();

  return { row: (row ?? null) as Record<string, unknown> | null, missedEvents: (missed.results ?? []) as Record<string, unknown>[], deduplicated };
}

/** Canonical WatchRow in the proto/camelCase shape (niva.v1.WatchRow). */
export function toWatchRowJSON(r: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!r) return null;
  return {
    titleId: String(r.title_id ?? ""),
    season: r.season === null || r.season === undefined ? 0 : Number(r.season),
    episode: r.episode === null || r.episode === undefined ? 0 : Number(r.episode),
    positionSeconds: Number(r.position_seconds ?? 0),
    durationSeconds: Number(r.duration_seconds ?? 0),
    progressFraction: Number(r.progress_fraction ?? 0),
    updatedAt: Number(r.updated_at ?? 0),
    completedAt: r.completed_at === null || r.completed_at === undefined ? 0 : Number(r.completed_at),
    lastWatchedAt: Number(r.last_watched_at ?? 0),
    watchCount: Number(r.watch_count ?? 0),
    manualMarkWatched: Number(r.manual_mark_watched ?? 0) === 1,
  };
}

/** Canonical WatchEvent in the proto/camelCase shape (niva.v1.WatchEvent). */
export function toWatchEventJSON(r: Record<string, unknown>): Record<string, unknown> {
  return {
    eventId: String(r.event_id ?? ""),
    positionSeconds: Number(r.position_seconds ?? 0),
    progressFraction: Number(r.progress_fraction ?? 0),
    eventAt: Number(r.event_at ?? 0),
    deviceId: String(r.device_id ?? ""),
  };
}

// PUT /watch-progress
export async function handleWatchProgress(req: Request, env: Env): Promise<Response> {
  if (req.method !== "PUT" && req.method !== "POST") return json({ code: "unimplemented", message: "PUT only" }, 405);
  const { user } = await requireUser(env, req);
  const body = (await req.json().catch(() => ({}))) as WatchEventInput;
  const result = await applyWatchProgress(env, user, body);
  return json(result);
}

// GET /api/time-machine?profile_id=&title_id=&days=30 — position timeline.
export async function handleTimeMachine(req: Request, env: Env, url: URL): Promise<Response> {
  const { user } = await requireUser(env, req);
  const profileId = await ownProfile(env, user, url.searchParams.get("profile_id") ?? "");
  const titleId = url.searchParams.get("title_id") ?? "";
  const days = Math.min(Math.max(Number(url.searchParams.get("days")) || 30, 1), 30);
  if (!titleId) return json({ code: "invalid_argument", message: "title_id is required" }, 400);
  const since = Date.now() - days * 86400_000;
  const rows = await env.DB.prepare(
    `SELECT event_at, position_seconds, progress_fraction, device_id, event_id
       FROM watch_history_events
      WHERE profile_id = ? AND title_id = ? AND event_at >= ?
      ORDER BY event_at ASC LIMIT 500`,
  )
    .bind(profileId, titleId, since)
    .all();
  return json({ events: rows.results ?? [], days });
}

// POST /api/time-machine/restore — copy an event's position into the current
// row and append a NEW event, so the restore itself is undoable.
export async function handleTimeMachineRestore(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const { user } = await requireUser(env, req);
  const body = (await req.json().catch(() => ({}))) as WatchEventInput & { event_id?: string };
  const eventId = String(body.eventId ?? body.event_id ?? "");
  if (!eventId) return json({ code: "invalid_argument", message: "eventId is required" }, 400);

  const profileId = await ownProfile(env, user, String(body.profileId ?? ""));
  const src = await env.DB.prepare(
    "SELECT title_id, season, episode, position_seconds, progress_fraction, event_at FROM watch_history_events WHERE event_id = ? AND profile_id = ?",
  )
    .bind(eventId, profileId)
    .first<{ title_id: string; season: number | null; episode: number | null; position_seconds: number; progress_fraction: number; event_at: number }>();
  if (!src) return json({ code: "not_found", message: "event not found within the last 30 days" }, 404);

  const result = await applyWatchProgress(env, user, {
    profileId,
    titleId: src.title_id,
    season: src.season,
    episode: src.episode,
    positionSeconds: src.position_seconds,
    eventAt: Date.now(),
    eventId: `restore-${uuid()}`,
    deviceId: "time-machine",
  });
  return json({ ok: true, ...result });
}
