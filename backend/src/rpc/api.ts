// The 17 unary RPCs of niva.v1.Api, implemented on D1 (+ Knaben + stream token signing).
// Responses are JSON in proto-JSON shape (camelCase keys, enum value names),
// so a buf-generated Connect client can consume them unchanged later.

import type { UserRow } from "../env";
import { ConnectError } from "../http";
import { uuid } from "../util";
import {
  bool as getBool,
  num as getNum,
  str as getStr,
  type RpcContext,
  unary,
} from "./connect";
import { searchReleases, type CandidateRelease } from "../search/knaben";
import { searchAllSources, type MergedResult } from "../adapters";
import { filterEpisodeResults, splitQueryEpisode } from "../adapters/episodes";
import type { SearchOpts } from "../adapters/types";
import { dispatchJob } from "../jobs/pipeline";
import { signStreamToken } from "../stream";
import { isDriveAdmin } from "../drive";

// ---------------------------------------------------------------- mappers

const JOB_STATUS_PROTO: Record<string, string> = {
  queued: "JOB_STATUS_QUEUED",
  running: "JOB_STATUS_RUNNING",
  done: "JOB_STATUS_DONE",
  failed: "JOB_STATUS_FAILED",
  cancelled: "JOB_STATUS_CANCELLED",
};

const JOB_STAGE_PROTO: Record<string, string> = {
  search: "JOB_STAGE_SEARCH",
  acquire: "JOB_STAGE_ACQUIRE",
  transcribe: "JOB_STAGE_TRANSCRIBE",
  translate: "JOB_STAGE_TRANSLATE",
  sync: "JOB_STAGE_SYNC",
  mirror: "JOB_STAGE_MIRROR",
  finalize: "JOB_STAGE_FINALIZE",
};

export function toUserJSON(row: UserRow) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    avatarUrl: row.avatar_url,
    provider: row.provider,
    createdAt: row.created_at,
  };
}

function toProfileJSON(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    name: String(row.name),
    avatar: String(row.avatar ?? ""),
    isKid: Number(row.is_kid) === 1 || String(row.kind ?? "adult") === "kids",
    kind: String(row.kind ?? (Number(row.is_kid) === 1 ? "kids" : "adult")),
    timezone: String(row.timezone ?? "UTC"),
    pinLocked: !!row.pin_hash,
    visibility: String(row.visibility ?? "private"),
    publicUsername: row.public_username ? String(row.public_username) : "",
    createdAt: Number(row.created_at),
  };
}

function parseReleases(raw: unknown): ReleaseJSON[] {
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ReleaseJSON[]) : [];
  } catch {
    return [];
  }
}

/** titles.aliases is a JSON array of STRINGS (alternate/localized titles).
 *  v12 fix: it used to go through parseReleases (a Release-object parser)
 *  with a double cast — misleading at best; now parsed as string[]. */
function parseStringArray(raw: unknown): string[] {
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((s) => String(s)) : [];
  } catch {
    return [];
  }
}

export interface TrackJSON {
  /** UPDATE 13 — one extracted track file (stream copy, no transcode). */
  kind: "video" | "audio" | "subtitle";
  /** absolute stream index in the source container */
  index: number;
  /** 0-based ordinal among streams of the same kind (v00 / a01 / s02) */
  ordinal: number;
  codec: string;
  language: string;
  title: string;
  /** file name inside the per-title Drive folder ("" when extraction was skipped) */
  file: string;
  size: number;
  /** browser-playable container/codec pair (audio -> PWA, everything -> native) */
  web: boolean;
  note?: string;
}

export interface ReleaseJSON {
  releaseName: string;
  source: string;
  sizeBytes: number;
  seeders: number;
  magnet: string;
  infohash: string;
  score: number;
  reasons: string[];
  file?: string;
  hasSubtitle?: boolean;
  runtimeMinutes?: number;
  /** UPDATE 13 — per-track exports (every track gets its own Drive file+link) */
  tracks?: TrackJSON[];
}

