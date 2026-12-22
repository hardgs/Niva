// v14 smart episode filter — the release-name pattern vocabulary + the
// releases-vs-packs split + query splitting + title safety. Every fixture is
// a real-world release-name shape seen on live indexers (scene, anime fansub,
// daily shows, season packs, multi-season packs, specials).

import { describe, expect, it } from "vitest";
import {
  filterEpisodeResults,
  matchEpisode,
  parseReleaseEpisode,
  splitQueryEpisode,
  titleTokensIncluded,
  type EpisodeWant,
} from "../src/adapters/episodes";
import { parseTorznabXml } from "../src/adapters/torlock";
import { parseBlackHoleBay } from "../src/adapters/blackholebay";

const asWant = (w: Partial<EpisodeWant> & { title: string }): EpisodeWant => w as EpisodeWant;

describe("parseReleaseEpisode — seasonal numbering", () => {
  it("parses the scene standard SxxEyy", () => {
    expect(parseReleaseEpisode("Breaking.Bad.S01E05.1080p.BluRay.x265")).toMatchObject({ kind: "episode", season: 1, episode: 5 });
  });
  it("parses separator variants", () => {
    expect(parseReleaseEpisode("Show.S01.E05.720p")).toMatchObject({ kind: "episode", season: 1, episode: 5 });
    expect(parseReleaseEpisode("Show S01 E05 720p")).toMatchObject({ kind: "episode", season: 1, episode: 5 });
    expect(parseReleaseEpisode("Show-S01-E05")).toMatchObject({ kind: "episode", season: 1, episode: 5 });
    expect(parseReleaseEpisode("Show.S01_E05")).toMatchObject({ kind: "episode", season: 1, episode: 5 });
  });
  it("parses short lowercase forms", () => {
    expect(parseReleaseEpisode("Show.s1e5.hdtv")).toMatchObject({ kind: "episode", season: 1, episode: 5 });
  });
  it("parses multi-episode files as ranges", () => {
    expect(parseReleaseEpisode("Show.S01E04E05.1080p.WEB.h264")).toMatchObject({ kind: "episode", season: 1, episode: 4, episodeEnd: 5 });
    expect(parseReleaseEpisode("Show.S01E04-E06.720p")).toMatchObject({ kind: "episode", season: 1, episode: 4, episodeEnd: 6 });
    expect(parseReleaseEpisode("Show.S01E04-06.720p")).toMatchObject({ kind: "episode", season: 1, episode: 4, episodeEnd: 6 });
  });
  it("parses the 1x05 form", () => {
    expect(parseReleaseEpisode("Show.1x05.HDTV.XviD")).toMatchObject({ kind: "episode", season: 1, episode: 5 });
    expect(parseReleaseEpisode("Show.02x05")).toMatchObject({ kind: "episode", season: 2, episode: 5 });
  });
  it("does NOT misread resolutions as 1x05", () => {
    expect(parseReleaseEpisode("Movie.1920x1080.mkv").kind).toBe("none");
    expect(parseReleaseEpisode("Show.1080p.x265.2ch.mkv").kind).not.toBe("episode");
  });
  it("parses Season/Episode word forms", () => {
    expect(parseReleaseEpisode("Show.Season.1.Episode.5.720p")).toMatchObject({ kind: "episode", season: 1, episode: 5 });
    expect(parseReleaseEpisode("Show Season 1, Episode 5 1080p")).toMatchObject({ kind: "episode", season: 1, episode: 5 });
    expect(parseReleaseEpisode("Show Season 2 Ep 5")).toMatchObject({ kind: "episode", season: 2, episode: 5 });
  });
  it("parses bare E / EP / Episode markers (season unknown)", () => {
    expect(parseReleaseEpisode("Show.E05.720p.WEB")).toMatchObject({ kind: "episode", season: null, episode: 5 });
    expect(parseReleaseEpisode("Show Episode 205 1080p")).toMatchObject({ kind: "episode", episode: 205 });
    expect(parseReleaseEpisode("Show.EP.12.720p")).toMatchObject({ kind: "episode", episode: 12 });
  });
  it("keeps the title region for title safety", () => {
    const p = parseReleaseEpisode("Better.Call.Saul.S02E03.1080p");
    expect(p.titlePart.toLowerCase()).toContain("better");
    expect(p.titlePart.toLowerCase()).not.toContain("1080p");
  });
});

