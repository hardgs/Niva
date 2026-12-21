// Discovery & recommendations routes (UPDATE 5): decide-for-me, mood
// discovery, cross-profile family row, AI-assisted playlist starter.

import type { Env, UserRow } from "../env";
import { ConnectError, json } from "../http";
import { requireUser } from "../auth/session";
import { ownProfile } from "./watch";
import { kvGet, kvPut } from "../lib/kv";
import { enforceRateLimit } from "../lib/ratelimit";
import { gateTitle, type GateProfile } from "../lib/gate";
import { centroid, getFingerprint, similarity, type Fingerprint } from "../recs/fingerprint";

interface TitleRowLite {
  id: string;
  name: string;
  year: number;
  kind: string;
  imdb_id: string | null;
  fingerprint: string | null;
}

async function profileOf(env: Env, userId: string, profileId: string): Promise<GateProfile & { id: string }> {
  const row = await env.DB.prepare("SELECT * FROM profiles WHERE id = ? AND user_id = ?")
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
    "SELECT id, name, year, kind, imdb_id, fingerprint FROM titles ORDER BY created_at DESC LIMIT ?",
  )
    .bind(limit)
    .all<TitleRowLite>();
  return rows.results ?? [];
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
  if (!existing) await kvPut(env, "v1:moods", DEFAULT_MOODS);
}

// ------------------------------------------------------------------ POST /api/decide

/** Shared decide-for-me core (used by the REST route and the DecideForMe
 *  RPC — v12 fix: the RPC previously re-entered via a synthetic Request and
 *  lost cookie sessions / double-counted the rate limit). */
export async function decideForProfile(env: Env, user: UserRow, profileId: string, _authorization: string): Promise<{ titleId: string; reason: string }> {
  await enforceRateLimit(env, "/api/decide", `${user.id}:${profileId}`);

  const profile = await profileOf(env, user.id, profileId);
  const titles = await libraryTitles(env);

  // Seed signal: ratings (onboarding or manual) and watched titles.
  const seeds = await env.DB.prepare(
    "SELECT title_id FROM title_ratings WHERE profile_id = ? LIMIT 20",
  )
    .bind(profileId)
    .all();
  const watched = await env.DB.prepare(
    "SELECT title_id FROM watch_history WHERE profile_id = ? AND completed_at IS NOT NULL LIMIT 20",
  )
    .bind(profileId)
    .all();

  const seedIds = new Set([...(seeds.results ?? []).map((r) => String(r.title_id)), ...(watched.results ?? []).map((r) => String(r.title_id))]);
  const picks: { titleId: string; reason: string }[] = [];

  if (seedIds.size >= 1) {
    // (1)+(2): content-based over the profile's seeds.
    const seedRows = titles.filter((t) => seedIds.has(t.id));
    const seedFps: Fingerprint[] = [];
    for (const s of seedRows) {
      const fp = await getFingerprint(env, s);
      if (fp) seedFps.push(fp);
    }
    if (seedFps.length > 0) {
      const center = centroid(seedFps) as Fingerprint;
      const scored: { id: string; score: number; name: string }[] = [];
      for (const t of titles) {
        if (seedIds.has(t.id)) continue;
        const fp = await getFingerprint(env, t);
        if (!fp) continue;
        scored.push({ id: t.id, score: similarity(center, fp), name: t.name });
      }
      // Weighted random by similarity over the top-20 — never a plain random.
      scored.sort((a, b) => b.score - a.score);
      const top = scored.filter((s) => s.score > 0).slice(0, 20);
      if (top.length > 0) {
        const total = top.reduce((acc, s) => acc + s.score, 0);
        let dart = Math.random() * total;
        let chosen = top[0];
        for (const s of top) {
          dart -= s.score;
          if (dart <= 0) {
            chosen = s;
            break;
          }
        }
        picks.push({ titleId: chosen.id, reason: "Matches what you have been watching" });
      }
    }
  }

  if (picks.length === 0 && profile.kind === "adult") {
    // (2) zero history: curated fallbacks (~50 titles in kv, curated monthly).
    const { getDecideFallbacks } = await import("../recs/fingerprint");
    const fallbacks = await getDecideFallbacks(env);
    if (fallbacks.length > 0) {
      const pick = fallbacks[Math.floor(Math.random() * fallbacks.length)];
      picks.push({ titleId: pick.titleId, reason: "From the Niva starter shelf" });
    }
  }

  if (picks.length === 0) {
    // Kids/Moral with nothing passing — friendly empty state, never random.
    return { titleId: "", reason: "Not enough titles yet — add some favorites first." };
  }

  // Profile gate before answering (fail closed).
  const chosen = titles.find((t) => t.id === picks[0].titleId);
  if (chosen && (chosen.kind === "movie" || chosen.kind === "series")) {
    const allowed = await gateTitle(env, profile, { imdbId: chosen.imdb_id, mpaa: null });
    if (!allowed) return { titleId: "", reason: "Not enough titles yet — add some favorites first." };
  }
  return { titleId: picks[0].titleId, reason: picks[0].reason };
}

export async function handleDecide(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const { user } = await requireUser(env, req);
  const body = (await req.json().catch(() => ({}))) as { profileId?: string };
  const profileId = await ownProfile(env, user, String(body.profileId ?? ""));
  return json(await decideForProfile(env, user, profileId, req.headers.get("authorization") ?? ""));
}

