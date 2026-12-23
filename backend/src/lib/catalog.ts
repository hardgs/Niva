// The IMDb-driven catalog (v10) — the product core:
//
//   The library is the WHOLE IMDb universe, not just what has been downloaded.
//   A title exists (with a poster, details, seasons, episodes) even when it
//   has no torrent and no source at all. Torrents are searched ONLY when the
//   user presses play — and the user picks the release.
//
// Three data layers, all keyless:
//   1. catalog-seed.json — 102 titles verified live against IMDb's public
//      suggestion API at build time (scripts/build-catalog-seed.mjs). Powers
//      the home rows (vitrin / new / best movies / best series / best
//      animation) with ZERO upstream calls at request time.
//   2. IMDb suggestion API — per-id / per-query lookups, D1-cached (24 h).
//   3. TVMaze (series episodes) + OMDb (plot/genres/mpaa when OMDB_API_KEY is
//      set) — fetched per catalog title, D1-cached (24 h).
//
// imdbapi.dev was removed: the domain no longer resolves, so the parents-guide
// fetcher was dead weight (its callers already treat null as fail-closed).

import seedJson from "./catalog-seed.json";
import { ConnectError } from "../http";
import { getOrFetch } from "./cache";
import { fetchTitleMeta } from "./meta";
import {
  tmdbEnabled,
  tmdbFindByImdb,
  tmdbMovieDetails,
  tmdbTvDetails,
  tmdbTvAllSeasons,
  tmdbImage,
  type NormalizedMeta,
} from "./tmdb";
import type { Env } from "../env";

export interface CatalogItem {
  imdbId: string;
  title: string;
  year: number;
  kind: "movie" | "series" | "other";
  poster: string;
  posterFull: string;
  stars: string;
  rank: number;
  rows: string[];
}

const SEED = seedJson as { schema: string; count: number; titles: CatalogItem[] };

// ------------------------------------------------------------------ home rows

export interface CatalogRow {
  id: string;
  title: string;
  items: CatalogItem[];
}

const ROW_LABELS: Record<string, string> = {
  vitrin: "Vitrin",
  new: "New movies & shows",
  best_movies: "Best movies",
  best_series: "Best series",
  best_animation: "Best animation",
};

function inSeedRow(row: string): CatalogItem[] {
  return SEED.titles.filter((t) => t.rows.includes(row));
}

/** v15: seed lookup by IMDb id — lets ListWanted enrich "My list" tiles with
 *  poster artwork + kind without a single extra upstream call. */
export function seedByImdb(imdbId: string): CatalogItem | null {
  return SEED.titles.find((t) => t.imdbId === imdbId) ?? null;
}

/** v49: first N verified seed titles (poster-complete) — the onboarding
 *  fallback when TMDB is not configured, so taste discovery always works. */
export function seedCatalogTitles(n: number): CatalogItem[] {
  const preferred = ["vitrin", "best_movies", "best_series", "best_animation", "new"];
  const seen = new Set<string>();
  const out: CatalogItem[] = [];
  for (const row of preferred) {
    for (const t of inSeedRow(row)) {
      if (seen.has(t.imdbId)) continue;
      seen.add(t.imdbId);
      out.push(t);
      if (out.length >= n) return out;
    }
  }
  return out;
}

/** Deterministic day rotation: the same list for everyone today, a different
 *  order tomorrow — the shelf feels alive without any user data. */
function rotate(list: CatalogItem[], salt: string): CatalogItem[] {
  const day = Math.floor(Date.now() / 86400_000);
  let acc = 0;
  for (const ch of `${salt}:${day}`) acc = (acc * 31 + ch.charCodeAt(0)) >>> 0;
  const k = list.length ? acc % list.length : 0;
  return [...list.slice(k), ...list.slice(0, k)];
}

/** GET home rows. v49: the third row is honestly labelled — it only says
 *  "Recommended for you" when a REAL personalized shelf is injected on top
 *  (api-catalog.ts BrowseCatalog, snapshot-backed). Without personalization
 *  data it keeps the honest "Popular picks" label and the day rotation. */
