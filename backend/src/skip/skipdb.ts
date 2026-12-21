// SkipDB.tv + IntroDB + scene segments (UPDATE 3c/3d).
//
//  CRITICAL: SkipDB's API takes duration in SECONDS and returns start_ms /
//  end_ms in MILLISECONDS. Convert with /1000 before the player sees them —
//  asserted by a unit test.
//
//  Cache: `v1:skipdb:{imdb_id}:{season||0}:{episode||0}:{duration_seconds}`
//  TTL 14 days, no SWR (segments are stable once published). IntroDB fallback
//  (seconds in / seconds out) covers intro segments only, cache 14 d. Scene
//  segments live at `v1:scenes:{imdb_id}` (TTL 7 d) and are ingested by the
//  nightly cron or POST /internal/scene-sync (HMAC) — never scraped without
//  permission; when no programmatic source is reachable the source is marked
//  "manual-import only" (docs/DECISIONS.md).

import type { Env } from "../env";
import { getOrFetch } from "../lib/cache";

const SKIPDB = "https://api.skipdb.tv/api/segments";
const INTRODB = "https://api.introdb.app";
const SKIPDB_TTL = 14 * 24 * 3600;
const SCENES_TTL = 7 * 24 * 3600;

export type SkipSegmentType = "intro" | "recap" | "outro" | "next_time_preview" | "credits";

export interface SkipSegment {
  type: SkipSegmentType;
  startSeconds: number;
  endSeconds: number;
  source: "skipdb" | "introdb" | "skipdb_estimate";
}

export interface SkipSegmentsResult {
  segments: SkipSegment[];
  introLengthEstimateMs: number | null;
}

/** ms → s. Extracted because the unit conversion is the known footgun. */
export function msToSeconds(ms: number): number {
  return Math.round(ms / 1000 * 1000) / 1000;
}

export function normalizeSkipDbType(raw: string): SkipSegmentType | null {
  const v = raw.toLowerCase().replace(/[\s-]+/g, "_");
  if (v === "intro" || v === "recap" || v === "outro" || v === "credits") return v;
  if (v === "next_time_preview" || v === "next_preview" || v === "preview") return "next_time_preview";
  return null;
}

/** Converts a raw SkipDB payload (ms) into player-facing segments (s). */
export function convertSkipDbPayload(payload: unknown): SkipSegmentsResult {
  const out: SkipSegmentsResult = { segments: [], introLengthEstimateMs: null };
  if (!payload || typeof payload !== "object") return out;
  const obj = payload as Record<string, unknown>;
  const rawSegments = Array.isArray(obj.segments) ? obj.segments : Array.isArray(obj.data) ? obj.data : [];
  for (const raw of rawSegments) {
    if (!raw || typeof raw !== "object") continue;
    const seg = raw as Record<string, unknown>;
    const type = normalizeSkipDbType(String(seg.type ?? seg.segment_type ?? "intro"));
    const startMs = Number(seg.start_ms ?? seg.startMs);
    const endMs = Number(seg.end_ms ?? seg.endMs);
    if (!type || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
    out.segments.push({
      type,
      startSeconds: msToSeconds(startMs),
      endSeconds: msToSeconds(endMs),
      source: "skipdb",
    });
  }
  const estimate = Number(obj.intro_length_estimate_ms ?? obj.introLengthEstimateMs);
  if (Number.isFinite(estimate) && estimate > 0) out.introLengthEstimateMs = estimate;
  out.segments.sort((a, b) => a.startSeconds - b.startSeconds);
  return out;
}

export function skipDbCacheKey(imdbId: string, season: number, episode: number, durationSeconds: number): string {
  return `v1:skipdb:${imdbId}:${season || 0}:${episode || 0}:${Math.round(durationSeconds)}`;
}

async function fetchSkipDb(env: Env, imdbId: string, season: number, episode: number, durationSeconds: number): Promise<SkipSegmentsResult> {
  return getOrFetch(
    env,
    skipDbCacheKey(imdbId, season, episode, durationSeconds),
    SKIPDB_TTL,
    async () => {
      try {
        const url = new URL(SKIPDB);
        url.searchParams.set("imdb_id", imdbId);
        if (season > 0) url.searchParams.set("season", String(season));
        if (episode > 0) url.searchParams.set("episode", String(episode));
        url.searchParams.set("duration", String(Math.round(durationSeconds)));
        const res = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { accept: "application/json" } });
        if (!res.ok) return { segments: [], introLengthEstimateMs: null };
        return convertSkipDbPayload(await res.json());
      } catch {
        return { segments: [], introLengthEstimateMs: null };
      }
    },
    { namespace: "v1:skipdb" },
  );
}

