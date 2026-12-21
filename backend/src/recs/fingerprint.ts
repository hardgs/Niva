// Content-based recommendations (UPDATE 5). No collaborative filtering, no
// self-hosted rec engine, no LLM explanations — a weighted Jaccard over
// fingerprints is the whole engine.
//
//  fingerprint = {genres, director, cast, decade, mpaa, keywords}
//  similarity  = 0.35·genres + 0.20·director + 0.15·cast + 0.10·decade + 0.20·keywords
//
// Fingerprints are built from OMDb metadata (Worker secret OMDB_API_KEY) when
// available and cached in titles.fingerprint + kv `v1:fingerprint:{imdb_id}`.

import type { Env } from "../env";
import { kvGet, kvPut } from "../lib/kv";
import { fetchTitleMeta } from "../lib/meta";
import { getOrFetch } from "../lib/cache";

export interface Fingerprint {
  genres: string[];
  director: string;
  cast: string[];
  decade: number; // 1980, 1990, …
  mpaa: string;
  keywords: string[];
}

export function jaccard(a: string[], b: string[]): number {
  if (!a || !b || a.length === 0 || b.length === 0) return 0;
  const setB = new Set(b.map((x) => x.toLowerCase()));
  const inter = new Set(a.filter((x) => setB.has(x.toLowerCase())));
  const union = new Set([...a, ...b].map((x) => x.toLowerCase()));
  return union.size === 0 ? 0 : inter.size / union.size;
}

export function similarity(a: Fingerprint, b: Fingerprint): number {
  const genres = jaccard(a.genres ?? [], b.genres ?? []);
  const director = a.director && b.director && a.director.toLowerCase() === b.director.toLowerCase() ? 1 : 0;
  const cast = jaccard(a.cast ?? [], b.cast ?? []);
  const decade = a.decade && a.decade === b.decade ? 1 : 0;
  const keywords = jaccard(a.keywords ?? [], b.keywords ?? []);
  return 0.35 * genres + 0.2 * director + 0.15 * cast + 0.1 * decade + 0.2 * keywords;
}

export function fingerprintFromMeta(
  meta: NonNullable<Awaited<ReturnType<typeof fetchTitleMeta>>>,
  year = 0,
): Fingerprint {
  return {
    genres: meta.genres,
    director: meta.director,
    cast: meta.cast.slice(0, 5),
    decade: decadeFromYear(year),
    mpaa: meta.mpaa,
    keywords: meta.genres.flatMap((g) => g.split(/[\s/-]+/)),
  };
}

export function decadeFromYear(year: number): number {
  return Math.floor(year / 10) * 10;
}

/** Builds a fingerprint for a title row (OMDb-backed when possible). */
export async function getFingerprint(env: Env, title: { id: string; name: string; year: number; imdb_id?: string | null; fingerprint?: string | null }, execCtx?: ExecutionContext): Promise<Fingerprint | null> {
  // 1. Cached on the row?
  if (title.fingerprint) {
    try {
      const parsed = JSON.parse(title.fingerprint) as Fingerprint;
      if (parsed && Array.isArray(parsed.genres)) return { ...parsed, decade: parsed.decade || decadeFromYear(title.year) };
    } catch {
      /* fall through */
    }
  }
  // 2. kv index?
  if (title.imdb_id) {
    const cached = await kvGet<Fingerprint>(env, `v1:fingerprint:${title.imdb_id}`);
    if (cached && Array.isArray(cached.genres)) return cached;
  }
  // 3. OMDb (imdb id resolved through IMDb Suggestion when missing).
  let imdbId = title.imdb_id ?? null;
  if (!imdbId) return null;
  const meta = await fetchTitleMeta(env, imdbId, execCtx);
  if (!meta) return null;
  const fp: Fingerprint = fingerprintFromMeta(meta, title.year);
  await kvPut(env, `v1:fingerprint:${imdbId}`, fp);
  await env.DB.prepare("UPDATE titles SET fingerprint = ? WHERE id = ?").bind(JSON.stringify(fp), title.id).run();
  return fp;
}

export interface SimilarTitle {
  titleId: string;
  name: string;
  year: number;
  similarity: number;
  reason: string;
}

/** Top-N similar titles with a one-line, data-derived reason. No LLM. */
export async function similarTitles(
  env: Env,
  seed: { id: string; name: string; year: number; imdb_id?: string | null; fingerprint?: string | null },
  candidates: { id: string; name: string; year: number; imdb_id?: string | null; fingerprint?: string | null }[],
  limit = 10,
  exclude: Set<string> = new Set(),
  execCtx?: ExecutionContext,
): Promise<SimilarTitle[]> {
  const seedFp = await getFingerprint(env, seed, execCtx);
  if (!seedFp) return [];
  const scored: SimilarTitle[] = [];
  for (const cand of candidates) {
    if (cand.id === seed.id || exclude.has(cand.id)) continue;
    const fp = await getFingerprint(env, cand, execCtx);
    if (!fp) continue;
    const score = similarity(seedFp, fp);
    if (score <= 0) continue;
    const reasons: string[] = [];
    if (seedFp.director && seedFp.director === fp.director) reasons.push("Similar director");
    const sharedGenres = seedFp.genres.filter((g) => fp.genres.includes(g));
    if (sharedGenres.length > 0) reasons.push(`Shares genres: ${sharedGenres.slice(0, 3).join(", ")}`);
    const sharedCast = seedFp.cast.filter((c) => fp.cast.includes(c));
    if (sharedCast.length > 0) reasons.push(`Shared cast: ${sharedCast.slice(0, 2).join(", ")}`);
    scored.push({
      titleId: cand.id,
      name: cand.name,
      year: cand.year,
      similarity: Math.round(score * 1000) / 1000,
      reason: reasons[0] ?? "Similar metadata",
    });
  }
  scored.sort((a, b) => b.similarity - a.similarity);
  return scored.slice(0, limit);
}

/** Centroid fingerprint of a list (for mood discovery + family row).
 *  Returns a COMPLETE Fingerprint (keywords + mpaa included) — callers cast
 *  it to Fingerprint and pass it to similarity(), which reads .keywords. The
 *  pre-v12 shape (no keywords/mpaa) crashed /api/decide + /api/discover with
 *  a TypeError the moment OMDb fingerprints were available. */
export function centroid(fingerprints: Fingerprint[]): Partial<Fingerprint> {
  if (fingerprints.length === 0) return {};
  const genreCount = new Map<string, number>();
  const castCount = new Map<string, number>();
  const keywordCount = new Map<string, number>();
  let director = "";
  let decade = 0;
  for (const fp of fingerprints) {
    for (const g of fp.genres ?? []) genreCount.set(g, (genreCount.get(g) ?? 0) + 1);
    for (const c of fp.cast ?? []) castCount.set(c, (castCount.get(c) ?? 0) + 1);
    for (const k of fp.keywords ?? []) keywordCount.set(k, (keywordCount.get(k) ?? 0) + 1);
    if (!director) director = fp.director ?? "";
    decade += fp.decade ?? 0;
  }
  return {
    genres: [...genreCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([g]) => g),
    cast: [...castCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([c]) => c),
    director,
    decade: Math.round(decade / fingerprints.length),
    mpaa: "",
    keywords: [...keywordCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k]) => k),
  };
}

/** Seeds used by /api/decide cold start and onboarding picks. */
export async function getDecideFallbacks(env: Env): Promise<{ titleId: string; name: string; year: number }[]> {
  const raw = await kvGet<{ titleId: string; name: string; year: number }[]>(env, "v1:decide_fallbacks");
  return Array.isArray(raw) ? raw.slice(0, 50) : [];
}
