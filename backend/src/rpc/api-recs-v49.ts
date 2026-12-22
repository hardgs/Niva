// v49 RPCs — recommendation intelligence, taste profiles and the first-time
// personalization (onboarding) experience. Registered on the same
// Connect-JSON dispatcher as every other RPC set.
//
// New methods (additive, no existing contract touched):
//   ListRecommended            — the personalized shelf + per-item reasons
//   GetTasteProfile            — vector summary (Settings "Personalize" card)
//   UpdateTastePreferences     — explicit preferred/disliked genres etc.
//   RecordTasteFeedback        — like/dislike/save/skip/not_interested signals
//   GetOnboardingState         — per-profile step + answers (resumable)
//   SaveOnboardingStep         — idempotent step persistence
//   CompleteOnboarding         — builds the taste vector + first snapshot
//   ResetOnboarding            — re-run personalization (keeps history!)
//   ListGenres                 — TMDB genre list (static fallback, cached)
//   ListOnboardingTitles       — poster-card discovery set from TMDB discover
//   ListInitialRecommendations — cold-start shelf after onboarding

import { ConnectError } from "../http";
import { bool as getBool, str as getStr, unary, type RpcContext } from "./connect";
import { ownProfile } from "../api/watch";
import { coldStartRecommendations, invalidateSnapshots, recommend, type RecItem } from "../recs/engine";
import { bumpTasteVersion, invalidateTasteCache, loadTasteProfile, saveTasteProfile, tasteFromOnboarding, type Era, type OnboardingAnswers, type RuntimePref, type TypePref } from "../recs/taste";
import { kvGet, kvPut } from "../lib/kv";
import { tmdbDiscover, tmdbEnabled, tmdbGenres, tmdbImage } from "../lib/tmdb";
import { seedCatalogTitles } from "../lib/catalog";

const ONBOARDING_STEPS = ["welcome", "genres", "questions", "titles", "review", "done"] as const;

function validStep(step: string): string {
  return (ONBOARDING_STEPS as readonly string[]).includes(step) ? step : "welcome";
}

async function gateProfileOf(c: RpcContext, profileId: string): Promise<{ kind: "adult" | "kids" | "moral" }> {
  const row = await c.env.DB.prepare("SELECT kind FROM profiles WHERE id = ? AND user_id = ?")
    .bind(profileId, c.user.id)
    .first<{ kind: string }>();
  return { kind: (row?.kind ?? "adult") as "adult" | "kids" | "moral" };
}

function toWire(it: RecItem) {
  return {
    titleId: it.titleId,
    name: it.name,
    year: it.year,
    kind: it.kind,
    imdbId: it.imdbId ?? "",
    poster: it.poster,
    score: it.score,
    reason: it.reason,
  };
}

interface OnboardTitle {
  tmdbId: number;
  kind: "movie" | "tv";
  name: string;
  year: number;
  poster: string;
  rating: number;
  imdbId?: string;
}

// ------------------------------------------------------------------ personalized shelf

unary("ListRecommended", async (c) => {
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const limit = Math.min(Math.max(Math.trunc(Number(c.body.limit ?? 18) || 18), 1), 40);
  const refresh = getBool(c.body, "refresh");
  const { kind } = await gateProfileOf(c, profileId);
  const profile = { id: profileId, kind };
  if (refresh) {
    // Explicit user action ("Refresh recommendations") — may compute with
    // cached fingerprints; anything still missing goes to background
    // enrichment (never a synchronous fetch storm).
    const rec = await recommend(c.env, { profileId, profile, shelf: "home", limit, allowTmdb: false }, c.execCtx);
    return { items: rec.items.map(toWire), personalized: rec.personalized, refreshable: true };
  }
  const rec = await recommend(c.env, { profileId, profile, shelf: "home", limit, allowTmdb: false, snapshotOnly: true }, c.execCtx);
  return { items: rec.items.map(toWire), personalized: rec.personalized, refreshable: true };
});

// ------------------------------------------------------------------ taste profile

