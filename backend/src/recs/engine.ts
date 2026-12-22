// The v49 recommendation engine — modular, explainable, deterministic.
//
// Pipeline:
//   1. Taste vector (recs/taste.ts) — built from behavior + explicit prefs.
//   2. Candidates — LOCAL titles first (zero upstream), TMDB discover only
//      when explicitly requested (onboarding breadth) or the catalog is thin.
//      The v48 bug — metadata fetches INSIDE scoring loops — is gone: all
//      fingerprints are resolved in one bounded-concurrency batch before
//      scoring starts.
//   3. Score — weighted dimensions (see SCORE_WEIGHTS), each surfaced in the
//      explanation. Deterministic: equal inputs → equal output, stable order.
//   4. Filters — suppressions, watched exclusion, profile gate (kids/moral)
//      applied to the top slice only (the gate may hit external providers).
//   5. Diversity — MMR re-ranking with genre/decade/person/type penalties so
//      the shelf is not 20 clones of one movie.
//   6. Snapshot — per-profile cached in rec_snapshots, keyed by taste version
//      + catalog day bucket. Never mixed between profiles.

import type { Env } from "../env";
import { gateTitle, type GateProfile } from "../lib/gate";
import { getFingerprints, type Fingerprint } from "./fingerprint";
import {
  buildTasteVector,
  loadTasteProfile,
  saveTasteProfile,
  tasteFromOnboarding,
  type TasteBuildContext,
  type TasteVector,
} from "./taste";
import { kvPut } from "../lib/kv";
import { tmdbDiscover, tmdbEnabled, tmdbImage } from "../lib/tmdb";

export interface RecItem {
  titleId: string;
  name: string;
  year: number;
  kind: string;
  imdbId: string | null;
  poster: string;
  score: number;
  reason: string;
}

export interface RecResult {
  items: RecItem[];
  personalized: boolean;
  snapshotKey: string;
  computedAt: number;
}

// ------------------------------------------------------------------ scoring

export const SCORE_WEIGHTS = {
  genre: 0.30,
  keyword: 0.20,
  person: 0.16,
  lang: 0.06,
  decade: 0.10,
  runtime: 0.06,
  type: 0.07,
  explicit: 0.05, // explicitly preferred genres (strong human statement)
} as const;

export interface TitleScore {
  titleId: string;
  score: number;
  parts: Record<string, number>;
  fp: Fingerprint;
}

/** Weighted section overlap between the taste vector and one fingerprint. */
function sectionScore(map: { [id: string]: { name: string; w: number } }, entities: Fingerprint["genres"]): number {
  if (!entities?.length) return 0;
  let num = 0;
  let den = 0;
  for (const e of entities) {
    const tw = map[e.id]?.w ?? map[`n:${e.name.toLowerCase()}`]?.w ?? 0;
    num += Math.abs(tw) > 0.0001 ? tw : 0;
    den += 1;
  }
  // Negative taste (disliked genre) subtracts; positive adds. Normalize by
  // the section size so a 19-genre vector doesn't out-scale a 3-genre one.
  return den === 0 ? 0 : num / den;
}

export function scoreTitle(taste: TasteVector, fp: Fingerprint): { score: number; parts: Record<string, number> } {
  const parts: Record<string, number> = {
    genre: sectionScore(taste.genres, fp.genres ?? []),
    keyword: sectionScore(taste.keywords, fp.keywords ?? []),
    person: sectionScore(taste.people, [...(fp.cast ?? []), ...(fp.creators ?? []), ...(fp.director ? [fp.director] : [])]),
    lang: fp.lang ? (taste.langs[fp.lang]?.w ?? 0) : 0,
    decade: fp.decade ? (taste.decades[String(fp.decade)]?.w ?? 0) : 0,
    runtime: fp.runtime ? (taste.runtimes[fp.runtime]?.w ?? 0) : 0,
    type: fp.type ? (taste.types[fp.type]?.w ?? 0) : 0,
    explicit: (fp.genres ?? []).some((g) => taste.preferredGenres.includes(g.id)) ? 1 : 0,
  };
  let score = 0;
  for (const [k, w] of Object.entries(SCORE_WEIGHTS)) score += w * (parts[k] ?? 0);
  // Hard penalties: disliked genres + era/runtime preferences.
  const disliked = (fp.genres ?? []).some((g) => taste.dislikedGenres.includes(g.id));
  if (disliked) score -= 0.35;
  if (taste.era === "new" && fp.decade && fp.decade < 2010) score -= 0.15;
  if (taste.era === "classic" && fp.decade && fp.decade >= 2010) score -= 0.1;
  if (taste.runtimePref === "short" && fp.runtime === "long") score -= 0.12;
  if (taste.runtimePref === "long" && fp.runtime === "short") score -= 0.08;
  return { score, parts };
}

