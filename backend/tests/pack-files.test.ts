// v17 pack intelligence — the bencode file-list decoder, the video-file filter
// and the per-episode file matcher that lets SearchTitles open a season pack
// and pin the clicked episode's exact file inside it.
//
// The multi-file fixture mirrors a REAL live torrent probed 2026-12-22 via
// itorrents.org (Better Call Saul S01 1080p x265: 10 .mkv episodes followed
// by .txt/.website junk), so the aria2c --select-file index semantics (1-based
// over ALL files, junk included) are pinned by the test.

import { describe, expect, it } from "vitest";
import {
  findEpisodeInPackFiles,
  isVideoFileName,
  parseTorrentFileList,
  type PackFileList,
} from "../src/adapters/filelist";
import type { EpisodeWant } from "../src/adapters/episodes";

// ------------------------------------------------------------------ fixtures

/** Minimal bencode encoder for building test torrents. */
function benc(v: unknown): string {
  if (typeof v === "number") return `i${v}e`;
  if (typeof v === "string") return `${v.length}:${v}`;
  if (Array.isArray(v)) return `l${v.map(benc).join("")}e`;
  if (v && typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1));
    return `d${entries.map(([k, x]) => benc(k) + benc(x)).join("")}e`;
  }
  throw new Error("unsupported");
}

const BCS_FILES: { path: string[]; length: number }[] = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => ({
    path: [
      `Better Call Saul S01E${String(n).padStart(2, "0")} ${
        ["Uno", "Mijo", "Nacho", "Hero", "Alpine", "Five-O", "Bingo", "RICO", "Pimento", "Marco"][n - 1]
      } (1080p x265 10bit Joy).mkv`,
    ],
    length: 400_000_000 + n,
  })),
  { path: ["Encoded by JoyBell.txt"], length: 389 },
  { path: ["How to play HEVC (THIS FILE).txt"], length: 2392 },
  { path: ["Ninite K-Lite Codecs.website"], length: 561 },
];

function bcsTorrent(): Uint8Array {
  const doc = {
    announce: "http://tracker.example/announce",
    info: {
      "name.utf-8": "Better Call Saul Season 1 (1080p x265 10bit Joy)",
      "piece length": 262144,
      pieces: "\0".repeat(20),
      files: BCS_FILES.map((f) => ({ "path.utf-8": f.path, length: f.length })),
    },
  };
  return new TextEncoder().encode(benc(doc));
}

const asWant = (w: Partial<EpisodeWant> & { title: string }): EpisodeWant => w as EpisodeWant;

// ------------------------------------------------------------------ filter

describe("isVideoFileName — movie formats only", () => {
  it("keeps video containers", () => {
    for (const n of ["a.mkv", "b.mp4", "c.m4v", "d.avi", "e.webm", "f.mov", "g.ts", "h.m2ts", "i.rmvb"]) {
      expect(isVideoFileName(n), n).toBe(true);
    }
  });
  it("drops non-video formats absolutely", () => {
    for (const n of ["a.srt", "b.ass", "c.nfo", "d.jpg", "e.txt", "f.zip", "g.iso", "h.mp3", "noext"]) {
      expect(isVideoFileName(n), n).toBe(false);
    }
  });
  it("drops sample/proof junk even when it is an .mkv", () => {
    expect(isVideoFileName("Show.S01E05-Sample.mkv")).toBe(false);
    expect(isVideoFileName("Sample - S01E05.mkv")).toBe(false);
    expect(isVideoFileName("proof.mkv")).toBe(false);
  });
});

// ------------------------------------------------------------------ metainfo decode