unary("GetTasteProfile", async (c) => {
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const stored = await loadTasteProfile(c.env, profileId);
  const ob = await c.env.DB.prepare("SELECT completed, updated_at FROM onboarding_state WHERE profile_id = ?").bind(profileId).first<{ completed: number; updated_at: number }>();
  if (!stored) {
    return { exists: false, onboardingCompleted: Number(ob?.completed ?? 0) === 1, confidence: 0, topGenres: [], topPeople: [], preferredGenres: [], dislikedGenres: [], updatedAt: 0 };
  }
  const topOf = (m: Record<string, { name: string; w: number }>, n: number) =>
    Object.entries(m)
      .filter(([id]) => !id.startsWith("n:"))
      .sort((a, b) => b[1].w - a[1].w)
      .slice(0, n)
      .map(([id, v]) => ({ id, name: v.name, weight: Math.round(v.w * 1000) / 1000 }));
  return {
    exists: true,
    onboardingCompleted: Number(ob?.completed ?? 0) === 1,
    confidence: Math.round((stored.vector.confidence ?? 0) * 100) / 100,
    topGenres: topOf(stored.vector.genres ?? {}, 6),
    topPeople: topOf(stored.vector.people ?? {}, 5),
    preferredGenres: stored.vector.preferredGenres ?? [],
    dislikedGenres: stored.vector.dislikedGenres ?? [],
    updatedAt: stored.updatedAt,
  };
});

unary("UpdateTastePreferences", async (c) => {
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const stored = await loadTasteProfile(c.env, profileId);
  const vector = stored?.vector ?? tasteFromOnboarding({});
  const idList = (v: unknown, max: number) => (Array.isArray(v) ? (v as unknown[]).map(String).slice(0, max) : undefined);
  const preferred = idList(c.body.preferredGenres, 20);
  if (preferred) vector.preferredGenres = preferred;
  const disliked = idList(c.body.dislikedGenres, 20);
  if (disliked) vector.dislikedGenres = disliked;
  const langs = idList(c.body.preferredLangs, 10);
  if (langs) vector.preferredLangs = langs;
  if (typeof c.body.era === "string" && ["new", "mix", "classic"].includes(c.body.era)) vector.era = c.body.era as Era;
  if (typeof c.body.runtimePref === "string" && ["short", "standard", "long"].includes(c.body.runtimePref)) vector.runtimePref = c.body.runtimePref as RuntimePref;
  if (typeof c.body.typePref === "string" && ["movies", "tv", "animation", "mixed"].includes(c.body.typePref)) vector.typePref = c.body.typePref as TypePref;
  await saveTasteProfile(c.env, profileId, vector);
  await invalidateSnapshots(c.env, profileId);
  return { saved: true };
});

unary("RecordTasteFeedback", async (c) => {
  const titleId = typeof c.body.titleId === "string" ? c.body.titleId : "";
  const action = String(c.body.action ?? "");
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  if (!titleId || !["like", "dislike", "save", "skip", "not_interested"].includes(action)) {
    throw new ConnectError("invalid_argument", "action must be like|dislike|save|skip|not_interested");
  }
  if (action === "save") {
    await c.env.DB.prepare(
      "INSERT INTO watchlist (user_id, profile_id, title_id, added_at) VALUES (?, ?, ?, ?) ON CONFLICT(profile_id, title_id) DO NOTHING",
    )
      .bind(c.user.id, profileId, titleId, Date.now())
      .run();
    await bumpTasteVersion(c.env, profileId, true);
    return { saved: true };
  }
  if (titleId.startsWith("tmdb:")) {
    // Feedback on a TMDB-only discovery card: stored in the onboarding
    // answers so the cold-start vector absorbs it without a local title row.
    const row = await c.env.DB.prepare("SELECT answers FROM onboarding_state WHERE profile_id = ?").bind(profileId).first<{ answers: string | null }>();
    let answers: OnboardingAnswers & { tmdbFeedback?: Record<string, string> } = {};
    try {
      answers = row?.answers ? (JSON.parse(row.answers) as OnboardingAnswers & { tmdbFeedback?: Record<string, string> }) : {};
    } catch {
      answers = {};
    }
    answers.tmdbFeedback = { ...(answers.tmdbFeedback ?? {}), [titleId]: action };
    await c.env.DB.prepare(
      `INSERT INTO onboarding_state (profile_id, step, answers, completed, updated_at)
       VALUES (?, 'titles', ?, COALESCE((SELECT completed FROM onboarding_state WHERE profile_id = ?), 0), ?)
       ON CONFLICT(profile_id) DO UPDATE SET answers = excluded.answers, updated_at = excluded.updated_at`,
    )
      .bind(profileId, JSON.stringify(answers), profileId, Date.now())
      .run();
    await invalidateTasteCache(c.env, profileId);
    return { saved: true };
  }
  // Real titles: like/dislike become ratings; skip/not_interested suppress.
  const rating = action === "like" ? 5 : action === "dislike" ? 1 : 3;
  const source = action === "skip" || action === "not_interested" ? "onboarding" : "manual";
  await c.env.DB.prepare(
    `INSERT INTO title_ratings (user_id, profile_id, title_id, rating, rated_at, source) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(profile_id, title_id) DO UPDATE SET rating = excluded.rating, rated_at = excluded.rated_at, source = excluded.source`,
  )
    .bind(c.user.id, profileId, titleId, rating, Date.now(), source)
    .run();
  if (action === "not_interested") {
    await c.env.DB.prepare("INSERT INTO profile_suppressions (profile_id, title_id, created_at) VALUES (?, ?, ?) ON CONFLICT(profile_id, title_id) DO NOTHING")
      .bind(profileId, titleId, Date.now())
      .run();
  }
  await bumpTasteVersion(c.env, profileId, true);
  await invalidateSnapshots(c.env, profileId);
  return { saved: true };
});

