// The Black Hole Bay adapter (v14) — public JSON search API, no key,
// live-verified 2026-12-22 from the sandbox (see scripts/test-indexers.mjs):
//
//   https://theblackholebay.lol/api/search?q=<query>&category=200
//   → { query, category, source: "remote_api+local+multi_indexer",
//       results: [{
//         id, name, info_hash, magnet (trackers included), seeders, leechers,
//         size (bytes), sizeLabel, added (unix ts), category (200),
//         username, status ("trusted"/"vip"), source ("TPB"/"1337x"/"YTS"/…)
//       }] }
//
// Category codes: 0 All · 100 Audio · 200 Video · 300 Apps · 400 Games ·
// 500 Adult · 600 Other. 120 req/min/IP. The aggregator fans out to live
// indexers + its local index + DHT, so one query here merges many upstreams —
// documented season queries ("the expanse S01") narrow to matching-season
// releases including packs. Its S/E narrowing is LOOSE (the docs say season/ep
// are "appended to the live search"), so SearchTitles' smart episode filter
// stays the authority; this adapter feeds candidates. Fail-soft: [].

import { detectCodec, detectHdr, detectQuality, detectYear, magnetFromHash, safeFetchJson, type NormalizedResult, type SearchOpts, type SourceAdapter } from "./types";

const API = "https://theblackholebay.lol/api/search";
const CATEGORY_VIDEO = "200";

interface BhbResult {
  id?: string;
  name?: string;
  info_hash?: string;
  magnet?: string;
  seeders?: number;
  leechers?: number;
  size?: number;
  sizeLabel?: string;
  added?: number;
  category?: number;
  username?: string;
  status?: string;
  source?: string;
}

interface BhbResponse {
  query?: string;
  source?: string;
  results?: BhbResult[];
}

/** Parse a BHB results payload into NormalizedResults. Exported for tests. */
export function parseBlackHoleBay(rows: BhbResult[]): NormalizedResult[] {
  const out: NormalizedResult[] = [];
  for (const r of rows.slice(0, 60)) {
    const releaseName = String(r.name ?? "").trim();
    if (!releaseName) continue;
    const infoHash = String(r.info_hash ?? "").toLowerCase();
    let magnet = String(r.magnet ?? "");
    if (!/^[a-f0-9]{40}$/.test(infoHash)) {
      const fromMagnet = /urn:btih:([a-z0-9]{32,40})/i.exec(magnet)?.[1]?.toLowerCase() ?? "";
      if (fromMagnet) {
        out.push(toResult(r, releaseName, fromMagnet, magnet));
        continue;
      }
      // base32 (32-char) hashes are legal btih — keep them verbatim.
      if (/^[a-z2-7]{32}$/.test(infoHash)) {
        out.push(toResult(r, releaseName, infoHash, magnet));
        continue;
      }
      continue;
    }
    out.push(toResult(r, releaseName, infoHash, magnet));
  }
  return out;
}

function toResult(r: BhbResult, releaseName: string, infoHash: string, magnet: string): NormalizedResult {
  return {
    releaseName,
    imdbId: "",
    season: null,
    episode: null,
    year: detectYear(releaseName),
    quality: detectQuality(releaseName),
    codec: detectCodec(releaseName),
    hdr: detectHdr(releaseName),
    sizeBytes: Number(r.size ?? 0) || 0,
    seeders: Number(r.seeders ?? 0) || 0,
    leechers: Number(r.leechers ?? 0) || 0,
    infoHash,
    source: "blackholebay",
    magnetOrUrl: magnet.startsWith("magnet:") ? magnet : magnetFromHash(infoHash, releaseName),
  };
}

export const blackHoleBayAdapter: SourceAdapter = {
  name: "blackholebay",
  async search(query, opts: SearchOpts = {}): Promise<NormalizedResult[]> {
    let q = String(query ?? "").trim();
    if (!q) return [];
    // Structured episode callers that did NOT embed the tokens in the query
    // get them appended — BHB narrows season queries upstream ("… S01"
    // returns matching-season releases including packs, per its docs).
    if (opts.season != null && !/\bs\d{1,2}[\s._-]*e\d/i.test(q)) {
      const title = (opts.title || q).trim();
      const se = `s${String(opts.season).padStart(2, "0")}`;
      const ep = opts.episode != null ? `e${String(opts.episode).padStart(2, "0")}` : "";
      q = ep ? `${title} ${se}${ep}` : `${title} ${se}`;
    } else if (opts.title && opts.season == null && opts.year && !/\b(19|20)\d{2}\b/.test(q)) {
      // Movies: a year token sharpens the upstream match.
      q = `${opts.title} ${opts.year}`;
    }

    const url = `${API}?q=${encodeURIComponent(q)}&category=${CATEGORY_VIDEO}`;
    const data = await safeFetchJson<BhbResponse>(url, 10_000, { headers: { accept: "application/json" } });
    if (!Array.isArray(data?.results)) return [];
    return parseBlackHoleBay(data.results).slice(0, 40);
  },
};
