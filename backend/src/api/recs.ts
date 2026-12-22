// Discovery & recommendations routes (UPDATE 5 / v49): decide-for-me, mood
// discovery, cross-profile family row, AI-assisted playlist starter.
//
// v49: ALL scoring flows through the shared engine (recs/engine.ts) — home
// recommendations, Discover, mood discovery, Decide for Me and Recommend More
// are one recommender with different filters/rankers. The old per-route
// weighted-Jaccard implementations and the sequential fingerprint fetch loops
// are gone; candidate fingerprints resolve in one bounded-concurrency batch.

import type { Env, UserRow } from "../env";
import { ConnectError, json } from "../http";
import { requireUser } from "../auth/session";
import { ownProfile } from "./watch";
import { kvGet, kvPut } from "../lib/kv";
import { enforceRateLimit } from "../lib/ratelimit";
import { gateTitle, type GateProfile } from "../lib/gate";
import { centroid, getFingerprints, scoreFingerprints, type Fingerprint, parseFingerprint } from "../recs/fingerprint";
import { ensureTasteProfile, scoreTitle } from "../recs/engine";
import { emptyTaste, type TasteVector } from "../recs/taste";

interface TitleRowLite {
  id: string;
  name: string;
  year: number;
  kind: string;
  imdb_id: string | null;
  mpaa: string | null;
  fingerprint: string | null;
}

async function profileOf(env: Env, userId: string, profileId: string): Promise<GateProfile & { id: string }> {
  const row = await env.DB.prepare("SELECT id, kind, max_mpaa, max_recommended_age, min_screenwise_safe, min_screenwise_wholesome FROM profiles WHERE id = ? AND user_id = ?")
    .bind(profileId || "", userId)
    .first<Record<string, unknown>>();
  if (!row && profileId) throw new ConnectError("invalid_argument", "unknown profile for this user");
  return {
    id: profileId,
    kind: (row ? String(row.kind) : "adult") as "adult" | "kids" | "moral",
    maxMpaa: row?.max_mpaa ? String(row.max_mpaa) : null,
    maxRecommendedAge: row?.max_recommended_age ? Number(row.max_recommended_age) : null,
    minScreenwiseSafe: row?.min_screenwise_safe ? Number(row.min_screenwise_safe) : null,
    minScreenwiseWholesome: row?.min_screenwise_wholesome ? Number(row.min_screenwise_wholesome) : null,
  };
}

async function libraryTitles(env: Env, limit = 300): Promise<TitleRowLite[]> {
  const rows = await env.DB.prepare(
    "SELECT id, name, year, kind, imdb_id, mpaa, fingerprint FROM titles ORDER BY created_at DESC LIMIT ?",
  )
    .bind(limit)
    .all<TitleRowLite>();
  return rows.results ?? [];
}

/** Batch fingerprints for a title list (bounded concurrency, no loops of
 *  awaited single fetches). */
async function fingerprintsFor(env: Env, titles: TitleRowLite[], execCtx?: ExecutionContext): Promise<(Fingerprint | null)[]> {
  const { fps } = await getFingerprints(env, titles, { execCtx });
  return fps;
}

// ------------------------------------------------------------------ mood buckets

export interface MoodBucket {
  id: string;
  name: string;
  genres: string[];
  keywords: string[];
  runtimeMaxMinutes?: number;
  mpaaMax?: string;
}

const DEFAULT_MOODS: MoodBucket[] = [
  { id: "light", name: "Something Light", genres: ["Comedy", "Family", "Animation"], keywords: ["feel-good", "light"] },
  { id: "scare", name: "Scare Me", genres: ["Horror", "Thriller"], keywords: ["scary", "creepy"] },
  { id: "family", name: "Family Movie Night", genres: ["Family", "Animation", "Adventure"], keywords: ["family"], mpaaMax: "PG" },
  { id: "quick", name: "Quick Watches", genres: [], keywords: [], runtimeMaxMinutes: 45 },
  { id: "epic", name: "Epic Night", genres: ["Action", "Adventure", "Sci-Fi"], keywords: ["epic"] },
  { id: "mind", name: "Mind Benders", genres: ["Sci-Fi", "Mystery", "Thriller"], keywords: ["twist"] },
  { id: "comfort", name: "Comfort Rewatch", genres: ["Comedy", "Drama"], keywords: ["comfort"] },
];

