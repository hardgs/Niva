// BitSearch adapter (v13) — HTML scrape, fail-soft. Live-verified 2026-12-23
// from the sandbox (see scripts/test-indexers.mjs for the probe): https://bitsearch.to/search?q=ubuntu (301 → bitsearch.eu,
// HTTP 200, ~200 KB). Result cards (no tables in the current markup):
//
//   <h3 …><a href="/torrent/<24-hex-id>" data-listed-torrent="…">ubuntu-budgie</a></h3>
//   <i class="fas fa-download"></i><span>16.25 GB</span>                 ← size
//   <span data-swarm-field="seeders">7</span> <span>seeders</span>       ← swarm
//   <span data-swarm-field="leechers">…</span>
//   <a href="magnet:?xt&#x3D;urn:btih:<40HEX>&amp;dn&#x3D;…">            ← magnet
//   <a href="/download/torrent/<40HEX>?title=…">                         ← fallback btih
//
// The magnet href is entity-encoded (`&#x3D;` for `=`), so entities are
// decoded before use. Fail-soft: any markup change degrades to [].

import { detectCodec, detectHdr, detectQuality, detectYear, magnetFromHash, safeFetchText, type NormalizedResult, type SearchOpts, type SourceAdapter } from "./types";

function parseSize(size: string): number {
  const m = /^([\d.]+)\s*(B|KB|MB|GB|TB)$/i.exec(size.trim());
  if (!m) return 0;
  const mult = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 }[m[2].toLowerCase()] ?? 0;
  return Math.round(Number(m[1]) * mult);
}

const MIRRORS = ["https://bitsearch.to", "https://bitsearch.eu"];

export function parseBitSearch(html: string): NormalizedResult[] {
  const out: NormalizedResult[] = [];
  // One chunk per result card (the data-listed-torrent marker is unique to it).
  const chunks = html.split(/data-listed-torrent="/i).slice(1);
  for (const chunk of chunks.slice(0, 30)) {
    // The chunk starts right after the marker attribute (inside the title
    // anchor): `<hash>" class="…">TITLE</a>`.
    const nameMatch = /^[a-f0-9]+"[^>]*>([\s\S]*?)<\/a>/i.exec(chunk);
    const releaseName = nameMatch ? nameMatch[1].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").trim() : "";
    if (!releaseName) continue;
    // Magnet href (entity-encoded `=`) or the download link's raw hash.
    const magnetMatch = /href="(magnet:\?xt(?:&#x3D;|=)urn:btih:([a-fA-F0-9]{40})[^"]*)"/i.exec(chunk);
    const infoHash =
      (magnetMatch?.[2] ?? /\/download\/torrent\/([a-fA-F0-9]{40})/i.exec(chunk)?.[1] ?? "").toLowerCase();
    if (!/^[a-f0-9]{40}$/.test(infoHash)) continue;
    const magnet = magnetMatch ? magnetMatch[1].replace(/&#x3D;/gi, "=").replace(/&amp;/g, "&") : magnetFromHash(infoHash, releaseName);
    const sizeStr = /<span>([\d.]+\s*(?:B|KB|MB|GB|TB))<\/span>/i.exec(chunk)?.[1] ?? "";
    const seeders = Number(/data-swarm-field="seeders"[^>]*>([\d,]+)</i.exec(chunk)?.[1]?.replace(/,/g, "")) || 0;
    const leechers = Number(/data-swarm-field="leechers"[^>]*>([\d,]+)</i.exec(chunk)?.[1]?.replace(/,/g, "")) || 0;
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
      leechers,
      infoHash,
      source: "bitsearch",
      magnetOrUrl: magnet.startsWith("magnet:") ? magnet : magnetFromHash(infoHash, releaseName),
    });
  }
  return out;
}

export const bitSearchAdapter: SourceAdapter = {
  name: "bitsearch",
  async search(query, _opts: SearchOpts = {}): Promise<NormalizedResult[]> {
    for (const base of MIRRORS) {
      const html = await safeFetchText(`${base}/search?q=${encodeURIComponent(query)}`, 10_000);
      if (html) {
        const parsed = parseBitSearch(html);
        if (parsed.length > 0) return parsed;
      }
    }
    return [];
  },
};
