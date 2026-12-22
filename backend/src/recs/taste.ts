// Per-profile taste profile (v49).
//
// A TasteVector is a weighted map of the entities a profile interacts with:
// genres, keywords, people (directors + creators + cast), languages, decades,
// runtime buckets and movie/tv balance — plus explicit preferences and
// exclusions set in onboarding or Settings.
//
// Signals (configurable, none equal):
//   explicit like        +0.80
//   high rating (4-5)    +1.00   (scaled by the rating itself)
//   completed watching   +0.60
//   watchlist add        +0.50
//   started watching     +0.25
//   immediate skip       -0.20
//   explicit dislike     -0.80
//   never-show-again     exclusion (not a weight — a hard filter)
//
// Time decay: each signal decays with a 120-day half-life so a movie watched
// two years ago cannot permanently distort today's taste. One unusual choice
// also cannot dominate: per-entity weights are clamped and the whole vector
// is L2-normalized per section.
//
// Persistence: profile_taste (version, vector JSON, confidence). Callers
// bump the version after interactions → recommendation snapshot keys change
// → caches invalidate. Rebuild cost is bounded (few hundred rows per profile)
// and the vector is cached in the two-tier kv store for 5 minutes.

import type { Env } from "../env";
import { kvDel, kvGet, kvPut } from "../lib/kv";

export interface EntityWeight {
  [id: string]: { name: string; w: number };
}

export interface TasteVector {
  v: 1;
  genres: EntityWeight;
  keywords: EntityWeight;
  people: EntityWeight; // directors + creators + cast in one space
  langs: EntityWeight;
  decades: EntityWeight;
  runtimes: EntityWeight; // short|standard|long
  types: EntityWeight;    // movie|tv
  // Explicit user preferences (onboarding / Settings) — strong, stable weight.
  preferredGenres: string[];   // TMDB genre ids
  dislikedGenres: string[];
  preferredLangs: string[];
  era: Era;
  runtimePref: RuntimePref;
  typePref: TypePref;
  experience: string;   // mood/experience answer (onboarding)
  priorities: string;   // what matters most (onboarding)
  excluded: string[];   // never-show-again title ids (mirror of suppressions)
  confidence: number;   // 0..1 — grows with signal count
  onboardingDone: boolean;
}

export const SIGNAL_WEIGHTS = {
  like: 0.8,
  ratingHigh: 1.0,
  completed: 0.6,
  watchlist: 0.5,
  started: 0.25,
  skip: -0.2,
  dislike: -0.8,
} as const;

export const TASTE_POLICY = {
  halfLifeDays: 120,          // older interactions fade out
  maxSignalsPerSource: 300,   // bound the scan (recent interactions only)
  clampPerEntity: 3,          // one title cannot dominate a section
  tasteCacheTtlSeconds: 300,  // 5-min kv cache
  genreWeight: 1.0,
  keywordWeight: 0.7,
  peopleWeight: 0.5,
} as const;

export type TasteAction =
  | "like" | "dislike" | "save" | "skip" | "not_interested"
  | "started" | "completed" | "rated" | "never_show";

const DECAY_STEP_MS = 86400_000;

function timeDecay(atMs: number, now: number): number {
  const ageDays = Math.max(0, (now - atMs) / DECAY_STEP_MS);
  return Math.pow(0.5, ageDays / TASTE_POLICY.halfLifeDays);
}

function bump(map: EntityWeight, id: string, name: string, w: number): void {
  if (!id || !w) return;
  const cur = map[id];
  if (cur) {
    cur.w += w;
    if (name && !cur.name) cur.name = name;
  } else {
    map[id] = { name: name || id, w };
  }
}

function clampSection(map: EntityWeight, clamp: number): void {
  for (const id of Object.keys(map)) {
    map[id].w = Math.max(-clamp, Math.min(clamp, map[id].w));
  }
}

function normalizeSection(map: EntityWeight): void {
  let norm = 0;
  for (const { w } of Object.values(map)) norm += w * w;
  norm = Math.sqrt(norm);
  if (norm > 1) {
    for (const id of Object.keys(map)) map[id].w /= norm;
  }
}

