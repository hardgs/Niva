// TheRARBG adapter (v13) — HTML scrape of the RARBG successor. Live-verified
// 2026-12-23 from the sandbox (see scripts/test-indexers.mjs for the probe):
//
//   listing: https://therarbg.to/get-posts/keywords:<query>/
//            (the search form GETs /get-posts/ with `keywords`; requests must
//            carry Cookie: tgok=1 — the JS interstitial sets it, we send it
//            directly)
//   rows:    <tr class="list-entry"> … <td class="n"><a href="/post-detail/<id>/<slug>/"
//            title="ubuntu-24.04.1-desktop-amd64.iso">…</a></td>
//            <td class="k">Apps</td> <td class="s">5.8 GB</td>
//            <td class="se">55</td> <td class="le">14</td></tr>
//   detail:  https://therarbg.to/post-detail/<id>/<slug>/ contains
//            <a href="magnet:?xt=urn:btih:4A3F5E08…&dn=…&tr=…">
//
// The listing has no magnets, so search() resolves the top rows by fetching
// their detail pages in PARALLEL (Promise.allSettled + 8s per-page timeout →
// added latency is capped at ~one page fetch). Rows without a resolvable
// magnet are dropped. Fail-soft: any error returns [].

import { detectCodec, detectHdr, detectQuality, detectYear, safeFetchText, type NormalizedResult, type SearchOpts, type SourceAdapter } from "./types";

function parseSize(size: string): number {
  const m = /^([\d.]+)\s*(B|KB|MB|GB|TB)$/i.exec(size.trim());
  if (!m) return 0;
  const mult = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 }[m[2].toLowerCase()] ?? 0;
  return Math.round(Number(m[1]) * mult);
}

const LISTING_HEADERS = { cookie: "tgok=1", referer: "https://therarbg.to/" };

export interface RarbgRow {
  releaseName: string;
  detailUrl: string;
  sizeBytes: number;
  seeders: number;
  leechers: number;
}

export function parseRarbgListing(html: string): RarbgRow[] {
  const out: RarbgRow[] = [];
  const rows = html.split(/<tr/i).filter((r) => /class="list-entry"/i.test(r));
  for (const row of rows.slice(0, 30)) {
    const nameMatch = /href="(\/post-detail\/[^"]+\/)"[^>]*title="([^"]+)"/i.exec(row) || /href="(\/post-detail\/[^"]+\/)"[^>]*>([\s\S]*?)<\/a>/i.exec(row);
    if (!nameMatch) continue;
    const releaseName = (nameMatch[2] || "").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").trim();
    if (!releaseName) continue;
    const sizeStr = /class="s"[^>]*>([\d.]+\s*(?:B|KB|MB|GB|TB))</i.exec(row)?.[1] ?? "";
    out.push({
      releaseName,
      detailUrl: `https://therarbg.to${nameMatch[1]}`,
      sizeBytes: sizeStr ? parseSize(sizeStr) : 0,
      seeders: Number(/class="se"[^>]*>([\d,]+)</i.exec(row)?.[1]?.replace(/,/g, "")) || 0,
      leechers: Number(/class="le"[^>]*>([\d,]+)</i.exec(row)?.[1]?.replace(/,/g, "")) || 0,
    });
  }
  return out;
}

/** Extracts the real magnet from one TheRARBG detail page. */
export function magnetFromRarbgDetail(html: string): { magnet: string; infoHash: string } | null {
  const m = /href="(magnet:\?xt=urn:btih:([a-fA-F0-9]{40})[^"]*)"/i.exec(html);
  if (!m) return null;
  return { magnet: m[1].replace(/&amp;/g, "&"), infoHash: m[2].toLowerCase() };
}

export async function parseRarbgResults(html: string, limit = 6): Promise<NormalizedResult[]> {
  const rows = parseRarbgListing(html).slice(0, limit);
  const settled = await Promise.allSettled(
    rows.map(async (row) => {
      const detail = await safeFetchText(row.detailUrl, 8_000, { headers: LISTING_HEADERS });
      const magnet = detail ? magnetFromRarbgDetail(detail) : null;
      if (!magnet) throw new Error("no magnet on detail page");
      return {
        releaseName: row.releaseName,
        imdbId: "",
        season: null,
        episode: null,
        year: detectYear(row.releaseName),
        quality: detectQuality(row.releaseName),
        codec: detectCodec(row.releaseName),
        hdr: detectHdr(row.releaseName),
        sizeBytes: row.sizeBytes,
        seeders: row.seeders,
        leechers: row.leechers,
        infoHash: magnet.infoHash,
        source: "therarbg",
        magnetOrUrl: magnet.magnet,
      } satisfies NormalizedResult;
    }),
  );
  const out: NormalizedResult[] = [];
  for (const r of settled) {
    if (r.status === "fulfilled") out.push(r.value);
  }
  return out;
}

export const rarbgAdapter: SourceAdapter = {
  name: "therarbg",
  async search(query, _opts: SearchOpts = {}): Promise<NormalizedResult[]> {
    const html = await safeFetchText(
      `https://therarbg.to/get-posts/keywords:${encodeURIComponent(query)}/`,
      10_000,
      { headers: LISTING_HEADERS },
    );
    return html ? parseRarbgResults(html) : [];
  },
};