describe("parseReleaseEpisode — packs", () => {
  it("parses standalone Sxx season tokens", () => {
    expect(parseReleaseEpisode("Breaking.Bad.S01.1080p.BluRay.x265")).toMatchObject({ kind: "pack", season: 1 });
    expect(parseReleaseEpisode("Show.S01.COMPLETE.720p")).toMatchObject({ kind: "pack", season: 1 });
  });
  it("parses Season word packs and ranges", () => {
    expect(parseReleaseEpisode("Breaking Bad Season 1 Complete 720p")).toMatchObject({ kind: "pack", season: 1 });
    expect(parseReleaseEpisode("Show Seasons 1-5 Complete")).toMatchObject({ kind: "pack", season: 1, seasonEnd: 5 });
    expect(parseReleaseEpisode("Show Season 3 Pack")).toMatchObject({ kind: "pack", season: 3 });
  });
  it("parses Sxx-Syy multi-season packs", () => {
    expect(parseReleaseEpisode("Breaking.Bad.S01-S05.1080p.BluRay.x265")).toMatchObject({ kind: "pack", season: 1, seasonEnd: 5 });
  });
  it("parses Complete First Season word packs", () => {
    expect(parseReleaseEpisode("Dexter The Complete First Season 1080p")).toMatchObject({ kind: "pack", season: 1 });
    expect(parseReleaseEpisode("Show Complete Season 2-4")).toMatchObject({ kind: "pack", season: 2, seasonEnd: 4 });
  });
  it("parses whole-series packs", () => {
    expect(parseReleaseEpisode("Breaking Bad The Complete Series 1080p")).toMatchObject({ kind: "pack", season: 1, seasonEnd: 99 });
  });
  it("does not misread S.W.A.T.-style titles as packs", () => {
    expect(parseReleaseEpisode("S.W.A.T.2003.1080p.BluRay").kind).toBe("none");
  });
});

describe("parseReleaseEpisode — dates, specials, absolute", () => {
  it("parses date-based daily shows", () => {
    expect(parseReleaseEpisode("The.Daily.Show.2026.12.21.1080p.WEB.h264")).toMatchObject({ kind: "date", date: "2026-12-21" });
    expect(parseReleaseEpisode("Late Show 12-21-2026 720p")).toMatchObject({ kind: "date", date: "2026-12-21" });
  });
  it("does not misread mid-title years as dates", () => {
    expect(parseReleaseEpisode("Movie.2013.1080p.BluRay").kind).toBe("none");
  });
  it("parses specials", () => {
    expect(parseReleaseEpisode("Show.S00E05.1080p")).toMatchObject({ kind: "special", season: 0, episode: 5 });
    expect(parseReleaseEpisode("Show Special 05 1080p")).toMatchObject({ kind: "special" });
    expect(parseReleaseEpisode("[Group] Show OVA 1080p")).toMatchObject({ kind: "special" });
  });
  it("parses anime absolute numbering", () => {
    expect(parseReleaseEpisode("[Doomdos] Hotaru no Yomeiri - 12 [1080p]")).toMatchObject({ kind: "absolute", absolute: 12 });
    expect(parseReleaseEpisode("[Group] Show Name - 12v2 [1080p][AAC]")).toMatchObject({ kind: "absolute", absolute: 12 });
    expect(parseReleaseEpisode("Show.Name.-.12.[1080p]")).toMatchObject({ kind: "absolute", absolute: 12 });
    expect(parseReleaseEpisode("[Group] Show 12 [1080p]")).toMatchObject({ kind: "absolute", absolute: 12 });
    expect(parseReleaseEpisode("Show #12 [1080p]")).toMatchObject({ kind: "absolute", absolute: 12 });
  });
  it("does not misread release years or audio versions as absolute", () => {
    expect(parseReleaseEpisode("Movie.Name.-.2019.1080p.BluRay").kind).not.toBe("absolute");
    expect(parseReleaseEpisode("Show.DTS-HD.MA.5.1.AAC2.0.1080p").kind).not.toBe("absolute");
  });
});