export type Era = "" | "new" | "mix" | "classic";
export type RuntimePref = "" | "short" | "standard" | "long";
export type TypePref = "" | "movies" | "tv" | "animation" | "mixed";

export function emptyTaste(): TasteVector {
  return {
    v: 1,
    genres: {},
    keywords: {},
    people: {},
    langs: {},
    decades: {},
    runtimes: {},
    types: {},
    preferredGenres: [],
    dislikedGenres: [],
    preferredLangs: [],
    era: "" as Era,
    runtimePref: "" as RuntimePref,
    typePref: "" as TypePref,
    experience: "",
    priorities: "",
    excluded: [],
    confidence: 0,
    onboardingDone: false,
  };
}

// ------------------------------------------------------------------ onboarding answers → seed vector

export interface OnboardingAnswers {
  genres?: (number | string)[];
  dislikedGenres?: (number | string)[];
  watchType?: string;
  experience?: string;
  priorities?: string;
  eras?: string;
  languages?: string[];
  runtime?: string;
  picks?: { liked?: string[]; disliked?: string[]; notInterested?: string[] };
  genreNames?: Record<string, string>;
}

/** Cold-start vector from onboarding answers. Explicit preferences get a
 *  stable moderate weight (the user SAID this) — real behavior later refines. */
export function tasteFromOnboarding(answers: OnboardingAnswers, genreNames: Record<string, string> = {}): TasteVector {
  const t = emptyTaste();
  const names = { ...genreNames, ...(answers.genreNames ?? {}) };
  for (const gid of answers.genres ?? []) {
    const id = String(gid);
    bump(t.genres, id, names[id] ?? id, 1.0);
  }
  for (const gid of answers.dislikedGenres ?? []) {
    const id = String(gid);
    bump(t.genres, id, names[id] ?? id, -0.8);
  }
  t.preferredGenres = (answers.genres ?? []).map(String);
  t.dislikedGenres = (answers.dislikedGenres ?? []).map(String);
  t.preferredLangs = (answers.languages ?? []).map(String);
  t.era = ["new", "mix", "classic"].includes(answers.eras ?? "") ? (answers.eras as "new" | "mix" | "classic") : "";
  t.runtimePref = ["short", "standard", "long"].includes(answers.runtime ?? "") ? (answers.runtime as "short" | "standard" | "long") : "";
  t.experience = answers.experience ?? "";
  t.priorities = answers.priorities ?? "";
  // watchType → type preference
  if (answers.watchType === "movies") t.typePref = "movies";
  else if (answers.watchType === "tv") t.typePref = "tv";
  else if (answers.watchType === "animation") t.typePref = "animation";
  else t.typePref = "mixed";
  if (t.typePref === "movies") bump(t.types, "movie", "Movies", 0.8);
  if (t.typePref === "tv") bump(t.types, "tv", "Series", 0.8);
  if (t.typePref === "animation") {
    bump(t.genres, "16", names["16"] ?? "Animation", 0.9);
    t.preferredGenres = [...new Set([...t.preferredGenres, "16"])];
  }
  // era preference → decade boost handled by engine filters, not the vector
  t.confidence = 0.35; // stated-but-not-yet-shown preferences
  t.onboardingDone = true;
  normalizeSection(t.genres);
  clampSection(t.genres, TASTE_POLICY.clampPerEntity);
  return t;
}

// ------------------------------------------------------------------ building from real behavior

interface RatingRow { title_id: string; rating: number; rated_at: number; source: string }
interface WatchRow { title_id: string; progress_fraction: number; manual_mark_watched: number; watch_count: number; updated_at: number; season: number | null; episode: number | null }
interface FpTitle { id: string; fingerprint: string | null }

/** Fingerprint of every title we need. Resolved by the caller in one batch —
 *  taste building must never trigger per-title upstream fetches. */
export interface TasteBuildContext {
  ratings: RatingRow[];
  watchRows: WatchRow[];
  watchlist: { title_id: string; added_at: number }[];
  favorites: { title_id: string; added_at: number }[];
  suppressions: string[];
  fingerprints: Map<string, import("./fingerprint").Fingerprint | null>;
  onboarding: OnboardingAnswers | null;
  onboardingDone: boolean;
}

