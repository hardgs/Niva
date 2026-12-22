// External metadata resolution (UPDATE 1d / 3f / 5a), all cached in the D1 kv
// table via the UPDATE 4 cache layer:
//
//  - IMDb Suggestion (keyless) — canonical tt… ids + alternate titles (aliases).
//  - OMDb (Worker secret OMDB_API_KEY) — MPAA rating, genres, director, cast,
//    runtime. Powers fingerprints (UPDATE 5) and the MPAA hard gate.
//  - IMDb Parents Guide via imdbapi.dev (keyless) — hard gate for Kids/Moral.
//    v12: the upstream no longer resolves (see lib/catalog.ts) — successes
//    cache 24 h, failures now negative-cache only 1 h (see fetchParentsGuide).
//  - Screenwise (keyless) — safe / wholesome / recommendedAge scores.
//
// Failures return null (never throw past the caller) so gates can fail closed.

import type { Env } from "../env";
import { getOrFetch } from "./cache";
import { kvGet, kvPut } from "./kv";

const IMDB_SUGGESTION = "https://v3.sg.media-imdb.com/suggestion/x";
const OMDB = "https://www.omdbapi.com";
const PARENTS = "https://imdbapi.dev/imdbapi/titles";
const SCREENWISE = "https://api.screenwise.ai/api/v1/media/search";

// ------------------------------------------------------------------ IMDb Suggestion

export interface ImdbSuggestion {
  imdbId: string;
  title: string;
  year: number;
  kind: "movie" | "series" | "other";
  aliases: string[];
  image?: string;
  /** IMDb popularity rank (lower = more popular). 0 when unknown. */
  rank?: number;
  /** "Bryan Cranston, Aaron Paul" — top-billed cast string. */
  stars: string;
}

interface SuggestionRaw {
  d?: {
    id?: string;
    l?: string;
    y?: number;
    qid?: string;
    s?: string;
    aka?: string;
    rank?: number;
    i?: { imageUrl?: string };
  }[];
}

export async function imdbSuggest(env: Env, query: string, execCtx?: ExecutionContext): Promise<ImdbSuggestion[]> {
  const clean = query.trim().toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, "-").slice(0, 60);
  if (!clean) return [];
  const key = `v1:search:imdb:${clean}`;
  return getOrFetch(
    env,
    key,
    86400,
    async () => {
      try {
        const res = await fetch(`${IMDB_SUGGESTION}/${encodeURIComponent(clean)}.json`, {
          signal: AbortSignal.timeout(8000),
          headers: { accept: "application/json" },
        });
        if (!res.ok) return [];
        const data = (await res.json()) as SuggestionRaw;
        return (data.d ?? [])
          .filter((d) => d.id?.startsWith("tt") && d.l)
          .slice(0, 10)
          .map((d) => ({
            imdbId: d.id as string,
            title: d.l as string,
            year: Number(d.y ?? 0),
            kind: d.qid === "tvSeries" || d.qid === "tvMiniSeries" ? ("series" as const) : d.qid === "movie" ? ("movie" as const) : ("other" as const),
            aliases: d.aka ? String(d.aka).split(",").map((s) => s.trim()).filter(Boolean) : [],
            // v10: the suggestion payload carries the poster — surface it so
            // the search page and catalog pages can show real artwork.
            image: d.i?.imageUrl ?? undefined,
            rank: Number(d.rank ?? 0),
            stars: d.s ?? "",
          }));
      } catch {
        return [];
      }
    },
    { swr: true, waitUntil: execCtx ? (p) => execCtx.waitUntil(p) : undefined },
  );
}

// ------------------------------------------------------------------ OMDb (MPAA + fingerprint data)

export interface TitleMeta {
  mpaa: string; // "R", "PG-13", "G", "PG", "NC-17", "Unrated", ...
  genres: string[];
  director: string;
  cast: string[];
  runtimeMinutes: number;
  imdbRating: number;
  plot: string;
  /** OMDb reports this for series ("9", "12", ...). 0 for movies / unknown. */
  totalSeasonsHint: number;
}

