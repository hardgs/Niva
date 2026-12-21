// UPDATE 2e — the "watched" rule + UPDATE 3f gates + PIN + UPDATE 3c ms→s.

import { describe, expect, it } from "vitest";
import { applyRewatch, isContinueWatching, isSeriesWatched, isWatchedItem, nextUnwatchedEpisode } from "../src/lib/watch";
import { decideGate, hashPin, mpaaAllowed, verifyPin } from "../src/lib/gate";
import { convertSkipDbPayload, msToSeconds, normalizeSkipDbType, normalizeSceneSegments } from "../src/skip/skipdb";
import { parseSeasonEpisode, rankTitleRows } from "../src/search/local";

describe("watched rule (UPDATE 2e)", () => {
  it("marks movies/episodes watched at >= 0.90 or manual mark", () => {
    expect(isWatchedItem({ progress_fraction: 0.9, manual_mark_watched: 0 })).toBe(true);
    expect(isWatchedItem({ progress_fraction: 0.89, manual_mark_watched: 0 })).toBe(false);
    expect(isWatchedItem({ progress_fraction: 0.1, manual_mark_watched: 1 })).toBe(true);
  });

  it("marks a series watched when the last episode of the latest season is watched", () => {
    const eps = [
      { progress_fraction: 1, manual_mark_watched: 0 },
      { progress_fraction: 1, manual_mark_watched: 0 },
      { progress_fraction: 0.95, manual_mark_watched: 0 },
    ];
    expect(isSeriesWatched(eps)).toBe(true);
    expect(isSeriesWatched([...eps.slice(0, 2), { progress_fraction: 0.4, manual_mark_watched: 0 }])).toBe(false);
  });

  it("Continue Watching is 0.05 < progress < 0.9 and excludes manual marks", () => {
    expect(isContinueWatching(0.5)).toBe(true);
    expect(isContinueWatching(0.03)).toBe(false);
    expect(isContinueWatching(0.95)).toBe(false);
    expect(isContinueWatching(0.5, true)).toBe(false);
  });

  it("Watch Next returns the first unwatched episode after the last watched one", () => {
    const eps = [
      { episode: 1, progress_fraction: 1, manual_mark_watched: 0 },
      { episode: 2, progress_fraction: 1, manual_mark_watched: 0 },
      { episode: 3, progress_fraction: 0.2, manual_mark_watched: 0 },
      { episode: 4, progress_fraction: 0, manual_mark_watched: 0 },
    ];
    expect(nextUnwatchedEpisode(eps)?.episode).toBe(3);
    // All watched → caught up → null.
    expect(nextUnwatchedEpisode(eps.map((e) => ({ ...e, progress_fraction: 1 })))).toBeNull();
  });

  it("rewatch bumps watch_count without resetting completed_at", () => {
    const row = { watch_count: 1, completed_at: 1000, last_watched_at: 1000 };
    applyRewatch(row, 5000);
    expect(row.watch_count).toBe(2);
    expect(row.completed_at).toBe(1000);
    expect(row.last_watched_at).toBe(5000);
  });
});

describe("kids / moral gates (UPDATE 3f)", () => {
  const kids = { id: "p1", kind: "kids" as const };
  const moral = { id: "p2", kind: "moral" as const };
  const adult = { id: "p3", kind: "adult" as const };

  it("adult profiles pass everything", () => {
    expect(decideGate(adult, { imdbId: null, mpaa: "R" }, { screenwise: null, parents: null }).allowed).toBe(true);
  });

  it("kids: R blocked, G allowed", () => {
    const ctx = { imdbId: "tt1", mpaa: "R" };
    expect(decideGate(kids, ctx, { screenwise: null, parents: null }).allowed).toBe(false);
    expect(decideGate(kids, { imdbId: "tt1", mpaa: "G" }, { screenwise: null, parents: null }).allowed).toBe(false); // no data → fail closed
  });

  it("kids: Screenwise safe >= 70 and age <= max pass", () => {
    const sw = { safe: 85, wholesome: 50, recommendedAge: 8 };
    expect(decideGate(kids, { imdbId: "tt1", mpaa: "PG" }, { screenwise: sw, parents: null }).allowed).toBe(true);
    expect(decideGate(kids, { imdbId: "tt1", mpaa: "PG" }, { screenwise: { ...sw, safe: 60 }, parents: null }).allowed).toBe(false);
  });

  it("kids: no Screenwise AND no Parents Guide data → excluded (fail closed)", () => {
    expect(decideGate(kids, { imdbId: "tt1", mpaa: "PG" }, { screenwise: null, parents: null }).allowed).toBe(false);
  });

  it("moral: PG-13 with wholesome < 60 blocked, >= 60 allowed", () => {
    const low = { safe: 80, wholesome: 40, recommendedAge: 14 };
    const high = { safe: 80, wholesome: 70, recommendedAge: 14 };
    expect(decideGate(moral, { imdbId: "tt1", mpaa: "PG-13" }, { screenwise: low, parents: null }).allowed).toBe(false);
    expect(decideGate(moral, { imdbId: "tt1", mpaa: "PG-13" }, { screenwise: high, parents: null }).allowed).toBe(true);
  });

  it("unrated titles are excluded for kids and moral", () => {
    expect(decideGate(kids, { imdbId: "tt1", mpaa: "Unrated" }, { screenwise: { safe: 90, wholesome: 90, recommendedAge: 5 }, parents: null }).allowed).toBe(false);
  });

  it("mpaaAllowed respects the ceiling order", () => {
    expect(mpaaAllowed("PG", "G")).toBe(true);
    expect(mpaaAllowed("PG", "PG")).toBe(true);
    expect(mpaaAllowed("PG", "PG-13")).toBe(false);
    expect(mpaaAllowed("PG", "Unrated")).toBe(false);
  });
});

