// BTDig adapter (v12) — public BitTorrent DHT search engine (indexes ~everything
// reachable via DHT, not just one site). Documented HTML layout:
//
//   <div class="one_result">
//     <div class="torrent_name"><a href="…" class="ttitle">NAME</a></div>
//     <div class="torrent_size">1.4 GB</div>
//     <div class="torrent_age">Found on …</div>
//     … <a href="magnet:?xt=urn:btih:HASH&…">magnet</a> …
//     <div class="torrent_magnet">…magnet link…</div>
//   </div>
//
// Fail-soft + fixture-tested (scripts/test-indexers.mjs); mirrors tried in order.

import { detectCodec, detectHdr, detectQuality, detectYear, safeFetchText, type NormalizedResult, type SearchOpts, type SourceAdapter } from "./types";

function parseSize(size: string): number {
  const m = /^([\d.]+)\s*(B|KB|MB|GB|TB)$/i.exec(size.trim());
  if (!m) return 0;
  const mult = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 }[m[2].toLowerCase()] ?? 0;
  return Math.round(Number(m[1]) * mult);
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
}

export function parseBtdig(html: string): NormalizedResult[] {
  const out: NormalizedResult[] = [];
  const rows = html.split(/class="one_result"/i).slice(1);
  for (const row of rows.slice(0, 40)) {
    const magnet = /href="(magnet:\?xt=urn:btih:([a-f0-9]{40})[^"]*)"/i.exec(row);
    if (!magnet) continue;
    const nameMatch = /class="ttitle"[^>]*>([\s\S]*?)<\/a>/i.exec(row);
    const releaseName = nameMatch ? stripTags(nameMatch[1]) : "";
    if (!releaseName) continue;
    const sizeMatch = /class="torrent_size"[^>]*>([^<]+)</i.exec(row);
    const seedMatch = /class="torrent_seeders"[^>]*>(\d+)</i.exec(row) || /(\d+)\s*seeder/i.exec(stripTags(row));
    const leechMatch = /class="torrent_leechers"[^>]*>(\d+)</i.exec(row) || /(\d+)\s*leech/i.exec(stripTags(row));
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
      seeders: seedMatch ? Number(seedMatch[1]) : 0,
      leechers: leechMatch ? Number(leechMatch[1]) : 0,
      infoHash: magnet[2].toLowerCase(),
      source: "btdig",
      magnetOrUrl: magnet[1].replace(/&amp;/g, "&"),
    });
  }
  return out;
}

const MIRRORS = ["https://btdig.com", "https://btdig.to"];

export const btdigAdapter: SourceAdapter = {
  name: "btdig",
  async search(query, _opts: SearchOpts = {}): Promise<NormalizedResult[]> {
    for (const base of MIRRORS) {
      const html = await safeFetchText(`${base}/search?q=${encodeURIComponent(query)}&order=0`, 10_000);
      if (html) {
        const parsed = parseBtdig(html);
        if (parsed.length > 0) return parsed;
      }
    }
    return [];
  },
};