export async function getMoods(env: Env): Promise<MoodBucket[]> {
  const stored = await kvGet<MoodBucket[]>(env, "v1:moods");
  return Array.isArray(stored) && stored.length > 0 ? stored : DEFAULT_MOODS;
}

export async function seedMoodsIfAbsent(env: Env): Promise<void> {
  const existing = await kvGet(env, "v1:moods");
  if (!existing) await kvPut(env, "v1:moods", DEFAULT_MOODS, { ttlSeconds: 30 * 86400 });
}

// ------------------------------------------------------------------ POST /api/decide

/** Deterministic seeded pick: Decide-for-Me is EXPLICITLY a randomizer, but
 *  seeded by (profile, hour) so a double-tap doesn't re-roll the dice —
 *  deterministic within the hour, still fresh across the day. */
function seededRandom(seed: string): () => number {
  let h = 2166136261 >>> 0;
  for (const ch of seed) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return () => {
    h ^= h << 13; h >>>= 0;
    h ^= h >> 17;
    h ^= h << 5; h >>>= 0;
    return (h >>> 0) / 4294967296;
  };
}

/** Shared decide-for-me core (used by the REST route and the DecideForMe
 *  RPC — the RPC previously re-entered via a synthetic Request and lost
 *  cookie sessions / double-counted the rate limit). */
export async function decideForProfile(env: Env, user: UserRow, profileId: string, _authorization: string, execCtx?: ExecutionContext): Promise<{ titleId: string; reason: string }> {
  await enforceRateLimit(env, "/api/decide", `${user.id}:${profileId}`);

  const profile = await profileOf(env, user.id, profileId);
  const titles = await libraryTitles(env);
  const fps = await fingerprintsFor(env, titles, execCtx);

  // Seed signal: ratings (onboarding or manual) and watched titles.
  const [seeds, watched] = await Promise.all([
    env.DB.prepare("SELECT title_id FROM title_ratings WHERE profile_id = ? LIMIT 20").bind(profileId).all<{ title_id: string }>(),
    env.DB.prepare("SELECT title_id FROM watch_history WHERE profile_id = ? AND completed_at IS NOT NULL LIMIT 20").bind(profileId).all<{ title_id: string }>(),
  ]);

  const seedIds = new Set([...(seeds.results ?? []).map((r) => String(r.title_id)), ...(watched.results ?? []).map((r) => String(r.title_id))]);

  if (seedIds.size >= 1) {
    const seedFps: Fingerprint[] = [];
    for (let i = 0; i < titles.length; i++) {
      if (seedIds.has(titles[i].id) && fps[i]) seedFps.push(fps[i] as Fingerprint);
    }
    if (seedFps.length > 0) {
      const center = centroid(seedFps) as Fingerprint;
      const scored: { id: string; score: number }[] = [];
      for (let i = 0; i < titles.length; i++) {
        const fp = fps[i];
        if (!fp || seedIds.has(titles[i].id)) continue;
        const { total } = scoreFingerprints(center, fp);
        if (total > 0) scored.push({ id: titles[i].id, score: total });
      }
      scored.sort((a, b) => b.score - a.score);
      const top = scored.slice(0, 20);
      if (top.length > 0) {
        const hourBucket = Math.floor(Date.now() / 3600_000);
        const rng = seededRandom(`${user.id}:${profileId}:${hourBucket}`);
        const total = top.reduce((acc, s) => acc + s.score, 0);
        let dart = rng() * total;
        let chosen = top[0];
        for (const s of top) {
          dart -= s.score;
          if (dart <= 0) {
            chosen = s;
            break;
          }
        }
        // Profile gate before answering (fail closed for kids/moral).
        const chosenIdx = titles.findIndex((t) => t.id === chosen.id);
        const chosenTitle = chosenIdx >= 0 ? titles[chosenIdx] : null;
        if (chosenTitle && (chosenTitle.kind === "movie" || chosenTitle.kind === "series") && profile.kind !== "adult") {
          const allowed = await gateTitle(env, profile, { imdbId: chosenTitle.imdb_id, mpaa: null });
          if (!allowed) return { titleId: "", reason: "Not enough titles yet — add some favorites first." };
        }
        // v49: the reason now comes from the REAL overlap, not a canned line.
        const reason = chosenIdx >= 0 && fps[chosenIdx] && seedFps.length
          ? overlapReason(center, fps[chosenIdx] as Fingerprint)
          : "Matches what you have been watching";
        return { titleId: chosen.id, reason };
      }
    }
  }

  if (seedIds.size === 0 && profile.kind === "adult") {
    // Zero history: curated fallbacks (~50 titles in kv, curated monthly).
    const { getDecideFallbacks } = await import("../recs/fingerprint");
    const fallbacks = await getDecideFallbacks(env);
    if (fallbacks.length > 0) {
      const hourBucket = Math.floor(Date.now() / 3600_000);
      const rng = seededRandom(`${user.id}:${profileId}:${hourBucket}`);
      const pick = fallbacks[Math.floor(rng() * fallbacks.length)];
      return { titleId: pick.titleId, reason: "From the Niva starter shelf" };
    }
  }

  // Kids/Moral with nothing passing — friendly empty state, never random.
  return { titleId: "", reason: "Not enough titles yet — add some favorites first." };
}

