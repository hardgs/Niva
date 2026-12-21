// UPDATE 9 — adapter parsing + merge/dedup/scoring; UPDATE 10/12 helpers.
// v13 additions: parser fixtures for the new indexers (torrentio, tokyotosho,
// bitsearch, therarbg), the 1337x magnet resolution, both solidtorrents
// envelopes, lime numeric-id rows, archive.org bdecode btih and the knaben
// fail-soft guarantee.

import { afterEach, describe, expect, it, vi } from "vitest";
import { detectCodec, detectHdr, detectQuality, magnetFromHash } from "../src/adapters/types";
import { mergeResults, scoreMerged } from "../src/adapters";
import { parseTorrentGalaxy } from "../src/adapters/torrentgalaxy";
import { magnetFromDetailPage, parse1337x, resolve1337xMagnets } from "../src/adapters/1337x";
import { parseNewznabXml } from "../src/adapters/newznab";
import { searchReleases } from "../src/search/knaben";
import { parseNyaaSize } from "../src/adapters/nyaa";
import { btihFromTorrentFile, infoDictSlice } from "../src/adapters/archiveorg";
import { parseTorrentioStreams } from "../src/adapters/torrentio";
import { base32ToHex, parseTokyoToshoRss } from "../src/adapters/tokyotosho";
import { parseBitSearch } from "../src/adapters/bitsearch";
import { magnetFromRarbgDetail, parseRarbgListing, parseRarbgResults } from "../src/adapters/therarbg";
import { parseSolidTorrents } from "../src/adapters/solidtorrents";
import { parseLimeTorrents } from "../src/adapters/limetorrents";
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

// ---------------------------------------------------------------- v13 additions

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("knaben fail-soft (v13 fix)", () => {
  it("returns [] when the fetch rejects instead of throwing ConnectError", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("connection reset");
    });
    await expect(searchReleases("ubuntu")).resolves.toEqual([]);
  });

  it("returns [] on a non-OK response", async () => {
    vi.stubGlobal("fetch", async () => new Response("blocked", { status: 403 }));
    await expect(searchReleases("ubuntu")).resolves.toEqual([]);
  });
});

describe("1337x magnet resolution (v13 fix)", () => {
  const listing = `<tr>
      <a href="/torrent/111/Release-One-1080p/">Release.One.1080p</a>
      <td class="size">1.4 GB</td><td class="seeds">10</td><td class="leeches">2</td>
    </tr><tr>
      <a href="/torrent/222/Release-Two/">Release.Two</a>
      <td class="size">2 GB</td><td class="seeds">20</td>
    </tr>`;

  it("extracts the real magnet from a detail page", () => {
    const found = magnetFromDetailPage(`<a href="magnet:?xt=urn:btih:${"e".repeat(40)}&amp;dn=x">magnet</a>`);
    expect(found?.infoHash).toBe("e".repeat(40));
    expect(found?.magnet.startsWith("magnet:?xt=urn:btih:" + "e".repeat(40))).toBe(true);
    expect(magnetFromDetailPage("<html>no magnet here</html>")).toBeNull();
  });

  it("upgrades resolvable rows and drops rows without a magnet", async () => {
    const rows = parse1337x(listing);
    expect(rows).toHaveLength(2);
    expect(rows[0].infoHash).toBe("x1337-111"); // intermediate fake hash
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) =>
        new Response(
          String(url).includes("/111/") ? `<a href="magnet:?xt=urn:btih:${"e".repeat(40)}&dn=x">magnet</a>` : "<html>no magnet</html>",
          { status: 200 },
        ),
      ),
    );
    const resolved = await resolve1337xMagnets(rows);
    expect(resolved).toHaveLength(1);
    expect(resolved[0].infoHash).toBe("e".repeat(40));
    expect(resolved[0].magnetOrUrl.startsWith("magnet:?xt=urn:btih:")).toBe(true);
    expect(resolved[0].seeders).toBe(10); // listing metadata preserved
  });

  it("caps the detail-page fan-out at the limit", async () => {
    const many = parse1337x(Array.from({ length: 12 }, (_, i) => `<tr><a href="/torrent/${1000 + i}/R${i}/">Release.${i}</a></tr>`).join(""));
    expect(many).toHaveLength(12);
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls++;
        return new Response(`<a href="magnet:?xt=urn:btih:${"1".repeat(40)}">m</a>`, { status: 200 });
      }),
    );
    const resolved = await resolve1337xMagnets(many);
    expect(calls).toBe(8); // default limit
    expect(resolved).toHaveLength(8);
  });
});

