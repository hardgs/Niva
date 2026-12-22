// Content fingerprints (v49) — TMDB-first, stable-id based.
//
// v1 (pre-v49): OMDb strings, keywords manufactured by SPLITTING GENRE NAMES,
// only 5 cast names, mpaa carried but unused. v49 fixes all of it:
//
//  fingerprint v2 = {
//    v: 2,
//    genres:   [{id,name}]   — TMDB genre ids (stable across renames)
//    keywords: [{id,name}]   — REAL TMDB keywords (never split genre words)
//    director: {id,name}|null
//    creators: [{id,name}]   — TV created-by
//    cast:     [{id,name}]   — top 8 by billing
//    lang:     "en"          — original_language
//    decade:   1990
//    runtime:  "short"|"standard"|"long"  (<80 / 80-140 / >140 min)
//    countries:["US",…]       — ISO 3166-1 production countries
//    type:     "movie"|"tv"
//  }
//
// Legacy v1 fingerprints ({genres:string[],director,cast,decade,mpaa,keywords})
// stay readable forever: parseFingerprint maps them into v2 entities with
// name-only ids. The recommendation engine compares ids when present and
// falls back to casefolded names for legacy data.
//
// Resolution order (getFingerprint): row cache → kv two-tier → TMDB details
// → OMDb fallback. Candidate batches resolve with BOUNDED CONCURRENCY — the
// v48 engine fetched metadata SEQUENTIALLY inside recommendation loops, which
// is the single worst latency bug in the old design.

import type { Env } from "../env";
import { kvGet, kvPut } from "../lib/kv";
import { fetchTitleMeta } from "../lib/meta";
import {
  resolveTmdbId,
  tmdbDetails,
  tmdbEnabled,
  type EntityRef,
  type NormalizedMeta,
} from "../lib/tmdb";

export interface FingerprintEntity {
  id: string;
  name: string;
}

export interface Fingerprint {
  v: 2;
  genres: FingerprintEntity[];
  keywords: FingerprintEntity[];
  director: FingerprintEntity | null;
  creators: FingerprintEntity[];
  cast: FingerprintEntity[];
  lang: string;
  decade: number;
  runtime: "short" | "standard" | "long" | "";
  countries: string[];
  type: "movie" | "tv" | ""; // "" = unknown (legacy fingerprints)
}

/** Runtime bucket — "quick watch" vs "epic night" matters to users. */
export function runtimeBucket(minutes: number): "short" | "standard" | "long" {
  if (!minutes) return "standard";
  if (minutes < 80) return "short";
  if (minutes > 140) return "long";
  return "standard";
}

export function decadeFromYear(year: number): number {
  return Math.floor(year / 10) * 10;
}

/** Name → legacy-style entity (id = casefolded name). Used for legacy v1
 *  fingerprints so old data keeps scoring instead of being dropped. */
const nameEntity = (name: string): FingerprintEntity => ({ id: `n:${name.toLowerCase()}`, name });

// ------------------------------------------------------------------ parsing

type AnyFingerprint = Record<string, unknown>;

/** Reads fingerprint JSON in BOTH shapes; returns null when unusable. */
export function parseFingerprint(raw: string | null | undefined): Fingerprint | null {
  if (!raw) return null;
  let p: AnyFingerprint;
  try {
    p = JSON.parse(raw) as AnyFingerprint;
  } catch {
    return null;
  }
  if (!p || typeof p !== "object") return null;
  if (p.v === 2) {
    const fp = p as unknown as Fingerprint;
    if (Array.isArray(fp.genres)) return fp;
    return null;
  }
  // Legacy v1 shape.
  const genres = Array.isArray(p.genres) ? (p.genres as unknown[]).filter((g): g is string => typeof g === "string") : [];
  if (!genres.length && !Array.isArray(p.cast)) return null;
  const cast = Array.isArray(p.cast) ? (p.cast as unknown[]).filter((c): c is string => typeof c === "string") : [];
  const keywords = Array.isArray(p.keywords) ? (p.keywords as unknown[]).filter((k): k is string => typeof k === "string") : [];
  const director = typeof p.director === "string" && p.director ? p.director : "";
  return {
    v: 2,
    genres: genres.map(nameEntity),
    keywords: keywords.map(nameEntity), // legacy keywords were genre-word splits — kept for compatibility, low weight
    director: director ? nameEntity(director) : null,
    creators: [],
    cast: cast.slice(0, 8).map(nameEntity),
    lang: "",
    decade: Number(p.decade ?? 0) || 0,
    runtime: "",
    countries: [],
    type: "", // legacy fingerprints do not know their media type
  };
}