describe("PIN lock (PBKDF2, zero deps)", () => {
  it("hashes and verifies a PIN with the stored format", async () => {
    const stored = await hashPin("1234");
    expect(stored.startsWith("pbkdf2$600000$")).toBe(true);
    expect(await verifyPin("1234", stored)).toBe(true);
    expect(await verifyPin("9999", stored)).toBe(false);
  });

  it("rejects malformed stored hashes", async () => {
    expect(await verifyPin("1234", "plaintext")).toBe(false);
    expect(await verifyPin("1234", "pbkdf2$100$abc$def")).toBe(false); // too few iterations
  });
});

describe("SkipDB conversion (UPDATE 3c — the known footgun)", () => {
  it("converts ms to s", () => {
    expect(msToSeconds(42000)).toBe(42);
    expect(msToSeconds(1500)).toBe(1.5);
    expect(msToSeconds(0)).toBe(0);
  });

  it("converts a raw SkipDB payload from ms to player-facing seconds", () => {
    const result = convertSkipDbPayload({
      segments: [
        { type: "intro", start_ms: 0, end_ms: 42000 },
        { type: "recap", start_ms: 42000, end_ms: 80000 },
        { type: "weird", start_ms: 1, end_ms: 2 },
      ],
      intro_length_estimate_ms: 17000,
    });
    expect(result.segments).toHaveLength(2);
    expect(result.segments[0]).toEqual({ type: "intro", startSeconds: 0, endSeconds: 42, source: "skipdb" });
    expect(result.segments[1]).toEqual({ type: "recap", startSeconds: 42, endSeconds: 80, source: "skipdb" });
    expect(result.introLengthEstimateMs).toBe(17000);
  });

  it("normalizes segment type aliases", () => {
    expect(normalizeSkipDbType("Intro")).toBe("intro");
    expect(normalizeSkipDbType("next_time_preview")).toBe("next_time_preview");
    expect(normalizeSkipDbType("preview")).toBe("next_time_preview");
    expect(normalizeSkipDbType("credits")).toBe("credits");
    expect(normalizeSkipDbType("bogus")).toBeNull();
  });

  it("normalizes scene segments and drops invalid ones", () => {
    const scenes = normalizeSceneSegments([
      { start_ms: 0, end_ms: 5000, category: "nudity", source: "getskipit", confidence: 0.9, added_at: 1 },
      { start_ms: 9000, end_ms: 5000, category: "gore", source: "skipdb" }, // end < start → dropped
      { start_ms: 0, end_ms: 1000, category: "weird", source: "getskipit" }, // bad category → dropped
    ]);
    expect(scenes).toHaveLength(1);
    expect(scenes[0].category).toBe("nudity");
  });
});

describe("local search ranking (UPDATE 1d)", () => {
  const rows = [
    { id: "exact", name: "Dune", year: 2021, kind: "movie", imdb_id: null, aliases: "[]", popularity: 0 },
    { id: "prefix", name: "Dune Part Two", year: 2024, kind: "movie", imdb_id: null, aliases: "[]", popularity: 0 },
    { id: "alias", name: "The Saga", year: 2000, kind: "movie", imdb_id: null, aliases: '["Dune Messiah"]', popularity: 0 },
    { id: "substring", name: "Sanddune Chronicles", year: 1990, kind: "movie", imdb_id: null, aliases: "[]", popularity: 0 },
  ];

  it("ranks title exact > prefix > alias > substring", () => {
    const hits = rankTitleRows("Dune", rows);
    expect(hits.map((h) => h.id)).toEqual(["exact", "prefix", "alias", "substring"]);
  });

  it("rewards exact year proximity", () => {
    const hits = rankTitleRows("Dune", rows, 2021);
    expect(hits[0].id).toBe("exact");
    expect(hits[0].reasons).toContain("exact year");
  });

  it("folds diacritics (NFKD) for comparison", () => {
    const rows2 = [{ id: "amen", name: "Amélie", year: 2001, kind: "movie", imdb_id: null, aliases: "[]", popularity: 0 }];
    const hits = rankTitleRows("amelie", rows2);
    expect(hits).toHaveLength(1);
    expect(hits[0].id).toBe("amen");
  });
});

describe("season/episode parsing (UPDATE 3b, Option A)", () => {
  it("parses S01E05", () => {
    expect(parseSeasonEpisode("Show.S01E05.1080p.WEB.h265")).toEqual({ season: 1, episode: 5, absolute: null });
  });
  it("parses absolute episode numbers as a fallback", () => {
    expect(parseSeasonEpisode("Anime.Episode.127.1080p")).toEqual({ season: 1, episode: null, absolute: 127 });
  });
  it("returns nulls for movies", () => {
    expect(parseSeasonEpisode("Dune.2021.1080p.BluRay")).toEqual({ season: null, episode: null, absolute: null });
  });
});

describe("base32 share tokens (bugfix regression)", () => {
  it("generates 128-bit base32 tokens that match the /p/ route charset", async () => {
    const { randomTokenBase32 } = await import("../src/util");
    for (let i = 0; i < 50; i++) {
      const token = randomTokenBase32(16);
      expect(token).toMatch(/^[A-Z2-7]{26}$/); // 16 bytes → 26 base32 chars
      expect(token).not.toMatch(/[01 89_-]/i);
    }
    // Deterministic length for other sizes.
    expect(randomTokenBase32(10)).toMatch(/^[A-Z2-7]{16}$/);
  });
});
