// 1337x adapter (UPDATE 9a) — HTML scrape, fail-soft.

import { detectCodec, detectHdr, detectQuality, detectYear, safeFetchText, type NormalizedResult, type SearchOpts, type SourceAdapter } from "./types";

function parseSize(size: string): number {
  const m = /^([\d.]+)\s*(B|KB|MB|GB|TB)$/i.exec(size.trim());
  if (!m) return 0;
  const mult = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 }[m[2].toLowerCase()] ?? 0;
  return Math.round(Number(m[1]) * mult);
}

export function parse1337x(html: string): NormalizedResult[] {
  const out: NormalizedResult[] = [];
  // Rows look like:
  // <a href="/torrent/ID/NAME/" class="...">…</a> … <td class="size">1.4 GB</td>
  // … seeds/leechs cells. href gives the info-hash page, not the hash itself;
  // the magnet is on the detail page, so we emit the details URL and let the
  // merge step keep magnet-only entries preferentially.
  const rows = html.split(/<tr>/i).slice(1);
  for (const row of rows.slice(0, 40)) {
    const link = /href="(\/torrent\/(\d+)\/([^/"]+)\/?)"/i.exec(row);
    if (!link) continue;
    const releaseName = decodeURIComponent(link[3]).replace(/-+/g, ".").trim();
    if (!releaseName) continue;
    const sizeMatch = /class="size"[^>]*>(?:<font[^>]*>)?([^<]+)</i.exec(row);
    const seedsMatch = /class="seeds"[^>]*>([\d,]+)</i.exec(row);
    const leechMatch = /class="leeches"[^>]*>([\d,]+)</i.exec(row);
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
      seeders: seedsMatch ? Number(seedsMatch[1].replace(/,/g, "")) : 0,
      leechers: leechMatch ? Number(leechMatch[1].replace(/,/g, "")) : 0,
      infoHash: `x1337-${link[2]}`, // detail-page id — dedup only within 1337x
      source: "1337x",
      magnetOrUrl: `https://1337x.to${link[1]}`,
    });
  }
  return out;
}

export const leetAdapter: SourceAdapter = {
  name: "1337x",
  async search(query, _opts: SearchOpts = {}): Promise<NormalizedResult[]> {
    const html = await safeFetchText(`https://1337x.to/search/${encodeURIComponent(query)}/1/`, 10_000);
    return html ? parse1337x(html) : [];
  },
};