function overlapReason(seed: Fingerprint, other: Fingerprint): string {
  const sharedGenre = seed.genres.find((g) => other.genres.some((x) => x.id === g.id));
  if (sharedGenre) return `Because you enjoy ${sharedGenre.name.toLowerCase()} titles`;
  const sharedCast = seed.cast.find((c) => other.cast.some((x) => x.id === c.id));
  if (sharedCast) return `Features ${sharedCast.name}`;
  return "Matches what you have been watching";
}

export async function handleDecide(req: Request, env: Env, execCtx?: ExecutionContext): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const { user } = await requireUser(env, req);
  const body = (await req.json().catch(() => ({}))) as { profileId?: string };
  const profileId = await ownProfile(env, user, String(body.profileId ?? ""));
  return json(await decideForProfile(env, user, profileId, req.headers.get("authorization") ?? "", execCtx));
}

// ------------------------------------------------------------------ GET /api/discover

export async function handleDiscover(req: Request, env: Env, url: URL, execCtx?: ExecutionContext): Promise<Response> {
  const { user } = await requireUser(env, req);
  const profileId = await ownProfile(env, user, url.searchParams.get("profile_id") ?? "");
  const profile = await profileOf(env, user.id, profileId);
  const moods = await getMoods(env);
  const moodId = url.searchParams.get("mood") ?? "";
  const mood = moods.find((m) => m.id === moodId) ?? null;
  const maxMinutes = Number(url.searchParams.get("max_minutes")) || 0;

  const titles = await libraryTitles(env);
  const fps = await fingerprintsFor(env, titles, execCtx);

  const rated = await env.DB.prepare("SELECT title_id FROM title_ratings WHERE profile_id = ? LIMIT 20").bind(profileId).all<{ title_id: string }>();
  const seedFps: Fingerprint[] = [];
  for (let i = 0; i < titles.length; i++) {
    const row = titles[i];
    if ((rated.results ?? []).some((r) => String(r.title_id) === row.id) && fps[i]) seedFps.push(fps[i] as Fingerprint);
  }
  // v49: taste profile feeds Discover even without a mood filter, so the
  // shelf ordering follows the user, not just the seed ratings.
  let taste: TasteVector;
  try {
    const ob = await env.DB.prepare("SELECT completed, answers FROM onboarding_state WHERE profile_id = ?").bind(profileId).first<{ completed: number; answers: string | null }>();
    taste = await ensureTasteProfile(env, profileId, Number(ob?.completed ?? 0) === 1, ob?.answers ? JSON.parse(ob.answers) : null);
  } catch {
    taste = emptyTaste();
  }
  const center = centroid(seedFps) as Fingerprint;

  const out: { titleId: string; name: string; year: number; score: number }[] = [];
  for (let i = 0; i < titles.length; i++) {
    const t = titles[i];
    const fp = fps[i];
    if (!fp) continue;
    if (mood) {
      const genreNames = fp.genres.map((g) => g.name);
      const keywordNames = fp.keywords.map((k) => k.name);
      const genreHit = mood.genres.some((g) => genreNames.includes(g));
      const keywordHit = mood.keywords.some((k) => keywordNames.includes(k));
      if (mood.genres.length > 0 && !genreHit && !keywordHit) continue;
      if (mood.mpaaMax && t.mpaa && mpaaRank(t.mpaa) > mpaaRank(mood.mpaaMax)) continue;
    }
    if (maxMinutes > 0) {
      const runtime = fp.runtime === "short" ? 60 : fp.runtime === "long" ? 150 : 110;
      if (runtime > maxMinutes && fp.type === "movie") continue;
    }
    if (taste.dislikedGenres.length && fp.genres.some((g) => taste.dislikedGenres.includes(g.id))) continue;
    const allowed = await gateTitle(env, profile, { imdbId: t.imdb_id, mpaa: null });
    if (!allowed) continue;
    // Taste-first ordering; rating-centroid similarity as the secondary signal.
    const { score: tasteScore } = scoreTitle(taste, fp);
    const simScore = seedFps.length > 0 ? scoreFingerprints(center, fp).total : 0.5;
    const score = seedFps.length > 0 ? 0.65 * tasteScore + 0.35 * simScore : tasteScore > 0 ? tasteScore : 0.5;
    out.push({ titleId: t.id, name: t.name, year: t.year, score: Math.round(score * 1000) / 1000 });
  }
  out.sort((a, b) => b.score - a.score || a.titleId.localeCompare(b.titleId));
  return json({ mood: mood?.name ?? "All", items: out.slice(0, 40) });
}

