// v49 — fingerprint v2, similarity, taste vectors, engine scoring/diversity.
// All data-layer tests run against the real-SQLite D1 fake (migrations applied).

import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { fakeD1, fakeEnv } from "./helpers";
import {
  parseFingerprint,
  serializeFingerprint,
  fingerprintFromNormalized,
  fingerprintFromMeta,
  scoreFingerprints,
  similarity,
  jaccard,
  entityOverlap,
  centroid,
  decadeFromYear,
  runtimeBucket,
  type Fingerprint,
} from "../src/recs/fingerprint";
import {
  buildTasteVector,
  tasteFromOnboarding,
  emptyTaste,
  loadTasteProfile,
  saveTasteProfile,
  bumpTasteVersion,
  SIGNAL_WEIGHTS,
  TASTE_POLICY,
  type TasteBuildContext,
} from "../src/recs/taste";
import { scoreTitle, explain, diversifyMMR, type TitleScore } from "../src/recs/engine";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

// ------------------------------------------------------------------ fingerprint v2

const fpHorror: Fingerprint = {
  v: 2,
  genres: [{ id: "27", name: "Horror" }, { id: "53", name: "Thriller" }],
  keywords: [{ id: "101", name: "haunted house" }, { id: "102", name: "psychological" }],
  director: { id: "500", name: "James Wan" },
  creators: [],
  cast: [{ id: "600", name: "Vera Farmiga" }, { id: "601", name: "Patrick Wilson" }],
  lang: "en",
  decade: 2010,
  runtime: "standard",
  countries: ["US"],
  type: "movie",
};

describe("fingerprint v2", () => {
  it("round-trips v2 JSON", () => {
    const parsed = parseFingerprint(serializeFingerprint(fpHorror));
    expect(parsed).toEqual(fpHorror);
  });

  it("parses legacy v1 fingerprints and maps them to name entities", () => {
    const legacy = JSON.stringify({
      genres: ["Action", "Sci-Fi"],
      director: "Villeneuve",
      cast: ["Chalamet", "Rebecca Ferguson"],
      decade: 2020,
      mpaa: "PG-13",
      keywords: ["epic"],
    });
    const fp = parseFingerprint(legacy);
    expect(fp).not.toBeNull();
    expect(fp!.v).toBe(2);
    expect(fp!.genres.map((g) => g.name)).toEqual(["Action", "Sci-Fi"]);
    expect(fp!.director!.name).toBe("Villeneuve");
    expect(fp!.type).toBe(""); // legacy rows do not know their media type
    expect(fp!.runtime).toBe("");
  });

  it("builds a v2 fingerprint from normalized TMDB metadata (REAL keywords)", () => {
    const fp = fingerprintFromNormalized({
      tmdbId: 42,
      tmdbType: "movie",
      imdbId: "tt0000042",
      title: "Test",
      originalTitle: "Test",
      year: 2013,
      kind: "movie",
      genres: [{ id: "28", name: "Action" }],
      keywords: [{ id: "9", name: "dystopia" }, { id: "10", name: "a" }], // "a" too short → filtered
      director: "",
      directors: [{ id: "11", name: "Denis V." }],
      creators: [],
      cast: [{ id: "12", name: "Amy A." }],
      lang: "en",
      runtimeMinutes: 148,
      countries: ["US"],
      rating: 7.5,
      votes: 1200,
      posterPath: "/x.jpg",
      backdropPath: "/y.jpg",
      overview: "…",
      mpaa: "PG-13",
      totalSeasons: 0,
      status: "Released",
      lastEpisodeAirDate: "",
      nextEpisodeAirDate: "",
    });
    expect(fp.keywords.map((k) => k.name)).toEqual(["dystopia"]); // no genre-word splitting, short junk filtered
    expect(fp.runtime).toBe("long");
    expect(fp.decade).toBe(2010);
    expect(fp.director!.name).toBe("Denis V.");
  });

  it("derives type from OMDb totalSeasonsHint in the fallback path", () => {
    const fp = fingerprintFromMeta(
      { mpaa: "R", genres: ["Crime"], director: "Nolan", cast: ["A"], runtimeMinutes: 120, imdbRating: 8, plot: "", totalSeasonsHint: 3 },
      2008,
    );
    expect(fp.type).toBe("tv");
    expect(fp.keywords).toEqual([]); // honest empty — OMDb has no keyword data
    expect(decadeFromYear(2008)).toBe(2000);
  });

  it("buckets runtime sensibly", () => {
    expect(runtimeBucket(45)).toBe("short");
    expect(runtimeBucket(110)).toBe("standard");
    expect(runtimeBucket(180)).toBe("long");
    expect(runtimeBucket(0)).toBe("standard");
  });
});

