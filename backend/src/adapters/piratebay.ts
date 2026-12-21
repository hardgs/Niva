// The Pirate Bay adapter (v12) — apibay.org is TPB's official JSON API.
//
//   https://apibay.org/q.php?q=<query>&cat=0_0
//   → [{ id, name, size (bytes), seeders, leechers, info_hash, ... }]
//
// No key, no rate limit documented. Some datacenter ranges are challenged by
// Cloudflare — the adapter is fail-soft and simply returns [] there; Workers
// egress generally reaches it. Parser verified against the published shape in
// scripts/test-indexers.mjs.

import { detectCodec, detectHdr, detectQuality, detectYear, magnetFromHash, safeFetchJson, type NormalizedResult, type SearchOpts, type SourceAdapter } from "./types";

interface PbayRow {
  id?: string;
  name?: string;
  info_hash?: string;
  size?: string;
  seeders?: string;
  leechers?: string;
  category?: string;
}

export function parseApibay(rows: PbayRow[]): NormalizedResult[] {
  const out: NormalizedResult[] = [];
  for (const r of rows.slice(0, 30)) {
    const releaseName = String(r.name ?? "").trim();
    const infoHash = String(r.info_hash ?? "").toLowerCase();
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
      sizeBytes: Number(r.size ?? 0) || 0,
      seeders: Number(r.seeders ?? 0) || 0,
      leechers: Number(r.leechers ?? 0) || 0,
      infoHash,
      source: "thepiratebay",
      magnetOrUrl: magnetFromHash(infoHash, releaseName),
    });
  }
  return out;
}

export const pirateBayAdapter: SourceAdapter = {
  name: "thepiratebay",
  async search(query, _opts: SearchOpts = {}): Promise<NormalizedResult[]> {
    const rows = await safeFetchJson<PbayRow[]>(`https://apibay.org/q.php?q=${encodeURIComponent(query)}&cat=0_0`, 10_000, {
      headers: { accept: "application/json" },
    });
    return Array.isArray(rows) ? parseApibay(rows) : [];
  },
};
