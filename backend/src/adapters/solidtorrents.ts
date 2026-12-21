// SolidTorrents adapter (v12, hardened in v13) — unofficial-but-stable JSON
// search API. TWO response envelopes exist in the wild and the mirrors disagree:
//
//   https://solidtorrents.to/api/v1/search?q=<query>
//     → { took, total, results: [{ id, title, category, infohash, magnet,
//          size, date, swarm: { seeders, leechers, downloads } }] }
//   → some mirrors serve the Elastic-style envelope instead:
//     { hits: { hits: [{ _source: { ...same fields... } }] } }
//
// parseSolidTorrents accepts either. Fail-soft + fixture-tested; mirrors tried
// in order.

import { detectCodec, detectHdr, detectQuality, detectYear, safeFetchJson, type NormalizedResult, type SearchOpts, type SourceAdapter } from "./types";

interface SolidResult {
  title?: string;
  infohash?: string;
  magnet?: string;
  size?: string | number;
  swarm?: { seeders?: number | string; leechers?: number | string };
}

interface SolidResponse {
  total?: number;
  results?: SolidResult[];
  // Elastic envelope — each hit either wraps the row in `_source` or IS the row.
  hits?: { hits?: (SolidResult & { _source?: SolidResult })[] };
}

/** Normalizes both envelopes (flat `results` and Elastic `hits.hits`) to a
 *  plain row list; each hit's `_source` is unwrapped when present. */
export function solidRows(data: SolidResponse): SolidResult[] {
  if (Array.isArray(data.results)) return data.results;
  if (Array.isArray(data.hits?.hits)) {
    return (data.hits?.hits ?? []).map((h) => h._source ?? h);
  }
  return [];
}

const MIRRORS = ["https://solidtorrents.to", "https://solidtorrents.eu"];

function parseSize(size: string | number | undefined): number {
  if (typeof size === "number") return Math.round(size);
  if (typeof size !== "string") return 0;
  const m = /^([\d.]+)\s*(B|KB|MB|GB|TB)$/i.exec(size.trim());
  if (!m) return 0;
  const mult = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 }[m[2].toLowerCase()] ?? 0;
  return Math.round(Number(m[1]) * mult);
}

export function parseSolidTorrents(data: SolidResponse): NormalizedResult[] {
  const out: NormalizedResult[] = [];
  for (const r of solidRows(data).slice(0, 30)) {
    const releaseName = String(r.title ?? "").trim();
    const infoHash = String(r.infohash ?? "").toLowerCase();
    if (!releaseName || !/^[a-f0-9]{40}$/.test(infoHash)) continue;
    out.push({
      releaseName,
      imdbId: "",
      season: null,
      episode: null,
      year: detectYear(releaseName),
      quality: detectQuality(releaseName),
      codec: detectCodec(releaseName),
      hdr: detectHdr(releaseName),
      sizeBytes: parseSize(r.size),
      seeders: Number(r.swarm?.seeders ?? 0) || 0,
      leechers: Number(r.swarm?.leechers ?? 0) || 0,
      infoHash,
      source: "solidtorrents",
      magnetOrUrl: String(r.magnet ?? "").startsWith("magnet:")
        ? String(r.magnet)
        : `magnet:?xt=urn:btih:${infoHash}`,
    });
  }
  return out;
}

export const solidTorrentsAdapter: SourceAdapter = {
  name: "solidtorrents",
  async search(query, _opts: SearchOpts = {}): Promise<NormalizedResult[]> {
    for (const base of MIRRORS) {
      const data = await safeFetchJson<SolidResponse>(`${base}/api/v1/search?q=${encodeURIComponent(query)}`, 10_000, {
        headers: { accept: "application/json" },
      });
      if (data && (Array.isArray(data.results) || Array.isArray(data.hits?.hits))) {
        const parsed = parseSolidTorrents(data);
        if (parsed.length > 0) return parsed;
      }
    }
    return [];
  },
};