describe("similarity", () => {
  it("scores identical fingerprints 1.0 and disjoint 0.0 (legacy shapes included)", () => {
    const a = { genres: ["Action", "Sci-Fi"], director: "Villeneuve", cast: ["Chalamet"], decade: 2020, mpaa: "PG-13", keywords: ["epic"] };
    const same = { genres: ["Action", "Sci-Fi"], director: "Villeneuve", cast: ["Chalamet"], decade: 2020, mpaa: "PG-13", keywords: ["epic"] };
    const other = { genres: ["Romance"], director: "Someone Else", cast: ["Actor"], decade: 1990, mpaa: "R", keywords: ["cozy"] };
    expect(similarity(a, same)).toBe(1);
    expect(similarity(a, other)).toBe(0);
    expect(jaccard(["a", "b"], ["b", "c"])).toBeCloseTo(1 / 3);
    expect(decadeFromYear(2021)).toBe(2020);
  });

  it("keeps identity at 1.0 for v2 entities", () => {
    expect(scoreFingerprints(fpHorror, structuredClone(fpHorror)).total).toBe(1);
  });

  it("weights genre overlap highest and ignores empty dimensions", () => {
    // Only genres differ in availability: no lang/type/countries on either side.
    const partial = { ...structuredClone(fpHorror), keywords: [], cast: [], decade: 2010, lang: "", countries: [], type: "" as const };
    const r = scoreFingerprints(fpHorror, partial);
    // genre dim active (0.30 mass); shared genre "Horror"+"Thriller" → full genre credit → 1.0
    expect(r.total).toBeCloseTo(1);
    expect(r.parts.genre).toBeCloseTo(1);
  });

  it("counts shared keywords and cast via entity ids, not names alone", () => {
    const b: Fingerprint = {
      ...structuredClone(fpHorror),
      genres: [{ id: "27", name: "Horror" }],
      keywords: [{ id: "101", name: "haunted house" }],
      cast: [{ id: "600", name: "Vera Farmiga" }],
      director: { id: "999", name: "Different" },
    };
    const r = scoreFingerprints(fpHorror, b);
    // Dice overlap: shared/total on each side → 2·1/(2+1) = 0.667
    expect(r.parts.keyword).toBeCloseTo(2 / 3);
    expect(r.parts.cast).toBeCloseTo(2 / 3);
    expect(r.parts.director).toBe(0);
    expect(r.total).toBeGreaterThan(0.3);
    expect(r.total).toBeLessThan(1);
  });

  it("entityOverlap is 0 when either side is empty", () => {
    expect(entityOverlap([], fpHorror.genres)).toBe(0);
    expect(entityOverlap(fpHorror.genres, [])).toBe(0);
  });

  it("centroid spans seeds and leaves unknown dims inactive", () => {
    const c = centroid([fpHorror, structuredClone(fpHorror)]) as Fingerprint;
    expect(c.genres.length).toBeGreaterThan(0);
    expect(c.type).toBe("");
    expect(c.lang).toBe("");
  });
});

// ------------------------------------------------------------------ taste

function ctxWith(overrides: Partial<TasteBuildContext> = {}): TasteBuildContext {
  return {
    ratings: [],
    watchRows: [],
    watchlist: [],
    favorites: [],
    suppressions: [],
    fingerprints: new Map(),
    onboarding: null,
    onboardingDone: false,
    ...overrides,
  };
}