export function buildCatalogRows(env: Env, profileId: string): CatalogRow[] {
  void profileId; // legacy signature kept — personalization happens in the RPC
  const rows: CatalogRow[] = [
    { id: "vitrin", title: ROW_LABELS.vitrin, items: inSeedRow("vitrin") },
    { id: "new", title: ROW_LABELS.new, items: rotate(inSeedRow("new"), "new") },
    {
      id: "recommended",
      title: "Popular picks",
      items: rotate([...inSeedRow("best_movies"), ...inSeedRow("best_series")], `pop:${Math.floor(Date.now() / 86400_000)}`).slice(0, 18),
    },
    { id: "best_movies", title: ROW_LABELS.best_movies, items: inSeedRow("best_movies") },
    { id: "best_series", title: ROW_LABELS.best_series, items: inSeedRow("best_series") },
    { id: "best_animation", title: ROW_LABELS.best_animation, items: inSeedRow("best_animation") },
  ];
  void env;
  return rows.map((r) => ({ ...r, items: r.items.slice(0, 20) }));
}

// ------------------------------------------------------------------ title details

export interface CatalogEpisode {
  episode: number;
  name: string;
  airdate: string;
  runtimeMinutes: number;
  rating: number;
  image: string;
  // v15: the original (~680px) TVMaze still — the hi-DPI srcset partner of
  // `image` (medium, ~210px). Empty when only one still exists (or OMDb).
  imageFull: string;
  summary: string;
  season: number;
}

export interface CatalogSeason {
  season: number;
  episodes: CatalogEpisode[];
}

export interface CatalogDetails {
  imdbId: string;
  title: string;
  year: number;
  kind: string;
  poster: string;
  posterFull: string;
  backdrop: string;
  stars: string;
  rank: number;
  // OMDb extras (null-safe when OMDB_API_KEY is not configured):
  plot: string;
  genres: string[];
  runtimeMinutes: number;
  mpaa: string;
  imdbRating: number;
  director: string;
  cast: string[];
  // TVMaze extras (series only):
  totalSeasons: number;
  seasons: CatalogSeason[];
  status: string;
  lastAirDate: string;
  nextAirDate: string;
}

interface TvmazeShow {
  id: number;
  name: string;
  externals?: { imdb?: string | null };
  image?: { original?: string; medium?: string } | null;
}

interface TvmazeEpisode {
  season: number;
  number: number | null;
  name: string;
  airdate: string;
  runtime: number | null;
  rating?: { average?: number | null };
  image?: { original?: string; medium?: string } | null;
  summary?: string | null;
}