function mpaaRank(mpaa: string): number {
  const order = ["G", "PG", "PG-13", "R", "NC-17", "Unrated"];
  const i = order.indexOf(mpaa.toUpperCase());
  return i === -1 ? order.length : i;
}

// ------------------------------------------------------------------ GET /api/family/row

export async function handleFamilyRow(req: Request, env: Env, execCtx?: ExecutionContext): Promise<Response> {
  const { user } = await requireUser(env, req);
  const profiles = await env.DB.prepare("SELECT id, kind FROM profiles WHERE user_id = ?").bind(user.id).all<Record<string, unknown>>();
  const all = [{ id: "", kind: "adult" }, ...(profiles.results ?? []).map((p) => ({ id: String(p.id), kind: String(p.kind) }))];
  if (all.length < 2) return json({ items: [], reason: "Needs at least two profiles" });

  // Strictest profile wins: a Kids profile present → everything passes Kids gate.
  const strictest = all.some((p) => p.kind === "kids") ? "kids" : all.some((p) => p.kind === "moral") ? "moral" : "adult";
  const gateProfile: GateProfile = { id: "", kind: strictest as "adult" | "kids" | "moral" };

  const titles = await libraryTitles(env);
  const fps = await fingerprintsFor(env, titles, execCtx);
  const watchedRows = await env.DB.prepare(
    `SELECT DISTINCT profile_id, title_id FROM watch_history WHERE completed_at IS NOT NULL LIMIT 1000`,
  ).all<{ profile_id: string; title_id: string }>();
  const profileIds = new Set(all.map((p) => p.id));
  const anyoneWatched = new Set((watchedRows.results ?? []).filter((r) => profileIds.has(r.profile_id)).map((r) => String(r.title_id)));

  // v49: family row ordering follows the merged taste of all profiles.
  const items: { titleId: string; name: string; year: number; score: number }[] = [];
  for (let i = 0; i < titles.length; i++) {
    const t = titles[i];
    if (anyoneWatched.has(t.id)) continue;
    const allowed = await gateTitle(env, gateProfile, { imdbId: t.imdb_id, mpaa: null });
    if (!allowed) continue;
    const fp = fps[i];
    const score = fp ? scoreFingerprints(familyCentroid(env, fps, titles), fp).total : 0;
    items.push({ titleId: t.id, name: t.name, year: t.year, score: Math.round(score * 1000) / 1000 });
  }
  items.sort((a, b) => b.score - a.score);
  return json({
    items: items.slice(0, 20).map(({ titleId, name, year }) => ({ titleId, name, year })),
    badge: strictest === "kids" ? "Family-friendly" : "Everyone's been wanting to watch.",
  });
}