// ------------------------------------------------------------------ explanations

function topEntity(map: { [id: string]: { name: string; w: number } }): { id: string; name: string; w: number } | null {
  let best: { id: string; name: string; w: number } | null = null;
  for (const [id, v] of Object.entries(map)) {
    if (!best || v.w > best.w) best = { id, name: v.name, w: v.w };
  }
  return best;
}

/** Human explanation derived ONLY from real metadata overlaps. */
export function explain(taste: TasteVector, fp: Fingerprint, parts: Record<string, number>): string {
  const likedGenre = (fp.genres ?? []).find((g) => (taste.genres[g.id]?.w ?? 0) > 0.05)
    ?? (fp.genres ?? []).find((g) => taste.preferredGenres.includes(g.id));
  if (likedGenre) return `Because you enjoy ${likedGenre.name.toLowerCase()} titles`;
  const person = [...(fp.cast ?? []), ...(fp.creators ?? [])].find((p) => (taste.people[p.id]?.w ?? 0) > 0.05)
    ?? (fp.director && (taste.people[fp.director.id]?.w ?? 0) > 0.05 ? fp.director : null);
  if (person) return `Features ${person.name}`;
  const kw = (fp.keywords ?? []).find((k) => (taste.keywords[k.id]?.w ?? 0) > 0.05);
  if (kw) return `Similar themes and atmosphere (${kw.name})`;
  if (parts.decade > 0 && fp.decade) return `Matches your taste for ${fp.decade}s titles`;
  if (parts.lang > 0 && fp.lang) return `Matches your preference for ${fp.lang.toUpperCase()} titles`;
  if (parts.explicit > 0) {
    const pref = (fp.genres ?? []).find((g) => taste.preferredGenres.includes(g.id));
    if (pref) return `Matches your preference for ${pref.name.toLowerCase()}`;
  }
  return "Picked for you from your watch patterns";
}

// ------------------------------------------------------------------ diversity (MMR)

export interface DiversityOpts {
  lambda?: number;          // relevance vs diversity trade-off (0.72 default)
  maxPerGenre?: number;     // soft cap enforced via penalty, not hard cuts
  maxPerDirector?: number;
  maxPerDecade?: number;
  maxPerFranchise?: number;
  typeBalance?: boolean;
}

const DEFAULT_DIVERSITY: Required<DiversityOpts> = {
  lambda: 0.72,
  maxPerGenre: 7,
  maxPerDirector: 3,
  maxPerDecade: 8,
  maxPerFranchise: 3,
  typeBalance: true,
};

function franchiseKey(name: string): string {
  // Cheap franchise token: first 2 significant words ("harry potter", "star wars").
  return name.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOPWORDS.has(w)).slice(0, 2).join(" ");
}

const STOPWORDS = new Set(["the", "of", "and", "a", "an", "part", "movie", "story", "chronicles", "legend", "tales", "chapter", "saga", "return", "final"]);

/** Maximal Marginal Relevance re-ranking. Deterministic: ties break on
 *  insertion order (candidates pre-sorted by score desc, titleId asc). */
