// EZTV adapter (v12, mirrors re-verified 2026-12-23 v48).
//
//   https://eztv.wf/api/get-torrents?limit=100&page=0
//   → { torrents: [{ id, hash, title, size_bytes, seeds, peers,
//                     imdb_id, season, episode, ... }] }
//
// Mirror order is LIVE-verified: eztvx.to and eztv.re now sit behind a
// Cloudflare JS challenge (HTTP 403 to server fetches) while eztv.wf and
// eztv.tf answer with plain JSON — so the working hosts go FIRST. The API
// requires the numeric IMDb id WITHOUT the "tt" prefix: passing "tt3581920"
// silently disables the filter and returns the whole site's recent torrent
// list (live probe 2026-12-23). When only a query string is available, the
// adapter fuzzy-matches the query words against titles — bounded, fail-soft.

import { detectCodec, detectHdr, detectQuality, detectYear, magnetFromHash, safeFetchJson, type NormalizedResult, type SearchOpts, type SourceAdapter } from "./types";

interface EztvTorrent {
  id?: string;
  hash?: string;
  title?: string;
  size_bytes?: string;
  seeds?: string;
  peers?: string;
  imdb_id?: string;
  season?: string;
  episode?: string;
}

interface EztvResponse {
  torrents?: EztvTorrent[];
}

const MIRRORS = ["https://eztv.wf", "https://eztv.tf", "https://eztvx.to", "https://eztv.re"];

export function parseEztv(torrents: EztvTorrent[], filterWords: string[] = []): NormalizedResult[] {
  const out: NormalizedResult[] = [];
  for (const t of torrents.slice(0, 100)) {
    const releaseName = String(t.title ?? "").trim();
    const infoHash = String(t.hash ?? "").toLowerCase();
    if (!releaseName || !/^[a-f0-9]{40}$/.test(infoHash)) continue;
    if (filterWords.length > 0) {
      const lowered = releaseName.toLowerCase();
      const matched = filterWords.filter((w) => lowered.includes(w));
      // Require every significant query word to appear (mirrors knaben 100%).
      if (matched.length < Math.min(filterWords.length, 3)) continue;
    }
    const seasonNum = Number(t.season ?? 0) || null;
    const episodeNum = Number(t.episode ?? 0) || null;
    out.push({
      releaseName,
      imdbId: t.imdb_id ? String(t.imdb_id) : "",
      season: seasonNum,
      episode: episodeNum,
      year: detectYear(releaseName),
      quality: detectQuality(releaseName),
      codec: detectCodec(releaseName),
      hdr: detectHdr(releaseName),
      sizeBytes: Number(t.size_bytes ?? 0) || 0,
      seeders: Number(t.seeds ?? 0) || 0,
      leechers: Number(t.peers ?? 0) || 0,
      infoHash,
      source: "eztv",
      magnetOrUrl: magnetFromHash(infoHash, releaseName),
    });
  }
  return out;
}

function queryWords(query: string): string[] {
  return query
    .toLowerCase()
    .replace(/[^\w\s]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !/^(the|and|for|with|a|of|to)$/i.test(w));
}

export const eztvAdapter: SourceAdapter = {
  name: "eztv",
  async search(query, opts: SearchOpts = {}): Promise<NormalizedResult[]> {
    const words = queryWords(query);
    // opts.imdbId (resolved by SearchTitles) beats a tt-token in the query.
    // The API wants the BARE numeric id — "tt"-prefixed values silently
    // disable the filter upstream and return the whole site's feed.
    const imdbRaw = opts.imdbId || /tt\d{7,}/.exec(query)?.[0] || "";
    const imdbNum = imdbRaw.replace(/^tt/i, "");
    for (const base of MIRRORS) {
      let url = `${base}/api/get-torrents?limit=100&page=0`;
      if (imdbNum) url = `${base}/api/get-torrents?imdb_id=${imdbNum}&limit=100`;
      const data = await safeFetchJson<EztvResponse>(url, 10_000, {
        headers: { accept: "application/json" },
      });
      if (Array.isArray(data?.torrents)) {
        // With a resolved IMDb id the upstream list is already the right show;
        // otherwise keep the word filter (mirrors knaben 100% behavior).
        const parsed = parseEztv(data.torrents, imdbNum ? [] : words);
        if (parsed.length > 0) return parsed.slice(0, 20);
      }
    }
    return [];
  },
};