describe("nyaa size parser (v13 fix)", () => {
  it("parses IEC units as before", () => {
    expect(parseNyaaSize("677.4 MiB")).toBe(Math.round(677.4 * 1024 ** 2));
    expect(parseNyaaSize("1.2 GiB")).toBe(Math.round(1.2 * 1024 ** 3));
  });

  it("parses decimal KB/MB/GB/TB units", () => {
    expect(parseNyaaSize("55.5 MB")).toBe(55_500_000);
    expect(parseNyaaSize("1.5 GB")).toBe(1_500_000_000);
    expect(parseNyaaSize("2 TB")).toBe(2_000_000_000_000);
    expect(parseNyaaSize("700 kb")).toBe(700_000);
    expect(parseNyaaSize("junk")).toBe(0);
  });
});

describe("archive.org btih via bdecode (v13 fix)", () => {
  // A torrent whose comment string contains the literal "4:info" — the old
  // byte-scan hashed the comment tail; the bdecode path reads the real dict.
  const TORRENT = "d8:announce23:http://tracker/announce7:comment16:look 4:info here4:infod6:lengthi1234e4:name8:test.isoe";

  it("takes the info dict's exact bytes for the SHA-1", async () => {
    const bytes = new TextEncoder().encode(TORRENT);
    const slice = infoDictSlice(bytes);
    expect(slice).not.toBeNull();
    expect(new TextDecoder().decode(slice!)).toBe("d6:lengthi1234e4:name8:test.isoe");
    const digest = await crypto.subtle.digest("SHA-1", slice!);
    const expected = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(await btihFromTorrentFile(bytes)).toBe(expected);
  });

  it("returns null for malformed input", async () => {
    expect(await btihFromTorrentFile(new TextEncoder().encode("i64e"))).toBeNull(); // not a dict
    expect(await btihFromTorrentFile(new TextEncoder().encode("d4:infod6:lengthi"))).toBeNull(); // truncated
  });
});

describe("torrentio (v13, live-verified Stremio addon)", () => {
  const streams = [
    {
      name: "Torrentio\n4k HDR",
      title: "Some.Release.2160p.HDR.x265\n👤 101 💾 78.61 GB ⚙️ Rutracker\n🇬🇧 / 🇷🇺",
      infoHash: "23DFD11259DD6435DCE2FEF48D6721FFA8C08664",
      fileIdx: 0,
      behaviorHints: { filename: "Some.Release.1994.UHD.BluRay.Remux.2160p.mkv" },
    },
    { name: "Torrentio", title: "Debrid only stream", url: "https://example.com/file.mkv" },
  ];

  it("parses infoHash, name, seeders and size from the stream entries", () => {
    const rows = parseTorrentioStreams(streams);
    expect(rows).toHaveLength(1); // debrid row (no btih) is dropped
    expect(rows[0].releaseName).toBe("Some.Release.1994.UHD.BluRay.Remux.2160p.mkv");
    expect(rows[0].infoHash).toBe("23dfd11259dd6435dce2fef48d6721ffa8c08664");
    expect(rows[0].seeders).toBe(101);
    expect(rows[0].sizeBytes).toBe(Math.round(78.61 * 1024 ** 3));
    expect(rows[0].quality).toBe("2160p");
    expect(rows[0].codec).toBe("h265");
    expect(rows[0].hdr).toBe(true);
    expect(rows[0].source).toBe("torrentio");
    expect(rows[0].magnetOrUrl.startsWith("magnet:?xt=urn:btih:23dfd112")).toBe(true);
  });

  it("is empty-safe", () => {
    expect(parseTorrentioStreams([])).toEqual([]);
  });
});

describe("tokyotosho (v13, live-verified RSS search)", () => {
  const xml = `<rss><channel>
    <item>
      <title>[Group] Show - 11 [1080p].mkv</title>
      <description><![CDATA[<a href="magnet:?xt=urn:btih:GDAJM4U47VJJXEXLALTQXRIOITT25EL6&tr=http://ehtracker.org/3637278/announce">Magnet Link</a><br />
      Size: 55.5MB<br />]]></description>
    </item>
    <item><title>Unrelated torrent page</title></item>
  </channel></rss>`;

  it("decodes the base32 btih to the hex infohash (vector from the live feed)", () => {
    expect(base32ToHex("GDAJM4U47VJJXEXLALTQXRIOITT25EL6")).toBe("30c096729cfd529b92eb02e70bc50e44e7ae917e");
  });

  it("maps title, magnet, size and drops rows missing the query words", () => {
    const rows = parseTokyoToshoRss(xml, "show");
    expect(rows).toHaveLength(1);
    expect(rows[0].releaseName).toBe("[Group] Show - 11 [1080p].mkv");
    expect(rows[0].infoHash).toBe("30c096729cfd529b92eb02e70bc50e44e7ae917e");
    expect(rows[0].magnetOrUrl.startsWith("magnet:?xt=urn:btih:GDAJM4U47VJJXEXLALTQXRIOITT25EL6")).toBe(true);
    expect(rows[0].sizeBytes).toBe(Math.round(55.5 * 1024 ** 2));
    expect(rows[0].source).toBe("tokyotosho");
    // A query that matches nothing yields nothing (the feed matches loosely).
    expect(parseTokyoToshoRss(xml, "completely")).toEqual([]);
  });

  it("is empty-safe", () => {
    expect(parseTokyoToshoRss("")).toEqual([]);
    expect(parseTokyoToshoRss("<rss><channel></channel></rss>", "x")).toEqual([]);
  });
});