// ------------------------------------------------------------------ onboarding

unary("GetOnboardingState", async (c) => {
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const row = await c.env.DB.prepare("SELECT step, answers, completed, updated_at FROM onboarding_state WHERE profile_id = ?")
    .bind(profileId)
    .first<{ step: string; answers: string; completed: number; updated_at: number }>();
  if (!row) return { profileId, step: "welcome", completed: false, answers: {}, started: false };
  let answers: Record<string, unknown> = {};
  try {
    answers = JSON.parse(row.answers) as Record<string, unknown>;
  } catch {
    answers = {};
  }
  return {
    profileId,
    step: validStep(row.step),
    completed: Number(row.completed) === 1,
    answers,
    started: true,
    updatedAt: Number(row.updated_at ?? 0),
  };
});

unary("SaveOnboardingStep", async (c) => {
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const step = validStep(String(c.body.step ?? "welcome"));
  const answers = (c.body.answers ?? {}) as Record<string, unknown>;
  const existing = await c.env.DB.prepare("SELECT answers FROM onboarding_state WHERE profile_id = ?").bind(profileId).first<{ answers: string | null }>();
  let merged: Record<string, unknown> = {};
  try {
    merged = existing?.answers ? (JSON.parse(existing.answers) as Record<string, unknown>) : {};
  } catch {
    merged = {};
  }
  // Shallow-merge each top-level key; arrays replace wholesale.
  for (const [k, v] of Object.entries(answers)) merged[k] = v;
  await c.env.DB.prepare(
    `INSERT INTO onboarding_state (profile_id, step, answers, completed, updated_at) VALUES (?, ?, ?, 0, ?)
     ON CONFLICT(profile_id) DO UPDATE SET step = excluded.step, answers = excluded.answers, updated_at = excluded.updated_at`,
  )
    .bind(profileId, step, JSON.stringify(merged), Date.now())
    .run();
  return { saved: true, step, answers: merged };
});

unary("CompleteOnboarding", async (c) => {
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const row = await c.env.DB.prepare("SELECT answers FROM onboarding_state WHERE profile_id = ?").bind(profileId).first<{ answers: string | null }>();
  let answers: Record<string, unknown> = {};
  try {
    answers = row?.answers ? (JSON.parse(row.answers) as Record<string, unknown>) : {};
  } catch {
    answers = {};
  }
  // Step-level answers may also arrive in the completion call (idempotent).
  if (c.body.answers && typeof c.body.answers === "object") {
    for (const [k, v] of Object.entries(c.body.answers as Record<string, unknown>)) answers[k] = v;
  }
  await c.env.DB.prepare(
    `INSERT INTO onboarding_state (profile_id, step, answers, completed, updated_at) VALUES (?, 'done', ?, 1, ?)
     ON CONFLICT(profile_id) DO UPDATE SET step = 'done', answers = excluded.answers, completed = 1, updated_at = excluded.updated_at`,
  )
    .bind(profileId, JSON.stringify(answers), Date.now())
    .run();

  // Build the taste vector NOW (cold start from answers) and seed the first
  // home snapshot so the user lands on a personalized home immediately.
  const vector = tasteFromOnboarding(answers as OnboardingAnswers, (answers.genreNames as Record<string, string>) ?? {});
  await saveTasteProfile(c.env, profileId, vector);
  await invalidateSnapshots(c.env, profileId);
  const items = await coldStartRecommendations(c.env, profileId, answers, c.execCtx).catch(() => [] as RecItem[]);
  if (items.length) {
    const snapshotKey = `1:${Math.floor(Date.now() / 86400_000)}:home`;
    await c.env.DB.prepare(
      `INSERT INTO rec_snapshots (profile_id, shelf, key, items, created_at) VALUES (?, 'home', ?, ?, ?)
       ON CONFLICT(profile_id, shelf, key) DO UPDATE SET items = excluded.items, created_at = excluded.created_at`,
    )
      .bind(profileId, snapshotKey, JSON.stringify(items), Date.now())
      .run()
      .catch(() => {});
  }
  return { completed: true, items: items.map(toWire) };
});