function toTitleJSON(row: Record<string, unknown>) {
  let chapters: unknown[] = [];
  try {
    const parsed = JSON.parse(String(row.chapters ?? "[]"));
    if (Array.isArray(parsed)) chapters = parsed;
  } catch {
    /* optional */
  }
  return {
    id: String(row.id),
    name: String(row.name),
    year: Number(row.year ?? 0),
    kind: String(row.kind ?? "movie"),
    releases: parseReleases(row.releases),
    posterUrl: row.poster_url ? String(row.poster_url) : "",
    imdbId: row.imdb_id ? String(row.imdb_id) : "",
    mpaa: String(row.mpaa ?? ""),
    runtimeMinutes: Number(row.runtime_minutes ?? 0),
    aliases: parseStringArray(row.aliases),
    followed: Number(row.followed ?? 0) === 1,
    leavingSoonAt: row.leaving_soon_at ? Number(row.leaving_soon_at) : null,
    parsedSeason: row.parsed_season ? Number(row.parsed_season) : null,
    parsedEpisode: row.parsed_episode ? Number(row.parsed_episode) : null,
    episodeNumbering: String(row.episode_numbering ?? "seasonal"),
    chapters,
    hdrFormat: row.hdr_format ? String(row.hdr_format) : null,
    sourceHealth: row.source_health ? String(row.source_health) : null,
    lastSourceCheckAt: row.last_source_check_at ? Number(row.last_source_check_at) : null,
    createdAt: Number(row.created_at),
  };
}

function toJobJSON(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    kind: String(row.kind),
    status: JOB_STATUS_PROTO[String(row.status)] ?? "JOB_STATUS_UNSPECIFIED",
    stage: JOB_STAGE_PROTO[String(row.stage)] ?? "JOB_STAGE_UNSPECIFIED",
    progress: Number(row.progress ?? 0),
    detail: String(row.detail ?? ""),
    error: String(row.error ?? ""),
    titleId: String(row.title_id ?? ""),
    releaseName: String(row.release_name ?? ""),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

// v12: exported so the WS hub and the /api/jobs fallback emit the SAME shape
// as the ListJobs/GetJob RPCs (the pre-v12 raw rows broke the PWA jobs page:
// cancellable / releaseName / updatedAt all read the wrong keys).
export function jobRowToProtoJSON(row: Record<string, unknown>): Record<string, unknown> {
  return toJobJSON(row);
}

function toReleaseJSON(r: CandidateRelease): ReleaseJSON {
  return {
    releaseName: r.releaseName,
    source: r.source,
    sizeBytes: r.sizeBytes,
    seeders: r.seeders,
    magnet: r.magnet,
    infohash: r.infohash,
    score: r.score,
    reasons: r.reasons,
  };
}

/** UPDATE 13 — which files a release exposes to GetStreamToken: the muxed
 * media file, the sidecars the runner stores next to it (<base>.srt /
 * <base>.orig.srt / <base>.transcript.jsonl — the pre-v8 stem check never
 * matched "Movie.2021.srt" against "Movie.2021.mp4" and silently rejected
 * every sidecar), and every per-track export listed in `tracks` (video-only /
 * audio-only / subtitle-only files). Exported so the rule is unit-testable. */
export function releaseHasFile(releases: ReleaseJSON[], file: string): boolean {
  const lower = file.toLowerCase();
  const sidecar = lower.endsWith(".srt") || lower.endsWith(".vtt") || lower.endsWith(".ass") || lower.endsWith(".jsonl");
  return releases.some((r) => {
    if (r.file === file) return true;
    if (r.file && sidecar) {
      const stem = r.file.slice(0, r.file.lastIndexOf("."));
      if (stem && file.startsWith(stem + ".")) return true;
    }
    return (r.tracks ?? []).some((t) => t.file === file);
  });
}

// ---------------------------------------------------------------- helpers

function requireStr(body: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = body[k];
    if (typeof v === "string" && v.length > 0) return v;
  }
  throw new ConnectError("invalid_argument", `missing required field (${keys.join(" | ")})`);
}

async function ownProfileId(c: RpcContext): Promise<string> {
  const pid = getStr(c.body, "profileId", "profile_id");
  if (!pid) return "";
  const row = await c.env.DB.prepare("SELECT id FROM profiles WHERE id = ? AND user_id = ?")
    .bind(pid, c.user.id)
    .first();
  if (!row) throw new ConnectError("invalid_argument", "unknown profile for this user");
  return pid;
}

