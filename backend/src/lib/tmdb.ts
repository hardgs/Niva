// TMDB — the PRIMARY metadata provider (v49).
//
// Replaces OMDb as the source of recommendation fingerprints and ordinary
// title metadata. OMDb remains an OPTIONAL fallback (lib/meta.ts) for
// deployments without a TMDB token — the app must work without either, it
// just gets richer metadata with TMDB.
//
// Auth: the official TMDB API v3 Read Access Token (Bearer) — Worker secret
// `TMDB_API_READ_ACCESS_TOKEN`. Never exposed to the frontend, never logged.
//
// Every call is cached through the v49 two-tier cache (real KV + D1 mirror,
// SWR) with versioned `v2:tmdb:*` keys. TTLs are deliberately long: TMDB
// metadata changes rarely, KV writes are precious on the Free plan.
//
// Free-plan discipline:
//  - no fetch loops inside request paths (candidates come preloaded),
//  - bounded concurrency helpers live in recs/, not here,
//  - upstream 429 → UpstreamRateLimited → the cache layer serves stale.

import type { Env } from "../env";
import { getOrFetch, UpstreamRateLimited } from "./cache";
import { metricTmdbCall, metricTmdbError } from "./metrics";

const API = "https://api.themoviedb.org/3";
const IMAGES = "https://image.tmdb.org/t/p";

export type TmdbKind = "movie" | "tv";

export interface EntityRef {
  id: string;
  name: string;
}

export interface NormalizedMeta {
  tmdbId: number;
  tmdbType: TmdbKind;
  imdbId: string | null;
  title: string;
  originalTitle: string;
  year: number;
  kind: "movie" | "tv";
  genres: EntityRef[];
  keywords: EntityRef[];
  director: string;
  directors: EntityRef[];
  creators: EntityRef[];
  cast: EntityRef[];
  lang: string;
  runtimeMinutes: number;
  countries: string[];
  rating: number;
  votes: number;
  posterPath: string;
  backdropPath: string;
  overview: string;
  mpaa: string;
  totalSeasons: number;
  status: string;
  lastEpisodeAirDate: string;
  nextEpisodeAirDate: string;
}

export function tmdbEnabled(env: Env): boolean {
  const t = env.TMDB_API_READ_ACCESS_TOKEN;
  const k = env.TMDB_API_KEY;
  return (typeof t === "string" && t.length > 10) || (typeof k === "string" && k.length > 10);
}

// ------------------------------------------------------------------ raw fetch

type TmdbParams = Record<string, string | number | undefined>;