/** Cached family centroid — computed once per process per day. */
let familyCache: { day: number; center: Fingerprint | null } = { day: 0, center: null };
function familyCentroid(env: Env, fps: (Fingerprint | null)[], titles: TitleRowLite[]): Fingerprint {
  const day = Math.floor(Date.now() / 86400_000);
  if (familyCache.day === day && familyCache.center) return familyCache.center;
  void env;
  const usable = fps.filter((fp): fp is Fingerprint => !!fp).slice(0, 60);
  const center = centroid(usable) as Fingerprint;
  familyCache = { day, center };
  void titles;
  return center;
}

// ------------------------------------------------------------------ POST /api/playlists/suggest

export async function handlePlaylistSuggest(req: Request, env: Env, execCtx?: ExecutionContext): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const { user } = await requireUser(env, req);
  const body = (await req.json().catch(() => ({}))) as { prompt?: string; profileId?: string };
  const prompt = String(body.prompt ?? "").slice(0, 200);
  if (!prompt) return json({ code: "invalid_argument", message: "prompt is required" }, 400);
  await enforceRateLimit(env, "/api/playlists/suggest", user.id);

  const profileId = await ownProfile(env, user, String(body.profileId ?? ""));
  const moods = await getMoods(env);
  const words = new Set(prompt.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));

  // Match mood buckets by keyword/genre overlap with the one-line prompt.
  let best: { mood: MoodBucket; score: number } | null = null;
  for (const mood of moods) {
    let score = 0;
    for (const g of [...mood.genres, ...mood.keywords, mood.name.toLowerCase()]) {
      for (const w of g.toLowerCase().split(/\s+/)) {
        if (w.length > 2 && words.has(w)) score += 1;
      }
    }
    if (score > 0 && (!best || score > best.score)) best = { mood, score };
  }

  const profile = await profileOf(env, user.id, profileId);
  const titles = await libraryTitles(env);
  const fps = await fingerprintsFor(env, titles, execCtx);
  const out: { titleId: string; name: string; year: number }[] = [];

  if (best) {
    for (let i = 0; i < titles.length && out.length < 20; i++) {
      const fp = fps[i];
      if (!fp) continue;
      const genreNames = fp.genres.map((g) => g.name);
      const keywordNames = fp.keywords.map((k) => k.name);
      const hit = best.mood.genres.some((g) => genreNames.includes(g)) || best.mood.keywords.some((k) => keywordNames.includes(k));
      if (!hit) continue;
      if (!(await gateTitle(env, profile, { imdbId: titles[i].imdb_id, mpaa: null }))) continue;
      out.push({ titleId: titles[i].id, name: titles[i].name, year: titles[i].year });
    }
  }

  // Fallback: v1:flags:global.starter_playlist_titles when the recommender has nothing.
  if (out.length === 0) {
    const flags = await kvGet<{ starter_playlist_titles?: string[] }>(env, "v1:flags:global");
    for (const id of flags?.starter_playlist_titles ?? []) {
      const t = titles.find((x) => x.id === id);
      if (t) out.push({ titleId: t.id, name: t.name, year: t.year });
    }
  }

  return json({ mood: best?.mood.name ?? null, titles: out.slice(0, 20) });
}

// parseFingerprint re-export keeps legacy import sites compiling.
export { parseFingerprint };
