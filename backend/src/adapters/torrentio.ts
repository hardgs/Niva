// Torrentio adapter (v13) — Stremio addon, JSON, no key. Live-verified
// 2026-12-23 from the sandbox (see scripts/test-indexers.mjs for the probe):
//
//   movie : https://torrentio.strem.fun/stream/movie/tt0111161.json
//           → { streams: [500] } (first entry: infoHash 23dfd112…, title
//             "…\n👤 101 💾 78.61 GB ⚙️ Rutracker\n🇬🇧 / 🇷🇺", name "Torrentio\n4k DV | HDR")
//   series: https://torrentio.strem.fun/stream/series/tt1520211:1:1.json
//           → { streams: [266] } — NOTE the season/episode are appended to the
//             IMDb id with colons (the `/1/1.json` path shape 404s).
//   a TV id through the movie endpoint also resolves (500 streams), so an
//   absent season/episode is not fatal.
//
// Torrentio only accepts IMDb ids: the adapter skips gracefully ([]) unless the
// query contains a tt-id (SearchTitles already resolves free text → IMDb when
// the merged result is empty). Debrid streams (no infoHash, url=…) are
// skipped — only real public-torrent rows are emitted. Fail-soft: [] on error.

import { detectCodec, detectHdr, detectQuality, detectYear, magnetFromHash, safeFetchJson, type NormalizedResult, type SearchOpts, type SourceAdapter } from "./types";

interface TorrentioStream {
  name?: string;
  title?: string;
  infoHash?: string;
  url?: string; // debrid-only streams (no btih) — skipped by the parser
  fileIdx?: number;
  behaviorHints?: { filename?: string };
}

interface TorrentioResponse {
  streams?: TorrentioStream[];
}

function parseSize(size: string): number {
  const m = /^([\d.]+)\s*(B|KB|MB|GB|TB)$/i.exec(size.trim());
  if (!m) return 0;
  const mult = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 }[m[2].toLowerCase()] ?? 0;
  return Math.round(Number(m[1]) * mult);
}

export function parseTorrentioStreams(streams: TorrentioStream[]): NormalizedResult[] {
  const out: NormalizedResult[] = [];
  for (const s of streams.slice(0, 40)) {
    const infoHash = String(s.infoHash ?? "").toLowerCase();
    if (!/^[a-f0-9]{40}$/.test(infoHash)) continue; // debrid/url streams have no btih
    const fullTitle = String(s.title ?? "").replace(/\u200b/g, "");
    const releaseName = (String(s.behaviorHints?.filename ?? "") || fullTitle.split("\n")[0] || "").trim();
    if (!releaseName) continue;
    // "…\n👤 12 💾 1.4 GB ⚙️ ThePirateBay…" — the swarm line carries seeders/size.
    const swarmLine = fullTitle.split("\n").find((l) => l.includes("👤")) ?? "";
    const seeders = Number(/👤\s*([\d,]+)/.exec(swarmLine)?.[1]?.replace(/,/g, "")) || 0;
    const sizeStr = /💾\s*([\d.]+\s*(?:TB|GB|MB|KB))/i.exec(swarmLine)?.[1] ?? "";
    const badge = String(s.name ?? ""); // "Torrentio\n4k HDR" — carries quality tiers
    // Detect on everything the entry gives us: the filename may miss codec or
    // tier hints that only the torrent title/badge carry.
    const detectable = `${releaseName} ${fullTitle} ${badge}`;
    // v17: torrentio already knows WHICH FILE inside a (season-pack) torrent
    // plays the requested episode (`fileIdx`, 0-based over the torrent's file
    // list). Normalized to the aria2c 1-based --select-file index.
    const fileIdx = Number.isFinite(s.fileIdx) ? Number(s.fileIdx) + 1 : undefined;
    out.push({
      releaseName,
      imdbId: "",
      season: null,
      episode: null,
      year: detectYear(releaseName),
      quality: detectQuality(detectable),
      codec: detectCodec(detectable),
      hdr: detectHdr(detectable),
      sizeBytes: sizeStr ? parseSize(sizeStr) : 0,
      seeders,
      leechers: 0,
      infoHash,
      source: "torrentio",
      magnetOrUrl: magnetFromHash(infoHash, releaseName),
      ...(fileIdx ? { fileIndex: fileIdx, fileName: releaseName } : {}),
    });
  }
  return out;
}

export const torrentioAdapter: SourceAdapter = {
  name: "torrentio",
  async search(query, opts: SearchOpts = {}): Promise<NormalizedResult[]> {
    // v48: SearchTitles ships a RESOLVED imdb id in opts.imdbId (the merged
    // title knows it long before free text would contain one). The old code
    // scanned only the raw query string, so torrentio — one of the richest
    // sources — silently returned [] on almost every real search (live probe
    // 2026-12-23: 0 results in 1 ms). opts first, query scan as fallback.
    const imdb = opts.imdbId || /tt\d{7,}/i.exec(query)?.[0] || "";
    if (!imdb) return []; // Torrentio is IMDb-only — skip, don't guess
    // Series mode needs BOTH numbers (tt:s:e); otherwise the movie endpoint
    // also answers for TV ids.
    const id = opts.season != null && opts.episode != null ? `${imdb}:${opts.season}:${opts.episode}` : imdb;
    const type = opts.season != null && opts.episode != null ? "series" : "movie";
    const data = await safeFetchJson<TorrentioResponse>(`https://torrentio.strem.fun/stream/${type}/${id}.json`, 10_000, {
      headers: { accept: "application/json" },
    });
    return parseTorrentioStreams(data?.streams ?? []);
  },
};
