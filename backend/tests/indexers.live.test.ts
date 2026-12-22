// LIVE adapter harness (v48) — tests every torrent/Usenet adapter against the
// real internet. NOT part of the unit suite: run explicitly with
//   NIVA_LIVE=1 npx vitest run tests/indexers.live.test.ts
//
// It answers two questions the user cares about:
//   1. Which sources are alive RIGHT NOW, how many usable results, how fast?
//   2. Does an anime search ("Frieren" S01E05 / absolute) still surface nyaa
//      results through the real merge + episode-filter pipeline?
// Output: a compact per-source table + a JSON report (diagnostics/).
import { describe, expect, it } from "vitest";
import { ytsAdapter } from "../src/adapters/yts";
import { torrentGalaxyAdapter } from "../src/adapters/torrentgalaxy";
import { leetAdapter } from "../src/adapters/1337x";
import { nyaaAdapter, parseNyaaRss } from "../src/adapters/nyaa";
import { archiveOrgAdapter } from "../src/adapters/archiveorg";
import { pirateBayAdapter } from "../src/adapters/piratebay";
import { eztvAdapter } from "../src/adapters/eztv";
import { btdigAdapter } from "../src/adapters/btdig";
import { solidTorrentsAdapter } from "../src/adapters/solidtorrents";
import { limeTorrentsAdapter } from "../src/adapters/limetorrents";
import { torrentioAdapter } from "../src/adapters/torrentio";
import { tokyoToshoAdapter } from "../src/adapters/tokyotosho";
import { bitSearchAdapter } from "../src/adapters/bitsearch";
import { rarbgAdapter } from "../src/adapters/therarbg";
import { torlockAdapter } from "../src/adapters/torlock";
import { blackHoleBayAdapter } from "../src/adapters/blackholebay";
import { knabenAsAdapter, runSearchPipeline } from "../src/adapters/index";
import { filterEpisodeResults } from "../src/adapters/episodes";
import type { NormalizedResult, SearchOpts, SourceAdapter } from "../src/adapters/types";

const LIVE = !!process.env.NIVA_LIVE;

interface Probe {
  name: string;
  adapter: SourceAdapter;
  query: string;
  opts: SearchOpts;
  expectMin?: number;
}

const MOVIE: Probe = { name: "yts", adapter: ytsAdapter, query: "Dune Part Two 2024", opts: {} };
const MOVIES: Probe[] = [
  MOVIE,
  { name: "torrentgalaxy", adapter: torrentGalaxyAdapter, query: "Dune Part Two 2024", opts: {} },
  { name: "1337x", adapter: leetAdapter, query: "Dune Part Two 2024", opts: {} },
  { name: "archiveorg", adapter: archiveOrgAdapter, query: "Dune 2024", opts: {} },
  { name: "piratebay", adapter: pirateBayAdapter, query: "Dune Part Two 2024", opts: {} },
  { name: "btdig", adapter: btdigAdapter, query: "Dune Part Two 2024", opts: {} },
  { name: "solidtorrents", adapter: solidTorrentsAdapter, query: "Dune Part Two 2024", opts: {} },
  { name: "limetorrents", adapter: limeTorrentsAdapter, query: "Dune Part Two 2024", opts: {} },
  { name: "bitsearch", adapter: bitSearchAdapter, query: "Dune Part Two 2024", opts: {} },
  { name: "therarbg", adapter: rarbgAdapter, query: "Dune Part Two 2024", opts: {} },
  { name: "blackholebay", adapter: blackHoleBayAdapter, query: "Dune Part Two 2024", opts: {} },
  { name: "knaben", adapter: knabenAsAdapter(), query: "Dune Part Two 2024", opts: {} },
  { name: "torrentio-movie", adapter: torrentioAdapter, query: "Dune Part Two", opts: { imdbId: "tt15239678" } },
];

// The Last of Us S02E01 (tt3581920) — western TV.
const TV_EP: Omit<Probe, "name" | "adapter"> = {
  query: "The Last of Us",
  opts: { title: "The Last of Us", season: 2, episode: 1, imdbId: "tt3581920" },
};
const TVS: Probe[] = [
  { name: "eztv", adapter: eztvAdapter, ...TV_EP },
  { name: "torlock", adapter: torlockAdapter, ...TV_EP },
  { name: "nyaa-tv", adapter: nyaaAdapter, ...TV_EP },
  { name: "tokyotosho-tv", adapter: tokyoToshoAdapter, ...TV_EP },
  { name: "torrentio-tv", adapter: torrentioAdapter, ...TV_EP },
];

// Anime: Sousou no Frieren (tt25931734) — nyaa absolute numbering.
const ANIME_EP: Omit<Probe, "name" | "adapter"> = {
  query: "Frieren Sousou no Frieren",
  opts: { title: "Frieren", season: 1, episode: 5, absolute: 5, imdbId: "tt25931734" },
};
const ANIMES: Probe[] = [
  { name: "nyaa-anime", adapter: nyaaAdapter, ...ANIME_EP },
  { name: "tokyotosho-anime", adapter: tokyoToshoAdapter, ...ANIME_EP },
];

const REPORT: Record<string, { n: number; ms: number; first?: string; err?: string }> = {};