export function buildTasteVector(ctx: TasteBuildContext): TasteVector {
  const now = Date.now();
  const t = ctx.onboardingDone && ctx.onboarding
    ? tasteFromOnboarding(ctx.onboarding)
    : emptyTaste();
  if (ctx.onboardingDone) t.onboardingDone = true;

  const fpOf = (titleId: string) => ctx.fingerprints.get(titleId) ?? null;

  const absorb = (titleId: string, weight: number): void => {
    const fp = fpOf(titleId);
    if (!fp) return;
    const d = 1; // decay already applied to the signal weight below
    for (const g of fp.genres ?? []) bump(t.genres, g.id, g.name, weight * d * TASTE_POLICY.genreWeight);
    for (const k of fp.keywords ?? []) bump(t.keywords, k.id, k.name, weight * d * TASTE_POLICY.keywordWeight);
    if (fp.director) bump(t.people, fp.director.id, fp.director.name, weight * d * TASTE_POLICY.peopleWeight * 0.8);
    for (const c of fp.creators ?? []) bump(t.people, c.id, c.name, weight * d * TASTE_POLICY.peopleWeight * 0.7);
    for (const c of (fp.cast ?? []).slice(0, 4)) bump(t.people, c.id, c.name, weight * d * TASTE_POLICY.peopleWeight * 0.4);
    if (fp.lang) bump(t.langs, fp.lang, fp.lang, weight * d * 0.3);
    if (fp.decade) bump(t.decades, String(fp.decade), `${fp.decade}s`, weight * d * 0.3);
    if (fp.runtime) bump(t.runtimes, fp.runtime, fp.runtime, weight * d * 0.2);
    if (fp.type) bump(t.types, fp.type, fp.type, weight * d * 0.3);
  };

  // Ratings — strongest signal. 5★ ≈ +1.0, 1★ ≈ -0.8.
  let signals = 0;
  for (const r of ctx.ratings.slice(0, TASTE_POLICY.maxSignalsPerSource)) {
    const decay = timeDecay(r.rated_at, now);
    const w = ((r.rating - 3) / 2) * SIGNAL_WEIGHTS.ratingHigh * decay;
    absorb(r.title_id, w);
    signals++;
  }
  // Watching behavior.
  for (const row of ctx.watchRows.slice(0, TASTE_POLICY.maxSignalsPerSource)) {
    const decay = timeDecay(row.updated_at, now);
    const progress = Number(row.progress_fraction ?? 0);
    const completed = row.manual_mark_watched === 1 || progress >= 0.9;
    const abandoned = progress > 0 && progress < 0.05 && row.watch_count <= 1;
    if (completed) absorb(row.title_id, SIGNAL_WEIGHTS.completed * decay);
    else if (abandoned) absorb(row.title_id, SIGNAL_WEIGHTS.skip * decay);
    else if (progress > 0) absorb(row.title_id, SIGNAL_WEIGHTS.started * decay);
    signals++;
  }
  // Watchlist + favorites — intention signals.
  for (const w of ctx.watchlist.slice(0, TASTE_POLICY.maxSignalsPerSource)) {
    absorb(w.title_id, SIGNAL_WEIGHTS.watchlist * timeDecay(w.added_at, now) * 0.8);
    signals++;
  }
  for (const f of ctx.favorites.slice(0, TASTE_POLICY.maxSignalsPerSource)) {
    absorb(f.title_id, SIGNAL_WEIGHTS.like * timeDecay(f.added_at, now));
    signals++;
  }

  clampSection(t.genres, TASTE_POLICY.clampPerEntity);
  clampSection(t.keywords, TASTE_POLICY.clampPerEntity);
  clampSection(t.people, TASTE_POLICY.clampPerEntity);
  normalizeSection(t.genres);
  normalizeSection(t.keywords);
  normalizeSection(t.people);
  normalizeSection(t.langs);
  normalizeSection(t.decades);
  normalizeSection(t.runtimes);
  normalizeSection(t.types);

  // Confidence: how much real evidence backs this vector (onboarding alone
  // caps at 0.35; 25+ real signals ≈ 0.9+).
  const evidence = Math.min(1, signals / 25);
  t.confidence = ctx.onboardingDone
    ? Math.min(1, 0.35 + 0.65 * evidence)
    : Math.min(0.9, evidence);
  t.excluded = [...new Set(ctx.suppressions)];
  return t;
}