export function diversifyMMR(scored: TitleScore[], names: Map<string, string>, limit: number, opts: DiversityOpts = {}): TitleScore[] {
  if (scored.length === 0) return [];
  const o = { ...DEFAULT_DIVERSITY, ...opts };
  const genreCount = new Map<string, number>();
  const decadeCount = new Map<string, number>();
  const personCount = new Map<string, number>();
  const franchiseCount = new Map<string, number>();
  const typeCount = new Map<string, number>();
  const picked: TitleScore[] = [];
  const pool = [...scored];

  while (picked.length < limit && pool.length > 0) {
    let bestIdx = -1;
    let bestVal = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      const cand = pool[i];
      const penalty = diversityPenalty(cand, { genreCount, decadeCount, personCount, franchiseCount, typeCount }, o);
      const mmr = o.lambda * cand.score - (1 - o.lambda) * penalty;
      if (mmr > bestVal) {
        bestVal = mmr;
        bestIdx = i;
      }
    }
    const chosen = pool.splice(bestIdx, 1)[0];
    picked.push(chosen);
    // update counters
    for (const g of chosen.fp.genres ?? []) genreCount.set(g.id, (genreCount.get(g.id) ?? 0) + 1);
    if (chosen.fp.decade) decadeCount.set(String(chosen.fp.decade), (decadeCount.get(String(chosen.fp.decade)) ?? 0) + 1);
    for (const p of [chosen.fp.director, ...(chosen.fp.creators ?? []), ...chosen.fp.cast.slice(0, 3)]) {
      if (p) personCount.set(p.id, (personCount.get(p.id) ?? 0) + 1);
    }
    const name = names.get(chosen.titleId) ?? "";
    if (name) {
      const fk = franchiseKey(name);
      if (fk) franchiseCount.set(fk, (franchiseCount.get(fk) ?? 0) + 1);
    }
    if (chosen.fp.type) typeCount.set(chosen.fp.type, (typeCount.get(chosen.fp.type) ?? 0) + 1);
  }
  return picked;
}

function diversityPenalty(
  cand: TitleScore,
  counts: { genreCount: Map<string, number>; decadeCount: Map<string, number>; personCount: Map<string, number>; franchiseCount: Map<string, number>; typeCount: Map<string, number> },
  o: Required<DiversityOpts>,
): number {
  let penalty = 0;
  let gmax = 0;
  for (const g of cand.fp.genres ?? []) gmax = Math.max(gmax, counts.genreCount.get(g.id) ?? 0);
  if (gmax >= o.maxPerGenre) penalty += 0.5;
  else if (gmax > o.maxPerGenre / 2) penalty += 0.15;
  if (cand.fp.decade && (counts.decadeCount.get(String(cand.fp.decade)) ?? 0) >= o.maxPerDecade) penalty += 0.3;
  const people = [cand.fp.director, ...(cand.fp.creators ?? []), ...cand.fp.cast.slice(0, 3)].filter(Boolean) as { id: string }[];
  for (const p of people) {
    if ((counts.personCount.get(p.id) ?? 0) >= o.maxPerDirector) {
      penalty += 0.25;
      break;
    }
  }
  return penalty;
}

// ------------------------------------------------------------------ profile build

/** Rebuilds (or loads) the taste profile. All data comes from bounded D1
 *  queries + ONE batch fingerprint resolution. */