describe("matchEpisode + filterEpisodeResults", () => {
  const want = asWant({ title: "Breaking Bad", season: 1, episode: 2 });

  it("keeps only the exact episode", () => {
    const rows = [
      { releaseName: "Breaking.Bad.S01E02.720p.BluRay.x264", season: null, episode: null },
      { releaseName: "Breaking.Bad.S01E01.720p.BluRay.x264", season: null, episode: null },
      { releaseName: "Breaking.Bad.S03E02.720p", season: null, episode: null },
      { releaseName: "Breaking.Bad.S01.COMPLETE.1080p", season: null, episode: null },
    ];
    const { releases, packs } = filterEpisodeResults(rows, want);
    expect(releases.map((r) => r.row.releaseName)).toEqual(["Breaking.Bad.S01E02.720p.BluRay.x264"]);
    expect(packs.map((r) => r.row.releaseName)).toEqual(["Breaking.Bad.S01.COMPLETE.1080p"]);
    expect(releases[0].match).toBe("exact");
    expect(packs[0].match).toBe("pack");
  });

  it("keeps multi-episode files that CONTAIN the clicked episode", () => {
    const rows = [{ releaseName: "Breaking.Bad.S01E01-E03.1080p", season: null, episode: null }];
    const { releases } = filterEpisodeResults(rows, want);
    expect(releases[0].match).toBe("range");
  });

  it("matches date-based releases by airdate", () => {
    const dailyWant = asWant({ title: "The Daily Show", season: 2026, episode: 121, airDate: "2026-12-21" });
    const rows = [
      { releaseName: "The.Daily.Show.2026.12.21.1080p.WEB.h264", season: null, episode: null },
      { releaseName: "The.Daily.Show.2026.12.20.1080p.WEB.h264", season: null, episode: null },
    ];
    const { releases } = filterEpisodeResults(rows, dailyWant);
    expect(releases.map((r) => r.row.releaseName)).toEqual(["The.Daily.Show.2026.12.21.1080p.WEB.h264"]);
    expect(releases[0].match).toBe("date");
  });

  it("matches anime absolute numbering via the computed absolute", () => {
    const animeWant = asWant({ title: "Hotaru no Yomeiri", season: 1, episode: 4, absolute: 4 });
    const rows = [
      { releaseName: "[Doomdos] Hotaru no Yomeiri - 04 [1080p]", season: null, episode: null },
      { releaseName: "[Doomdos] Hotaru no Yomeiri S01E04 [1080p]", season: null, episode: null },
      { releaseName: "[Doomdos] Hotaru no Yomeiri - 03 [1080p]", season: null, episode: null },
    ];
    const { releases } = filterEpisodeResults(rows, animeWant);
    expect(releases).toHaveLength(2);
    expect(releases.map((r) => r.match).sort()).toEqual(["absolute", "exact"]);
  });

  it("is title-safe: another show with the same S/E never matches", () => {
    const rows = [
      { releaseName: "Better.Call.Saul.S01E02.1080p", season: null, episode: null },
      { releaseName: "The.Simpsons.S01E02.720p", season: null, episode: null },
    ];
    const { releases } = filterEpisodeResults(rows, want);
    expect(releases).toHaveLength(0);
  });

  it("tolerates region tags and punctuation in titles", () => {
    const rows = [{ releaseName: "Shogun (2024) S01E02 1080p WEB-DL", season: null, episode: null }];
    const { releases } = filterEpisodeResults(rows, asWant({ title: "Shōgun", season: 1, episode: 2 }));
    expect(releases).toHaveLength(1);
  });

  it("trusts source-provided season/episode when the name has no marker (eztv)", () => {
    const rows = [{ releaseName: "Breaking Bad 720p HDTV", season: 1, episode: 2 }];
    const { releases } = filterEpisodeResults(rows, want);
    expect(releases.map((r) => r.row.releaseName)).toEqual(["Breaking Bad 720p HDTV"]);
  });

  it("season-only want: every episode of the season + its packs", () => {
    const rows = [
      { releaseName: "Breaking.Bad.S01E05.720p", season: null, episode: null },
      { releaseName: "Breaking.Bad.S02E01.720p", season: null, episode: null },
      { releaseName: "Breaking.Bad.S02.720p.COMPLETE", season: null, episode: null },
    ];
    const { releases, packs } = filterEpisodeResults(rows, asWant({ title: "Breaking Bad", season: 1 }));
    expect(releases.map((r) => r.row.releaseName)).toEqual(["Breaking.Bad.S01E05.720p"]);
    expect(packs).toHaveLength(0);
  });

  it("specials never satisfy a regular episode want", () => {
    const rows = [{ releaseName: "Breaking.Bad.S00E02.720p", season: null, episode: null }];
    const { releases } = filterEpisodeResults(rows, want);
    expect(releases).toHaveLength(0);
  });
});

