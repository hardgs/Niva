// LimeTorrents adapter (v12, hardened in v13) — well-known HTML search, mirrors
// rotate.
//
//   https://www.limetorrents.info/search/<query>/
//   Rows: <table class="table2"> … <a href="/<slug>[-<40hex>][-torrent-<id>].html">NAME</a>
//   … size cell "1.46 GB" … seeds "123" …
//
// Details URLs come in two shapes: `…-<40hex>-torrent-<id>.html` (hash
// embedded → magnets built without a detail-page fetch) and
// `…-torrent-<id>.html` (numeric id only → empty infoHash/magnet; the merge
// still works by release meta and StartJob never picks a magnetless row).
// Fail-soft + fixture-tested.

import { detectCodec, detectHdr, detectQuality, detectYear, magnetFromHash, safeFetchText, type NormalizedResult, type SearchOpts, type SourceAdapter } from "./types";

function parseSize(size: string): number {
  const m = /^([\d.]+)\s*(B|KB|MB|GB|TB)$/i.exec(size.trim());
  if (!m) return 0;
  const mult = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 }[m[2].toLowerCase()] ?? 0;
  return Math.round(Number(m[1]) * mult);
}

export function parseLimeTorrents(html: string): NormalizedResult[] {
  const out: NormalizedResult[] = [];
  const rows = html.split(/<tr/i).slice(1);
  for (const row of rows.slice(0, 60)) {
    const link = /href="(\/[^"\s]+?\.html)"[^>]*>([\s\S]*?)<\/a>/i.exec(row);
    if (!link) continue;
    // The 40-hex hash may sit mid-URL (`…-<hash>-torrent-<id>.html`), so scan
    // the whole href instead of matching the tail; numeric-only rows stay
    // hashless.
    const hashInUrl = /(?:^|[^a-z0-9])([a-f0-9]{40})(?=[^a-z0-9]|$)/i.exec(link[1]);
    const infoHash = hashInUrl ? hashInUrl[1].toLowerCase() : "";
    const releaseName = link[2].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").trim();
    if (!releaseName) continue;
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").trim());
    const sizeStr = cells.find((c) => /^[\d.]+\s*(B|KB|MB|GB|TB)$/i.test(c)) ?? "";
    const seeders = Number(cells.find((c) => /^\d+$/.test(c.replace(/,/g, "")))?.replace(/,/g, "") ?? 0) || 0;
    out.push({
      releaseName,
      imdbId: "",
      season: null,
      episode: null,
      year: detectYear(releaseName),
      quality: detectQuality(releaseName),
      codec: detectCodec(releaseName),
      hdr: detectHdr(releaseName),
      sizeBytes: sizeStr ? parseSize(sizeStr) : 0,
      seeders,
      leechers: 0,
      infoHash,
      source: "limetorrents",
      // No hash → no magnet (a fake magnet would poison StartJob).
      magnetOrUrl: infoHash ? magnetFromHash(infoHash, releaseName) : "",
    });
  }
  return out;
}

const MIRRORS = ["https://www.limetorrents.info", "https://www.limetorrents.lol", "https://limetorrents.lol", "https://www.limetorrents.co"];

export const limeTorrentsAdapter: SourceAdapter = {
  name: "limetorrents",
  async search(query, _opts: SearchOpts = {}): Promise<NormalizedResult[]> {
    for (const base of MIRRORS) {
      const html = await safeFetchText(`${base}/search/${encodeURIComponent(query)}/`, 10_000);
      if (html) {
        const parsed = parseLimeTorrents(html);
        if (parsed.length > 0) return parsed;
      }
    }
    return [];
  },
};
