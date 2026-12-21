// UPDATE 9 — adapter parsing + merge/dedup/scoring; UPDATE 10/12 helpers.

import { describe, expect, it } from "vitest";
import { detectCodec, detectHdr, detectQuality, magnetFromHash } from "../src/adapters/types";
import { mergeResults, scoreMerged } from "../src/adapters";
import { parseTorrentGalaxy } from "../src/adapters/torrentgalaxy";
import { parse1337x } from "../src/adapters/1337x";
import { parseNewznabXml } from "../src/adapters/newznab";
import { parseCsv } from "../src/api/import";
import { porterStem } from "../src/api/tools";
import { pairCues, parseSrt } from "../src/api/tools";
import { similarity, jaccard, decadeFromYear } from "../src/recs/fingerprint";
import { parseParentsGuide, parseScreenwise, foldDiacritics } from "../src/lib/meta";

describe("adapter detection helpers", () => {
  it("detects quality, codec and hdr", () => {
    expect(detectQuality("Show.S01E01.2160p.WEB")).toBe("2160p");
    expect(detectQuality("Movie.720p")).toBe("720p");
    expect(detectQuality("Movie.nothing")).toBe("");
    expect(detectCodec("Movie.x265.HEVC")).toBe("h265");
    expect(detectCodec("Movie.h264")).toBe("h264");
    expect(detectHdr("Movie.2160p.HDR10+")).toBe(true);
    expect(detectHdr("Movie.1080p")).toBe(false);
  });

  it("builds magnets with trackers", () => {
    const magnet = magnetFromHash("a".repeat(40), "Some Release");
    expect(magnet.startsWith("magnet:?xt=urn:btih:" + "a".repeat(40))).toBe(true);
    expect(magnet).toContain("tracker.opentrackr.org");
  });
});

describe("multi-indexer merge (UPDATE 9a)", () => {
  const hash = "a".repeat(40);
  const base = {
    imdbId: "tt123",
    season: 1,
    episode: 1,
    year: 2021,
    quality: "1080p",
    codec: "h265",
    hdr: false,
    sizeBytes: 2_000_000_000,
    seeders: 50,
    leechers: 5,
    infoHash: hash,
    magnetOrUrl: "magnet:?xt",
  };

  it("dedups by info_hash and takes max seeders, keeping all sources", () => {
    const merged = mergeResults([
      { ...base, releaseName: "Release.A", source: "knaben", seeders: 40 },
      { ...base, releaseName: "Release.A", source: "yts", seeders: 120 },
      { ...base, releaseName: "Release.A", source: "torrentgalaxy", seeders: 90 },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].seeders).toBe(120);
    expect(merged[0].sources.sort()).toEqual(["knaben", "torrentgalaxy", "yts"]);
  });

  it("gives +0.05 per confirming source (cap +0.15) and a usenet bonus, capped at 1.0", () => {
    const single = scoreMerged(mergeResults([{ ...base, releaseName: "Release.X.1080p.x265", source: "knaben", seeders: 100 }])[0]);
    // 0.40 HEVC + 0.25 1080p + 0.20 (100 seeders) + 0.15 size = 1.0 → capped already
    expect(single.score).toBe(1);

    const triple = scoreMerged(
      mergeResults([
        { ...base, releaseName: "Release.Y.720p.h264", source: "knaben", seeders: 0, quality: "720p", codec: "h264" },
        { ...base, releaseName: "Release.Y.720p.h264", source: "yts", seeders: 0, quality: "720p", codec: "h264" },
        { ...base, releaseName: "Release.Y.720p.h264", source: "1337x", seeders: 0, quality: "720p", codec: "h264" },
      ])[0],
    );
    // 0.15 size + 0.10 (2 extra sources × 0.05) = 0.25
    expect(triple.score).toBe(0.25);

    const usenet = scoreMerged(mergeResults([{ ...base, releaseName: "NZB.Release.1080p", source: "newznab", seeders: 0, infoHash: "nzb-1" }])[0]);
    // 0.25 1080p + 0.15 size + 0.05 usenet reliability = 0.45
    expect(usenet.score).toBe(0.45);
  });
});