describe("splitQueryEpisode (plain search boxes)", () => {
  it("splits SxxEyy tokens out of queries", () => {
    expect(splitQueryEpisode("Breaking Bad s01e02")).toMatchObject({ title: "Breaking Bad", season: 1, episode: 2 });
    expect(splitQueryEpisode("Show Name S01.E05")).toMatchObject({ season: 1, episode: 5 });
  });
  it("splits 1x05 tokens", () => {
    expect(splitQueryEpisode("Show 2x05")).toMatchObject({ title: "Show", season: 2, episode: 5 });
  });
  it("splits the v48 hybrid S2 - 10 form", () => {
    expect(splitQueryEpisode("Frieren S2 - 10")).toMatchObject({ title: "Frieren", season: 2, episode: 10 });
    expect(splitQueryEpisode("Show.S01.10")).toMatchObject({ season: 1, episode: 10 });
  });
  it("splits trailing Sxx only", () => {
    expect(splitQueryEpisode("the expanse S01")).toMatchObject({ title: "the expanse", season: 1, episode: null });
  });
  it("leaves plain titles alone", () => {
    expect(splitQueryEpisode("the matrix")).toMatchObject({ title: "the matrix", season: null, episode: null });
    expect(splitQueryEpisode("S.W.A.T 2017")).toMatchObject({ season: null });
    expect(splitQueryEpisode("Show S01 2024")).toMatchObject({ title: "Show S01 2024", season: null, episode: null });
  });
});