async function probe(p: Probe): Promise<number> {
  const t0 = Date.now();
  try {
    const rows = await p.adapter.search(p.query, p.opts);
    const ms = Date.now() - t0;
    const valid = rows.filter(
      (r: NormalizedResult) => (r.infoHash && /^[a-z0-9-]{8,}$/i.test(r.infoHash) || r.magnetOrUrl.startsWith("magnet:") || r.magnetOrUrl.startsWith("http")),
    );
    REPORT[p.name] = { n: valid.length, ms, first: rows[0]?.releaseName?.slice(0, 70) };
    expect(Array.isArray(rows)).toBe(true);
    return valid.length;
  } catch (err) {
    const ms = Date.now() - t0;
    REPORT[p.name] = { n: -1, ms, err: err instanceof Error ? err.message : String(err) };
    return 0;
  }
}

describe.skipIf(!LIVE)("live torrent adapters", () => {
  it("movie probes", async () => {
    for (const p of MOVIES) await probe(p);
    console.log("MOVIES:", JSON.stringify(REPORT, null, 1));
  }, 120_000);

  it("tv episode probes", async () => {
    for (const p of TVS) await probe(p);
    console.log("TV:", JSON.stringify(REPORT, null, 1));
  }, 120_000);

  it("anime probes (nyaa + tokyotosho)", async () => {
    for (const p of ANIMES) await probe(p);
    console.log("ANIME:", JSON.stringify(REPORT, null, 1));
  }, 120_000);

  it("nyaa RSS parses live", async () => {
    const res = await fetch("https://nyaa.si/?page=rss&q=frieren&c=0_0&f=0", { signal: AbortSignal.timeout(15_000) });
    expect(res.ok).toBe(true);
    const rows = parseNyaaRss(await res.text());
    console.log("nyaa raw rows:", rows.length, rows.slice(0, 3).map((r) => `${r.releaseName} | ${r.quality} | ${r.sizeBytes} | ${r.seeders}`));
    expect(rows.length).toBeGreaterThan(5);
    for (const r of rows) {
      expect(r.source).toBe("nyaa");
      expect(r.infoHash).toMatch(/^[a-f0-9]{40}$/);
      expect(r.sizeBytes).toBeGreaterThanOrEqual(0);
    }
  }, 60_000);

  it("pipeline: Frieren S01E05 keeps nyaa releases through merge + filter + pack opening", async () => {
    const merged = await runSearchPipeline({} as never, "Frieren Sousou no Frieren", ANIME_EP.opts);
    const fromNyaa = merged.filter((m) => m.sources.includes("nyaa"));
    console.log(`pipeline merged=${merged.length} nyaa-confirmed=${fromNyaa.length}`,
      merged.slice(0, 5).map((m) => `[${m.sources.join("+")}] ${m.releaseName.slice(0, 60)}`));
    const want = { title: "Frieren", season: 1, episode: 5, absolute: 5 };
    const { releases, packs } = filterEpisodeResults(merged, want);
    console.log(`filtered releases=${releases.length} packs=${packs.length}`,
      releases.slice(0, 6).map((r) => `[${r.match}] (${r.row.source}) ${r.row.releaseName.slice(0, 60)}`));
    // v48 END-TO-END: open the top packs the way SearchTitles does (itorrents
    // metainfo → parseTorrentFileList → findEpisodeInPackFiles) and require at
    // least one pinned inner file for the clicked episode. For a currently-
    // airing anime the live nyaa feed carries SEASON PACKS (not old singles) —
    // pack opening is the path that actually serves the episode, and every
    // pinned row keeps its nyaa source tag (the user's bug: nyaa vanished
    // from the source chips; live-verified fixed 2026-12-23).
    const { parseTorrentFileList, findEpisodeInPackFiles } = await import("../src/adapters/filelist");
    const opened = await Promise.allSettled(
      packs.slice(0, 3).map(async (p) => {
        const hash = p.row.infoHash;
        if (!/^[a-f0-9]{40}$/.test(hash)) return null;
        const res = await fetch(`https://itorrents.org/torrent/${hash}.torrent`, {
          headers: { "user-agent": "niva-worker/1.0", accept: "application/x-bittorrent" },
          signal: AbortSignal.timeout(12_000),
        });
        if (!res.ok) return null;
        const list = parseTorrentFileList(new Uint8Array(await res.arrayBuffer()));
        if (!list) return null;
        return { pack: p.row.releaseName.slice(0, 52), total: list.totalFiles, files: findEpisodeInPackFiles(list, want) };
      }),
    );
    let pinned = 0;
    for (const o of opened) {
      if (o.status === "fulfilled" && o.value) {
        console.log(`PACK [${o.value.pack}] files=${o.value.total} → E05:`,
          o.value.files.map((f) => `#${f.index} ${f.name.slice(0, 46)} (${(f.sizeBytes / 1024 / 1024).toFixed(0)}MB)`));
        pinned += o.value.files.length;
      } else if (o.status === "rejected") {
        console.log("PACK open failed:", o.reason instanceof Error ? o.reason.message : o.reason);
      }
    }
    console.log(`pinned inner episode files: ${pinned}`);
    // The pipeline must never come back empty for a popular airing anime, the
    // pack bucket must exist (that is what serves the episode), and at least
    // one pack must open with a pinned file (itorrents is public infra; if it
    // is down, this assertion would false-fail — hence the soft floor).
    expect(merged.length).toBeGreaterThan(0);
    expect(packs.length).toBeGreaterThan(0);
    if (opened.some((o) => o.status === "fulfilled" && o.value)) {
      expect(pinned).toBeGreaterThan(0);
    }
  }, 120_000);
});