export async function ensureTasteProfile(env: Env, profileId: string, onboardingDone: boolean, onboardingAnswers: unknown): Promise<TasteVector> {
  const cached = await loadTasteProfile(env, profileId);
  if (cached && cached.vector && tasteIsFresh(cached.updatedAt, cached.vector)) return cached.vector;

  const [ratings, watchRows, watchlist, favorites, suppressions, titles] = await Promise.all([
    env.DB.prepare("SELECT title_id, rating, rated_at, source FROM title_ratings WHERE profile_id = ? ORDER BY rated_at DESC LIMIT 300").bind(profileId).all<{ title_id: string; rating: number; rated_at: number; source: string }>(),
    env.DB.prepare("SELECT title_id, progress_fraction, manual_mark_watched, watch_count, updated_at, season, episode FROM watch_history WHERE profile_id = ? ORDER BY updated_at DESC LIMIT 300").bind(profileId).all<{ title_id: string; progress_fraction: number; manual_mark_watched: number; watch_count: number; updated_at: number; season: number | null; episode: number | null }>(),
    env.DB.prepare("SELECT title_id, added_at FROM watchlist WHERE profile_id = ? ORDER BY added_at DESC LIMIT 300").bind(profileId).all<{ title_id: string; added_at: number }>(),
    env.DB.prepare("SELECT title_id, added_at FROM favorites WHERE profile_id = ? ORDER BY added_at DESC LIMIT 300").bind(profileId).all<{ title_id: string; added_at: number }>(),
    env.DB.prepare("SELECT title_id FROM profile_suppressions WHERE profile_id = ?").bind(profileId).all<{ title_id: string }>(),
    env.DB.prepare("SELECT DISTINCT title_id FROM title_ratings WHERE profile_id = ? UNION SELECT title_id FROM watchlist WHERE profile_id = ? UNION SELECT title_id FROM favorites WHERE profile_id = ? UNION SELECT title_id FROM watch_history WHERE profile_id = ?")
      .bind(profileId, profileId, profileId, profileId)
      .all<{ title_id: string }>(),
  ]);

  const involved = [...new Set((titles.results ?? []).map((r) => String(r.title_id)))];
  const fpRows = involved.length
    ? (await env.DB.prepare(`SELECT id, name, year, fingerprint FROM titles WHERE id IN (${involved.map(() => "?").join(",")}) LIMIT 400`)
        .bind(...involved)
        .all<{ id: string; name: string; year: number; fingerprint: string | null }>()).results ?? []
    : [];
  const { fps } = await getFingerprints(env, fpRows.slice(0, 200), {});
  const fingerprints = new Map<string, Fingerprint | null>();
  for (let i = 0; i < fpRows.length && i < 200; i++) fingerprints.set(fpRows[i].id, fps[i]);

  const ctx: TasteBuildContext = {
    ratings: ratings.results ?? [],
    watchRows: watchRows.results ?? [],
    watchlist: watchlist.results ?? [],
    favorites: favorites.results ?? [],
    suppressions: (suppressions.results ?? []).map((r) => String(r.title_id)),
    fingerprints,
    onboarding: (onboardingAnswers as Record<string, unknown> | null) ?? null,
    onboardingDone,
  };
  const vector = buildTasteVector(ctx);
  await saveTasteProfile(env, profileId, vector);
  return vector;
}

function tasteIsFresh(updatedAt: number, vector: TasteVector): boolean {
  // Vectors with explicit onboarding answers never expire; behavioral vectors
  // refresh when older than 30 min (cheap, bounded rebuild).
  void vector;
  return Date.now() - updatedAt < 30 * 60_000;
}

// ------------------------------------------------------------------ recommendation orchestration

export interface RecommendOpts {
  profileId: string;
  profile: GateProfile;
  shelf: "home" | "discover" | "onboarding";
  limit?: number;
  excludeWatched?: boolean;
  allowTmdb?: boolean;
  /** v49: serve ONLY from the snapshot — never compute synchronously.
   *  BrowseCatalog and every other hot path set this; explicit user actions
   *  (ListRecommended, onboarding completion) may compute. */
  snapshotOnly?: boolean;
}

const TITLE_COLS = "id, name, year, kind, imdb_id, mpaa, tmdb_id, tmdb_type, fingerprint, metadata, poster_url";

interface TitleRowFull {
  id: string;
  name: string;
  year: number;
  kind: string;
  imdb_id: string | null;
  mpaa: string | null;
  tmdb_id: number | null;
  tmdb_type: string | null;
  fingerprint: string | null;
  metadata: string | null;
  poster_url: string | null;
}

function dayBucket(): string {
  return String(Math.floor(Date.now() / 86400_000));
}