export function serializeFingerprint(fp: Fingerprint): string {
  return JSON.stringify(fp);
}

/** Builds a v2 fingerprint from normalized TMDB metadata. */
export function fingerprintFromNormalized(m: NormalizedMeta): Fingerprint {
  return {
    v: 2,
    genres: m.genres,
    keywords: m.keywords.filter((k) => k.name.length > 2),
    director: m.directors[0] ?? null,
    creators: m.creators.slice(0, 3),
    cast: m.cast.slice(0, 8),
    lang: m.lang,
    decade: decadeFromYear(m.year),
    runtime: runtimeBucket(m.runtimeMinutes),
    countries: m.countries.slice(0, 3),
    type: m.kind,
  };
}

/** Legacy OMDb path — only used when TMDB is not configured. Same fields the
 *  v1 code produced, now wrapped in the v2 envelope. */
export function fingerprintFromMeta(
  meta: NonNullable<Awaited<ReturnType<typeof fetchTitleMeta>>>,
  year = 0,
): Fingerprint {
  return {
    v: 2,
    genres: meta.genres.map(nameEntity),
    // REAL keywords are a TMDB feature; with OMDb there are none — an empty
    // list is honest. (v48 manufactured keyword tokens from genre words.)
    keywords: [],
    director: meta.director ? nameEntity(meta.director) : null,
    creators: [],
    cast: meta.cast.slice(0, 8).map(nameEntity),
    lang: "",
    decade: decadeFromYear(year),
    runtime: "", // OMDb gives one runtime for movies; bucket per title only via TMDB
    countries: [],
    type: meta.totalSeasonsHint > 0 ? "tv" : "movie",
  };
}

// ------------------------------------------------------------------ resolution

interface TitleLike {
  id: string;
  name: string;
  year: number;
  imdb_id?: string | null;
  tmdb_id?: number | null;
  tmdb_type?: string | null;
  kind?: string;
  fingerprint?: string | null;
}

async function buildViaTmdb(env: Env, title: TitleLike, execCtx?: ExecutionContext): Promise<Fingerprint | null> {
  const resolved = await resolveTmdbId(env, {
    tmdb_id: title.tmdb_id ?? null,
    tmdb_type: title.tmdb_type ?? null,
    imdb_id: title.imdb_id ?? null,
    name: title.name,
    year: title.year,
    kind: title.kind,
  }, execCtx);
  if (!resolved) return null;
  const meta = await tmdbDetails(env, resolved.id, resolved.kind, execCtx);
  if (!meta) return null;
  return fingerprintFromNormalized(meta);
}

/** Builds a fingerprint for one title row. TMDB-first, OMDb fallback.
 *  `allowRemote=false` (request-path batches) uses ONLY cached data — missing
 *  rows are left for background enrichment instead of blocking the request. */
