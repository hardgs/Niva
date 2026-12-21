// UPDATE 13 — GetStreamToken file acceptance: the muxed file, derived subtitle
// sidecars, and every per-track export are streamable; anything else is not.
import { describe, expect, it } from "vitest";
import { releaseHasFile, type ReleaseJSON } from "../src/rpc/api";

const rel = (file?: string, tracks?: { file: string; kind: string }[]): ReleaseJSON[] => [
  {
    releaseName: "Movie.2021.1080p.BluRay",
    source: "knaben",
    sizeBytes: 1,
    seeders: 0,
    magnet: "",
    infohash: "",
    score: 0,
    reasons: [],
    file,
    tracks: tracks as never,
  },
];

const TRACKS = [
  { kind: "video", file: "Movie.2021.v00.h264.mkv" },
  { kind: "audio", file: "Movie.2021.a00.eng.aac.m4a" },
  { kind: "audio", file: "Movie.2021.a01.jpn.ac3.mka" },
  { kind: "subtitle", file: "Movie.2021.s00.eng.srt" },
  { kind: "subtitle", file: "Movie.2021.s01.swe.ass" },
];

describe("releaseHasFile (UPDATE 13)", () => {
  it("accepts the muxed media file and its AI subtitle sidecar", () => {
    const releases = rel("Movie.2021.mp4");
    expect(releaseHasFile(releases, "Movie.2021.mp4")).toBe(true);
    expect(releaseHasFile(releases, "Movie.2021.srt")).toBe(true);
    expect(releaseHasFile(releases, "Movie.2021.vtt")).toBe(true);
  });

  it("accepts every per-track export", () => {
    const releases = rel("Movie.2021.mp4", TRACKS);
    for (const t of TRACKS) {
      expect(releaseHasFile(releases, t.file)).toBe(true);
    }
  });

  it("accepts track files even when the muxed file never landed (file unset)", () => {
    const releases = rel(undefined, TRACKS);
    expect(releaseHasFile(releases, "Movie.2021.a00.eng.aac.m4a")).toBe(true);
    expect(releaseHasFile(releases, "Movie.2021.s01.swe.ass")).toBe(true);
  });

  it("rejects files that belong to no release", () => {
    const releases = rel("Movie.2021.mp4", TRACKS);
    expect(releaseHasFile(releases, "Movie.2021.a09.rus.dts.mka")).toBe(false);
    expect(releaseHasFile(releases, "Other.Movie.mp4")).toBe(false);
    expect(releaseHasFile(releases, "Movie.2021.orig.srt")).toBe(true); // sidecar rule (base match)
  });

  it("matches across releases of the same title", () => {
    const releases = [...rel("Movie.2021.mp4"), ...rel(undefined, [{ kind: "video", file: "Movie.2021.2160p.v00.hevc.mkv" }])];
    expect(releaseHasFile(releases, "Movie.2021.2160p.v00.hevc.mkv")).toBe(true);
  });
});