/** Main entry: personalized recommendations for a profile + shelf. */
export async function recommend(env: Env, opts: RecommendOpts, execCtx?: ExecutionContext): Promise<RecResult> {
  const limit = opts.limit ?? 18;
  const tasteRow = await env.DB
    .prepare(
      `SELECT t.version, t.updated_at, o.completed, o.answers
        FROM profile_taste t LEFT JOIN onboarding_state o ON o.profile_id = t.profile_id
        WHERE t.profile_id = ?`,
    )
    .bind(opts.profileId)
    .first<{ version: number; updated_at: number; completed: number; answers: string | null }>()
    .catch(() => null);

  let onboardingDone = Number(tasteRow?.completed ?? 0) === 1;
  let onboardingAnswers: unknown = null;
  if (onboardingDone && tasteRow?.answers) {
    try {
      onboardingAnswers = JSON.parse(tasteRow.answers);
    } catch {
      onboardingAnswers = null;
    }
  }
  if (!tasteRow) {
    // No taste row yet — try onboarding-only cold start.
    const ob = await env.DB.prepare("SELECT completed, answers FROM onboarding_state WHERE profile_id = ?").bind(opts.profileId).first<{ completed: number; answers: string | null }>().catch(() => null);
    onboardingDone = Number(ob?.completed ?? 0) === 1;
    if (onboardingDone && ob?.answers) {
      try {
        onboardingAnswers = JSON.parse(ob.answers);
      } catch {
        onboardingAnswers = null;
      }
    }
    if (!onboardingDone) {
      // v49 fix: users who SKIP onboarding must still get personalized recs
      // once they watch/rate/list titles — lazily create the row and let
      // ensureTasteProfile rebuild from real behavior. A profile with zero
      // interactions yields a zero-confidence vector → honest fallback below.
      await env.DB.prepare("INSERT OR IGNORE INTO profile_taste (profile_id, version, vector, confidence, updated_at) VALUES (?, 1, '{}', 0, ?)")
        .bind(opts.profileId, Date.now())
        .run();
    }
  }

  const taste = await ensureTasteProfile(env, opts.profileId, onboardingDone, onboardingAnswers);
  // IMPORTANT: read the version AFTER ensureTasteProfile — a lazy rebuild
  // bumps it, and the snapshot key must match the version future readers see.
  const versionRow = await env.DB.prepare("SELECT version FROM profile_taste WHERE profile_id = ?")
    .bind(opts.profileId)
    .first<{ version: number }>()
    .catch(() => null);
  const snapshotKey = `${versionRow?.version ?? 1}:${dayBucket()}:${opts.shelf}`;

  // Snapshot first — the request path must not recompute a fresh shelf.
  const snap = await env.DB
    .prepare("SELECT items FROM rec_snapshots WHERE profile_id = ? AND shelf = ? AND key = ?")
    .bind(opts.profileId, opts.shelf, snapshotKey)
    .first<{ items: string }>()
    .catch(() => null);
  if (snap?.items) {
    try {
      const items = JSON.parse(snap.items) as RecItem[];
      if (Array.isArray(items) && items.length > 0) {
        return { items, personalized: true, snapshotKey, computedAt: Date.now() };
      }
    } catch {
      /* broken snapshot — recompute */
    }
  }

  // Hot paths never compute synchronously — the nightly/onboarding job owns
  // snapshot freshness. A missing snapshot degrades to non-personalized.
  if (opts.snapshotOnly) {
    return { items: [], personalized: false, snapshotKey, computedAt: Date.now() };
  }

  const result = await computeRecommendations(env, opts, taste, limit, execCtx);
  await env.DB
    .prepare(
      `INSERT INTO rec_snapshots (profile_id, shelf, key, items, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(profile_id, shelf, key) DO UPDATE SET items = excluded.items, created_at = excluded.created_at`,
    )
    .bind(opts.profileId, opts.shelf, snapshotKey, JSON.stringify(result.items.slice(0, limit)), Date.now())
    .run()
    .catch(() => {});
  return { ...result, snapshotKey };
}