unary("ResetOnboarding", async (c) => {
  // Re-run personalization WITHOUT touching ratings/watch history.
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const keep = getBool(c.body, "keepAnswers");
  let answers = "{}";
  if (keep) {
    const row = await c.env.DB.prepare("SELECT answers FROM onboarding_state WHERE profile_id = ?").bind(profileId).first<{ answers: string | null }>();
    if (row?.answers) answers = row.answers;
  }
  await c.env.DB.prepare(
    `INSERT INTO onboarding_state (profile_id, step, answers, completed, updated_at) VALUES (?, 'welcome', ?, 0, ?)
     ON CONFLICT(profile_id) DO UPDATE SET step = 'welcome', answers = excluded.answers, completed = 0, updated_at = excluded.updated_at`,
  )
    .bind(profileId, answers, Date.now())
    .run();
  await invalidateSnapshots(c.env, profileId);
  await bumpTasteVersion(c.env, profileId, true);
  return { reset: true };
});

// ------------------------------------------------------------------ genres + discovery titles

unary("ListGenres", async (c) => {
  const { movie, tv } = await tmdbGenres(c.env, c.execCtx);
  return { movie, tv };
});

/** Poster-card discovery set for onboarding step 4: a curated spread across
 *  the user's chosen genres — NOT just the globally popular list. Cached
 *  snapshot per (profile, genres) for 6 h so KV/D1 write quota stays low. */
unary("ListOnboardingTitles", async (c) => {
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const genreIds: string[] = Array.isArray(c.body.genres) ? (c.body.genres as unknown[]).map(String).slice(0, 5) : [];
  const cacheKey = `v2:onboard-titles:${profileId}:${genreIds.slice().sort().join("_") || "any"}`;
  const cached = await kvGet<{ items: OnboardTitle[] }>(c.env, cacheKey);
  if (cached?.items?.length) return { items: cached.items.slice(0, 18), source: "cache" };

  const items: OnboardTitle[] = [];
  const genres = genreIds.length ? genreIds : ["28", "35", "18"];
  if (tmdbEnabled(c.env)) {
    // One bounded discover call per chosen genre, alternating movie/tv so
    // the set covers both. Round-robin across buckets → guaranteed diversity.
    const buckets: OnboardTitle[][] = await Promise.all(
      genres.map((gid, i) => {
        const kind: "movie" | "tv" = i % 2 === 0 ? "movie" : "tv";
        return tmdbDiscover(c.env, { kind, genres: [Number(gid)], minRating: 6.8, minVotes: kind === "movie" ? 400 : 150, sort: "pop" }, c.execCtx)
          .then((hits) => hits.slice(0, 4).map((h) => ({
            tmdbId: h.tmdbId,
            kind: h.kind,
            name: h.title,
            year: h.year,
            poster: tmdbImage(h.posterPath, "w342"),
            rating: h.rating,
          } as OnboardTitle)))
          .catch(() => [] as OnboardTitle[]);
      }),
    );
    for (let round = 0; round < 4 && items.length < 18; round++) {
      for (const b of buckets) {
        const pick = b[round];
        if (pick && !items.some((x) => x.tmdbId === pick.tmdbId && x.kind === pick.kind)) {
          items.push(pick);
          if (items.length >= 18) break;
        }
      }
    }
  }
  if (!items.length) {
    // TMDB not configured: fall back to the verified catalog seed so
    // onboarding ALWAYS shows real posters.
    for (const seed of seedCatalogTitles(18)) {
      items.push({ tmdbId: 0, kind: seed.kind === "series" ? "tv" : "movie", name: seed.title, year: seed.year, poster: seed.poster, rating: 0, imdbId: seed.imdbId });
    }
  }
  await kvPut(c.env, cacheKey, { items }, { ttlSeconds: 6 * 3600 }).catch(() => {});
  return { items: items.slice(0, 18), source: tmdbEnabled(c.env) ? "tmdb" : "seed" };
});

/** Initial personalized set after onboarding (also cached server-side by the
 *  snapshot write in CompleteOnboarding). */
unary("ListInitialRecommendations", async (c) => {
  const profileId = await ownProfile(c.env, c.user, getStr(c.body, "profileId", "profile_id"));
  const row = await c.env.DB.prepare("SELECT answers FROM onboarding_state WHERE profile_id = ?").bind(profileId).first<{ answers: string | null }>();
  let answers: Record<string, unknown> = {};
  try {
    answers = row?.answers ? (JSON.parse(row.answers) as Record<string, unknown>) : {};
  } catch {
    answers = {};
  }
  const items = await coldStartRecommendations(c.env, profileId, answers, c.execCtx).catch(() => [] as RecItem[]);
  return { items: items.map(toWire) };
});