function stripHtml(s: string | null | undefined): string {
  return String(s ?? "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim().slice(0, 400);
}

/** TVMaze show for an IMDb id (search by name + externals.imdb match). */
async function tvmazeFindShow(title: string, imdbId: string): Promise<TvmazeShow | null> {
  // Direct IMDb-id lookup first; name search is only the fallback.
  const direct = await fetch(`https://api.tvmaze.com/lookup/shows?imdb=${imdbId}`, {
    signal: AbortSignal.timeout(8000),
  });
  if (direct.ok) {
    const show = (await direct.json().catch(() => null)) as TvmazeShow | null;
    if (show?.id) return show;
  }
  const res = await fetch(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(title)}`, {
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return null;
  const data = (await res.json().catch(() => [])) as { show: TvmazeShow }[];
  const found = (data ?? []).map((x) => x.show).filter(Boolean);
  return found.find((s) => s.externals?.imdb === imdbId) ?? null;
}

/** Fetch + group all episodes of a TVMaze show. */
async function tvmazeSeasons(showId: number): Promise<CatalogSeason[]> {
  const res = await fetch(`https://api.tvmaze.com/shows/${showId}/episodes?specials=0`, {
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return [];
  const eps = ((await res.json().catch(() => [])) as TvmazeEpisode[]) ?? [];
  const bySeason = new Map<number, CatalogEpisode[]>();
  for (const e of eps) {
    if (e.number == null) continue; // specials excluded
    const list = bySeason.get(e.season) ?? [];
    list.push({
      episode: e.number,
      name: e.name || `Episode ${e.number}`,
      airdate: e.airdate ?? "",
      runtimeMinutes: Number(e.runtime ?? 0),
      rating: Number(e.rating?.average ?? 0),
      // v15 thumbnail choosing: medium stays the compact-row source; the
      // original still rides along as imageFull for hi-DPI srcset picks.
      image: e.image?.medium ?? e.image?.original ?? "",
      imageFull: e.image?.original ?? "",
      summary: stripHtml(e.summary),
      season: e.season,
    });
  }
  return [...bySeason.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([season, episodes]) => ({ season, episodes: episodes.sort((a, b) => a.episode - b.episode) }));
}

/** OMDb fallback for shows TVMaze doesn't know. */
async function omdbSeasons(env: Env, imdbId: string, hint: number): Promise<CatalogSeason[]> {
  if (!env.OMDB_API_KEY) return [];
  const out: CatalogSeason[] = [];
  for (let n = 1; n <= Math.min(hint || 1, 30); n++) {
    const res = await fetch(
      `https://www.omdbapi.com/?apikey=${encodeURIComponent(env.OMDB_API_KEY)}&i=${imdbId}&Season=${n}`,
      { signal: AbortSignal.timeout(8000) },
    );
    const data = (await res.json().catch(() => ({}))) as {
      Episodes?: { Title: string; Released: string; Episode: string; imdbRating: string }[];
    };
    const episodes = (data.Episodes ?? []).map((e) => ({
      episode: Number(e.Episode),
      name: e.Title,
      airdate: e.Released === "N/A" ? "" : e.Released,
      runtimeMinutes: 0,
      rating: Number(e.imdbRating) || 0,
      image: "",
      imageFull: "",
      summary: "",
      season: n,
    }));
    if (episodes.length) out.push({ season: n, episodes });
  }
  return out;
}

const SUGGEST_BY_ID = "https://v3.sg.media-imdb.com/suggestion/t";

interface SuggestionHit {
  id: string;
  l: string;
  y?: number;
  qid?: string;
  rank?: number;
  s?: string;
  i?: { imageUrl?: string };
}

/** IMDb suggestion lookup by tt-id (the keyless resolver). */
async function imdbById(imdbId: string): Promise<SuggestionHit | null> {
  const res = await fetch(`${SUGGEST_BY_ID}/${encodeURIComponent(imdbId)}.json`, {
    signal: AbortSignal.timeout(8000),
    headers: { accept: "application/json" },
  });
  if (!res.ok) return null;
  const data = (await res.json().catch(() => ({ d: [] }))) as { d?: SuggestionHit[] };
  return (data.d ?? []).find((x) => x.id === imdbId) ?? null;
}

/** Full catalog details for one IMDb title, D1-cached 24 h (SWR). */
export async function getCatalogDetails(
  env: Env,
  imdbId: string,
  execCtx?: ExecutionContext,
): Promise<CatalogDetails> {
  if (!/^tt\d+$/.test(imdbId)) throw new ConnectError("invalid_argument", "imdbId must look like tt0903747");
  const details = await getOrFetch<CatalogDetails | null>(
    env,
    `v2:catalog:${imdbId}`,
    86400,
    async (): Promise<CatalogDetails | null> => {
      // TMDB primary path — richer metadata (posters, backdrops, episode
      // stills, airing dates, ratings). Falls through to the keyless path on
      // any failure so the catalog never depends on TMDB being configured.
      if (tmdbEnabled(env)) {
        try {
          const found = await tmdbFindByImdb(env, imdbId);
          const isTv = !!found?.tv && !found?.movie;
          const tmdbId = isTv ? (found?.tv ?? null) : (found?.movie ?? found?.tv ?? null);
          if (tmdbId) {
            const meta = isTv
              ? await tmdbTvDetails(env, tmdbId)
              : await tmdbMovieDetails(env, tmdbId);
            if (meta) {
              const kind = isTv ? "series" : "movie";
              let seasons: CatalogSeason[] = [];
              let totalSeasons = meta.totalSeasons;
              if (kind === "series" && meta.totalSeasons > 0) {
                const tmdbSeasons = await tmdbTvAllSeasons(env, meta.tmdbId, meta.totalSeasons);
                seasons = tmdbSeasons.map((s) => ({
                  season: s.season,
                  episodes: s.episodes.map((e) => ({
                    episode: e.episode,
                    name: e.name,
                    airdate: e.airdate,
                    runtimeMinutes: e.runtime,
                    rating: e.rating,
                    image: tmdbImage(e.stillPath, "w300"),
                    imageFull: tmdbImage(e.stillPath, "original"),
                    summary: e.overview,
                    season: e.season,
                  })),
                }));
                totalSeasons = seasons.length || totalSeasons;
              }
              const details: CatalogDetails = {
                imdbId,
                title: meta.title,
                year: meta.year,
                kind,
                poster: tmdbImage(meta.posterPath, "w342"),
                posterFull: tmdbImage(meta.posterPath, "original"),
                backdrop: tmdbImage(meta.backdropPath, "w1280"),
                stars: meta.cast.map((c) => c.name).slice(0, 4).join(", "),
                rank: Math.round(meta.votes),
                plot: meta.overview,
                genres: meta.genres.map((g) => g.name),
                runtimeMinutes: meta.runtimeMinutes,
                mpaa: meta.mpaa,
                imdbRating: meta.rating,
                director: meta.director || meta.creators.map((c) => c.name).join(", "),
                cast: meta.cast.map((c) => c.name),
                totalSeasons,
                seasons,
                status: meta.status,
                lastAirDate: meta.lastEpisodeAirDate,
                nextAirDate: meta.nextEpisodeAirDate,
              };
              return details;
            }
          }
        } catch {
          /* fall through to keyless path */
        }
      }

      const hit = await imdbById(imdbId);
      if (!hit) return null;
      const kind = hit.qid === "tvSeries" || hit.qid === "tvMiniSeries" ? "series" : hit.qid === "movie" ? "movie" : "other";
      const poster = hit.i?.imageUrl ?? "";
      const meta = await fetchTitleMeta(env, imdbId).catch(() => null);

      let seasons: CatalogSeason[] = [];
      let totalSeasons = 0;
      if (kind === "series") {
        try {
          const show = await tvmazeFindShow(hit.l, imdbId);
          if (show) {
            seasons = await tvmazeSeasons(show.id);
            totalSeasons = seasons.length;
          }
        } catch {
          /* TVMaze unreachable — the page still renders, just without episodes */
        }
      }
      if (kind === "series" && !seasons.length) {
        seasons = await omdbSeasons(env, imdbId, meta?.totalSeasonsHint ?? 0).catch(() => []);
        totalSeasons = seasons.length;
      }
      if (kind === "series" && !totalSeasons && meta?.totalSeasonsHint) {
        totalSeasons = meta.totalSeasonsHint;
      }

      const details: CatalogDetails = {
        imdbId,
        title: hit.l,
        year: Number(hit.y ?? 0),
        kind,
        poster: poster.replace(/\._V1_\.jpg$/, "._V1_QL75_UX420_.jpg"),
        posterFull: poster,
        backdrop: "",
        stars: hit.s ?? "",
        rank: Number(hit.rank ?? 0),
        plot: meta?.plot ?? "",
        genres: meta?.genres ?? [],
        runtimeMinutes: meta?.runtimeMinutes ?? 0,
        mpaa: meta?.mpaa ?? "",
        imdbRating: meta?.imdbRating ?? 0,
        director: meta?.director ?? "",
        cast: meta?.cast ?? [],
        totalSeasons,
        seasons,
        status: "",
        lastAirDate: "",
        nextAirDate: "",
      };
      return details;
    },
    { swr: true, waitUntil: execCtx ? (p) => execCtx.waitUntil(p) : undefined },
  );
  if (!details) throw new ConnectError("not_found", "unknown IMDb title (no suggestion hit)");
  return details;
}