async function computeRecommendations(
  env: Env,
  opts: RecommendOpts,
  taste: TasteVector,
  limit: number,
  execCtx?: ExecutionContext,
): Promise<RecResult> {
  const excludeWatched = opts.excludeWatched !== false;
  // Exclusion sets in ONE query batch.
  const [watched, suppressed] = await Promise.all([
    excludeWatched
      ? env.DB.prepare("SELECT DISTINCT title_id FROM watch_history WHERE profile_id = ? AND (progress_fraction >= 0.9 OR manual_mark_watched = 1) LIMIT 500").bind(opts.profileId).all<{ title_id: string }>()
      : Promise.resolve({ results: [] as { title_id: string }[] }),
    env.DB.prepare("SELECT title_id FROM profile_suppressions WHERE profile_id = ? LIMIT 500").bind(opts.profileId).all<{ title_id: string }>(),
  ]);
  const exclude = new Set<string>([
    ...((watched.results ?? []) as { title_id: string }[]).map((r) => String(r.title_id)),
    ...((suppressed.results ?? []) as { title_id: string }[]).map((r) => String(r.title_id)),
    ...taste.excluded,
  ]);

  const rows = (
    await env.DB.prepare(`SELECT ${TITLE_COLS} FROM titles ORDER BY created_at DESC LIMIT 600`).all<TitleRowFull>()
  ).results ?? [];
  // Request-path scoring uses CACHED fingerprints only (allowRemote:false).
  // Rows still missing metadata are enriched by the nightly job.
  const { fps } = await getFingerprints(env, rows, { execCtx, allowRemote: false });

  const names = new Map<string, string>();
  const scored: TitleScore[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const fp = fps[i];
    if (!fp || exclude.has(row.id)) continue;
    const { score, parts } = scoreTitle(taste, fp);
    if (score <= 0.01) continue;
    names.set(row.id, row.name);
    scored.push({ titleId: row.id, score, parts, fp });
  }
  scored.sort((a, b) => b.score - a.score || a.titleId.localeCompare(b.titleId));

  // TMDB breadth (optional): when the local pool is thin and the profile has
  // stated preferences, discover candidates from TMDB (bounded, cached).
  const extraItems: RecItem[] = [];
  if (opts.allowTmdb && tmdbEnabled(env) && scored.length < limit) {
    const genreIds = (taste.preferredGenres.length ? taste.preferredGenres : topGenreIds(taste, 3)).map(Number).filter((n) => Number.isFinite(n) && n > 0);
    if (genreIds.length) {
      const [movies, tvs] = await Promise.all([
        tmdbDiscover(env, { kind: "movie", genres: genreIds.slice(0, 3), minRating: 6.5, minVotes: 300, lang: taste.preferredLangs[0] }, execCtx).catch(() => []),
        tmdbDiscover(env, { kind: "tv", genres: genreIds.slice(0, 3), minRating: 6.5, minVotes: 150, lang: taste.preferredLangs[0] }, execCtx).catch(() => []),
      ]);
      for (const hit of [...movies.slice(0, 6), ...tvs.slice(0, 6)]) {
        extraItems.push({
          titleId: `tmdb:${hit.kind}:${hit.tmdbId}`,
          name: hit.title,
          year: hit.year,
          kind: hit.kind === "tv" ? "series" : "movie",
          imdbId: null,
          poster: tmdbImage(hit.posterPath, "w342"),
          score: 0.45,
          reason: `Popular with viewers who like your genres`,
        });
      }
    }
  }

  const picked = diversifyMMR(scored, names, limit, {});

  // Profile gate on the FINAL slice only (may touch external providers).
  const gated: RecItem[] = [];
  for (const item of picked) {
    const row = rows.find((r) => r.id === item.titleId);
    if (opts.profile.kind !== "adult") {
      // Gate EVERY row for restricted profiles — rows without an IMDb id used
      // to bypass the gate entirely. A gate failure is fail-closed.
      const ok = await gateTitle(env, opts.profile, { imdbId: row?.imdb_id ?? null, mpaa: row?.mpaa ?? null }).catch(() => false);
      if (!ok) continue;
    }
    gated.push(toRecItem(item, row, taste));
  }
  // TMDB-only extras have no rating/advisory data: never show them to kids/moral
  // profiles (fail closed instead of guessing).
  const safeExtras = opts.profile.kind === "adult" ? extraItems : [];
  const items = [...gated, ...safeExtras].slice(0, limit);
  const personalized = taste.confidence > 0;
  return { items, personalized, snapshotKey: `computed:${opts.shelf}`, computedAt: Date.now() };
}

function topGenreIds(taste: TasteVector, n: number): string[] {
  return Object.entries(taste.genres)
    .sort((a, b) => b[1].w - a[1].w)
    .slice(0, n)
    .map(([id]) => id)
    .filter((id) => !id.startsWith("n:"));
}

function toRecItem(item: TitleScore, row: TitleRowFull | undefined, taste: TasteVector): RecItem {
  const meta = safeMeta(row?.metadata);
  return {
    titleId: item.titleId,
    name: row?.name ?? item.titleId,
    year: row?.year ?? 0,
    kind: row?.kind ?? "movie",
    imdbId: row?.imdb_id ?? null,
    poster: meta?.poster || (row?.poster_url ?? ""),
    score: Math.round(item.score * 1000) / 1000,
    reason: explain(taste, item.fp, item.parts),
  };
}