// ------------------------------------------------------------------ persistence

export interface StoredTaste {
  profileId: string;
  version: number;
  vector: TasteVector;
  confidence: number;
  updatedAt: number;
}

function parseVector(raw: string | null): TasteVector | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as TasteVector;
    if (p && typeof p === "object" && p.genres) return p;
    return null;
  } catch {
    return null;
  }
}

/** Loads the stored taste vector (kv-cached 5 min, then D1). */
export async function loadTasteProfile(env: Env, profileId: string): Promise<StoredTaste | null> {
  const cacheKey = `v2:taste:${profileId}`;
  const cached = await kvGet<StoredTaste>(env, cacheKey);
  if (cached && cached.vector?.genres) return cached;
  const row = await env.DB.prepare("SELECT profile_id, version, vector, confidence, updated_at FROM profile_taste WHERE profile_id = ?")
    .bind(profileId)
    .first<{ profile_id: string; version: number; vector: string; confidence: number; updated_at: number }>();
  if (!row) return null;
  const vector = parseVector(row.vector);
  if (!vector) return null;
  const out: StoredTaste = { profileId, version: Number(row.version ?? 1), vector, confidence: Number(row.confidence ?? 0), updatedAt: Number(row.updated_at ?? 0) };
  await kvPut(env, cacheKey, out, { ttlSeconds: TASTE_POLICY.tasteCacheTtlSeconds });
  return out;
}

export async function saveTasteProfile(env: Env, profileId: string, vector: TasteVector): Promise<StoredTaste> {
  const existing = await env.DB.prepare("SELECT version FROM profile_taste WHERE profile_id = ?").bind(profileId).first<{ version: number }>();
  const version = (Number(existing?.version ?? 0) || 0) + 1;
  const stored: StoredTaste = {
    profileId,
    version,
    vector,
    confidence: vector.confidence,
    updatedAt: Date.now(),
  };
  await env.DB.prepare(
    `INSERT INTO profile_taste (profile_id, version, vector, confidence, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(profile_id) DO UPDATE SET version = excluded.version, vector = excluded.vector, confidence = excluded.confidence, updated_at = excluded.updated_at`,
  )
    .bind(profileId, version, JSON.stringify(vector), vector.confidence, stored.updatedAt)
    .run();
  await kvPut(env, `v2:taste:${profileId}`, stored, { ttlSeconds: TASTE_POLICY.tasteCacheTtlSeconds });
  return stored;
}

/** Cheap cache invalidation: drop the 5-min kv copy so the next read
 *  rebuilds from D1 (which callers updated). */
export async function invalidateTasteCache(env: Env, profileId: string): Promise<void> {
  await kvDel(env, `v2:taste:${profileId}`).catch(() => {});
}

// Per-isolate bump throttle: watch-position events arrive every few seconds
// per viewer; one D1 write per heartbeat would burn the write budget for a
// signal that changes taste only when playback FINISHES or switches title.
// Strong signals (ratings, watchlist, favorites, suppressions) call with
// force=true and always write.
const BUMP_WINDOW_MS = 120_000;
const lastBump = new Map<string, number>();

export async function bumpTasteVersion(env: Env, profileId: string, force = false): Promise<void> {
  if (!profileId) return;
  const now = Date.now();
  const last = lastBump.get(profileId) ?? 0;
  if (!force && now - last < BUMP_WINDOW_MS) return;
  lastBump.set(profileId, now);
  if (lastBump.size > 500) {
    // Bound the in-memory map on pathological multi-profile isolates.
    for (const [k, v] of lastBump) {
      if (now - v > BUMP_WINDOW_MS) lastBump.delete(k);
    }
  }
  await env.DB.prepare("UPDATE profile_taste SET version = version + 1, updated_at = ? WHERE profile_id = ?")
    .bind(now, profileId)
    .run()
    .catch(() => {});
  await invalidateTasteCache(env, profileId);
}
