// v49 — TMDB provider: normalization, MPAA mapping, image URLs, genre
// fallbacks, and the tmdbEnabled/tmdbFetch degradation behavior (no token →
// no upstream, null results, rate-limit error).

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { fakeD1, fakeEnv } from "./helpers";
import {
  normalizeMovie,
  normalizeTv,
  tvCertToMpaa,
  tmdbImage,
  tmdbEnabled,
  tmdbGenres,
  STATIC_GENRES,
  tmdbSearch,
  tmdbDiscover,
} from "../src/lib/tmdb";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("tmdbEnabled", () => {
  it("is false without the secret (the app must work without TMDB)", () => {
    const { db } = fakeD1();
    const env = fakeEnv(db);
    expect(tmdbEnabled(env)).toBe(false);
    env.TMDB_API_READ_ACCESS_TOKEN = "eyJhbGciOiJIUzI1NiJ9.test.token";
    expect(tmdbEnabled(env)).toBe(true);
  });
});

describe("normalizeMovie", () => {
  it("maps details, credits, keywords, certification and external ids", () => {
    const raw = {
      id: 27205,
      title: "Inception",
      original_title: "Inception",
      release_date: "2010-07-16",
      genres: [{ id: 28, name: "Action" }, { id: 878, name: "Science Fiction" }],
      runtime: 148,
      original_language: "en",
      production_countries: [{ iso_3166_1: "US", name: "United States" }],
      vote_average: 8.4,
      vote_count: 34000,
      poster_path: "/9gk7a.jpg",
      backdrop_path: "/b1.jpg",
      overview: "Dreams within dreams.",
      imdb_id: "tt1375666",
      keywords: { keywords: [{ id: 424, name: "dream within dream" }] },
      credits: {
        crew: [
          { id: 525, name: "Christopher Nolan", job: "Director" },
          { id: 526, name: "Hans Zimmer", job: "Original Music Composer" },
        ],
        cast: [{ id: 819, name: "Leonardo DiCaprio", order: 0 }],
      },
      release_dates: {
        results: [{ iso_3166_1: "US", release_dates: [{ certification: "PG-13", type: 3 }] }],
      },
    };
    const m = normalizeMovie(raw as never);
    expect(m.tmdbId).toBe(27205);
    expect(m.imdbId).toBe("tt1375666");
    expect(m.year).toBe(2010);
    expect(m.director).toBe("Christopher Nolan");
    expect(m.directors.map((d) => d.name)).toEqual(["Christopher Nolan"]);
    expect(m.keywords.map((k) => k.name)).toEqual(["dream within dream"]);
    expect(m.mpaa).toBe("PG-13");
    expect(m.lang).toBe("en");
    expect(m.countries).toEqual(["US"]);
    expect(m.cast[0].name).toBe("Leonardo DiCaprio");
    expect(m.totalSeasons).toBe(0);
  });

  it("deduplicates crew and falls back to Unrated without release_dates", () => {
    const m = normalizeMovie({
      id: 1, title: "X", original_title: "X", release_date: "2020-01-01",
      credits: { crew: [{ id: 1, name: "Same", job: "Director" }, { id: 1, name: "Same", job: "Director" }] },
    } as never);
    expect(m.directors).toHaveLength(1);
    expect(m.mpaa).toBe("Unrated");
  });
});

describe("normalizeTv", () => {
  it("maps creators, content_ratings, seasons and external ids", () => {
    const raw = {
      id: 1399,
      name: "Game of Thrones",
      original_name: "Game of Thrones",
      first_air_date: "2011-04-17",
      genres: [{ id: 18, name: "Drama" }],
      episode_run_time: [57],
      original_language: "en",
      production_countries: [{ iso_3166_1: "US" }],
      vote_average: 8.5,
      vote_count: 20000,
      poster_path: "/1.jpg",
      backdrop_path: "/2.jpg",
      overview: "Winter is coming.",
      external_ids: { imdb_id: "tt0944947" },
      keywords: { results: [{ id: 42, name: "medieval" }] },
      credits: { cast: [{ id: 22, name: "Emilia Clarke", order: 0 }] },
      created_by: [{ id: 33, name: "David Benioff" }],
      number_of_seasons: 8,
      content_ratings: { results: [{ iso_3166_1: "US", rating: "TV-MA" }] },
    };
    const tv = normalizeTv(raw as never);
    expect(tv.imdbId).toBe("tt0944947");
    expect(tv.kind).toBe("tv");
    expect(tv.creators.map((c) => c.name)).toEqual(["David Benioff"]);
    expect(tv.mpaa).toBe("R"); // TV-MA maps into the MPAA scale
    expect(tv.totalSeasons).toBe(8);
    expect(tv.runtimeMinutes).toBe(57);
  });
});

describe("tvCertToMpaa + images", () => {
  it("maps TV certifications onto the gate's MPAA scale", () => {
    expect(tvCertToMpaa("TV-Y")).toBe("G");
    expect(tvCertToMpaa("TV-PG")).toBe("PG");
    expect(tvCertToMpaa("TV-14")).toBe("PG-13");
    expect(tvCertToMpaa("TV-MA")).toBe("R");
    expect(tvCertToMpaa("TV-Nonsense")).toBe("");
  });

  it("builds CDN-friendly image URLs and tolerates missing paths", () => {
    expect(tmdbImage("/abc.jpg", "w342")).toBe("https://image.tmdb.org/t/p/w342/abc.jpg");
    expect(tmdbImage("abc.jpg", "w500")).toBe("https://image.tmdb.org/t/p/w500/abc.jpg");
    expect(tmdbImage(null)).toBe("");
    expect(tmdbImage(undefined)).toBe("");
    expect(tmdbImage("")).toBe("");
  });
});

describe("tmdbGenres / search / discover without a token", () => {
  it("falls back to the static genre table (onboarding always works)", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db);
    const g = await tmdbGenres(env);
    expect(g.movie.length).toBeGreaterThan(10);
    expect(g.movie.map((x) => x.name)).toContain("Science Fiction");
    expect(g.tv.length).toBeGreaterThan(5);
  });

  it("returns empty search/discover results without a token (never throws)", async () => {
    const { db } = fakeD1();
    const env = fakeEnv(db);
    await expect(tmdbSearch(env, "inception")).resolves.toEqual([]);
    await expect(tmdbDiscover(env, { kind: "movie", genres: [28] })).resolves.toEqual([]);
  });

  it("keeps the STATIC_GENRES table in sync with onboarding's expectations", () => {
    for (const name of ["Action", "Adventure", "Animation", "Comedy", "Documentary", "Drama", "Family", "Fantasy", "Horror", "Mystery", "Romance", "Science Fiction", "Thriller", "War", "Western"]) {
      expect(STATIC_GENRES.movie.some((g) => g.name === name), name).toBe(true);
    }
  });
});
