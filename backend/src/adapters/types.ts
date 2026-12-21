// Multi-indexer adapter contract (UPDATE 9).
//
// One file per source in backend/src/adapters/, all implementing the same
// {search(query, opts) → NormalizedResult[]} interface. Adapters must fail
// SOFT: any network/parse error returns [] — one dead indexer never breaks a
// search. RARBG is intentionally absent: no maintained public mirror at
// implementation time (docs/DECISIONS.md).

export interface NormalizedResult {
  releaseName: string;
  imdbId: string; // resolved via IMDb Suggestion when the source lacks it
  season: number | null;
  episode: number | null;
  year: number;
  quality: string; // "1080p" | "720p" | "2160p" | ""
  codec: string; // "h265" | "h264" | ""
  hdr: boolean;
  sizeBytes: number;
  seeders: number;
  leechers: number;
  infoHash: string;
  source: string; // "knaben" | "yts" | ... | "torlock" | "blackholebay" (see adapters/index.ts)
  magnetOrUrl: string;
  /** v17 pack intelligence — set when the source knows WHICH FILE inside a
   *  folder torrent carries the content: torrentio's `fileIdx` (+1) or a
   *  file list scanned out of the metainfo (adapters/filelist.ts). The index
   *  is ALWAYS aria2c `--select-file` (1-based over ALL files, metainfo
   *  order) so StartJob can forward it to the runner unchanged. */
  fileIndex?: number;
  /** The inner file name that matches the wanted episode ("Show S01E05.mkv"). */
  fileName?: string;
  retentionDays?: number; // newznab only
  category?: string;       // display-only source category (nyaa)
}

export interface SearchOpts {
  season?: number;
  episode?: number;
  year?: number;
  /** Clean show/movie title (no S/E tokens) — structured tvsearch endpoints
   *  (torlock, newznab, torrentio) query with this instead of the raw query. */
  title?: string;
  /** tt… id when the caller knows it — torrentio requires one. */
  imdbId?: string;
  /** Episode airdate "YYYY-MM-DD" — daily-show (date-based) matching. */
  airDate?: string;
  /** Anime flat episode number, when the client can compute it from the
   *  season lengths (matches "[Group] Show - 12" style releases). */
  absolute?: number;
}

export interface SourceAdapter {
  name: string;
  search(query: string, opts?: SearchOpts): Promise<NormalizedResult[]>;
}

// ------------------------------------------------------------------ parsing helpers

export function detectQuality(releaseName: string): string {
  const m = /\b(2160p|1080p|720p|480p)\b/i.exec(releaseName);
  return m ? m[1].toLowerCase() : "";
}

export function detectCodec(releaseName: string): string {
  if (/(x\s?265|h\.?265|hevc)/i.test(releaseName)) return "h265";
  if (/(x\s?264|h\.?264|avc)/i.test(releaseName)) return "h264";
  return "";
}

export function detectHdr(releaseName: string): boolean {
  return /(hdr10\+|hdr|dolby\.?vision|dv\b)/i.test(releaseName);
}

export function detectYear(releaseName: string): number {
  const m = /\b(19|20)\d{2}\b/.exec(releaseName);
  return m ? Number(m[0]) : 0;
}

export function safeFetchText(url: string, timeoutMs = 10_000, init: RequestInit = {}): Promise<string | null> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs), headers: { "user-agent": "niva-worker/1.0", ...(init.headers ?? {}) } })
    .then((res) => (res.ok ? res.text() : null))
    .catch(() => null);
}

export function safeFetchJson<T>(url: string, timeoutMs = 10_000, init: RequestInit = {}): Promise<T | null> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json", "user-agent": "niva-worker/1.0", ...(init.headers ?? {}) } })
    .then((res) => (res.ok ? (res.json() as Promise<T>) : null))
    .catch(() => null);
}

export function magnetFromHash(infoHash: string, name = ""): string {
  const trackers = [
    "udp://tracker.opentrackr.org:1337/announce",
    "udp://open.tracker.cl:1337/announce",
    "udp://tracker.openbittorrent.com:6969/announce",
  ];
  const tr = trackers.map((t) => `&tr=${encodeURIComponent(t)}`).join("");
  return `magnet:?xt=urn:btih:${infoHash}&dn=${encodeURIComponent(name)}${tr}`;
}
