// Nyaa adapter (v12) — anime/media, live-verified RSS feed.
//
// https://nyaa.si/?page=rss&q=<query>&c=0_0&f=0  (f=0: no filter)
// Every item carries:
//   <item>
//     <title>[Group] Show - 11 [1080p].mkv</title>
//     <link>https://nyaa.si/download/2199703.torrent</link>
//     <guid>https://nyaa.si/view/2199703</guid>
//     <nyaa:seeders>35</nyaa:seeders>
//     <nyaa:leechers>2</nyaa:leechers>
//     <nyaa:downloads>74</nyaa:downloads>
//     <nyaa:infoHash>00d11df71d5320a5ecef62f422acd94433498da0</nyaa:infoHash>
//     <nyaa:categoryId>1_3</nyaa:categoryId>
//     <nyaa:size>677.4 MiB</nyaa:size>
//     <nyaa:trusted>No</nyaa:trusted>
//   </item>
//
// The feed was verified live on 2026-12-22 (see scripts/test-indexers.mjs for
// the fixture). Fail-soft: any error returns [].

import { detectCodec, detectHdr, detectQuality, detectYear, magnetFromHash, safeFetchText, type NormalizedResult, type SearchOpts, type SourceAdapter } from "./types";

export function parseNyaaRss(xml: string): NormalizedResult[] {
  const out: NormalizedResult[] = [];
  const items = xml.split(/<item>/i).slice(1);
  for (const item of items.slice(0, 75)) {
    const pick = (re: RegExp): string => {
      const m = re.exec(item);
      return m ? m[1].trim() : "";
    };
    const releaseName = pick(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i);
    const infoHash = pick(/<nyaa:infoHash>(?:<!\[CDATA\[)?([a-f0-9]{40})/i).toLowerCase();
    if (!releaseName || !infoHash) continue;
    const seeders = Number(pick(/<nyaa:seeders>(\d+)</i)) || 0;
    const leechers = Number(pick(/<nyaa:leechers>(\d+)</i)) || 0;
    const sizeStr = pick(/<nyaa:size>([^<]+)<\/nyaa:size>/i);
    const category = pick(/<nyaa:category>(?:<!\[CDATA\[)?([^<]+)/i);
    out.push({
      releaseName,
      imdbId: "",
      season: null,
      episode: null,
      year: detectYear(releaseName),
      quality: detectQuality(releaseName),
      codec: detectCodec(releaseName),
      hdr: detectHdr(releaseName),
      sizeBytes: parseNyaaSize(sizeStr),
      seeders,
      leechers,
      infoHash,
      source: "nyaa",
      magnetOrUrl: magnetFromHash(infoHash, releaseName),
      category, // nyaa category ("Anime - English-translated") — display only
    });
  }
  return out;
}

/** "677.4 MiB" | "1.2 GiB" | "950.3 KiB" — nyaa always uses IEC units; the
 *  decimal variants (KB/MB/GB/TB) cover feeds that reuse this parser. */
export function parseNyaaSize(size: string): number {
  const m = /^([\d.]+)\s*([KMGT]?i?B)/i.exec(size.trim());
  if (!m) return 0;
  const units: Record<string, number> = {
    b: 1,
    kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4,
    kb: 1000, mb: 1000 ** 2, gb: 1000 ** 3, tb: 1000 ** 4,
  };
  const mult = units[m[2].toLowerCase()] ?? 0;
  return Math.round(Number(m[1]) * mult);
}

export const nyaaAdapter: SourceAdapter = {
  name: "nyaa",
  async search(query, _opts: SearchOpts = {}): Promise<NormalizedResult[]> {
    // s=seeders&o=desc — sort the feed by seeders (nyaa native params,
    // verified live 2026-12-23) so the strongest swarm lands in the first
    // rows that survive merge + episode filtering.
    const url = `https://nyaa.si/?page=rss&q=${encodeURIComponent(query)}&c=0_0&f=0&s=seeders&o=desc`;
    const xml = await safeFetchText(url, 10_000);
    return xml ? parseNyaaRss(xml) : [];
  },
};