describe("taste vector", () => {
  it("rates drive genre/person weights strongly (5★ ≈ +1, 1★ negative)", () => {
    const fpA: Fingerprint = { ...structuredClone(fpHorror), genres: [{ id: "27", name: "Horror" }] };
    const t = buildTasteVector(ctxWith({
      ratings: [
        { title_id: "t1", rating: 5, rated_at: Date.now(), source: "manual" },
        { title_id: "t2", rating: 1, rated_at: Date.now(), source: "manual" },
      ],
      fingerprints: new Map([
        ["t1", fpA],
        ["t2", { ...structuredClone(fpA), genres: [{ id: "99", name: "Musical" }] }],
      ]),
    }));
    expect(t.genres["27"].w).toBeGreaterThan(0);
    expect(t.genres["99"].w).toBeLessThan(0);
  });

  it("applies time decay — a year-old completion weighs far less than a fresh one", () => {
    const fpA: Fingerprint = { ...structuredClone(fpHorror), genres: [{ id: "27", name: "Horror" }] };
    const old = buildTasteVector(ctxWith({
      watchRows: [{ title_id: "t1", progress_fraction: 1, manual_mark_watched: 0, watch_count: 1, updated_at: Date.now() - 365 * 86400_000, season: null, episode: null }],
      fingerprints: new Map([["t1", fpA]]),
    }));
    const fresh = buildTasteVector(ctxWith({
      watchRows: [{ title_id: "t1", progress_fraction: 1, manual_mark_watched: 0, watch_count: 1, updated_at: Date.now(), season: null, episode: null }],
      fingerprints: new Map([["t1", fpA]]),
    }));
    expect(fresh.genres["27"].w).toBeGreaterThan(old.genres["27"].w);
    expect(fresh.genres["27"].w).toBeLessThanOrEqual(TASTE_POLICY.clampPerEntity);
  });

  it("weights signals differently (completed > started, watchlist moderate)", () => {
    const fpA: Fingerprint = { ...structuredClone(fpHorror), genres: [{ id: "27", name: "Horror" }] };
    const completed = buildTasteVector(ctxWith({
      watchRows: [{ title_id: "t1", progress_fraction: 1, manual_mark_watched: 0, watch_count: 1, updated_at: Date.now(), season: null, episode: null }],
      fingerprints: new Map([["t1", fpA]]),
    }));
    const started = buildTasteVector(ctxWith({
      watchRows: [{ title_id: "t1", progress_fraction: 0.4, manual_mark_watched: 0, watch_count: 1, updated_at: Date.now(), season: null, episode: null }],
      fingerprints: new Map([["t1", fpA]]),
    }));
    const wl = buildTasteVector(ctxWith({
      watchlist: [{ title_id: "t1", added_at: Date.now() }],
      fingerprints: new Map([["t1", fpA]]),
    }));
    expect(completed.genres["27"].w).toBeGreaterThan(started.genres["27"].w);
    expect(wl.genres["27"].w).toBeGreaterThan(started.genres["27"].w);
    expect(wl.genres["27"].w).toBeLessThan(completed.genres["27"].w);
    // constants are as documented
    expect(SIGNAL_WEIGHTS.completed).toBeGreaterThan(SIGNAL_WEIGHTS.started);
  });

  it("an abandoned start is a weak negative", () => {
    const fpA: Fingerprint = { ...structuredClone(fpHorror), genres: [{ id: "27", name: "Horror" }] };
    const t = buildTasteVector(ctxWith({
      watchRows: [{ title_id: "t1", progress_fraction: 0.03, manual_mark_watched: 0, watch_count: 1, updated_at: Date.now(), season: null, episode: null }],
      fingerprints: new Map([["t1", fpA]]),
    }));
    expect(t.genres["27"].w).toBeLessThan(0);
  });

  it("confidence grows with evidence and onboarding caps low-confidence cold start", () => {
    const noSignals = buildTasteVector(ctxWith({}));
    expect(noSignals.confidence).toBe(0);
    const ob = tasteFromOnboarding({ genres: ["27"], genreNames: { "27": "Horror" } });
    expect(ob.confidence).toBe(0.35);
    expect(ob.onboardingDone).toBe(true);
  });

  it("onboarding answers seed preferred + disliked genres and type preference", () => {
    const t = tasteFromOnboarding({
      genres: ["27"],
      dislikedGenres: ["10749"],
      watchType: "tv",
      eras: "classic",
      runtime: "short",
      languages: ["ja"],
      genreNames: { "27": "Horror", "10749": "Romance" },
    });
    expect(t.preferredGenres).toEqual(["27"]);
    expect(t.dislikedGenres).toEqual(["10749"]);
    expect(t.typePref).toBe("tv");
    expect(t.era).toBe("classic");
    expect(t.runtimePref).toBe("short");
    expect(t.genres["27"].w).toBeGreaterThan(0);
    expect(t.genres["10749"].w).toBeLessThan(0);
  });

  it("mirrors suppressions as exclusions", () => {
    const t = buildTasteVector(ctxWith({ suppressions: ["t9"] }));
    expect(t.excluded).toContain("t9");
  });

  it("emptyTaste is a valid neutral vector", () => {
    const t = emptyTaste();
    expect(Object.keys(t.genres)).toHaveLength(0);
    expect(t.confidence).toBe(0);
  });
});