async function tmdbFetch<T>(env: Env, path: string, params: TmdbParams = {}): Promise<T | null> {
  const token = env.TMDB_API_READ_ACCESS_TOKEN;
  const key = env.TMDB_API_KEY;
  if (!token && !key) return null;
  const url = new URL(`${API}${path}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  }
  url.searchParams.set("language", String(params.language ?? "en-US"));
  if (key && !token) url.searchParams.set("api_key", key);
  metricTmdbCall(env); // sampled — Free-plan upstream budget visibility
  let res: Response;
  try {
    res = await fetch(url.toString(), {
      headers: token ? { accept: "application/json", authorization: `Bearer ${token}` } : { accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    metricTmdbError(env);
    return null; // network error — caller degrades gracefully
  }
  if (res.status === 429) {
    metricTmdbError(env);
    throw new UpstreamRateLimited("tmdb rate limited", Number(res.headers.get("retry-after") ?? 5));
  }
  if (!res.ok) return null;
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ images

export type PosterSize = "w154" | "w185" | "w342" | "w500" | "w780" | "original";
export type BackdropSize = "w780" | "w1280" | "original";

/** CDN-friendly TMDB image URL (browsers cache these directly from TMDB's
 *  CDN — Niva never proxies image bytes through the Worker). */
export function tmdbImage(path: string | null | undefined, size: string = "w342"): string {
  if (!path) return "";
  return `${IMAGES}/${size}${path.startsWith("/") ? path : `/${path}`}`;
}

// ------------------------------------------------------------------ details

interface TmdbGenre { id: number; name: string }
interface TmdbKeyword { id: number; name: string }
interface TmdbCrew { id: number; name: string; job?: string; department?: string }
interface TmdbCastMember { id: number; name: string; order?: number; character?: string }

interface TmdbMovieRaw {
  id: number;
  title: string;
  original_title: string;
  release_date?: string;
  genres?: TmdbGenre[];
  runtime?: number;
  original_language?: string;
  production_countries?: { iso_3166_1: string; name: string }[];
  vote_average?: number;
  vote_count?: number;
  poster_path?: string | null;
  backdrop_path?: string | null;
  overview?: string;
  imdb_id?: string | null;
  keywords?: { keywords?: TmdbKeyword[] };
  credits?: { crew?: TmdbCrew[]; cast?: TmdbCastMember[] };
  release_dates?: {
    results?: {
      iso_3166_1: string;
      release_dates: { certification: string; type?: number }[];
    }[];
  };
}

interface TmdbTvRaw {
  id: number;
  name: string;
  original_name: string;
  first_air_date?: string;
  genres?: TmdbGenre[];
  episode_run_time?: number[];
  original_language?: string;
  production_countries?: { iso_3166_1: string; name: string }[];
  vote_average?: number;
  vote_count?: number;
  poster_path?: string | null;
  backdrop_path?: string | null;
  overview?: string;
  external_ids?: { imdb_id?: string | null };
  keywords?: { results?: TmdbKeyword[] };
  credits?: { crew?: TmdbCrew[]; cast?: TmdbCastMember[] };
  created_by?: { id: number; name: string }[];
  number_of_seasons?: number;
  status?: string;
  content_ratings?: {
    results?: { iso_3166_1: string; rating: string }[];
  };
  last_episode_to_air?: { air_date?: string; name?: string; season_number?: number; episode_number?: number; still_path?: string | null } | null;
  next_episode_to_air?: { air_date?: string; name?: string; season_number?: number; episode_number?: number; still_path?: string | null } | null;
}

/** US certification from movie release_dates (type 3 = theatrical). */
function mpaaFromReleaseDates(dates: TmdbMovieRaw["release_dates"]): string {
  const us = (dates?.results ?? []).find((r) => r.iso_3166_1 === "US");
  if (!us) return "";
  const cert = us.release_dates.find((d) => d.certification)?.certification ?? "";
  return cert.toUpperCase();
}

/** US TV rating (TV-MA, TV-14…). Mapped into the MPAA-ish scale the gate uses. */
export function tvCertToMpaa(rating: string): string {
  const map: Record<string, string> = {
    "TV-Y": "G", "TV-Y7": "G", "TV-G": "G",
    "TV-PG": "PG",
    "TV-14": "PG-13",
    "TV-MA": "R",
  };
  return map[rating.toUpperCase()] ?? "";
}

const ref = (x: { id: number; name: string }): EntityRef => ({ id: String(x.id), name: x.name });

export function normalizeMovie(d: TmdbMovieRaw): NormalizedMeta {
  const year = Number((d.release_date ?? "").slice(0, 4)) || 0;
  const crew = d.credits?.crew ?? [];
  const directors = crew
    .filter((c) => c.job === "Director" || c.department === "Directing" && c.job === "Director")
    .map((c) => ({ id: String(c.id), name: c.name }));
  const seenDirector = new Set<string>();
  const uniqueDirectors = directors.filter((d0) => (seenDirector.has(d0.id) ? false : (seenDirector.add(d0.id), true)));
  return {
    tmdbId: d.id,
    tmdbType: "movie",
    imdbId: d.imdb_id ?? null,
    title: d.title ?? "",
    originalTitle: d.original_title ?? "",
    year,
    kind: "movie",
    genres: (d.genres ?? []).map(ref),
    keywords: (d.keywords?.keywords ?? []).map(ref),
    director: uniqueDirectors[0]?.name ?? "",
    directors: uniqueDirectors.slice(0, 3),
    creators: [],
    cast: (d.credits?.cast ?? []).slice(0, 10).map((c) => ({ id: String(c.id), name: c.name })),
    lang: d.original_language ?? "",
    runtimeMinutes: Number(d.runtime ?? 0),
    countries: (d.production_countries ?? []).map((c) => c.iso_3166_1),
    rating: Number(d.vote_average ?? 0),
    votes: Number(d.vote_count ?? 0),
    posterPath: d.poster_path ?? "",
    backdropPath: d.backdrop_path ?? "",
    overview: (d.overview ?? "").slice(0, 600),
    mpaa: mpaaFromReleaseDates(d.release_dates) || "Unrated",
    totalSeasons: 0,
    status: "Released",
    lastEpisodeAirDate: "",
    nextEpisodeAirDate: "",
  };
}

export function normalizeTv(d: TmdbTvRaw): NormalizedMeta {
  const year = Number((d.first_air_date ?? "").slice(0, 4)) || 0;
  return {
    tmdbId: d.id,
    tmdbType: "tv",
    imdbId: d.external_ids?.imdb_id ?? null,
    title: d.name ?? "",
    originalTitle: d.original_name ?? "",
    year,
    kind: "tv",
    genres: (d.genres ?? []).map(ref),
    keywords: (d.keywords?.results ?? []).map(ref),
    director: "",
    directors: [],
    creators: (d.created_by ?? []).map((c) => ({ id: String(c.id), name: c.name })),
    cast: (d.credits?.cast ?? []).slice(0, 10).map((c) => ({ id: String(c.id), name: c.name })),
    lang: d.original_language ?? "",
    runtimeMinutes: Number(d.episode_run_time?.[0] ?? 0),
    countries: (d.production_countries ?? []).map((c) => c.iso_3166_1),
    rating: Number(d.vote_average ?? 0),
    votes: Number(d.vote_count ?? 0),
    posterPath: d.poster_path ?? "",
    backdropPath: d.backdrop_path ?? "",
    overview: (d.overview ?? "").slice(0, 600),
    mpaa: tvCertToMpaa((d.content_ratings?.results ?? []).find((r) => r.iso_3166_1 === "US")?.rating ?? "") || "Unrated",
    totalSeasons: Number(d.number_of_seasons ?? 0),
    status: String(d.status ?? ""),
    lastEpisodeAirDate: String(d.last_episode_to_air?.air_date ?? ""),
    nextEpisodeAirDate: String(d.next_episode_to_air?.air_date ?? ""),
  };
}

const DETAILS_TTL = 7 * 86400; // TMDB details are stable — 7 days, SWR

export async function tmdbMovieDetails(env: Env, tmdbId: number, execCtx?: ExecutionContext): Promise<NormalizedMeta | null> {
  if (!tmdbEnabled(env)) return null;
  return getOrFetch<NormalizedMeta | null>(
    env,
    `v2:tmdb:movie:${tmdbId}`,
    DETAILS_TTL,
    async () => {
      const d = await tmdbFetch<TmdbMovieRaw>(env, `/movie/${tmdbId}`, {
        append_to_response: "keywords,credits,external_ids,release_dates",
      });
      return d ? normalizeMovie(d) : null;
    },
    { swr: true, waitUntil: execCtx ? (p) => execCtx.waitUntil(p) : undefined, namespace: "v2:tmdb" },
  );
}

export async function tmdbTvDetails(env: Env, tmdbId: number, execCtx?: ExecutionContext): Promise<NormalizedMeta | null> {
  if (!tmdbEnabled(env)) return null;
  return getOrFetch<NormalizedMeta | null>(
    env,
    `v2:tmdb:tv:${tmdbId}`,
    DETAILS_TTL,
    async () => {
      const d = await tmdbFetch<TmdbTvRaw>(env, `/tv/${tmdbId}`, {
        append_to_response: "keywords,credits,external_ids,content_ratings",
      });
      return d ? normalizeTv(d) : null;
    },
    { swr: true, waitUntil: execCtx ? (p) => execCtx.waitUntil(p) : undefined, namespace: "v2:tmdb" },
  );
}

export async function tmdbDetails(env: Env, tmdbId: number, kind: TmdbKind, execCtx?: ExecutionContext): Promise<NormalizedMeta | null> {
  return kind === "tv" ? tmdbTvDetails(env, tmdbId, execCtx) : tmdbMovieDetails(env, tmdbId, execCtx);
}

// ------------------------------------------------------------------ find / resolve

interface FindRaw {
  movie_results?: { id: number; title: string; release_date?: string }[];
  tv_results?: { id: number; name: string; first_air_date?: string }[];
}

/** IMDb → TMDB id mapping (both kinds). Cached 30 days — mappings never change. */
export async function tmdbFindByImdb(env: Env, imdbId: string, execCtx?: ExecutionContext): Promise<{ movie: number | null; tv: number | null } | null> {
  if (!tmdbEnabled(env) || !/^tt\d+$/.test(imdbId)) return null;
  return getOrFetch<{ movie: number | null; tv: number | null } | null>(
    env,
    `v2:tmdb:find:${imdbId}`,
    30 * 86400,
    async () => {
      const d = await tmdbFetch<FindRaw>(env, `/find/${imdbId}`, { external_source: "imdb_id" });
      if (!d) return null;
      return {
        movie: d.movie_results?.[0]?.id ?? null,
        tv: d.tv_results?.[0]?.id ?? null,
      };
    },
    { swr: true, waitUntil: execCtx ? (p) => execCtx.waitUntil(p) : undefined, namespace: "v2:tmdb" },
  );
}

/** Resolve TMDB ids for a title row. Order: stored tmdb_id → imdb mapping →
 *  text search fallback (name + year). Never title-by-title on hot paths. */
export async function resolveTmdbId(
  env: Env,
  t: { tmdb_id?: number | null; tmdb_type?: string | null; imdb_id?: string | null; name: string; year?: number; kind?: string },
  execCtx?: ExecutionContext,
): Promise<{ id: number; kind: TmdbKind } | null> {
  if (t.tmdb_id && (t.tmdb_type === "movie" || t.tmdb_type === "tv")) {
    return { id: t.tmdb_id, kind: t.tmdb_type as TmdbKind };
  }
  if (t.imdb_id) {
    const found = await tmdbFindByImdb(env, t.imdb_id, execCtx);
    if (found?.movie || found?.tv) {
      const kind: TmdbKind = t.kind === "series" || t.kind === "tv" ? "tv" : "movie";
      const id = kind === "tv" ? (found.tv ?? found.movie) : (found.movie ?? found.tv);
      if (id) return { id, kind };
    }
  }
  // Text-search fallback.
  const query = `${t.name} ${t.year || ""}`.trim();
  const results = await tmdbSearch(env, query, { kind: t.kind === "series" ? "tv" : "movie" });
  const first = results[0];
  if (first && (!t.year || Math.abs(first.year - (t.year ?? 0)) <= 1)) {
    return { id: first.tmdbId, kind: first.kind === "tv" ? "tv" : "movie" };
  }
  return null;
}

// ------------------------------------------------------------------ search

export interface TmdbSearchHit {
  tmdbId: number;
  kind: "movie" | "tv";
  title: string;
  year: number;
  overview: string;
  posterPath: string;
  rating: number;
}

interface SearchRaw {
  results?: {
    id: number;
    title?: string;
    name?: string;
    release_date?: string;
    first_air_date?: string;
    overview?: string;
    poster_path?: string | null;
    vote_average?: number;
    media_type?: string;
  }[];
}

function normalizeHits(d: SearchRaw | null, kind: TmdbKind): TmdbSearchHit[] {
  return (d?.results ?? []).slice(0, 20).map((r) => ({
    tmdbId: r.id,
    kind,
    title: (r.title ?? r.name ?? "") as string,
    year: Number((r.release_date ?? r.first_air_date ?? "").slice(0, 4)) || 0,
    overview: (r.overview ?? "").slice(0, 200),
    posterPath: r.poster_path ?? "",
    rating: Number(r.vote_average ?? 0),
  }));
}

export async function tmdbSearch(
  env: Env,
  query: string,
  opts: { kind?: "movie" | "tv" | "multi"; year?: number; page?: number } = {},
  execCtx?: ExecutionContext,
): Promise<TmdbSearchHit[]> {
  if (!tmdbEnabled(env)) return [];
  const clean = query.trim().slice(0, 80);
  if (!clean) return [];
  const kind = opts.kind ?? "multi";
  return getOrFetch<TmdbSearchHit[]>(
    env,
    `v2:tmdb:search:${kind}:${clean.toLowerCase().replace(/\s+/g, "-")}${opts.year ? `:${opts.year}` : ""}`,
    86400,
    async () => {
      const d = await tmdbFetch<SearchRaw>(env, `/search/${kind}`, { query: clean, page: opts.page ?? 1, year: opts.year });
      const hits = normalizeHits(d, kind === "tv" ? "tv" : "movie");
      return kind === "multi"
        ? (d?.results ?? [])
            .filter((r) => r.media_type === "movie" || r.media_type === "tv")
            .slice(0, 20)
            .map((r) => ({
              tmdbId: r.id,
              kind: (r.media_type === "tv" ? "tv" : "movie") as "movie" | "tv",
              title: (r.title ?? r.name ?? "") as string,
              year: Number((r.release_date ?? r.first_air_date ?? "").slice(0, 4)) || 0,
              overview: (r.overview ?? "").slice(0, 200),
              posterPath: r.poster_path ?? "",
              rating: Number(r.vote_average ?? 0),
            }))
        : hits;
    },
    { swr: true, waitUntil: execCtx ? (p) => execCtx.waitUntil(p) : undefined, namespace: "v2:tmdb" },
  );
}

// ------------------------------------------------------------------ discover

export interface DiscoverOpts {
  kind: TmdbKind;
  genres?: number[];
  keywords?: number[];
  yearFrom?: number;
  yearTo?: number;
  minRating?: number;
  minVotes?: number;
  lang?: string;
  sort?: string;
  page?: number;
}

interface DiscoverRaw {
  results?: {
    id: number;
    title?: string;
    name?: string;
    release_date?: string;
    first_air_date?: string;
    overview?: string;
    poster_path?: string | null;
    backdrop_path?: string | null;
    vote_average?: number;
    vote_count?: number;
  }[];
}

const DISCOVER_TTL = 6 * 3600; // discovery feeds rotate — 6 h keeps them alive

/** Deterministic key from discover options (order-insensitive for arrays). */
function discoverKey(o: DiscoverOpts): string {
  const enc = (a?: number[]) => (a && a.length ? a.slice().sort((x, y) => x - y).join("_") : "-");
  return [
    o.kind,
    enc(o.genres),
    enc(o.keywords),
    o.yearFrom ?? "-",
    o.yearTo ?? "-",
    o.minRating ?? "-",
    o.lang ?? "-",
    o.sort ?? "pop",
    o.page ?? 1,
  ].join("|");
}

export async function tmdbDiscover(env: Env, o: DiscoverOpts, execCtx?: ExecutionContext): Promise<TmdbSearchHit[]> {
  if (!tmdbEnabled(env)) return [];
  const path = o.kind === "tv" ? "/discover/tv" : "/discover/movie";
  const sortMap: Record<string, string> = {
    pop: "popularity.desc",
    rating: o.minVotes ? "vote_average.desc" : "vote_average.desc",
    recent: "primary_release_date.desc",
  };
  const with_sort_by = o.sort && sortMap[o.sort] ? sortMap[o.sort] : "popularity.desc";
  const params: TmdbParams = {
    sort_by: with_sort_by,
    page: o.page ?? 1,
    "vote_count.gte": o.minVotes ?? 50,
    "vote_average.gte": o.minRating,
    with_genres: o.genres?.length ? o.genres.join("|") : undefined,
    with_keywords: o.keywords?.length ? o.keywords.join("|") : undefined,
    with_original_language: o.lang,
    include_adult: "false",
  };
  if (o.kind === "movie") {
    if (o.yearFrom) params["primary_release_date.gte"] = `${o.yearFrom}-01-01`;
    if (o.yearTo) params["primary_release_date.lte"] = `${o.yearTo}-12-31`;
  } else {
    if (o.yearFrom) params["first_air_date.gte"] = `${o.yearFrom}-01-01`;
    if (o.yearTo) params["first_air_date.lte"] = `${o.yearTo}-12-31`;
  }
  return getOrFetch<TmdbSearchHit[]>(
    env,
    `v2:tmdb:discover:${discoverKey(o)}`,
    DISCOVER_TTL,
    async () => {
      const d = await tmdbFetch<DiscoverRaw>(env, path, params);
      return (d?.results ?? []).slice(0, 20).map((r) => ({
        tmdbId: r.id,
        kind: o.kind,
        title: (r.title ?? r.name ?? "") as string,
        year: Number((r.release_date ?? r.first_air_date ?? "").slice(0, 4)) || 0,
        overview: (r.overview ?? "").slice(0, 200),
        posterPath: r.poster_path ?? "",
        rating: Number(r.vote_average ?? 0),
      }));
    },
    { swr: true, waitUntil: execCtx ? (p) => execCtx.waitUntil(p) : undefined, namespace: "v2:tmdb" },
  );
}

// ------------------------------------------------------------------ trending

interface TrendingRaw extends DiscoverRaw {}

export async function tmdbTrending(env: Env, kind: "all" | "movie" | "tv" = "all", window: "day" | "week" = "week", execCtx?: ExecutionContext): Promise<TmdbSearchHit[]> {
  if (!tmdbEnabled(env)) return [];
  return getOrFetch<TmdbSearchHit[]>(
    env,
    `v2:tmdb:trending:${kind}:${window}`,
    3 * 3600,
    async () => {
      const d = await tmdbFetch<TrendingRaw>(env, `/trending/${kind}/${window}`);
      return (d?.results ?? [])
        .slice(0, 20)
        .map((r) => ({
          tmdbId: r.id,
          kind: ((r as unknown as { media_type?: string }).media_type === "tv" ? "tv" : "movie") as "movie" | "tv",
          title: (r.title ?? r.name ?? "") as string,
          year: Number((r.release_date ?? r.first_air_date ?? "").slice(0, 4)) || 0,
          overview: (r.overview ?? "").slice(0, 200),
          posterPath: r.poster_path ?? "",
          rating: Number(r.vote_average ?? 0),
        }));
    },
    { swr: true, waitUntil: execCtx ? (p) => execCtx.waitUntil(p) : undefined, namespace: "v2:tmdb" },
  );
}

// ------------------------------------------------------------------ genres

export interface GenreInfo { id: number; name: string }

interface GenresRaw { genres?: TmdbGenre[] }

/** TMDB genre lists (movie + tv merged, deduped). Cached 7 days. Falls back
 *  to the static list when TMDB is not configured so onboarding always works. */
export async function tmdbGenres(env: Env, execCtx?: ExecutionContext): Promise<{ movie: GenreInfo[]; tv: GenreInfo[] }> {
  const fallback = STATIC_GENRES;
  if (!tmdbEnabled(env)) return fallback;
  return getOrFetch<{ movie: GenreInfo[]; tv: GenreInfo[] }>(
    env,
    "v2:genres:all",
    7 * 86400,
    async () => {
      const [m, tv] = await Promise.all([
        tmdbFetch<GenresRaw>(env, "/genre/movie/list"),
        tmdbFetch<GenresRaw>(env, "/genre/tv/list"),
      ]);
      const movie = (m?.genres ?? []).map((g) => ({ id: g.id, name: g.name }));
      const tvList = (tv?.genres ?? []).map((g) => ({ id: g.id, name: g.name }));
      if (!movie.length && !tvList.length) return fallback;
      return { movie, tv: tvList };
    },
    { swr: true, waitUntil: execCtx ? (p) => execCtx.waitUntil(p) : undefined, namespace: "v2:tmdb" },
  );
}

/** Static TMDB genre table (ids are TMDB's official ids) — used when the
 *  token is absent. Kept in sync with the onboarding genre cards. */
export const STATIC_GENRES: { movie: GenreInfo[]; tv: GenreInfo[] } = {
  movie: [
    { id: 28, name: "Action" },
    { id: 12, name: "Adventure" },
    { id: 16, name: "Animation" },
    { id: 35, name: "Comedy" },
    { id: 80, name: "Crime" },
    { id: 99, name: "Documentary" },
    { id: 18, name: "Drama" },
    { id: 10751, name: "Family" },
    { id: 14, name: "Fantasy" },
    { id: 36, name: "History" },
    { id: 27, name: "Horror" },
    { id: 10402, name: "Music" },
    { id: 9648, name: "Mystery" },
    { id: 10749, name: "Romance" },
    { id: 878, name: "Science Fiction" },
    { id: 53, name: "Thriller" },
    { id: 10752, name: "War" },
    { id: 37, name: "Western" },
  ],
  tv: [
    { id: 10759, name: "Action & Adventure" },
    { id: 16, name: "Animation" },
    { id: 35, name: "Comedy" },
    { id: 80, name: "Crime" },
    { id: 99, name: "Documentary" },
    { id: 18, name: "Drama" },
    { id: 10751, name: "Family" },
    { id: 10762, name: "Kids" },
    { id: 9648, name: "Mystery" },
    { id: 10763, name: "News" },
    { id: 10764, name: "Reality" },
    { id: 10765, name: "Sci-Fi & Fantasy" },
    { id: 10766, name: "Soap" },
    { id: 10767, name: "Talk" },
    { id: 10768, name: "War & Politics" },
  ],
};

// ------------------------------------------------------------------ seasons / episodes (TMDB)

export interface TmdbEpisode {
  season: number;
  episode: number;
  name: string;
  airdate: string;
  runtime: number;
  rating: number;
  stillPath: string;
  overview: string;
}

export interface TmdbSeason {
  season: number;
  name: string;
  overview: string;
  posterPath: string;
  airDate: string;
  episodes: TmdbEpisode[];
}

interface TmdbSeasonRaw {
  id: number;
  name: string;
  overview?: string;
  poster_path?: string | null;
  air_date?: string;
  season_number: number;
  episodes?: {
    id: number;
    name: string;
    overview?: string;
    episode_number: number;
    air_date?: string;
    still_path?: string | null;
    runtime?: number | null;
    vote_average?: number;
  }[];
}

export async function tmdbTvSeason(
  env: Env,
  tmdbId: number,
  seasonNumber: number,
  execCtx?: ExecutionContext,
): Promise<TmdbSeason | null> {
  if (!tmdbEnabled(env)) return null;
  return getOrFetch<TmdbSeason | null>(
    env,
    `v2:tmdb:season:${tmdbId}:${seasonNumber}`,
    DETAILS_TTL,
    async () => {
      const d = await tmdbFetch<TmdbSeasonRaw>(env, `/tv/${tmdbId}/season/${seasonNumber}`);
      if (!d) return null;
      return {
        season: Number(d.season_number ?? seasonNumber),
        name: d.name ?? `Season ${seasonNumber}`,
        overview: (d.overview ?? "").slice(0, 400),
        posterPath: d.poster_path ?? "",
        airDate: d.air_date ?? "",
        episodes: (d.episodes ?? []).map((e) => ({
          season: Number(d.season_number ?? seasonNumber),
          episode: Number(e.episode_number),
          name: e.name ?? `Episode ${e.episode_number}`,
          airdate: e.air_date ?? "",
          runtime: Number(e.runtime ?? 0),
          rating: Number(e.vote_average ?? 0),
          stillPath: e.still_path ?? "",
          overview: (e.overview ?? "").slice(0, 400),
        })),
      };
    },
    { swr: true, waitUntil: execCtx ? (p) => execCtx.waitUntil(p) : undefined, namespace: "v2:tmdb" },
  );
}

export async function tmdbTvAllSeasons(
  env: Env,
  tmdbId: number,
  totalSeasons: number,
  execCtx?: ExecutionContext,
): Promise<TmdbSeason[]> {
  if (!tmdbEnabled(env) || totalSeasons <= 0) return [];
  const seasons = await Promise.all(
    Array.from({ length: Math.min(totalSeasons, 30) }, (_, i) => i + 1).map((n) =>
      tmdbTvSeason(env, tmdbId, n, execCtx),
    ),
  );
  return seasons.filter((s): s is TmdbSeason => !!s);
}