export async function getFingerprint(
  env: Env,
  title: TitleLike,
  execCtx?: ExecutionContext,
  opts: { allowRemote?: boolean } = {},
): Promise<Fingerprint | null> {
  const allowRemote = opts.allowRemote !== false;
  // 1. Cached on the row (either shape).
  const rowFp = parseFingerprint(title.fingerprint ?? null);
  if (rowFp) return rowFp;

  // 2. kv two-tier — new keys, plus the legacy v1 index for old rows.
  const cacheKey = title.tmdb_id
    ? `v2:fingerprint:${title.tmdb_type === "tv" ? "tv" : "movie"}:${title.tmdb_id}`
    : title.imdb_id
      ? `v2:fingerprint:imdb:${title.imdb_id}`
      : "";
  if (cacheKey) {
    const cached = await kvGet<Fingerprint>(env, cacheKey);
    if (cached && Array.isArray(cached.genres)) return cached;
  }
  if (title.imdb_id) {
    const legacy = await kvGet<Fingerprint>(env, `v1:fingerprint:${title.imdb_id}`);
    if (legacy && Array.isArray((legacy as unknown as { genres?: unknown[] }).genres)) {
      // Re-serialize into the v2 envelope so the row upgrades itself lazily.
      const mapped = parseFingerprint(JSON.stringify(legacy));
      if (mapped) {
        if (allowRemote) await persistFingerprint(env, title, mapped, cacheKey);
        return mapped;
      }
    }
  }
  if (!allowRemote) return null; // background enrichment owns the fetch

  // 3. TMDB (primary).
  if (tmdbEnabled(env)) {
    const fp = await buildViaTmdb(env, title, execCtx);
    if (fp) {
      await persistFingerprint(env, title, fp, cacheKey);
      return fp;
    }
  }

  // 4. OMDb fallback (only when no TMDB token is configured at all).
  if (!tmdbEnabled(env) && title.imdb_id) {
    const meta = await fetchTitleMeta(env, title.imdb_id, execCtx);
    if (meta) {
      const fp = fingerprintFromMeta(meta, title.year);
      await persistFingerprint(env, title, fp, cacheKey);
      return fp;
    }
  }
  return null;
}

async function persistFingerprint(env: Env, title: TitleLike, fp: Fingerprint, cacheKey: string): Promise<void> {
  const json = serializeFingerprint(fp);
  try {
    await env.DB.prepare("UPDATE titles SET fingerprint = ? WHERE id = ?").bind(json, title.id).run();
    if (cacheKey) await kvPut(env, cacheKey, fp, { ttlSeconds: 30 * 86400 });
  } catch {
    /* persistence is best-effort — scoring continues with the computed fp */
  }
}

/** Bounded-concurrency batch resolution. Returns fingerprints aligned with the
 *  input (null where unresolvable) and the subset of titles that NEED remote
 *  work so callers can hand them to background enrichment instead of blocking. */