describe("bitsearch (v13, live-verified card markup)", () => {
  const html = `
    <div class="card">
      <h3 class="x"><a href="/torrent/65e338e87a868426ce4ef1b6" data-listed-torrent="65e338e87a868426ce4ef1b6" class="hover">ubuntu-budgie</a></h3>
      <span><i class="fas fa-video"></i><span>Other/Image</span></span>
      <span><i class="fas fa-download"></i><span>16.25 GB</span></span>
      <span class="text-green-600"><span data-swarm-id="65e3" data-swarm-field="seeders">7</span><span>seeders</span></span>
      <span class="text-red-600"><span data-swarm-id="65e3" data-swarm-field="leechers">3</span><span>leechers</span></span>
      <a href="magnet:?xt&#x3D;urn:btih:2E5D3184BCAB91FEED65ADCC97C7C19B8C46DF51&amp;dn&#x3D;ubuntu-budgie">Magnet</a>
    </div>`;

  it("parses the entity-encoded magnet, size and swarm stats", () => {
    const rows = parseBitSearch(html);
    expect(rows).toHaveLength(1);
    expect(rows[0].releaseName).toBe("ubuntu-budgie");
    expect(rows[0].infoHash).toBe("2e5d3184bcab91feed65adcc97c7c19b8c46df51");
    expect(rows[0].magnetOrUrl).toBe("magnet:?xt=urn:btih:2E5D3184BCAB91FEED65ADCC97C7C19B8C46DF51&dn=ubuntu-budgie");
    expect(rows[0].sizeBytes).toBe(Math.round(16.25 * 1024 ** 3));
    expect(rows[0].seeders).toBe(7);
    expect(rows[0].leechers).toBe(3);
    expect(rows[0].source).toBe("bitsearch");
  });

  it("falls back to the /download/torrent/<hash> link when no magnet href exists", () => {
    const rows = parseBitSearch(`<h3><a href="/torrent/ab12cd34" data-listed-torrent="ab12cd34" class="h">Fallback.Release.720p</a></h3><a href="/download/torrent/${"f".repeat(40)}">t</a>`);
    expect(rows).toHaveLength(1);
    expect(rows[0].infoHash).toBe("f".repeat(40));
    expect(rows[0].magnetOrUrl.startsWith("magnet:?xt=urn:btih:" + "f".repeat(40))).toBe(true);
  });

  it("is empty-safe", () => {
    expect(parseBitSearch("")).toEqual([]);
    expect(parseBitSearch("<div>no results here</div>")).toEqual([]);
  });
});

describe("therarbg (v13, live-verified listing + detail magnets)", () => {
  const listing = `
    <tr class="list-entry">
      <td class="n"><a href="/post-detail/8a6ee9/ubuntu-24-04-1-desktop-amd64-iso/" title="ubuntu-24.04.1-desktop-amd64.iso">ubuntu-24-04-1</a></td>
      <td class="k">Apps</td><td class="s">5.8 GB</td><td class="se">55</td><td class="le">14</td>
    </tr>
    <tr class="list-entry">
      <td class="n"><a href="/post-detail/abc123/other-release/" title="Other.Release.1080p">other</a></td>
      <td class="s">1.2 GB</td><td class="se">10</td><td class="le">2</td>
    </tr>`;
  const detail = `<a href="magnet:?xt=urn:btih:4A3F5E08BCEF825718EDA30637230585E3330599&amp;dn=ubuntu-24.04.1-desktop-amd64.iso">magnet</a>`;

  it("parses listing rows", () => {
    const rows = parseRarbgListing(listing);
    expect(rows).toHaveLength(2);
    expect(rows[0].releaseName).toBe("ubuntu-24.04.1-desktop-amd64.iso");
    expect(rows[0].detailUrl).toBe("https://therarbg.to/post-detail/8a6ee9/ubuntu-24-04-1-desktop-amd64-iso/");
    expect(rows[0].sizeBytes).toBe(Math.round(5.8 * 1024 ** 3));
    expect(rows[0].seeders).toBe(55);
    expect(rows[0].leechers).toBe(14);
    expect(rows[1].releaseName).toBe("Other.Release.1080p");
  });

  it("extracts the magnet from a detail page", () => {
    const found = magnetFromRarbgDetail(detail);
    expect(found?.infoHash).toBe("4a3f5e08bcef825718eda30637230585e3330599");
    expect(found?.magnet.startsWith("magnet:?xt=urn:btih:4A3F5E08")).toBe(true);
    expect(magnetFromRarbgDetail("<html>nothing</html>")).toBeNull();
  });

  it("resolves magnets for the top rows and drops failures", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) =>
        new Response(String(url).includes("8a6ee9") ? detail : "<html>no magnet</html>", { status: 200 }),
      ),
    );
    const rows = await parseRarbgResults(listing);
    expect(rows).toHaveLength(1);
    expect(rows[0].infoHash).toBe("4a3f5e08bcef825718eda30637230585e3330599");
    expect(rows[0].seeders).toBe(55);
    expect(rows[0].source).toBe("therarbg");
  });
});

