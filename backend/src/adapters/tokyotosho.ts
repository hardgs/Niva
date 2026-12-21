// Tokyo Tosho adapter (v13) — anime/media RSS search. Live-verified
// 2026-12-23 from the sandbox (see scripts/test-indexers.mjs for the probe):
//
//   https://www.tokyotosho.info/rss.php?terms=<query>
//   (the form field is `terms`; api.php is gone (404) and searchterm/q/cat are
//   silently ignored by rss.php — the feed then just lists the latest uploads,
//   which `terms=frieren` proves: 148/149 items match vs 0/150 before)
//
// Each item:
//   <title>[Group] Show - 11 [1080p].mkv</title>
//   <description><![CDATA[<a href="magnet:?xt=urn:btih:GDAJM4U47VJJXEXLALTQXRIOITT25EL6&tr=…">Magnet Link</a>
//                        … Size: 55.5MB<br />]]></description>
//
// Quirks handled: the feed's CDATA is malformed (`<![CDATAttps://…`), so the
// parser never relies on CDATA framing — plain regex per item. The btih in the
// magnet is BASE32 (32 chars) → decoded to the 20-byte hex infohash. The feed
// matches loosely (submitter/size text), so items whose title misses the query
// words are dropped (mirrors the knaben "100%" semantics). Seeders are not in
// the feed → 0. Fail-soft: any error returns [].

import { detectCodec, detectHdr, detectQuality, detectYear, safeFetchText, type NormalizedResult, type SearchOpts, type SourceAdapter } from "./types";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 4648 base32 (tokyo tosho's uppercase btih) → 40-hex infohash. */
export function base32ToHex(s: string): string {
  const clean = s.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const c of clean) {
    const idx = B32.indexOf(c);
    if (idx === -1) return "";
    value = (value << 5) | idx;
    bits += 5;
    while (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (out.length !== 20) return ""; // btih is exactly 20 bytes
  return out.map((b) => b.toString(16).padStart(2, "0")).join("");
}

function parseSize(size: string): number {
  const m = /^([\d.]+)\s*(B|KB|MB|GB|TB)$/i.exec(size.trim());
  if (!m) return 0;
  const mult = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 }[m[2].toLowerCase()] ?? 0;
  return Math.round(Number(m[1]) * mult);
}

export function parseTokyoToshoRss(xml: string, query = ""): NormalizedResult[] {
  const words = query
    .toLowerCase()
    .replace(/[^\w\s]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  const out: NormalizedResult[] = [];
  const items = xml.split(/<item>/i).slice(1);
  for (const item of items.slice(0, 40)) {
    const pick = (re: RegExp): string => {
      const m = re.exec(item);
      return m ? m[1].trim() : "";
    };
    const releaseName = pick(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i);
    if (!releaseName) continue;
    // The searchterm matches beyond the title — require the query words.
    const lowered = releaseName.toLowerCase();
    if (words.length > 0 && !words.every((w) => lowered.includes(w))) continue;
    const magnetRaw = pick(/href="(magnet:\?[^"]+)"/i);
    if (!magnetRaw) continue; // .torrent links are NOT magnets — drop, never emit a page URL
    const magnet = magnetRaw.replace(/&amp;/g, "&");
    // 40-hex first (a hex btih whose first 32 chars are all a–f/2–7 could
    // otherwise be misread as base32), then the 32-char base32 form.
    const btih = pick(/magnet:\?xt=urn:btih:([a-f0-9]{40})/i) || pick(/magnet:\?xt=urn:btih:([a-z2-7]{32})/i);
    const infoHash = btih.length === 32 ? base32ToHex(btih) : btih.toLowerCase();
    if (!/^[a-f0-9]{40}$/.test(infoHash)) continue;
    const sizeStr = pick(/Size:\s*([\d.]+\s*(?:B|KB|MB|GB|TB))/i);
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
      seeders: 0, // not exposed by the feed
      leechers: 0,
      infoHash,
      source: "tokyotosho",
      magnetOrUrl: magnet,
      category: "Tokyo Tosho", // display only
    });
  }
  return out;
}

export const tokyoToshoAdapter: SourceAdapter = {
  name: "tokyotosho",
  async search(query, _opts: SearchOpts = {}): Promise<NormalizedResult[]> {
    const xml = await safeFetchText(`https://www.tokyotosho.info/rss.php?terms=${encodeURIComponent(query)}`, 10_000);
    return xml ? parseTokyoToshoRss(xml, query) : [];
  },
};
