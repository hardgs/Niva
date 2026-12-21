// Trailer resolution (v15) — pure-parser tests against fixture pages.
// The live upstream was verified in this round (scripts/probe-trailer.mjs:
// Breaking Bad / Shawshank / Game of Thrones all resolve to real trailers);
// these fixtures pin the parsing + ranking rules so shape changes surface
// in CI instead of as empty trailer buttons.

import { describe, expect, it } from "vitest";
import {
  collectCandidates,
  extractInitialData,
  extractTrailerId,
  pickBestTrailer,
} from "../src/lib/trailer";

// Fixture pages are BUILT with JSON.stringify — hand-rolled template strings
// went subtly brace-unbalanced on the first write.
const page = (payload: unknown, marker = "var ytInitialData = "): string =>
  `<!doctype html><html><head><script>var ytcfg={}</script><script>${marker}${JSON.stringify(payload)};</script>` +
  `<script>if (window.ytInitialData) {}</script></head><body>…</body></html>`;

const video = (id: string, title: string, channel: string) => ({
  videoRenderer: {
    videoId: id,
    title: { runs: [{ text: title }] },
    ownerText: { runs: [{ text: channel }] },
  },
});

/** Realistic ytInitialData search shape: … → itemSectionRenderer.contents[] */
const resultsPage = (...videos: object[]): string =>
  page({
    contents: {
      twoColumnSearchResultsRenderer: {
        primaryContents: {
          sectionListRenderer: {
            contents: [{ itemSectionRenderer: { contents: videos } }],
          },
        },
      },
    },
  });

describe("extractInitialData", () => {
  it("reads the var-spelled assignment", () => {
    expect(extractInitialData(page({ a: 1 }))).toEqual({ a: 1 });
  });

  it("reads the window['ytInitialData'] spelling", () => {
    expect(extractInitialData(page({ a: 2 }, 'window["ytInitialData"] = '))).toEqual({ a: 2 });
  });

  it("returns null without the marker", () => {
    expect(extractInitialData("<html>nothing here</html>")).toBeNull();
  });

  it("returns null on truncated JSON (the fallback regex takes over)", () => {
    expect(extractInitialData('<script>var ytInitialData = {"a": ;</script>')).toBeNull();
  });
});

describe("collectCandidates + pickBestTrailer", () => {
  it("walks the tree and extracts title + channel", () => {
    const cands = collectCandidates(extractInitialData(resultsPage(video("abc12345678", "Official Trailer", "Warner Bros."))))!;
    expect(cands).toEqual([{ videoId: "abc12345678", title: "Official Trailer", channel: "Warner Bros." }]);
  });

  it("deduplicates repeated renderers", () => {
    const one = video("abc12345678", "Trailer", "HBO");
    expect(collectCandidates(extractInitialData(resultsPage(one, one)))!).toHaveLength(1);
  });

  it("prefers the official trailer over an earlier fan upload", () => {
    const html = resultsPage(
      video("fan00000001", "Breaking Bad Trailer (First Season)", "Trailer Blend"),
      video("offi0000001", "Breaking Bad | Official Trailer", "AMC"),
      video("junk0000001", "Breaking Bad recap — every death", "Fan Channel"),
    );
    expect(extractTrailerId(html)).toBe("offi0000001");
  });

  it("never lets reaction junk win when it appears first", () => {
    const html = resultsPage(
      video("react000000", "OFFICIAL TRAILER reaction!!!", "React Guy"),
      video("legit00000", "The Shawshank Redemption Official Trailer", "Warner Bros."),
    );
    expect(extractTrailerId(html)).toBe("legit00000");
  });

  it("demotes movie trailers on series pages (El Camino regression)", () => {
    const html = resultsPage(
      video("elca000000", "El Camino: A Breaking Bad Movie | Official Trailer | Netflix", "Netflix"),
      video("seas000001", "Breaking Bad Trailer (First Season)", "Trailer Blend"),
    );
    expect(extractTrailerId(html, "series")).toBe("seas000001");
  });

  it("demotes season trailers on movie pages", () => {
    const html = resultsPage(
      video("sist000000", "Dune: The Sisterhood Season 1 Trailer", "HBO"),
      video("dune0000000", "Dune Official Trailer", "Warner Bros."),
    );
    expect(extractTrailerId(html, "movie")).toBe("dune0000000");
  });

  it("skips the channel trailer in favour of a real title trailer", () => {
    // Live regression: YouTube once ranked "Breaking Bad: Official YouTube
    // Channel Trailer" first — that is a trailer OF THE CHANNEL.
    const html = resultsPage(
      video("chan000000", "Breaking Bad: Official YouTube Channel Trailer", "Breaking Bad & Beyond"),
      video("seas000000", "Breaking Bad Trailer (First Season)", "Trailer Blend"),
    );
    expect(extractTrailerId(html)).toBe("seas000000");
  });

  it("falls back to the first result when nothing says trailer", () => {
    const html = resultsPage(
      video("some0000000", "A completely unrelated video", "Anyone"),
      video("other000000", "Also unrelated", "Anyone"),
    );
    expect(extractTrailerId(html)).toBe("some0000000");
  });

  it("uses the legacy videoId regex when the JSON is unreadable", () => {
    const html = `x<!doctype html>var ytInitialData = {broken…;</script> "videoId":"fallback123"`;
    expect(extractTrailerId(html)).toBe("fallback123");
  });

  it("returns null on a completely empty page", () => {
    expect(extractTrailerId("<html></html>")).toBeNull();
  });

  it("pickBestTrailer returns null for an empty candidate set", () => {
    expect(pickBestTrailer([])).toBeNull();
  });
});
