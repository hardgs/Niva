// 1337x adapter (UPDATE 9a, fixed in v13) — HTML scrape, fail-soft.
//
// The listing rows only carry a numeric detail-page id; the real magnet lives
// on the detail page. So search() resolves magnets for the top rows by fetching
// each detail page in PARALLEL (Promise.allSettled + 8s per-page timeout → the
// added latency is capped at ~one page fetch, not 8×). Rows whose magnet cannot
// be resolved are dropped — a detail-page URL must never be returned as a
// magnet (StartJob would download HTML), and an `x1337-<id>` fake hash cannot
// dedupe against other indexers.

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
  // resolve1337xMagnets() upgrades these rows with the real magnet + btih.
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
      infoHash: `x1337-${link[2]}`, // intermediate — replaced by resolve1337xMagnets()
      source: "1337x",
      magnetOrUrl: `https://1337x.to${link[1]}`, // detail page, resolved below
    });
  }
  return out;
}

const MAGNET_RE = /href="(magnet:\?xt=urn:btih:([a-fA-F0-9]{40})[^"]*)"/i;

/** Extracts the real magnet from one 1337x detail page. */
export function magnetFromDetailPage(html: string): { magnet: string; infoHash: string } | null {
  const m = MAGNET_RE.exec(html);
  if (!m) return null;
  return { magnet: m[1].replace(/&amp;/g, "&"), infoHash: m[2].toLowerCase() };
}

/** Upgrades listing rows with real magnets (top `limit` rows, in parallel).
 *  Rows without a resolvable magnet — and every row beyond the fetch cap —
 *  are dropped so no detail-page URL ever leaks out as a magnet. */
export async function resolve1337xMagnets(rows: NormalizedResult[], limit = 8): Promise<NormalizedResult[]> {
  const targets = rows.slice(0, limit);
  const settled = await Promise.allSettled(
    targets.map(async (row) => {
      const html = await safeFetchText(row.magnetOrUrl, 8_000);
      const magnet = html ? magnetFromDetailPage(html) : null;
      if (!magnet) throw new Error("no magnet on detail page");
      return { ...row, infoHash: magnet.infoHash, magnetOrUrl: magnet.magnet };
    }),
  );
  const out: NormalizedResult[] = [];
  for (const r of settled) {
    if (r.status === "fulfilled") out.push(r.value);
  }
  return out;
}

export const leetAdapter: SourceAdapter = {
  name: "1337x",
  async search(query, _opts: SearchOpts = {}): Promise<NormalizedResult[]> {
    const html = await safeFetchText(`https://1337x.to/search/${encodeURIComponent(query)}/1/`, 10_000);
    return html ? resolve1337xMagnets(parse1337x(html)) : [];
  },
};