// v48 — anime/v48 patterns validated against LIVE nyaa + knaben rows
// (2026-12-23 probes). These forms used to vanish in episode mode: the old
// absolute lookahead only allowed `[`/`]`/end, so "- 05 (1080p)" — the single
// most common SubsPlease shape — parsed as kind "none" and every nyaa row was
// silently dropped by the episode filter (live-repro: Frieren S01E05 → 12
// nyaa rows merged, 0 exact matches surfaced).
describe("v48 anime patterns (live-verified fixtures)", () => {
  it("parses the SubsPlease paren-quality form", () => {
    expect(parseReleaseEpisode("[SubsPlease] Sousou no Frieren - 05 (1080p) [HEVC x265]"))
      .toMatchObject({ kind: "absolute", absolute: 5 });
    expect(parseReleaseEpisode("[Erai-raws] Show - 05 (1080p) [Multiple Subtitle]"))
      .toMatchObject({ kind: "absolute", absolute: 5 });
  });
  it("parses versioned + paren forms", () => {
    expect(parseReleaseEpisode("[SubsPlease] Sousou no Frieren - 05v2 (1080p)"))
      .toMatchObject({ kind: "absolute", absolute: 5 });
    expect(parseReleaseEpisode("[Group] Show 12 (1080p)"))
      .toMatchObject({ kind: "absolute", absolute: 12 });
  });
  it("parses the CJK bracket-bracket form (Chinese fansub groups)", () => {
    expect(parseReleaseEpisode("[喵萌奶茶屋][葬送的芙莉蓮 / Sousou no Frieren][05][1080p][繁日雙語]"))
      .toMatchObject({ kind: "absolute", absolute: 5 });
  });
  it("parses CJK 第話 episode tokens", () => {
    expect(parseReleaseEpisode("[Group] Show 第05話 [1080p]"))
      .toMatchObject({ kind: "absolute", absolute: 5 });
    expect(parseReleaseEpisode("Show 第12话 1080p"))
      .toMatchObject({ kind: "absolute", absolute: 12 });
  });
  it("parses absolute RANGE batches (nyaa batch form)", () => {
    expect(parseReleaseEpisode("【喵萌奶茶屋】★01月新番★[葬送的芙莉蓮 / Sousou no Frieren][29-38][BDRip][1080p][繁日雙語]"))
      .toMatchObject({ kind: "absolute", absolute: 29, absoluteEnd: 38 });
    expect(parseReleaseEpisode("Show - 29-38 [BDRip]"))
      .toMatchObject({ kind: "absolute", absolute: 29, absoluteEnd: 38 });
    expect(parseReleaseEpisode("Movie - 2020-2024 1080p").kind).not.toBe("absolute"); // year-like range
  });
  it("parses the hybrid season+absolute form (live knaben row)", () => {
    expect(parseReleaseEpisode("[SubsPlease] Sousou no Frieren S2 - 10 (1080p)"))
      .toMatchObject({ kind: "episode", season: 2, episode: 10 });
    expect(parseReleaseEpisode("Show.S02.10.1080p.WEB-DL"))
      .toMatchObject({ kind: "episode", season: 2, episode: 10 });
  });
  it("does NOT misread quality/codec/audio as hybrid episodes", () => {
    expect(parseReleaseEpisode("Show S01 1080p BluRay").kind).toBe("pack"); // back to the pack token
    expect(parseReleaseEpisode("Show S01 x265").kind).toBe("pack");
    expect(parseReleaseEpisode("Show S01 5.1 AAC").kind).toBe("pack"); // audio channels
    expect(parseReleaseEpisode("Show S01 10bit").kind).toBe("pack");
  });
  it("matches absolute range batches that CONTAIN the clicked episode", () => {
    const animeWant = asWant({ title: "Frieren", season: 1, episode: 35, absolute: 35 });
    const rows = [
      { releaseName: "【喵萌奶茶屋】[葬送的芙莉蓮 / Sousou no Frieren][29-38][BDRip][1080p]", season: null, episode: null },
      { releaseName: "[SubsPlease] Sousou no Frieren - 36 (1080p)", season: null, episode: null },
    ];
    const { releases } = filterEpisodeResults(rows, animeWant);
    expect(releases).toHaveLength(1);
    expect(releases[0].match).toBe("range");
  });
  it("end-to-end: the live Frieren E05 filter now surfaces nyaa absolutes", () => {
    const animeWant = asWant({ title: "Frieren", season: 1, episode: 5, absolute: 5 });
    const rows = [
      { releaseName: "[Judas] Sousou no Frieren (Frieren Beyond Journey's End) (Season 1) [1080p][HEVC x265 10bit][Multi-Subs] (Batch)", season: null, episode: null },
      { releaseName: "[SubsPlease] Sousou no Frieren - 05 (1080p)", season: null, episode: null },
      { releaseName: "[Erai-raws] Sousou no Frieren - 05 [1080p][Multiple Subtitle]", season: null, episode: null },
      { releaseName: "[喵萌奶茶屋][葬送的芙莉蓮 / Sousou no Frieren][05][1080p][繁日雙語]", season: null, episode: null },
      { releaseName: "Frieren Beyond Journey's End S01 Season 1 1080p WEBRip Dual Audio", season: null, episode: null },
    ];
    const { releases, packs } = filterEpisodeResults(rows, animeWant);
    // THREE exact single-episode rows + the batch packs.
    expect(releases).toHaveLength(3);
    expect(packs.length).toBe(2);
    expect(releases.every((r) => r.match === "absolute")).toBe(true);
  });
});