export async function fetchTitleMeta(env: Env, imdbId: string, execCtx?: ExecutionContext): Promise<TitleMeta | null> {
  if (!env.OMDB_API_KEY || !/^tt\d+$/.test(imdbId)) return null;
  return getOrFetch(
    env,
    `v1:title:${imdbId}`,
    86400,
    async () => {
      try {
        const res = await fetch(
          `${OMDB}/?apikey=${encodeURIComponent(env.OMDB_API_KEY as string)}&i=${encodeURIComponent(imdbId)}&plot=short`,
          { signal: AbortSignal.timeout(8000) },
        );
        if (!res.ok) return null;
        const d = (await res.json()) as Record<string, string>;
        if (d.Response === "False") return null;
        const runtime = /^(\d+) min$/.exec(d.Runtime ?? "");
        return {
          mpaa: (d.Rated ?? "Unrated").slice(0, 12),
          genres: (d.Genre ?? "").split(",").map((g) => g.trim()).filter(Boolean),
          director: (d.Director ?? "").split(",")[0]?.trim() ?? "",
          cast: (d.Actors ?? "").split(",").map((c) => c.trim()).filter(Boolean).slice(0, 8),
          runtimeMinutes: runtime ? Number(runtime[1]) : 0,
          imdbRating: Number(d.imdbRating) || 0,
          plot: (d.Plot ?? "").slice(0, 500),
          totalSeasonsHint: Number(d.totalSeasons) || 0,
        } satisfies TitleMeta;
      } catch {
        return null;
      }
    },
    { swr: true, waitUntil: execCtx ? (p) => execCtx.waitUntil(p) : undefined },
  );
}

// ------------------------------------------------------------------ Parents Guide

export type AdvisorySeverity = "none" | "mild" | "moderate" | "severe" | "unknown";

export interface ParentsGuide {
  nuditySeverity: AdvisorySeverity;
  goreAdvisory: boolean;
  /** Per-category severity; a category the upstream did not report stays
   *  "unknown" (absence of a report is not proof of "none"). */
  categories: Record<string, AdvisorySeverity>;
  /** Where the advisory data came from. */
  source: "imdb-parents-guide";
}

const SEVERITY_ORDER = ["none", "mild", "moderate", "severe"];
const GUIDE_CATEGORIES = ["nudity", "sex", "violence", "gore", "language", "drugs", "frightening"] as const;

function guideCategory(label: string): (typeof GUIDE_CATEGORIES)[number] | null {
  if (label.includes("nudit")) return "nudity";
  if (label.includes("sex")) return "sex";
  if (label.includes("gore") || label.includes("blood")) return "gore";
  if (label.includes("violen")) return "violence";
  if (label.includes("language") || label.includes("profan")) return "language";
  if (label.includes("drug") || label.includes("substance") || label.includes("alcohol") || label.includes("smok")) return "drugs";
  if (label.includes("fright") || label.includes("intense")) return "frightening";
  return null;
}

export function parseParentsGuide(data: unknown): ParentsGuide {
  const categories: Record<string, AdvisorySeverity> = {};
  for (const c of GUIDE_CATEGORIES) categories[c] = "unknown";
  const out: ParentsGuide = {
    nuditySeverity: "unknown",
    goreAdvisory: false,
    categories,
    source: "imdb-parents-guide",
  };
  if (!data || typeof data !== "object") return out;
  const obj = data as Record<string, unknown>;
  const items = (Array.isArray(obj.items) ? obj.items : []) as Record<string, unknown>[];
  for (const item of items) {
    const label = String(item.label ?? item.title ?? "").toLowerCase();
    const severity = String(item.severity ?? item.status ?? "").toLowerCase();
    const rank = SEVERITY_ORDER.indexOf(severity as (typeof SEVERITY_ORDER)[number]);
    if (rank < 0) continue;
    const cat = guideCategory(label);
    if (cat) {
      const current = categories[cat];
      const currentRank = SEVERITY_ORDER.indexOf(current as (typeof SEVERITY_ORDER)[number]);
      if (current === "unknown" || rank > currentRank) categories[cat] = severity as AdvisorySeverity;
    }
  }
  out.nuditySeverity = (categories.nudity ?? "unknown") as AdvisorySeverity;
  const goreRank = categories.gore === "unknown" ? -1 : SEVERITY_ORDER.indexOf(categories.gore as (typeof SEVERITY_ORDER)[number]);
  const violRank = categories.violence === "unknown" ? -1 : SEVERITY_ORDER.indexOf(categories.violence as (typeof SEVERITY_ORDER)[number]);
  const frightRank = categories.frightening === "unknown" ? -1 : SEVERITY_ORDER.indexOf(categories.frightening as (typeof SEVERITY_ORDER)[number]);
  // Legacy flag: any graphic gore OR moderate+ gore/violence/frightening.
  out.goreAdvisory = goreRank >= 2 || violRank >= 2 || frightRank >= 2;
  return out;
}