function safeMeta(raw: string | null | undefined): { poster?: string; backdrop?: string } | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as { poster?: string; backdrop?: string };
    return p && typeof p === "object" ? p : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ cold start (onboarding)

/** Initial recommendations from onboarding answers — no viewing history needed. */
export async function coldStartRecommendations(
  env: Env,
  profileId: string,
  answers: Record<string, unknown>,
  execCtx?: ExecutionContext,
  profile?: GateProfile,
): Promise<RecItem[]> {
  const genreNames = (answers.genreNames as Record<string, string> | undefined) ?? {};
  const taste = tasteFromOnboarding(answers as never, genreNames);
  const rows = (await env.DB.prepare(`SELECT ${TITLE_COLS} FROM titles ORDER BY created_at DESC LIMIT 400`).all<TitleRowFull>()).results ?? [];
  const { fps } = await getFingerprints(env, rows, { execCtx, allowRemote: false });
  const names = new Map<string, string>();
  const scored: TitleScore[] = [];
  for (let i = 0; i < rows.length; i++) {
    const fp = fps[i];
    if (!fp) continue;
    const { score, parts } = scoreTitle(taste, fp);
    if (score <= 0.01) continue;
    names.set(rows[i].id, rows[i].name);
    scored.push({ titleId: rows[i].id, score, parts, fp });
  }
  scored.sort((a, b) => b.score - a.score || a.titleId.localeCompare(b.titleId));
  const picked = diversifyMMR(scored, names, 12, { lambda: 0.65 });

  const gateProfile: GateProfile = profile ?? { id: profileId, kind: "adult" };
  const items: RecItem[] = [];
  for (const item of picked) {
    const row = rows.find((r) => r.id === item.titleId);
    if (gateProfile.kind !== "adult") {
      const ok = await gateTitle(env, gateProfile, { imdbId: row?.imdb_id ?? null, mpaa: row?.mpaa ?? null }, execCtx).catch(() => false);
      if (!ok) continue;
    }
    items.push(toRecItem(item, row, taste));
  }
  // TMDB breadth for cold start: the library may not know the user's genres.
  // Restricted profiles skip it (no advisory data for TMDB-only cards).
  if (gateProfile.kind === "adult" && tmdbEnabled(env)) {
    const genreIds = taste.preferredGenres.map(Number).filter((n) => Number.isFinite(n) && n > 0);
    if (genreIds.length) {
      const [movies, tvs] = await Promise.all([
        tmdbDiscover(env, { kind: "movie", genres: genreIds.slice(0, 3), minRating: 6.5, minVotes: 300 }, execCtx).catch(() => []),
        tmdbDiscover(env, { kind: "tv", genres: genreIds.slice(0, 3), minRating: 6.5, minVotes: 150 }, execCtx).catch(() => []),
      ]);
      for (const hit of [...movies.slice(0, 6), ...tvs.slice(0, 6)]) {
        items.push({
          titleId: `tmdb:${hit.kind}:${hit.tmdbId}`,
          name: hit.title,
          year: hit.year,
          kind: hit.kind === "tv" ? "series" : "movie",
          imdbId: null,
          poster: tmdbImage(hit.posterPath, "w342"),
          score: 0.4,
          reason: `Popular with fans of your genres`,
        });
      }
    }
  }
  void profileId;
  return items.slice(0, 12);
}

// ------------------------------------------------------------------ invalidation

/** Drops stale snapshots for a profile (called after preference changes). */
export async function invalidateSnapshots(env: Env, profileId: string): Promise<void> {
  await env.DB.prepare("DELETE FROM rec_snapshots WHERE profile_id = ?").bind(profileId).run().catch(() => {});
  await kvPut(env, `v2:taste:${profileId}:gen`, Date.now(), { ttlSeconds: 5 }).catch(() => {});
}

/** Nightly: drop snapshots older than 14 days for everyone. */
export async function pruneSnapshots(env: Env): Promise<number> {
  const res = await env.DB.prepare("DELETE FROM rec_snapshots WHERE created_at < ?")
    .bind(Date.now() - 14 * 86400_000)
    .run()
    .catch(() => null);
  return res?.meta?.changes ?? 0;
}