describe("titleTokensIncluded", () => {
  it("matches ordered tokens with junk between", () => {
    expect(titleTokensIncluded("Marvel's Daredevil", "Marvels.Daredevil.S01E05")).toBe(true);
    expect(titleTokensIncluded("Star Trek: Discovery", "Star Trek Discovery (2017) S05E01")).toBe(true);
  });
  it("rejects other shows", () => {
    expect(titleTokensIncluded("Breaking Bad", "Better.Call.Saul.S01E02")).toBe(false);
  });
});

describe("torlock adapter parser (live Torznab shape)", () => {
  const xml = `<?xml version="1.0"?><rss><channel>
    <item><title>Ubuntu-26.04.1-desktop-amd64</title><guid>https://www.torlock.com/torrent/68683793/x.html</guid>
    <size>6482409472</size><link>magnet:?xt=urn:btih:5b1e0d988fc7a0c9e99bd852071681a59974b39f&amp;dn=Ubuntu</link>
    <category>8000</category>
    <torznab:attr name="seeders" value="191"/><torznab:attr name="leechers" value="52"/>
    <torznab:attr name="infohash" value="5b1e0d988fc7a0c9e99bd852071681a59974b39f"/></item>
    <item><title>No.Hash.Here</title></item>
  </channel></rss>`;
  const rows = parseTorznabXml(xml, "torlock");
  it("parses title/size/seeders/hash/magnet", () => {
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      releaseName: "Ubuntu-26.04.1-desktop-amd64",
      sizeBytes: 6482409472,
      seeders: 191,
      leechers: 52,
      infoHash: "5b1e0d988fc7a0c9e99bd852071681a59974b39f",
      source: "torlock",
    });
    expect(rows[0].magnetOrUrl.startsWith("magnet:?xt=urn:btih:5b1e0d")).toBe(true);
  });
});

describe("blackholebay adapter parser (live JSON shape)", () => {
  it("parses the documented result fields", () => {
    const rows = parseBlackHoleBay([
      {
        id: "41852823",
        name: "Breaking.Bad.S01.COMPLETE.1080p.10bit.BluRay.6CH.x265",
        info_hash: "6BBAD06245A0D631B0A5E47C8CD6E5ABC9A70211",
        magnet: "magnet:?xt=urn:btih:6BBAD06245A0D631B0A5E47C8CD6E5ABC9A70211&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce",
        seeders: 245,
        leechers: 12,
        size: 1073741824,
        sizeLabel: "1.00 GiB",
        added: 1700000000,
        category: 200,
        status: "trusted",
        source: "TPB",
      },
      { name: "no hash, no magnet", info_hash: "", magnet: "" },
      { name: "magnet only — btih recovered from the magnet", info_hash: "", magnet: "magnet:?xt=urn:btih:5b1e0d988fc7a0c9e99bd852071681a59974b39f&dn=x" },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      releaseName: "Breaking.Bad.S01.COMPLETE.1080p.10bit.BluRay.6CH.x265",
      infoHash: "6bbad06245a0d631b0a5e47c8cd6e5abc9a70211",
      seeders: 245,
      sizeBytes: 1073741824,
      source: "blackholebay",
    });
    expect(rows[1].infoHash).toBe("5b1e0d988fc7a0c9e99bd852071681a59974b39f");
  });
});