describe("HTML/XML scrapers (fail-soft parsers)", () => {
  it("parses TorrentGalaxy rows", () => {
    const html = `
      <div class="tgxtable">
        <a class="tooltip-target" href="magnet:?xt=urn:btih:${"b".repeat(40)}&amp;dn=x">Release.TG.1080p</a>
        <td>1.4 GB</td><span>55</span> seeds
      </div>`;
    const rows = parseTorrentGalaxy(html);
    expect(rows).toHaveLength(1);
    expect(rows[0].source).toBe("torrentgalaxy");
    expect(rows[0].sizeBytes).toBeGreaterThan(1_000_000_000);
    expect(rows[0].quality).toBe("1080p");
  });

  it("parses 1337x rows into detail-page results", () => {
    const html = `<tr>
      <a href="/torrent/123456/Show-S01E01-1080p/">Show.S01E01.1080p</a>
      <td class="size">2.1 GB</td><td class="seeds">77</td><td class="leeches">3</td>
    </tr>`;
    const rows = parse1337x(html);
    expect(rows).toHaveLength(1);
    expect(rows[0].magnetOrUrl).toContain("1337x.to/torrent/123456");
    expect(rows[0].seeders).toBe(77);
  });

  it("parses Newznab XML with retention", () => {
    const xml = `<?xml version="1.0"?>
    <rss><channel>
      <item>
        <title>Show.S01E02.1080p.NZB</title>
        <link>https://indexer/api?apikey=x&amp;t=get&amp;id=1</link>
        <guid isPermaLink="false">nzb-42</guid>
        <pubDate>${new Date(Date.now() - 400 * 86400_000).toUTCString()}</pubDate>
        <newznab:attr name="size" value="3000000000"/>
        <newznab:attr name="grabs" value="12"/>
      </item>
    </channel></rss>`;
    const rows = parseNewznabXml(xml);
    expect(rows).toHaveLength(1);
    expect(rows[0].retentionDays ?? 0).toBeGreaterThanOrEqual(399); // ~400 days old
    expect(rows[0].sizeBytes).toBe(3_000_000_000);
  });
});

describe("fingerprints (UPDATE 5b)", () => {
  it("computes weighted Jaccard similarity", () => {
    const a = { genres: ["Action", "Sci-Fi"], director: "Villeneuve", cast: ["Chalamet"], decade: 2020, mpaa: "PG-13", keywords: ["epic"] };
    const same = { genres: ["Action", "Sci-Fi"], director: "Villeneuve", cast: ["Chalamet"], decade: 2020, mpaa: "PG-13", keywords: ["epic"] };
    const other = { genres: ["Romance"], director: "Someone Else", cast: ["Actor"], decade: 1990, mpaa: "R", keywords: ["cozy"] };
    expect(similarity(a, same)).toBe(1);
    expect(similarity(a, other)).toBe(0);
    expect(jaccard(["a", "b"], ["b", "c"])).toBeCloseTo(1 / 3);
    expect(decadeFromYear(2021)).toBe(2020);
  });
});

describe("parents guide + screenwise parsers", () => {
  it("parses parents guide severities", () => {
    const parsed = parseParentsGuide({
      items: [
        { label: "Nudity", severity: "Moderate" },
        { label: "Violence & Gore", severity: "Severe" },
      ],
    });
    expect(parsed.nuditySeverity).toBe("moderate");
    expect(parsed.goreAdvisory).toBe(true);
  });

  it("parses screenwise scores and rejects junk", () => {
    expect(parseScreenwise({ safe: 88, wholesome: 62, recommendedAge: 9 })).toEqual({ safe: 88, wholesome: 62, recommendedAge: 9 });
    expect(parseScreenwise({ nothing: true })).toBeNull();
  });

  it("folds diacritics", () => {
    expect(foldDiacritics("Amélie Čapek")).toBe("amelie capek");
  });
});

describe("CSV + SRT + pairing helpers (UPDATE 5f / 12a)", () => {
  it("parses quoted CSV rows", () => {
    const rows = parseCsv('Date,Name,Year,Letterboxd URI,Rating\n2024-01-01,"Dune, Part Two",2024,https://letterboxd.com/film/x/,4.5');
    expect(rows).toHaveLength(2);
    expect(rows[1][1]).toBe("Dune, Part Two");
  });

  it("parses SRT cues", () => {
    const cues = parseSrt("1\n00:00:01,000 --> 00:00:03,500\nHello world\n\n2\n00:00:04,000 --> 00:00:06,000\nSecond line\n");
    expect(cues).toHaveLength(2);
    expect(cues[0]).toEqual({ startMs: 1000, endMs: 3500, text: "Hello world" });
  });

  it("pairs cues whose midpoints are within 500 ms", () => {
    const src = [
      { startMs: 0, endMs: 2000, text: "orig" },
      { startMs: 4000, endMs: 6000, text: "orig2" },
    ];
    const dst = [
      { startMs: 100, endMs: 2100, text: "translation" },
      { startMs: 6000, endMs: 8000, text: "too late" },
    ];
    const pairs = pairCues(src, dst);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ srcText: "orig", dstText: "translation" });
  });
});

describe("porter stemmer (UPDATE 12b)", () => {
  it("stems common English words to the same lemma", () => {
    expect(porterStem("watching")).toBe("watch");
    expect(porterStem("watched")).toBe("watch");
    expect(porterStem("watch")).toBe("watch");
    expect(porterStem("running")).toBe(porterStem("runs"));
    expect(porterStem("running")).toBe("run");
  });
});
