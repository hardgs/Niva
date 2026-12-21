// TorrentGalaxy adapter (UPDATE 9a) — HTML scrape, fail-soft.
// The site has no public JSON API; results come from the search page. Any
// markup change degrades to [] — one dead indexer never breaks a search.

import { detectCodec, detectHdr, detectQuality, detectYear, safeFetchText, type NormalizedResult, type SearchOpts, type SourceAdapter } from "./types";

function parseSize(size: string): number {
  const m = /^([\d.]+)\s*(B|KB|MB|GB|TB)$/i.exec(size.trim());
  if (!m) return 0;
  const mult = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 }[m[2].toLowerCase()] ?? 0;
  return Math.round(Number(m[1]) * mult);
}

export function parseTorrentGalaxy(html: string, sourceName = "torrentgalaxy"): NormalizedResult[] {
  const out: NormalizedResult[] = [];
  // Result rows: <div class="tgxtable ..."> blocks with a magnet link, a name
  // link, size and seeders cells. We scan defensively and skip bad rows.
  const rows = html.split(/<div[^>]*class="[^"]*tgxtable[^"]*"/i).slice(1);
  for (const row of rows.slice(0, 30)) {
    const magnet = /href="(magnet:\?xt=urn:btih:([a-f0-9]{40})[^"]*)"/i.exec(row);
    if (!magnet) continue;
    const nameMatch = /class="[^"]*tooltip-target[^"]*"[^>]*>([^<]+)</i.exec(row) || /title="([^"]+)"/.exec(row);
    const releaseName = nameMatch ? nameMatch[1].trim() : "";
    if (!releaseName) continue;
    const sizeMatch = /([\d.]+\s*(?:KB|MB|GB|TB))/i.exec(row);
    // Seeders/leechers — PRIMARY: the table cell classes and the textgreen/
    // textred badges used by the current layout; the old shape-free regexes
    // stay as fallbacks for older mirrors.
    const seedMatch =
      /class="[^"]*tgx-table-seeds[^"]*"[^>]*>(?:\s*<[^>]+>)*\s*([\d,]+)/i.exec(row) ||
      /<span class="textgreen"[^>]*>([\d,]+)</i.exec(row) ||
      />([\d,]+)<\/(?:span|font|b)>\s*<[^>]*>(?:seeds?|up)/i.exec(row);
    const leechMatch =
      /class="[^"]*tgx-table-leeches[^"]*"[^>]*>(?:\s*<[^>]+>)*\s*([\d,]+)/i.exec(row) ||
      /<span class="textred"[^>]*>([\d,]+)</i.exec(row) ||
      />([\d,]+)<\/(?:span|font|b)>\s*<[^>]*>(?:leechs?|leech)/i.exec(row);
    const seeds = seedMatch ? Number(seedMatch[1].replace(/,/g, "")) : /(\d+)\s*seed/i.test(row) ? Number(/(\d+)\s*seed/i.exec(row)![1]) : 0;
    out.push({
      releaseName,
      imdbId: "",
      season: null,
      episode: null,
      year: detectYear(releaseName),
      quality: detectQuality(releaseName),
      codec: detectCodec(releaseName),
      hdr: detectHdr(releaseName),
      sizeBytes: sizeMatch ? parseSize(sizeMatch[1]) : 0,
      seeders: seeds,
      leechers: leechMatch ? Number(leechMatch[1].replace(/,/g, "")) : 0,
      infoHash: magnet[2].toLowerCase(),
      source: sourceName,
      magnetOrUrl: magnet[1].replace(/&amp;/g, "&"),
    });
  }
  return out;
}

export const torrentGalaxyAdapter: SourceAdapter = {
  name: "torrentgalaxy",
  async search(query, _opts: SearchOpts = {}): Promise<NormalizedResult[]> {
    const mirrors = ["https://torrentgalaxy.to", "https://tgx.rs"];
    for (const base of mirrors) {
      const html = await safeFetchText(`${base}/torrents.php?search=${encodeURIComponent(query)}#results`, 10_000);
      if (html) {
        const parsed = parseTorrentGalaxy(html);
        if (parsed.length > 0) return parsed;
      }
    }
    return [];
  },
};
