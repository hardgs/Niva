// Release scoring tests — the Niva pick formula (mirrors core/src/scoring.rs).
import { describe, expect, it } from "vitest";
import { scoreRelease } from "../src/search/knaben";

describe("scoreRelease", () => {
  it("a perfect release scores 1.0 with four reasons", () => {
    const r = scoreRelease("Movie.2021.1080p.WEB-DL.x265-GROUP", 6_000_000_000, 150);
    expect(r.score).toBe(1.0);
    expect(r.reasons).toEqual(["HEVC/x265", "1080p", "150 seeders", "size <= 8 GiB"]);
  });

  it("caps the seeder bonus at 0.2", () => {
    const a = scoreRelease("Movie.2021.1080p-GROUP", 1, 100);
    const b = scoreRelease("Movie.2021.1080p-GROUP", 1, 99999);
    expect(a.score).toBe(b.score);
    expect(a.score).toBeCloseTo(0.6, 6); // 0.25 + 0.20 + 0.15
  });

  it("sizes above 8 GiB lose the size bonus", () => {
    const r = scoreRelease("Movie.2021.1080p.x265-GROUP", 9 * 1024 ** 3, 50);
    expect(r.score).toBeCloseTo(0.75, 6); // 0.4 + 0.25 + 0.2 * (50/100)
    expect(r.reasons).not.toContain("size <= 8 GiB");
  });

  it("low-seed plain releases only get the size bonus", () => {
    const r = scoreRelease("Movie.2021.720p.WEB.x264-GROUP", 4_000_000_000, 3);
    expect(r.score).toBeCloseTo(0.156, 6); // 0.15 + 0.2 * (3/100)
  });
});
