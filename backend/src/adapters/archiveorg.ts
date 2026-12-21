// Internet Archive adapter (v12) — archive.org IS a massive public torrent
// index: millions of items carry .torrent files and are seeded by the Archive
// itself. Two documented JSON APIs, no key:
//
//   1. Search: https://archive.org/advancedsearch.php?q=<q>&fl[]=identifier&fl[]=title&fl[]=item_size&rows=8&page=1&output=json
//      → { response: { numFound, docs: [{ identifier, title, item_size }] } }
//      (only items that expose torrents: AND format:Torrent)
//   2. Metadata: https://archive.org/metadata/<identifier>
//      → { metadata: { identifier, title, ..., btih? }, files: [{ name, size, format }] }
//
// The magnet is built from `metadata.btih` when present; otherwise the .torrent
// file (findable in files[]) is fetched once, its bencoded `info` dict is
// SHA-1-hashed (WebCrypto) → real BTIH → magnet. Both paths verified by
// scripts/test-indexers.mjs fixtures (incl. a locally generated .torrent).
//
// Seeders are not exposed by the Archive; `downloads` (cumulative fetches) is
// used as the popularity signal with a fixed low weight, and the seed-based
// score component stays 0 — the size/quality components still rank releases.
// Fail-soft: any error returns [].

import { detectCodec, detectHdr, detectQuality, detectYear, magnetFromHash, safeFetchJson, type NormalizedResult, type SearchOpts, type SourceAdapter } from "./types";

interface AdvResponse {
  response?: { numFound?: number; docs?: { identifier?: string; title?: string; item_size?: number | string; downloads?: number | string }[] };
}
interface MetaResponse {
  metadata?: { identifier?: string; title?: string; btih?: string };
  files?: { name?: string; size?: string | number; format?: string }[];
}

// ------------------------------------------------------- minimal bencode reader

/** Reads one bencoded value; returns [value, bytesConsumed RELATIVE to pos].
 *  Ints → number, strings → Uint8Array, lists → unknown[], dicts →
 *  Map<string, unknown>. Only what is needed to reach the `info` dict of a
 *  .torrent (and to learn value lengths for hashing). */
export function bdecode(buf: Uint8Array, pos = 0): [unknown, number] {
  const c = buf[pos];
  if (c === undefined) throw new Error("bencode: unexpected end");
  if (c === 0x69) {
    // i<int>e
    let end = pos + 1;
    while (end < buf.length && buf[end] !== 0x65) end++;
    const num = Number(new TextDecoder().decode(buf.subarray(pos + 1, end)));
    return [num, end + 1 - pos];
  }
  if (c === 0x6c) {
    // l<values>e
    const list: unknown[] = [];
    let p = pos + 1;
    while (buf[p] !== 0x65) {
      const [v, used] = bdecode(buf, p);
      list.push(v);
      p += used;
    }
    return [list, p + 1 - pos];
  }
  if (c === 0x64) {
    // d<entries>e
    const dict = new Map<string, unknown>();
    let p = pos + 1;
    while (buf[p] !== 0x65) {
      const [rawKey, keyUsed] = bdecode(buf, p);
      const key = new TextDecoder().decode(rawKey as Uint8Array);
      p += keyUsed;
      const [v, used] = bdecode(buf, p);
      dict.set(key, v);
      p += used;
    }
    return [dict, p + 1 - pos];
  }
  // <len>:<bytes>
  const colon = buf.indexOf(0x3a, pos);
  if (colon === -1) throw new Error("bencode: bad string");
  const len = Number(new TextDecoder().decode(buf.subarray(pos, colon)));
  if (!Number.isFinite(len) || len < 0) throw new Error("bencode: bad length");
  const start = colon + 1;
  if (start + len > buf.length) throw new Error("bencode: truncated string");
  const value = buf.subarray(start, start + len);
  return [value, start + len - pos];
}

/** Walks the TOP-LEVEL dict of a .torrent (via bdecode, not a byte scan) and
 *  returns the exact bencoded slice of the `info` value. A naive scan for the
 *  literal "4:info" can hit a string value inside the dict (e.g. a filename
 *  that contains it) and hash the wrong bytes; decoding the keys guarantees
 *  we read the real entry. */
