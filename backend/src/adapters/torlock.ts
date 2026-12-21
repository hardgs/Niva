// Torlock adapter (v14) — official Torznab feed, no API key, live-verified
// 2026-12-22 from the sandbox (see scripts/test-indexers.mjs):
//
//   caps    : https://www.torlock.com/torznab/api?t=caps
//   generic : https://www.torlock.com/torznab/api?t=search&q=<q>
//   tv      : https://www.torlock.com/torznab/api?t=tvsearch&q=<title>&season=<s>&ep=<e>&cat=5000
//   movie   : https://www.torlock.com/torznab/api?t=movie&q=<q>
//
//   <item><title>Ubuntu-26.04.1-desktop-amd64</title> <guid>https://www.torlock.com/torrent/68683793/…</guid>
//         <pubDate>…</pubDate> <size>6482409472</size>
//         <link>magnet:?xt=urn:btih:5b1e0d…&amp;dn=…</link> <category>8000</category>
//         <enclosure url="magnet:…" length="6482409472" …/>
//         <torznab:attr name="seeders" value="191"/> … name="leechers" …
//         name="infohash" value="5b1e0d…"/></item>
//
// Torlock's HTML site and old JSON/feed hosts are Cloudflare-challenged from
// datacenter ranges, but the Torznab API path answers plain fetches — verified
// with 100-item responses. Categories (caps): 2000 Movies, 5000 TV (5070
// Anime), 3000 Audio, 4000 PC, 6000 XXX.
//
// Season/ep are sent as tvsearch PARAMETERS when the caller knows them; the
// server's own S/E narrowing is loose (a "breaking bad" S1E2 tvsearch still
// returns season packs first), so SearchTitles' smart episode filter remains
// the authority — this adapter only feeds it candidates. Fail-soft: [].

import { detectCodec, detectHdr, detectQuality, detectYear, magnetFromHash, safeFetchText, type NormalizedResult, type SearchOpts, type SourceAdapter } from "./types";
import { splitQueryEpisode } from "./episodes";

const TORZNAB_API = "https://www.torlock.com/torznab/api";

function attr(item: string, name: string): string | null {
  const re = new RegExp(`<torznab:attr\\s+name="${name}"\\s+value="([^"]*)"`, "i");
  const m = re.exec(item);
  if (m) return m[1];
  const bare = new RegExp(`<torznab:\\s*attr[^>]*name=['"]${name}['"][^>]*value=['"]([^'"]*)['"]`, "i");
  return bare.exec(item)?.[1] ?? null;
}

/** Generic Torznab RSS item parser (Torlock shape). Exported for tests. */
export function parseTorznabXml(xml: string, sourceName = "torlock"): NormalizedResult[] {
  const out: NormalizedResult[] = [];
  const items = xml.split(/<item>/i).slice(1);
  for (const item of items.slice(0, 60)) {
    const body = item.split(/<\/item>/i)[0];
    const title = /<title>(?:<!\[CDATA\[)?([^<]+?)(?:\]\]>)?<\/title>/i.exec(body)?.[1]?.trim();
    if (!title) continue;
    const seeders = Number(attr(body, "seeders") ?? 0) || 0;
    const leechers = Number(attr(body, "leechers") ?? attr(body, "peers") ?? 0) || 0;
    let infoHash = (attr(body, "infohash") ?? "").toLowerCase();
    if (infoHash && !/^[a-f0-9]{40}$/.test(infoHash)) infoHash = "";

    // Magnet: <link>, the magneturl attr, the enclosure url — or built from
    // the infohash when Torlock only exposes the hash.
    let magnet = /<link>(?:<!\[CDATA\[)?(magnet:[^<]+?)(?:\]\]>)?<\/link>/i.exec(body)?.[1] ?? "";
    if (!magnet) magnet = attr(body, "magneturl") ?? "";
    if (!magnet) magnet = /<enclosure[^>]+url="(magnet:[^"]+)"/i.exec(body)?.[1] ?? "";
    magnet = magnet.replace(/&amp;/g, "&");
    if (!magnet && infoHash) magnet = magnetFromHash(infoHash, title);

    const size =
      Number(/<size>(\d+)<\/size>/i.exec(body)?.[1] ?? 0) ||
      Number(/<enclosure[^>]+length="(\d+)"/i.exec(body)?.[1] ?? 0) ||
      Number(attr(body, "size") ?? 0);

    if (!infoHash && !magnet.startsWith("magnet:")) continue;
    if (/^https?:/.test(magnet)) magnet = ""; // detail pages are not magnets
    if (!infoHash) {
      infoHash = /urn:btih:([a-z0-9]{32,40})/i.exec(magnet)?.[1]?.toLowerCase() ?? "";
    }
    if (!magnet && !infoHash) continue;

    out.push({
      releaseName: title,
      imdbId: attr(body, "imdbid")?.toLowerCase() ?? "",
      season: null,
      episode: null,
      year: detectYear(title),
      quality: detectQuality(title),
      codec: detectCodec(title),
      hdr: detectHdr(title),
      sizeBytes: size,
      seeders,
      leechers,
      infoHash: infoHash || magnet.slice(0, 120),
      source: sourceName,
      magnetOrUrl: magnet || magnetFromHash(infoHash, title),
    });
  }
  return out;
}

export const torlockAdapter: SourceAdapter = {
  name: "torlock",
  async search(query, opts: SearchOpts = {}): Promise<NormalizedResult[]> {
    // Structured callers pass a clean title; a plain query keeps its tokens —
    // but for tvsearch the S/E travels in the parameters, so strip it there.
    const clean = splitQueryEpisode(query).title || query;
    const q = (opts.title || clean).trim() || query.trim();

    const url = new URL(TORZNAB_API);
    if (opts.season != null) {
      url.searchParams.set("t", "tvsearch");
      url.searchParams.set("season", String(opts.season));
      if (opts.episode != null) url.searchParams.set("ep", String(opts.episode));
      url.searchParams.set("cat", "5000");
    } else {
      url.searchParams.set("t", "search");
    }
    url.searchParams.set("q", q);

    const xml = await safeFetchText(url.toString(), 10_000);
    if (!xml) return [];
    const rows = parseTorznabXml(xml, "torlock");
    return rows.slice(0, 40);
  },
};