async function fetchIntroDb(env: Env, imdbId: string, season: number, episode: number): Promise<SkipSegment[]> {
  return getOrFetch(
    env,
    `v1:introdb:${imdbId}:${season || 0}:${episode || 0}`,
    SKIPDB_TTL,
    async () => {
      try {
        const url = new URL(`${INTRODB}/api/v1/intro`);
        url.searchParams.set("imdb", imdbId);
        if (season > 0) url.searchParams.set("season", String(season));
        if (episode > 0) url.searchParams.set("episode", String(episode));
        const res = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { accept: "application/json" } });
        if (!res.ok) return [];
        const data = (await res.json()) as Record<string, unknown>;
        const start = Number(data.start ?? data.startTime);
        const end = Number(data.end ?? data.endTime);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
        // IntroDB returns seconds natively — no conversion here.
        return [{ type: "intro", startSeconds: start, endSeconds: end, source: "introdb" }] as SkipSegment[];
      } catch {
        return [];
      }
    },
    { namespace: "v1:introdb" },
  );
}

/** Full lookup: SkipDB (primary) → IntroDB (intro fallback) → estimate.
 *  Anime absolute numbering: tries (season, episode) and the absolute number. */
export async function lookupSegments(
  env: Env,
  opts: { imdbId: string; season?: number; episode?: number; durationSeconds: number; animeNumbering?: "seasonal" | "absolute" },
): Promise<SkipSegmentsResult> {
  const season = opts.season ?? 0;
  const episode = opts.episode ?? 0;
  let result = await fetchSkipDb(env, opts.imdbId, season, episode, opts.durationSeconds);

  if (result.segments.length === 0 && episode > 0 && opts.animeNumbering !== "absolute") {
    // Anime absolute-numbering path: retry with the absolute episode number.
    const absolute = await fetchSkipDb(env, opts.imdbId, 1, episode, opts.durationSeconds);
    if (absolute.segments.length > 0) return absolute;
  }

  if (result.segments.length === 0) {
    const intro = await fetchIntroDb(env, opts.imdbId, season, episode);
    if (intro.length > 0) return { segments: intro, introLengthEstimateMs: null };
  }

  if (result.segments.length === 0 && result.introLengthEstimateMs) {
    const seconds = msToSeconds(result.introLengthEstimateMs);
    return {
      segments: [{ type: "intro", startSeconds: 0, endSeconds: seconds, source: "skipdb_estimate" }],
      introLengthEstimateMs: result.introLengthEstimateMs,
    };
  }
  return result;
}

// ------------------------------------------------------------------ scene segments (UPDATE 3d)

export interface SceneSegment {
  start_ms: number;
  end_ms: number;
  category: "nudity" | "sex" | "gore" | "violence" | "drugs" | "profanity" | "filler";
  source: "getskipit" | "sceneskipper" | "skipdb";
  confidence: number;
  added_at: number;
}

export function normalizeSceneSegments(raw: unknown): SceneSegment[] {
  if (!Array.isArray(raw)) return [];
  const out: SceneSegment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const s = item as Record<string, unknown>;
    const start = Number(s.start_ms ?? s.startMs);
    const end = Number(s.end_ms ?? s.endMs);
    const category = String(s.category ?? "");
    const source = String(s.source ?? "");
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    if (!/^(nudity|sex|gore|violence|drugs|profanity|filler)$/.test(category)) continue;
    if (!/^(getskipit|sceneskipper|skipdb)$/.test(source)) continue;
    out.push({
      start_ms: start,
      end_ms: end,
      category: category as SceneSegment["category"],
      source: source as SceneSegment["source"],
      confidence: Math.min(Math.max(Number(s.confidence) || 0, 0), 1),
      added_at: Number(s.added_at) || Date.now(),
    });
  }
  return out.slice(0, 500);
}

export function scenesKey(imdbId: string): string {
  return `v1:scenes:${imdbId}`;
}