export function infoDictSlice(bytes: Uint8Array): Uint8Array | null {
  if (bytes[0] !== 0x64) return null; // not a bencoded dict
  let p = 1;
  const dec = new TextDecoder();
  while (p < bytes.length && bytes[p] !== 0x65) {
    const [rawKey, keyUsed] = bdecode(bytes, p);
    const key = dec.decode(rawKey as Uint8Array);
    p += keyUsed;
    const [value, valueUsed] = bdecode(bytes, p);
    if (key === "info") return value instanceof Map ? bytes.subarray(p, p + valueUsed) : null;
    p += valueUsed;
  }
  return null;
}

/** SHA-1 of the bencoded `info` dict inside a .torrent file → BTIH hex. */
export async function btihFromTorrentFile(bytes: Uint8Array): Promise<string | null> {
  try {
    const slice = infoDictSlice(bytes);
    if (!slice) return null;
    const digest = await crypto.subtle.digest("SHA-1", slice);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null; // malformed torrent
  }
}

// ------------------------------------------------------------------ adapter

export const archiveOrgAdapter: SourceAdapter = {
  name: "archiveorg",
  async search(query, _opts: SearchOpts = {}): Promise<NormalizedResult[]> {
    // Only items that actually expose a torrent; movies/TV/software collections.
    const q = `(${query}) AND format:(Torrent)`;
    const url =
      `https://archive.org/advancedsearch.php?q=${encodeURIComponent(q)}` +
      `&fl%5B%5D=identifier&fl%5B%5D=title&fl%5B%5D=item_size&fl%5B%5D=downloads&rows=8&page=1&output=json`;
    const data = await safeFetchJson<AdvResponse>(url, 12_000);
    const docs = data?.response?.docs;
    if (!Array.isArray(docs)) return [];

    const out: NormalizedResult[] = [];
    for (const doc of docs.slice(0, 5)) {
      const identifier = String(doc.identifier ?? "");
      if (!identifier) continue;
      const meta = await safeFetchJson<MetaResponse>(`https://archive.org/metadata/${encodeURIComponent(identifier)}`, 10_000);
      if (!meta?.files) continue;

      // .torrent file → magnet (btih from metadata when available).
      let infoHash = String(meta.metadata?.btih ?? "").toLowerCase();
      if (infoHash && !/^[a-f0-9]{40}$/.test(infoHash)) infoHash = "";
      const torrentName = meta.files.find((f) => /\.torrent$/i.test(String(f.name ?? "")))?.name;
      if (!infoHash && torrentName) {
        const torrent = await fetch(`https://archive.org/download/${encodeURIComponent(identifier)}/${encodeURIComponent(String(torrentName))}`, {
          signal: AbortSignal.timeout(10_000),
          headers: { "user-agent": "niva-worker/1.0" },
        }).catch(() => null);
        if (torrent?.ok) {
          try {
            infoHash = (await btihFromTorrentFile(new Uint8Array(await torrent.arrayBuffer()))) ?? "";
          } catch {
            /* malformed torrent — skip the item */
          }
        }
      }
      if (!infoHash) continue;

      const title = String(meta.metadata?.title ?? doc.title ?? identifier);
      const sizeBytes = Number(doc.item_size ?? meta.files.find((f) => f.size)?.size ?? 0) || 0;
      const downloads = Number(doc.downloads ?? 0);
      out.push({
        releaseName: title,
        imdbId: "",
        season: null,
        episode: null,
        year: detectYear(title),
        quality: detectQuality(title),
        codec: detectCodec(title),
        hdr: detectHdr(title),
        sizeBytes,
        // The Archive is its own seeder; downloads is the popularity proxy.
        seeders: Math.min(Math.round(downloads / 100), 500),
        leechers: 0,
        infoHash,
        source: "archiveorg",
        magnetOrUrl: magnetFromHash(infoHash, title),
        category: "Internet Archive",
      });
    }
    return out;
  },
};