// Pre-create (or look up) a library entry by (name, year).
async function upsertTitleShell(env: import("../env").Env, name: string, year: number): Promise<string> {
  const existing = await env.DB.prepare("SELECT id FROM titles WHERE name = ? AND year = ?")
    .bind(name, year)
    .first<{ id: string }>();
  if (existing) return existing.id;
  const id = uuid();
  await env.DB.prepare(
    "INSERT INTO titles (id, name, year, kind, releases, created_at) VALUES (?, ?, ?, 'movie', '[]', ?)",
  )
    .bind(id, name, year, Date.now())
    .run();
  return id;
}

function registerApiRoutes(): void {
  // ---- account / profiles --------------------------------------------------

  unary("GetMe", async (c) => ({ ...toUserJSON(c.user), isAdmin: await isDriveAdmin(c.env, c.user) }));

  unary("ListProfiles", async (c) => {
    const rows = await c.env.DB.prepare("SELECT * FROM profiles WHERE user_id = ? ORDER BY created_at ASC")
      .bind(c.user.id)
      .all();
    return { profiles: (rows.results ?? []).map(toProfileJSON) };
  });

  unary("CreateProfile", async (c) => {
    const name = requireStr(c.body, "name");
    const avatar = getStr(c.body, "avatar");
    const isKid = getBool(c.body, "isKid", "is_kid");
    const kindParam = getStr(c.body, "kind");
    const kind = kindParam === "kids" || kindParam === "moral" ? kindParam : isKid ? "kids" : "adult";
    const countRow = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM profiles WHERE user_id = ?")
      .bind(c.user.id)
      .first<{ n: number }>();
    if ((countRow?.n ?? 0) >= 10) {
      throw new ConnectError("resource_exhausted", "profile limit reached (10)");
    }
    const id = uuid();
    await c.env.DB.prepare(
      "INSERT INTO profiles (id, user_id, name, avatar, is_kid, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(id, c.user.id, name, avatar, kind === "kids" ? 1 : 0, kind, Date.now())
      .run();
    return { id, userId: c.user.id, name, avatar, isKid: kind === "kids", kind, createdAt: Date.now() };
  });

  unary("DeleteProfile", async (c) => {
    const id = requireStr(c.body, "id");
    const row = await c.env.DB.prepare("SELECT id FROM profiles WHERE id = ? AND user_id = ?")
      .bind(id, c.user.id)
      .first();
    if (!row) throw new ConnectError("not_found", "profile not found");
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM profiles WHERE id = ?").bind(id),
      c.env.DB.prepare("DELETE FROM favorites WHERE user_id = ? AND profile_id = ?").bind(c.user.id, id),
      c.env.DB.prepare("DELETE FROM watch_history WHERE user_id = ? AND profile_id = ?").bind(c.user.id, id),
      c.env.DB.prepare("DELETE FROM watchlist WHERE user_id = ? AND profile_id = ?").bind(c.user.id, id),
      c.env.DB.prepare("DELETE FROM playlist_items WHERE playlist_id IN (SELECT id FROM playlists WHERE user_id = ? AND profile_id = ?)").bind(c.user.id, id),
      c.env.DB.prepare("DELETE FROM playlists WHERE user_id = ? AND profile_id = ?").bind(c.user.id, id),
      c.env.DB.prepare("DELETE FROM profile_suppressions WHERE profile_id = ?").bind(id),
    ]);
    return {};
  });

  unary("GetStreamToken", async (c) => {
    const titleId = requireStr(c.body, "titleId", "title_id");
    const file = requireStr(c.body, "file");
    const title = await c.env.DB.prepare("SELECT releases FROM titles WHERE id = ?").bind(titleId).first();
    if (!title) throw new ConnectError("not_found", "title not found");
    const releases = parseReleases(title.releases);

    // A media file must be a finalized release. A subtitle file (.srt/.vtt)
    // is allowed when it derives from a ready release: the runner stores
    // subtitles right next to the media (`Movie.2021.mp4` + `Movie.2021.srt`).
    // UPDATE 13: any file listed in a release's `tracks` (the extracted
    // per-track exports — video / audio / subtitle files) is streamable too.
    if (!releaseHasFile(releases, file)) throw new ConnectError("invalid_argument", "file is not available for this title yet");

    const signed = await signStreamToken(c.env, titleId, file, c.user.id);
    return {
      url: `${c.url.origin}/stream/${encodeURIComponent(titleId)}/${encodeURIComponent(file)}`,
      token: signed.token,
      mode: "STREAM_MODE_DIRECT",
      expiresAt: signed.expiresAt,
    };
  });

  // ---- library -------------------------------------------------------------

  unary("ListTitles", async (c) => {
    const limit = Math.min(Math.max(getNum(c.body, "limit", 100), 1), 500);
    const rows = await c.env.DB.prepare("SELECT * FROM titles ORDER BY created_at DESC LIMIT ?")
      .bind(limit)
      .all();
    return { titles: (rows.results ?? []).map(toTitleJSON) };
  });

  unary("GetTitle", async (c) => {
    const id = requireStr(c.body, "id");
    const row = await c.env.DB.prepare("SELECT * FROM titles WHERE id = ?").bind(id).first();
    if (!row) throw new ConnectError("not_found", "title not found");
    return toTitleJSON(row);
  });

  unary("SearchTitles", async (c) => {
    const query = requireStr(c.body, "query");
    // Smart episode mode (v14): season+episode (explicit fields OR tokens
    // found inside the query — "Show s01e02" — so plain search boxes get the
    // same filter) turns on the episode filter: every release name is parsed
    // and only releases that really contain the episode survive; season packs
    // that contain it are returned separately in `packs`.
    const qSplit = splitQueryEpisode(query);
    const wantTitle = getStr(c.body, "title", "title_name") || qSplit.title || "";
    let season = Math.trunc(getNum(c.body, "season", 0) || 0);
    let episode = Math.trunc(getNum(c.body, "episode", 0) || 0);
    if (!season && qSplit.season != null) season = qSplit.season;
    if (!episode && qSplit.episode != null) episode = qSplit.episode;
    const year = Math.trunc(getNum(c.body, "year", 0) || 0);
    const imdbId = getStr(c.body, "imdbId", "imdb_id") || "";
    const airDate = getStr(c.body, "airDate", "air_date") || "";
    const absolute = Math.trunc(getNum(c.body, "absolute", 0) || 0);
    const episodeMode = season > 0 || episode > 0;
    const opts: SearchOpts = {
      ...(episodeMode ? { season: season || undefined, episode: episode || undefined } : {}),
      ...(wantTitle ? { title: wantTitle } : {}),
      ...(year ? { year } : {}),
      ...(imdbId ? { imdbId } : {}),
      ...(airDate ? { airDate } : {}),
      ...(absolute ? { absolute } : {}),
    };

    const merged: MergedResult[] = await searchAllSources(c.env, query, opts, c.execCtx).catch(() => []);
    const toRelease = (m: MergedResult & { match?: string; label?: string }) => ({
      releaseName: m.releaseName,
      source: m.sources.join("+"),
      sizeBytes: m.sizeBytes,
      seeders: m.seeders,
      magnet: m.magnetOrUrl,
      infohash: m.infoHash,
      score: m.score,
      reasons: m.reasons,
      ...(m.match ? { season: m.season ?? 0, episode: m.episode ?? 0, match: m.match } : {}),
    });

    if (merged.length === 0) {
      if (episodeMode) return { releases: [], packs: [] };
      // Fallback: the original Knaben-only path (also used by tests). Knaben
      // already degrades to [] on failure; belt-and-braces so an outage here can
      // never fail the whole RPC.
      const candidates = await searchReleases(query).catch(() => []);
      return { releases: candidates.map(toReleaseJSON) };
    }

    if (!episodeMode) {
      return { releases: merged.map((m) => toRelease(m)) };
    }

    // Episode mode: strict smart filter — title-safe, pattern-parsed.
    const { releases, packs } = filterEpisodeResults(merged, {
      title: wantTitle || query,
      ...(season ? { season } : {}),
      ...(episode ? { episode } : {}),
      ...(airDate ? { airDate } : {}),
      ...(absolute ? { absolute } : {}),
    });
    return {
      releases: releases.slice(0, 25).map((r) => toRelease({ ...r.row, match: r.match })),
      packs: packs.slice(0, 8).map((r) => toRelease({ ...r.row, match: "pack" })),
    };
  });

  // ---- jobs ----------------------------------------------------------------

  unary("StartJob", async (c) => {
    const kind = getStr(c.body, "kind");
    if (kind !== "acquire" && kind !== "subtitle") {
      throw new ConnectError("invalid_argument", 'kind must be "acquire" or "subtitle"');
    }
    const makeSubtitle = getBool(c.body, "makeSubtitle", "make_subtitle");

    let magnet = "";
    let titleName = "";
    let year = 0;
    let source = "torrent";
    let titleId = getStr(c.body, "titleId", "title_id");
    let releaseName = getStr(c.body, "releaseName", "release_name");

    if (kind === "acquire") {
      magnet = getStr(c.body, "magnet");
      // UPDATE 9b: source selects the runner path — torrent (aria2c) or
      // newznab (Usenet). Usenet creds live in Actions secrets, never here.
      source = getStr(c.body, "source") === "newznab" ? "newznab" : "torrent";
      if (!magnet.startsWith("magnet:") && !magnet.startsWith("http")) {
        throw new ConnectError("invalid_argument", "magnet must be a magnet: URI (or an NZB url for newznab)");
      }
      titleName = requireStr(c.body, "titleName", "title_name");
      year = Math.trunc(getNum(c.body, "year", 0));
      // Pre-create (or reuse) the library entry so the runner knows the
      // title id before it reports back.
      titleId = await upsertTitleShell(c.env, titleName, year);
    } else {
      titleId = requireStr(c.body, "titleId", "title_id");
      const exists = await c.env.DB.prepare("SELECT id FROM titles WHERE id = ?").bind(titleId).first();
      if (!exists) throw new ConnectError("not_found", "title not found");
    }

    const now = Date.now();
    const id = uuid();
    const payload = {
      magnet,
      releaseName,
      titleName,
      year,
      makeSubtitle,
      titleId,
      source,
    };
    await c.env.DB.prepare(
      "INSERT INTO jobs (id, user_id, kind, status, stage, progress, payload, result, error, title_id, release_name, created_at, updated_at) VALUES (?, ?, ?, 'queued', 'search', 0, ?, '{}', '', ?, ?, ?, ?)",
    )
      .bind(id, c.user.id, kind, JSON.stringify(payload), titleId, releaseName, now, now)
      .run();

    const row = await c.env.DB.prepare("SELECT * FROM jobs WHERE id = ?").bind(id).first();
    const jobRow = row as Record<string, unknown>;
    // Fire the GitHub Actions runner after the response returns.
    c.execCtx.waitUntil(dispatchJob(c.env, { id, kind, payload: JSON.stringify(payload) }));
    return toJobJSON(jobRow);
  });

  unary("GetJob", async (c) => {
    const id = requireStr(c.body, "id");
    const row = await c.env.DB.prepare("SELECT * FROM jobs WHERE id = ? AND user_id = ?")
      .bind(id, c.user.id)
      .first();
    if (!row) throw new ConnectError("not_found", "job not found");
    return toJobJSON(row as Record<string, unknown>);
  });

  unary("ListJobs", async (c) => {
    const limit = Math.min(Math.max(getNum(c.body, "limit", 50), 1), 200);
    const rows = await c.env.DB.prepare(
      "SELECT * FROM jobs WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?",
    )
      .bind(c.user.id, limit)
      .all();
    return { jobs: (rows.results ?? []).map(toJobJSON) };
  });

  unary("CancelJob", async (c) => {
    const id = requireStr(c.body, "id");
    await c.env.DB.prepare(
      "UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE id = ? AND user_id = ? AND status IN ('queued', 'running')",
    )
      .bind(Date.now(), id, c.user.id)
      .run();
    const row = await c.env.DB.prepare("SELECT * FROM jobs WHERE id = ? AND user_id = ?")
      .bind(id, c.user.id)
      .first();
    if (!row) throw new ConnectError("not_found", "job not found");
    const job = toJobJSON(row as Record<string, unknown>);
    if (job.status !== "JOB_STATUS_CANCELLED") {
      throw new ConnectError("failed_precondition", "job is no longer cancellable");
    }
    return job;
  });

  // ---- favorites + history -------------------------------------------------

  unary("AddFavorite", async (c) => {
    const titleId = requireStr(c.body, "titleId", "title_id");
    const profileId = await ownProfileId(c);
    await c.env.DB.prepare(
      "INSERT OR IGNORE INTO favorites (id, user_id, profile_id, title_id, added_at) VALUES (?, ?, ?, ?, ?)",
    )
      .bind(uuid(), c.user.id, profileId, titleId, Date.now())
      .run();
    return {};
  });

  unary("RemoveFavorite", async (c) => {
    const titleId = requireStr(c.body, "titleId", "title_id");
    const profileId = await ownProfileId(c);
    await c.env.DB.prepare("DELETE FROM favorites WHERE user_id = ? AND profile_id = ? AND title_id = ?")
      .bind(c.user.id, profileId, titleId)
      .run();
    return {};
  });

  unary("ListFavorites", async (c) => {
    const profileId = await ownProfileId(c);
    const rows = await c.env.DB.prepare(
      "SELECT f.title_id, f.added_at, t.name, t.year, t.kind FROM favorites f LEFT JOIN titles t ON t.id = f.title_id WHERE f.user_id = ? AND f.profile_id = ? ORDER BY f.added_at DESC LIMIT 200",
    )
      .bind(c.user.id, profileId)
      .all();
    return {
      favorites: (rows.results ?? []).map((r) => ({
        titleId: String(r.title_id),
        addedAt: Number(r.added_at),
        name: String(r.name ?? ""),
        year: Number(r.year ?? 0),
        kind: String(r.kind ?? ""),
      })),
    };
  });

  unary("UpsertHistory", async (c) => {
    const titleId = requireStr(c.body, "titleId", "title_id");
    const file = getStr(c.body, "file");
    const position = getNum(c.body, "positionSeconds", 0);
    const duration = getNum(c.body, "durationSeconds", 0);
    const profileId = await ownProfileId(c);
    const fraction = duration > 0 ? Math.min(position / duration, 1) : 0;
    // Episode-aware PK (UPDATE 3a migration): legacy file-keyed calls land on
    // season_key = episode_key = 0 with the file name preserved.
    await c.env.DB.prepare(
      `INSERT INTO watch_history (user_id, profile_id, title_id, season_key, episode_key, file, position_seconds, duration_seconds, progress_fraction, updated_at, last_watched_at)
       VALUES (?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (profile_id, title_id, season_key, episode_key) DO UPDATE SET
         position_seconds = excluded.position_seconds,
         duration_seconds = excluded.duration_seconds,
         progress_fraction = excluded.progress_fraction,
         file = excluded.file,
         updated_at = excluded.updated_at,
         last_watched_at = excluded.last_watched_at`,
    )
      .bind(c.user.id, profileId, titleId, file, position, duration, fraction, Date.now(), Date.now())
      .run();
    return {};
  });

  unary("ListHistory", async (c) => {
    const profileId = await ownProfileId(c);
    const limit = Math.min(Math.max(getNum(c.body, "limit", 50), 1), 200);
    const rows = await c.env.DB.prepare(
      "SELECT h.title_id, h.file, h.season, h.episode, h.position_seconds, h.duration_seconds, h.progress_fraction, h.updated_at, h.completed_at, h.watch_count, t.name, t.year FROM watch_history h LEFT JOIN titles t ON t.id = h.title_id WHERE h.user_id = ? AND h.profile_id = ? ORDER BY h.updated_at DESC LIMIT ?",
    )
      .bind(c.user.id, profileId, limit)
      .all();
    return {
      items: (rows.results ?? []).map((r) => ({
        titleId: String(r.title_id),
        file: String(r.file ?? ""),
        season: r.season ?? null,
        episode: r.episode ?? null,
        positionSeconds: Number(r.position_seconds ?? 0),
        durationSeconds: Number(r.duration_seconds ?? 0),
        progressFraction: Number(r.progress_fraction ?? 0),
        watchCount: Number(r.watch_count ?? 0),
        completedAt: r.completed_at ? Number(r.completed_at) : null,
        updatedAt: Number(r.updated_at),
        name: String(r.name ?? ""),
        year: Number(r.year ?? 0),
      })),
    };
  });
}

registerApiRoutes();