describe("parseTorrentFileList — folder torrents", () => {
  it("lists the inner VIDEO files with aria2c 1-based indices over ALL files", () => {
    const list = parseTorrentFileList(bcsTorrent())!;
    expect(list.singleFile).toBe(false);
    expect(list.totalFiles).toBe(13);
    expect(list.videoFiles).toHaveLength(10);
    // aria2c --select-file is 1-based over the FULL metainfo order (junk
    // included, indexes never shift when we filter).
    expect(list.videoFiles.map((f) => f.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(list.videoFiles[4]).toMatchObject({
      index: 5,
      name: "Better Call Saul S01E05 Alpine (1080p x265 10bit Joy).mkv",
      sizeBytes: 400_000_005,
    });
  });

  it("keeps subfolders in the path and returns the basename as name", () => {
    const doc = {
      info: {
        "name.utf-8": "Pack",
        "piece length": 1,
        pieces: "\0".repeat(20),
        files: [
          { "path.utf-8": ["Season 1", "Show.S01E02.720p.mkv"], length: 700_000_000 },
          { "path.utf-8": ["extras", "trailer.mp4"], length: 90_000_000 },
        ],
      },
    };
    const list = parseTorrentFileList(new TextEncoder().encode(benc(doc)))!;
    expect(list.videoFiles[0].path).toBe("Season 1/Show.S01E02.720p.mkv");
    expect(list.videoFiles[0].name).toBe("Show.S01E02.720p.mkv");
  });

  it("drops tiny video stubs (< 5 MB) as junk", () => {
    const doc = {
      info: {
        "name.utf-8": "Pack",
        "piece length": 1,
        pieces: "\0".repeat(20),
        files: [{ "path.utf-8": ["clip.mkv"], length: 4_000_000 }],
      },
    };
    expect(parseTorrentFileList(new TextEncoder().encode(benc(doc)))!.videoFiles).toHaveLength(0);
  });

  it("handles single-file torrents", () => {
    const doc = { info: { "name.utf-8": "Movie.2023.1080p.mkv", length: 2_000_000_000, "piece length": 1, pieces: "\0".repeat(20) } };
    const list = parseTorrentFileList(new TextEncoder().encode(benc(doc)))!;
    expect(list.singleFile).toBe(true);
    expect(list.videoFiles).toEqual([{ index: 1, path: "Movie.2023.1080p.mkv", name: "Movie.2023.1080p.mkv", sizeBytes: 2_000_000_000 }]);
  });

  it("rejects non-bencode garbage", () => {
    expect(parseTorrentFileList(new TextEncoder().encode("<html>404</html>"))).toBeNull();
    expect(parseTorrentFileList(new TextEncoder().encode(""))).toBeNull();
  });
});

// ------------------------------------------------------------------ episode matching

describe("findEpisodeInPackFiles — the episode inside the pack", () => {
  const list: PackFileList = parseTorrentFileList(bcsTorrent())!;

  it("pins the exact episode file the user clicked", () => {
    const hits = findEpisodeInPackFiles(list, asWant({ title: "Better Call Saul", season: 1, episode: 5 }));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ index: 5, name: "Better Call Saul S01E05 Alpine (1080p x265 10bit Joy).mkv" });
  });

  it("returns nothing for an episode the pack does not carry", () => {
    expect(findEpisodeInPackFiles(list, asWant({ title: "Better Call Saul", season: 1, episode: 11 }))).toHaveLength(0);
  });

  it("returns nothing for another season", () => {
    expect(findEpisodeInPackFiles(list, asWant({ title: "Better Call Saul", season: 2, episode: 1 }))).toHaveLength(0);
  });

  it("season-only want: every episode file is a match, biggest first", () => {
    const hits = findEpisodeInPackFiles(list, asWant({ title: "Better Call Saul", season: 1 }), 12);
    expect(hits).toHaveLength(10);
    expect(hits[0].sizeBytes).toBe(400_000_010); // E10 is the largest in the fixture
  });

  it("files without an episode marker never match (no false pins)", () => {
    const doc = {
      info: {
        "name.utf-8": "Pack",
        "piece length": 1,
        pieces: "\0".repeat(20),
        files: [{ "path.utf-8": ["Uno.mkv"], length: 500_000_000 }],
      },
    };
    const bare = parseTorrentFileList(new TextEncoder().encode(benc(doc)))!;
    expect(findEpisodeInPackFiles(bare, asWant({ title: "Better Call Saul", season: 1, episode: 1 }))).toHaveLength(0);
  });

  it("matches anime absolute numbering inside packs", () => {
    const doc = {
      info: {
        "name.utf-8": "Naruto Pack",
        "piece length": 1,
        pieces: "\0".repeat(20),
        files: [
          { "path.utf-8": ["[Group] Naruto - 12 [1080p][AAC].mkv"], length: 600_000_000 },
          { "path.utf-8": ["[Group] Naruto - 13 [1080p][AAC].mkv"], length: 600_000_000 },
        ],
      },
    };
    const anime = parseTorrentFileList(new TextEncoder().encode(benc(doc)))!;
    const hits = findEpisodeInPackFiles(anime, asWant({ title: "Naruto", absolute: 13 }));
    expect(hits).toHaveLength(1);
    expect(hits[0].name).toContain("Naruto - 13");
  });

  it("multi-episode files (E05-E06) match either episode", () => {
    const doc = {
      info: {
        "name.utf-8": "Pack",
        "piece length": 1,
        pieces: "\0".repeat(20),
        files: [{ "path.utf-8": ["Show.S01E05-E06.720p.mkv"], length: 800_000_000 }],
      },
    };
    const multi = parseTorrentFileList(new TextEncoder().encode(benc(doc)))!;
    expect(findEpisodeInPackFiles(multi, asWant({ title: "Show", season: 1, episode: 6 }))).toHaveLength(1);
  });
});