// ------------------------------------------------------------------ GET /api/discover

export async function handleDiscover(req: Request, env: Env, url: URL): Promise<Response> {
  const { user } = await requireUser(env, req);
  const profileId = await ownProfile(env, user, url.searchParams.get("profile_id") ?? "");
  const profile = await profileOf(env, user.id, profileId);
  const moods = await getMoods(env);
  const moodId = url.searchParams.get("mood") ?? "";
  const mood = moods.find((m) => m.id === moodId) ?? null;
  const maxMinutes = Number(url.searchParams.get("max_minutes")) || 0;

  const titles = await libraryTitles(env);
  const out: { titleId: string; name: string; year: number; score: number }[] = [];

  const seedFps: Fingerprint[] = [];
  const rated = await env.DB.prepare("SELECT title_id FROM title_ratings WHERE profile_id = ? LIMIT 20").bind(profileId).all();
  for (const r of rated.results ?? []) {
    const row = titles.find((t) => t.id === String(r.title_id));
    if (row) {
      const fp = await getFingerprint(env, row);
      if (fp) seedFps.push(fp);
    }
  }
  const center = centroid(seedFps) as Fingerprint;

  for (const t of titles) {
    const fp = await getFingerprint(env, t);
    if (!fp) continue;
    if (mood) {
      const genreHit = mood.genres.some((g) => fp.genres.includes(g));
      const keywordHit = mood.keywords.some((k) => fp.keywords.includes(k));
      if (mood.genres.length > 0 && !genreHit && !keywordHit) continue;
      if (mood.mpaaMax && mpaaRank(fp.mpaa) > mpaaRank(mood.mpaaMax)) continue;
    }
    if (maxMinutes > 0) {
      const runtime = await titleRuntime(env, t.id);
      if (runtime > 0 && runtime > maxMinutes) continue;
    }
    const allowed = await gateTitle(env, profile, { imdbId: t.imdb_id, mpaa: null });
    if (!allowed) continue;
    out.push({ titleId: t.id, name: t.name, year: t.year, score: seedFps.length > 0 ? similarity(center, fp) : 0.5 });
  }
  out.sort((a, b) => b.score - a.score);
  return json({ mood: mood?.name ?? "All", items: out.slice(0, 40) });
}

function mpaaRank(mpaa: string): number {
  const order = ["G", "PG", "PG-13", "R", "NC-17", "Unrated"];
  const i = order.indexOf(mpaa.toUpperCase());
  return i === -1 ? order.length : i;
}

async function titleRuntime(env: Env, titleId: string): Promise<number> {
  const row = await env.DB.prepare("SELECT runtime_minutes FROM titles WHERE id = ?").bind(titleId).first<{ runtime_minutes: number }>();
  return Number(row?.runtime_minutes ?? 0);
}

// ------------------------------------------------------------------ GET /api/family/row

export async function handleFamilyRow(req: Request, env: Env): Promise<Response> {
  const { user } = await requireUser(env, req);
  const profiles = await env.DB.prepare("SELECT * FROM profiles WHERE user_id = ?").bind(user.id).all<Record<string, unknown>>();
  const all = [{ id: "", kind: "adult" }, ...(profiles.results ?? []).map((p) => ({ id: String(p.id), kind: String(p.kind) }))];
  if (all.length < 2) return json({ items: [], reason: "Needs at least two profiles" });

  // Strictest profile wins: a Kids profile present → everything passes Kids gate.
  const strictest = all.some((p) => p.kind === "kids") ? "kids" : all.some((p) => p.kind === "moral") ? "moral" : "adult";
  const gateProfile: GateProfile = { id: "", kind: strictest };

  const titles = await libraryTitles(env);
  const watchedSets: Set<string>[] = [];
  for (const p of all) {
    const rows = await env.DB.prepare("SELECT title_id FROM watch_history WHERE profile_id = ? AND completed_at IS NOT NULL").bind(p.id).all();
    watchedSets.push(new Set((rows.results ?? []).map((r) => String(r.title_id))));
  }
  const anyoneWatched = new Set(watchedSets.flatMap((s) => [...s]));

  const items = [];
  for (const t of titles) {
    if (anyoneWatched.has(t.id)) continue;
    const allowed = await gateTitle(env, gateProfile, { imdbId: t.imdb_id, mpaa: null });
    if (!allowed) continue;
    items.push({ titleId: t.id, name: t.name, year: t.year });
  }
  return json({
    items: items.slice(0, 20),
    badge: strictest === "kids" ? "Family-friendly" : "Everyone's been wanting to watch.",
  });
}

// ------------------------------------------------------------------ POST /api/playlists/suggest

export async function handlePlaylistSuggest(req: Request, env: Env): Promise<Response> {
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
  const out: { titleId: string; name: string; year: number }[] = [];

  if (best) {
    for (const t of titles) {
      const fp = await getFingerprint(env, t);
      if (!fp) continue;
      const hit = best.mood.genres.some((g) => fp.genres.includes(g)) || best.mood.keywords.some((k) => fp.keywords.includes(k));
      if (!hit) continue;
      if (!(await gateTitle(env, profile, { imdbId: t.imdb_id, mpaa: null }))) continue;
      out.push({ titleId: t.id, name: t.name, year: t.year });
      if (out.length >= 20) break;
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