export async function getFingerprints(
  env: Env,
  titles: TitleLike[],
  opts: { concurrency?: number; execCtx?: ExecutionContext; allowRemote?: boolean } = {},
): Promise<{ fps: (Fingerprint | null)[]; missing: TitleLike[] }> {
  const concurrency = Math.min(Math.max(opts.concurrency ?? 8, 1), 16);
  const allowRemote = opts.allowRemote !== false; // default TRUE for explicit single/known-small batches
  const fps: (Fingerprint | null)[] = new Array(titles.length).fill(null);
  const missing: TitleLike[] = [];
  // Fast path: rows already carry a usable fingerprint.
  const queue: number[] = [];
  for (let i = 0; i < titles.length; i++) {
    const rowFp = parseFingerprint(titles[i].fingerprint ?? null);
    if (rowFp) fps[i] = rowFp;
    else queue.push(i);
  }
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < queue.length) {
      const i = queue[cursor++];
      try {
        fps[i] = await getFingerprint(env, titles[i], opts.execCtx, { allowRemote });
      } catch {
        fps[i] = null;
      }
      if (!fps[i]) missing.push(titles[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  return { fps, missing };
}

// ------------------------------------------------------------------ scoring primitives

/** Weighted overlap for entity lists: id match when ids exist, casefolded
 *  name otherwise. Weighted by inverse frequency so "Horror" counts more than
 *  "Drama" (drama is everywhere; sharing it says little). */
export function entityOverlap(a: FingerprintEntity[], b: FingerprintEntity[], rareA?: Map<string, number>): number {
  if (!a?.length || !b?.length) return 0;
  const keysB = new Set(b.map(entityKey));
  let num = 0;
  let den = 0;
  for (const e of a) {
    const w = rareA ? idfWeight(rareA.get(entityKey(e))) : 1;
    den += w;
    if (keysB.has(entityKey(e))) num += w;
  }
  for (const e of b) den += rareA ? idfWeight(rareA.get(entityKey(e))) : 1;
  return den === 0 ? 0 : (2 * num) / den; // Dice coefficient on weighted sets
}

function idfWeight(freq?: number): number {
  if (!freq || freq <= 0) return 1;
  return 1 / (1 + Math.log(1 + freq));
}

export function entityKey(e: FingerprintEntity): string {
  return e.id.startsWith("n:") ? e.id : e.id;
}

/** Plain Jaccard on strings — kept for compatibility with the v1 tests/callers. */
export function jaccard(a: string[], b: string[]): number {
  if (!a || !b || a.length === 0 || b.length === 0) return 0;
  const setB = new Set(b.map((x) => x.toLowerCase()));
  const inter = new Set(a.filter((x) => setB.has(x.toLowerCase())));
  const union = new Set([...a, ...b].map((x) => x.toLowerCase()));
  return union.size === 0 ? 0 : inter.size / union.size;
}

// ------------------------------------------------------------------ legacy compatibility surface

/** Loose fingerprint shape: v2 entities OR legacy plain strings (the v1
 *  shape). Lets old callers and tests keep passing {genres:["Horror"]} —
 *  the scorer normalizes both. `mpaa` is accepted and ignored (as in v1). */
export type FingerprintLike = {
  genres?: (FingerprintEntity | string)[];
  keywords?: (FingerprintEntity | string)[];
  director?: FingerprintEntity | string | null;
  creators?: (FingerprintEntity | string)[];
  cast?: (FingerprintEntity | string)[];
  lang?: string;
  decade?: number;
  runtime?: "short" | "standard" | "long";
  countries?: string[];
  type?: "movie" | "tv";
  mpaa?: string;
};

const asEntity = (x: FingerprintEntity | string): FingerprintEntity =>
  typeof x === "string" ? nameEntity(x) : x;

function completeFingerprint(p: FingerprintLike): Fingerprint {
  return {
    v: 2,
    genres: (p.genres ?? []).map(asEntity),
    keywords: (p.keywords ?? []).map(asEntity),
    director: p.director ? (typeof p.director === "string" ? nameEntity(p.director) : p.director) : null,
    creators: (p.creators ?? []).map(asEntity),
    cast: (p.cast ?? []).map(asEntity),
    lang: p.lang ?? "",
    decade: p.decade ?? 0,
    runtime: p.runtime ?? "",
    countries: p.countries ?? [],
    type: p.type ?? "",
  };
}

export interface ScoreParts {
  genre: number;
  keyword: number;
  director: number;
  creator: number;
  cast: number;
  lang: number;
  decade: number;
  runtime: number;
  country: number;
  type: number;
}

export const SIMILARITY_WEIGHTS: ScoreParts = {
  genre: 0.30,
  keyword: 0.22,
  director: 0.09,
  creator: 0.04,
  cast: 0.12,
  lang: 0.05,
  decade: 0.06,
  runtime: 0.03,
  country: 0.04,
  type: 0.05,
};

/** v1 similarity — delegates to the v2 scorer. Accepts BOTH shapes (v2
 *  entities and legacy strings); mpaa is accepted and ignored, as before. */
export function similarity(a: FingerprintLike, b: FingerprintLike): number {
  const fpA = completeFingerprint(a);
  const fpB = completeFingerprint(b);
  return scoreFingerprints(fpA, fpB).total;
}

/** Weighted, explainable similarity between two fingerprints (0..1).
 *
 *  Dimensions count ONLY when BOTH fingerprints carry data for them (unknown
 *  lang/type/runtime on either side excludes that dimension instead of
 *  silently zeroing it) and the total is normalized over the active weight
 *  mass — so two identical fingerprints ALWAYS score 1.0 and disjoint ones
 *  0.0, whatever subset of dimensions each fingerprint happens to have. */
export function scoreFingerprints(a: Fingerprint, b: Fingerprint, rare?: Map<string, number>): { total: number; parts: ScoreParts } {
  const w = SIMILARITY_WEIGHTS;
  const parts: ScoreParts = {
    genre: entityOverlap(a.genres ?? [], b.genres ?? [], rare),
    keyword: entityOverlap(a.keywords ?? [], b.keywords ?? [], rare),
    director: a.director && b.director && a.director.id === b.director.id ? 1 : 0,
    creator: entityOverlap(a.creators ?? [], b.creators ?? []),
    cast: entityOverlap(a.cast ?? [], b.cast ?? [], rare),
    lang: a.lang && b.lang && a.lang === b.lang ? 1 : 0,
    decade: a.decade && b.decade && a.decade === b.decade ? 1 : 0,
    runtime: a.runtime && b.runtime && a.runtime === b.runtime ? 1 : 0,
    country: a.countries?.length && b.countries?.length
      ? a.countries.filter((c) => b.countries.includes(c)).length / Math.max(a.countries.length, b.countries.length)
      : 0,
    type: a.type && b.type && a.type === b.type ? 1 : 0,
  };
  const dims: { weight: number; active: boolean; value: number }[] = [
    { weight: w.genre, active: (a.genres?.length ?? 0) > 0 && (b.genres?.length ?? 0) > 0, value: parts.genre },
    { weight: w.keyword, active: (a.keywords?.length ?? 0) > 0 && (b.keywords?.length ?? 0) > 0, value: parts.keyword },
    { weight: w.director, active: !!a.director && !!b.director, value: parts.director },
    { weight: w.creator, active: (a.creators?.length ?? 0) > 0 && (b.creators?.length ?? 0) > 0, value: parts.creator },
    { weight: w.cast, active: (a.cast?.length ?? 0) > 0 && (b.cast?.length ?? 0) > 0, value: parts.cast },
    { weight: w.lang, active: !!a.lang && !!b.lang, value: parts.lang },
    { weight: w.decade, active: !!a.decade && !!b.decade, value: parts.decade },
    { weight: w.runtime, active: !!a.runtime && !!b.runtime, value: parts.runtime },
    { weight: w.country, active: (a.countries?.length ?? 0) > 0 && (b.countries?.length ?? 0) > 0, value: parts.country },
    { weight: w.type, active: !!a.type && !!b.type, value: parts.type },
  ];
  let num = 0;
  let den = 0;
  for (const d of dims) {
    if (!d.active) continue;
    den += d.weight;
    num += d.weight * Math.max(0, Math.min(1, d.value));
  }
  const total = den === 0 ? 0 : num / den;
  return { total: Math.max(0, Math.min(1, total)), parts };
}

/** v1-style SimilarTitle (reason strings) — kept for RecommendMore RPC. */
export interface SimilarTitle {
  titleId: string;
  name: string;
  year: number;
  similarity: number;
  reason: string;
}

/** Shared-entity reason between two fingerprints (data-derived, never invented). */
export function explainOverlap(a: Fingerprint, b: Fingerprint): string {
  const sharedGenre = (a.genres ?? []).find((g) => (b.genres ?? []).some((x) => x.id === g.id));
  if (sharedGenre) return `Similar ${sharedGenre.name.toLowerCase()} titles`;
  const sharedKw = (a.keywords ?? []).find((k) => (b.keywords ?? []).some((x) => x.id === k.id));
  if (sharedKw) return `Similar themes and atmosphere (${sharedKw.name})`;
  if (a.director && b.director && a.director.id === b.director.id) return `Also directed by ${a.director.name}`;
  const sharedCast = (a.cast ?? []).find((c) => (b.cast ?? []).some((x) => x.id === c.id));
  if (sharedCast) return `Features ${sharedCast.name}`;
  const sharedCreator = (a.creators ?? []).find((c) => (b.creators ?? []).some((x) => x.id === c.id));
  if (sharedCreator) return `From the same creators (${sharedCreator.name})`;
  return "Similar metadata";
}

/** Top-N similar titles with a one-line, data-derived reason. No LLM.
 *  v49: batch fingerprint resolution (bounded concurrency) instead of the
 *  sequential per-candidate fetch loop. */
export async function similarTitles(
  env: Env,
  seed: TitleLike,
  candidates: TitleLike[],
  limit = 10,
  exclude: Set<string> = new Set(),
  execCtx?: ExecutionContext,
): Promise<SimilarTitle[]> {
  const seedFp = await getFingerprint(env, seed, execCtx);
  if (!seedFp) return [];
  // RecommendMore is a request path: cached fingerprints only, never a
  // fetch storm. Rows without fingerprints are skipped (background
  // enrichment fills them nightly).
  const { fps } = await getFingerprints(env, candidates, { execCtx, allowRemote: false });
  const scored: SimilarTitle[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    const fp = fps[i];
    if (!fp || cand.id === seed.id || exclude.has(cand.id)) continue;
    const { total } = scoreFingerprints(seedFp, fp);
    if (total <= 0.02) continue;
    scored.push({
      titleId: cand.id,
      name: cand.name,
      year: cand.year,
      similarity: Math.round(total * 1000) / 1000,
      reason: explainOverlap(seedFp, fp),
    });
  }
  scored.sort((a, b) => b.similarity - a.similarity);
  return scored.slice(0, limit);
}

/** Centroid fingerprint of a list (for mood discovery + family row).
 *  Returns a COMPLETE v2 Fingerprint. */
export function centroid(fingerprints: Fingerprint[]): Partial<Fingerprint> {
  if (fingerprints.length === 0) return {};
  const genreCount = new Map<string, FingerprintEntity>();
  const castCount = new Map<string, FingerprintEntity>();
  const keywordCount = new Map<string, FingerprintEntity>();
  let director: FingerprintEntity | null = null;
  let decade = 0;
  for (const fp of fingerprints) {
    for (const g of fp.genres ?? []) genreCount.set(g.id, g);
    for (const c of fp.cast ?? []) castCount.set(c.id, c);
    for (const k of fp.keywords ?? []) keywordCount.set(k.id, k);
    if (!director && fp.director) director = fp.director;
    decade += fp.decade ?? 0;
  }
  const byName = (m: Map<string, FingerprintEntity>, limit: number): FingerprintEntity[] =>
    [...m.values()].slice(0, limit);
  return {
    genres: byName(genreCount, 6),
    cast: byName(castCount, 5),
    director,
    creators: [],
    keywords: byName(keywordCount, 12),
    decade: Math.round(decade / fingerprints.length),
    lang: "",
    runtime: "",
    countries: [],
    type: "", // a merged centroid spans both movies and series — dim stays inactive
    v: 2,
  };
}

/** Seeds used by /api/decide cold start and onboarding picks. */
export async function getDecideFallbacks(env: Env): Promise<{ titleId: string; name: string; year: number }[]> {
  const raw = await kvGet<{ titleId: string; name: string; year: number }[]>(env, "v1:decide_fallbacks");
  return Array.isArray(raw) ? raw.slice(0, 50) : [];
}
