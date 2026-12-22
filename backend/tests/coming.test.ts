// /api/coming merge fairness: a large TV day must not push anime out of the
// capped response, and duplicates are removed.

import { describe, expect, it } from "vitest";
import { mergeComingItems } from "../src/api/coming";

type Item = Parameters<typeof mergeComingItems>[0]["tv"][number];

function item(id: string, kind: Item["kind"], airStamp: number): Item {
  return {
    id,
    title: id,
    kind,
    season: 0,
    episode: 1,
    episodeName: "",
    network: "",
    country: "",
    imdbId: "",
    posterUrl: "",
    weight: 0,
    airStamp,
    airDate: "2026-12-23",
  };
}

describe("mergeComingItems", () => {
  it("keeps anime even when many TV rows have earlier air times", () => {
    const tv = Array.from({ length: 300 }, (_, i) => item(`tv:${i}`, "series", 1_000 + i));
    const anime = Array.from({ length: 30 }, (_, i) => item(`anime:${i}`, "anime", 50_000 + i));
    const merged = mergeComingItems({ tv, anime, movies: [] }, 220);
    expect(merged).toHaveLength(220);
    expect(merged.filter((x) => x.kind === "anime")).toHaveLength(30);
    // Still sorted by air time.
    expect(merged.every((x, i) => i === 0 || merged[i - 1].airStamp <= x.airStamp)).toBe(true);
  });

  it("caps anime at its reserved share and fills the rest with TV", () => {
    const tv = Array.from({ length: 400 }, (_, i) => item(`tv:${i}`, "series", 1_000 + i));
    const anime = Array.from({ length: 400 }, (_, i) => item(`anime:${i}`, "anime", 90_000 + i));
    const merged = mergeComingItems({ tv, anime, movies: [] }, 100);
    expect(merged).toHaveLength(100);
    const animeCount = merged.filter((x) => x.kind === "anime").length;
    expect(animeCount).toBe(45);
    expect(merged.filter((x) => x.kind === "series")).toHaveLength(55);
  });

  it("dedupes by id across sources and removes collisions", () => {
    const tv = [item("tv:1", "series", 10), item("shared", "series", 20)];
    const anime = [item("anime:1", "anime", 30), item("shared", "anime", 40)];
    const movies = [item("movie:1", "movie", 5), item("movie:1", "movie", 6)];
    const merged = mergeComingItems({ tv, anime, movies }, 20);
    expect(merged.map((x) => x.id).sort()).toEqual(["anime:1", "movie:1", "shared", "tv:1"]);
  });

  it("anime-only and TV-only inputs still work", () => {
    const anime = [item("a", "anime", 1)];
    const tv = [item("t", "series", 1)];
    expect(mergeComingItems({ tv: [], anime, movies: [] }, 10)).toHaveLength(1);
    expect(mergeComingItems({ tv, anime: [], movies: [] }, 10)).toHaveLength(1);
  });
});