describe("solidtorrents envelopes (v13 hardening)", () => {
  const row = {
    title: "Movie.2021.1080p.x265",
    infohash: "a".repeat(40),
    magnet: `magnet:?xt=urn:btih:${"a".repeat(40)}`,
    size: 2_000_000_000,
    swarm: { seeders: 12, leechers: 3 },
  };

  it("parses the flat {results} envelope", () => {
    const rows = parseSolidTorrents({ results: [row] });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ releaseName: "Movie.2021.1080p.x265", infoHash: "a".repeat(40), seeders: 12, leechers: 3, quality: "1080p", codec: "h265" });
  });

  it("parses the Elastic-style {hits:{hits:[{_source}]}} envelope identically", () => {
    const elastic = parseSolidTorrents({ hits: { hits: [{ _source: row }] } });
    const flat = parseSolidTorrents({ results: [row] });
    expect(elastic).toEqual(flat);
  });

  it("accepts hits without an _source wrapper", () => {
    expect(parseSolidTorrents({ hits: { hits: [row] } })).toHaveLength(1);
  });
});

describe("limetorrents URL shapes (v13 hardening)", () => {
  const html = `
    <tr><a href="/Ubuntu-24-04-LTS-2E5D3184BCAB91FEED65ADCC97C7C19B8C46DF51-torrent-11060661.html">Ubuntu 24.04 LTS</a><td>3.1 GB</td><td>20</td></tr>
    <tr><a href="/Some-Numeric-Release-torrent-11060662.html">Some Numeric Release</a><td>700 MB</td><td>5</td></tr>`;

  it("extracts the hash embedded mid-URL and builds the magnet", () => {
    const rows = parseLimeTorrents(html);
    expect(rows).toHaveLength(2);
    expect(rows[0].releaseName).toBe("Ubuntu 24.04 LTS");
    expect(rows[0].infoHash).toBe("2e5d3184bcab91feed65adcc97c7c19b8c46df51");
    expect(rows[0].magnetOrUrl.startsWith("magnet:?xt=urn:btih:2e5d3184")).toBe(true);
    expect(rows[0].sizeBytes).toBe(Math.round(3.1 * 1024 ** 3));
    expect(rows[0].seeders).toBe(20);
  });

  it("keeps numeric-id rows with an empty infoHash and no magnet", () => {
    const rows = parseLimeTorrents(html);
    expect(rows[1].releaseName).toBe("Some Numeric Release");
    expect(rows[1].infoHash).toBe("");
    expect(rows[1].magnetOrUrl).toBe("");
  });

  it("is empty-safe", () => {
    expect(parseLimeTorrents("")).toEqual([]);
  });
});

describe("torrentgalaxy seeders hardening (v13)", () => {
  it("reads the tgx-table-seeds/leeches cells and textgreen/textred badges first", () => {
    const html = `
      <div class="tgxtable">
        <a class="tooltip-target" href="magnet:?xt=urn:btih:${"c".repeat(40)}&amp;dn=x">Release.TGX.1080p</a>
        <td class="tgx-table-seeds"><span class="badge">123</span></td>
        <td class="tgx-table-leeches"><span class="badge">45</span></td>
        <td>1.4 GB</td>
      </div>
      <div class="tgxtable">
        <a class="tooltip-target" href="magnet:?xt=urn:btih:${"d".repeat(40)}&amp;dn=y">Release.TGX2.720p</a>
        <span class="textgreen">88</span> seeds <span class="textred">9</span>
        <td>700 MB</td>
      </div>`;
    const rows = parseTorrentGalaxy(html);
    expect(rows).toHaveLength(2);
    expect(rows[0].seeders).toBe(123);
    expect(rows[0].leechers).toBe(45);
    expect(rows[1].seeders).toBe(88);
    expect(rows[1].leechers).toBe(9);
  });
});