// ------------------------------------------------------------------ engine scoring + explanations

describe("engine scoring", () => {
  it("scores taste-aligned titles higher and explains with REAL metadata", () => {
    const taste = tasteFromOnboarding({ genres: ["27"], genreNames: { "27": "Horror" } });
    const match = scoreTitle(taste, fpHorror);
    const miss = scoreTitle(taste, { ...structuredClone(fpHorror), genres: [{ id: "10402", name: "Music" }], keywords: [] });
    expect(match.score).toBeGreaterThan(miss.score);
    expect(explain(taste, fpHorror, match.parts)).toContain("horror");
  });

  it("explains a person match before falling back to generic text", () => {
    const taste = emptyTaste();
    taste.people["600"] = { name: "Vera Farmiga", w: 0.8 };
    const parts = { genre: 0, keyword: 0, person: 0.8, lang: 0, decade: 0, runtime: 0, type: 0, explicit: 0 };
    expect(explain(taste, fpHorror, parts)).toContain("Vera Farmiga");
  });

  it("explicit preference genres contribute and disliked genres penalize", () => {
    const taste = emptyTaste();
    taste.preferredGenres = ["27"];
    taste.dislikedGenres = ["10402"];
    const like = scoreTitle(taste, fpHorror);
    const dislikeTarget = { ...structuredClone(fpHorror), genres: [{ id: "10402", name: "Music" }], keywords: [], cast: [], director: null };
    const against = scoreTitle(taste, dislikeTarget);
    expect(like.score).toBeGreaterThan(0);
    expect(against.score).toBeLessThan(like.score);
  });
});

describe("MMR diversity", () => {
  function mkScored(id: string, score: number, genre: string, director: string, decade: number): { s: TitleScore; name: string } {
    const fp: Fingerprint = {
      ...structuredClone(fpHorror),
      genres: [{ id: genre, name: genre }],
      director: { id: director, name: director },
      decade,
    };
    return { s: { titleId: id, score, parts: {}, fp }, name: id };
  }

  it("re-ranks so near-identical items do not fill the whole shelf", () => {
    const items = [
      mkScored("a", 0.9, "Horror", "Wan", 2010),
      mkScored("b", 0.88, "Horror", "Wan", 2010),
      mkScored("c", 0.86, "Horror", "Wan", 2010),
      mkScored("d", 0.5, "Comedy", "Wes", 1990),
    ];
    const picked = diversifyMMR(items.map((x) => x.s), new Map(items.map((x) => [x.s.titleId, x.name])), 4);
    const genres = picked.map((p) => p.fp.genres[0].id);
    // The comedy item must surface despite a much lower base score.
    expect(genres).toContain("Comedy");
  });

  it("is deterministic for equal inputs", () => {
    const items = [
      mkScored("a", 0.9, "Horror", "Wan", 2010),
      mkScored("b", 0.88, "Comedy", "Wes", 1990),
      mkScored("c", 0.86, "Action", "Lee", 2020),
    ];
    const names = new Map(items.map((x) => [x.s.titleId, x.name]));
    const p1 = diversifyMMR(items.map((x) => x.s), names, 3);
    const p2 = diversifyMMR(items.map((x) => x.s), names, 3);
    expect(p1.map((p) => p.titleId)).toEqual(p2.map((p) => p.titleId));
  });

  it("returns fewer than requested when the pool is small", () => {
    const items = [mkScored("a", 0.9, "Horror", "Wan", 2010)];
    const picked = diversifyMMR(items.map((x) => x.s), new Map([["a", "a"]]), 5);
    expect(picked).toHaveLength(1);
  });
});

// ------------------------------------------------------------------ persistence (real SQL)

describe("taste persistence", () => {
  it("saves, reloads and bumps version", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db);
    const t = tasteFromOnboarding({ genres: ["27"], genreNames: { "27": "Horror" } });
    const saved = await saveTasteProfile(env, "p1", t);
    expect(saved.version).toBe(1);
    const loaded = await loadTasteProfile(env, "p1");
    expect(loaded).not.toBeNull();
    expect(loaded!.vector.preferredGenres).toEqual(["27"]);
    await bumpTasteVersion(env, "p1");
    const bumped = await loadTasteProfile(env, "p1");
    expect(bumped!.version).toBe(2);
  });
});