async function fetchParentsUpstream(imdbId: string): Promise<ParentsGuide | null> {
  try {
    const res = await fetch(`${PARENTS}/${encodeURIComponent(imdbId)}/parentsGuide`, {
      signal: AbortSignal.timeout(8000),
      headers: { accept: "application/json" },
    });
    if (!res.ok) return null;
    return parseParentsGuide(await res.json());
  } catch {
    return null;
  }
}

export async function fetchParentsGuide(env: Env, imdbId: string, execCtx?: ExecutionContext): Promise<ParentsGuide | null> {
  if (!/^tt\d+$/.test(imdbId)) return null;
  // v12 fix: the PARENTS upstream (imdbapi.dev — documented dead in
  // lib/catalog.ts) failed for every title, and getOrFetch negative-cached
  // each null under the same 24 h TTL as successes — one dead domain pinned
  // every title's gate shut for a day. Successes still cache 24 h; failures
  // now get a dedicated 1 h negative-cache key, so the upstream is re-probed
  // hourly (gate.ts fails OPEN on missing parents data for standard profiles).
  const miss = await kvGet<boolean>(env, `v1:parents-miss:${imdbId}`);
  if (miss === true) return null;
  return getOrFetch<ParentsGuide | null>(
    env,
    `v1:parents:${imdbId}`,
    86400,
    async () => {
      const guide = await fetchParentsUpstream(imdbId);
      if (guide === null) {
        // Mark the failure for 1 h. Throwing keeps this 24 h key EMPTY —
        // caching the null here would re-pin the failure for a full day.
        await kvPut(env, `v1:parents-miss:${imdbId}`, true, { ttlSeconds: 3600 }).catch(() => {});
        throw new Error("parents-guide upstream failed");
      }
      return guide;
    },
    { swr: true, waitUntil: execCtx ? (p) => execCtx.waitUntil(p) : undefined },
  ).catch(() => null);
}

// ------------------------------------------------------------------ Screenwise

export interface ScreenwiseScores {
  safe: number;          // 0–100
  wholesome: number;     // 0–100
  recommendedAge: number;
}

export function parseScreenwise(data: unknown): ScreenwiseScores | null {
  if (!data || typeof data !== "object") return null;
  const obj = data as Record<string, unknown>;
  const pick = (k: string): number => {
    const v = obj[k];
    return typeof v === "number" ? v : Number(v ?? NaN);
  };
  const safe = pick("safe");
  const wholesome = pick("wholesome");
  if (!Number.isFinite(safe) && !Number.isFinite(wholesome)) return null;
  return {
    safe: Number.isFinite(safe) ? safe : -1,
    wholesome: Number.isFinite(wholesome) ? wholesome : -1,
    recommendedAge: pick("recommendedAge") || pick("recommended_age") || 18,
  };
}

export async function fetchScreenwise(env: Env, imdbId: string, execCtx?: ExecutionContext): Promise<ScreenwiseScores | null> {
  if (!/^tt\d+$/.test(imdbId)) return null;
  return getOrFetch(
    env,
    `v1:screenwise:${imdbId}`,
    86400,
    async () => {
      try {
        const res = await fetch(`${SCREENWISE}?imdb_id=${encodeURIComponent(imdbId)}`, {
          signal: AbortSignal.timeout(8000),
          headers: { accept: "application/json" },
        });
        if (!res.ok) return null;
        return parseScreenwise(await res.json());
      } catch {
        return null;
      }
    },
    { swr: true, waitUntil: execCtx ? (p) => execCtx.waitUntil(p) : undefined },
  );
}

// ------------------------------------------------------------------ transliteration (UPDATE 1d)

/** Unicode NFKD + strip diacritics for index comparison. Intl.Segmenter where
 *  available, regex fallback — same output either way. */
export function foldDiacritics(input: string): string {
  const normalized = input.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  return normalized.toLowerCase();
}
