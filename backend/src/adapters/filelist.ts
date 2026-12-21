// Folder-torrent file-list intelligence (v17) — "scan inside the pack".
//
// Season packs are FOLDER torrents: one torrent, many episode files inside.
// The merged search only ever sees the pack's release NAME ("Show S01
// 1080p"), so an episode click could only offer the whole season. This
// module opens the pack:
//
//   getPackFileList(env, infoHash)
//     → downloads the .torrent metainfo by infohash (itorrents.org public
//       mirror, no API key; live-verified 2026-12-22, ~1 s, content-type
//       application/x-bittorrent), decodes the bencoded `info.files` list
//       and keeps the VIDEO files (container-extension filter; sample/proof
//       junk and tiny stubs dropped). D1-kv cached — a torrent's file list
//       is IMMUTABLE (the infohash is the hash of the metainfo), so the TTL
//       is a pure safety net, and dead hashes get a short negative cache.
//
//   findEpisodeInPackFiles(list, want)
//     → parses every inner video file name with the SAME smart episode
//       matcher the release filter uses (parseReleaseEpisode + matchEpisode
//       from adapters/episodes.ts) and returns the files that really
//       contain the clicked episode — with the aria2c 1-based file index so
//       the runner can download ONLY that file (--select-file).
//
// Everything is fail-soft: a dead mirror, a hash itorrents has never seen
// or an unparseable torrent resolves to null/[] and the UI falls back to
// the plain pack rows. Pure functions are unit-tested (pack-files.test.ts).

import type { Env } from "../env";
import { getOrFetch } from "../lib/cache";
import { parseReleaseEpisode, matchEpisode, type EpisodeWant, type EpisodeInfo } from "./episodes";

/** Video containers the acquire pipeline can actually play/remux. */
const VIDEO_EXT = new Set([
  "mkv", "mp4", "m4v", "avi", "mov", "wmv", "flv", "webm", "mpg", "mpeg",
  "m2ts", "mts", "ts", "vob", "ogv", "rm", "rmvb", "3gp", "divx", "f4v", "asf",
]);

/** A real episode file is bigger than any sample/proof clip ever is. */
const MIN_VIDEO_BYTES = 5 * 1024 * 1024;

export interface PackVideoFile {
  /** aria2c `--select-file` value: 1-based index over ALL files in the
   *  torrent (folder structure included), exactly the order of the
   *  metainfo `files` list. */
  index: number;
  /** Full path inside the torrent ("Season 1/Show S01E05.mkv"). */
  path: string;
  /** Basename of the path. */
  name: string;
  sizeBytes: number;
}

export interface PackFileList {
  /** The torrent's folder/root name ("Show S01 1080p x265"). */
  name: string;
  /** True when the torrent is a single file, not a folder. */
  singleFile: boolean;
  /** Video files only, metainfo order preserved (index = aria2 position). */
  videoFiles: PackVideoFile[];
  /** Every file in the torrent, video or not (junk excluded). */
  totalFiles: number;
}

// ------------------------------------------------------------------ bencode

type Benc = number | Uint8Array | Benc[] | { [k: string]: Benc };

/** Minimal bencode decoder — metainfo files only need ints, byte strings,
 *  lists and dicts. Byte strings stay Uint8Array (paths may be non-UTF-8). */
function bdecode(buf: Uint8Array, i: number): { v: Benc; i: number } {
  const c = buf[i];
  // 'i' — integer
  if (c === 0x69) {
    let j = i + 1;
    while (buf[j] !== 0x65) j++;
    return { v: Number(new TextDecoder("latin1").decode(buf.subarray(i + 1, j))), i: j + 1 };
  }
  // 'l' — list
  if (c === 0x6c) {
    const out: Benc[] = [];
    let j = i + 1;
    while (buf[j] !== 0x65) {
      const r = bdecode(buf, j);
      out.push(r.v);
      j = r.i;
    }
    return { v: out, i: j + 1 };
  }
  // 'd' — dictionary
  if (c === 0x64) {
    const out: { [k: string]: Benc } = {};
    let j = i + 1;
    while (buf[j] !== 0x65) {
      const k = bdecode(buf, j);
      const v = bdecode(buf, k.i);
      out[latin1(k.v as Uint8Array)] = v.v;
      j = v.i;
    }
    return { v: out, i: j + 1 };
  }
  // byte string — "<len>:<bytes>"
  const colon = buf.indexOf(0x3a, i);
  const len = Number(new TextDecoder("latin1").decode(buf.subarray(i, colon)));
  return { v: buf.subarray(colon + 1, colon + 1 + len), i: colon + 1 + len };
}

const latin1 = (b: Uint8Array): string => new TextDecoder("latin1").decode(b);
const utf8OrLatin1 = (b: Uint8Array): string => {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(b);
  } catch {
    return latin1(b);
  }
};

function asBytes(v: Benc | undefined): Uint8Array | undefined {
  return v instanceof Uint8Array ? v : undefined;
}

/** One inner file from the metainfo `files` list, flattened to "a/b.mkv". */
function filePath(filesEntry: Record<string, Benc>): { path: string; sizeBytes: number } | null {
  const len = Number(filesEntry.length ?? 0);
  const parts = (filesEntry["path.utf-8"] ?? filesEntry.path) as Benc[] | undefined;
  if (!Array.isArray(parts) || parts.length === 0) return null;
  const segs = parts.map((p) => utf8OrLatin1(asBytes(p) ?? new Uint8Array())).filter((s) => s.length > 0);
  if (segs.length === 0) return null;
  return { path: segs.join("/"), sizeBytes: Number.isFinite(len) ? len : 0 };
}

// ------------------------------------------------------------------ filters

export function isVideoFileName(name: string): boolean {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (!VIDEO_EXT.has(ext)) return false;
  // "Show.S01E05-Sample.mkv", "Sample - S01E05.mkv", "proof/"… never the
  // episode itself.
  if (/(^|[\s._\/-])(sample|proof)([\s._-]|$)/i.test(name)) return false;
  return true;
}

/** Metainfo bytes → the video-file skeleton. Pure; unit-tested. */
export function parseTorrentFileList(bytes: Uint8Array): PackFileList | null {
  if (bytes.length < 16 || bytes[0] !== 0x64 /* 'd' */) return null;
  let doc: Benc;
  try {
    doc = bdecode(bytes, 0).v;
  } catch {
    return null;
  }
  const info = doc && typeof doc === "object" && !Array.isArray(doc) ? (doc as Record<string, Benc>).info : undefined;
  if (!info || typeof info !== "object" || Array.isArray(info)) return null;
  const infoObj = info as Record<string, Benc>;
  const name = utf8OrLatin1(asBytes(infoObj["name.utf-8"]) ?? asBytes(infoObj.name) ?? new Uint8Array());

  const files: PackVideoFile[] = [];
  const entries = infoObj.files;
  if (Array.isArray(entries)) {
    // Folder torrent: index = position in the FULL list (1-based, aria2 order).
    let kept = 0;
    for (let idx = 0; idx < entries.length; idx++) {
      const e = entries[idx];
      if (!e || typeof e !== "object" || Array.isArray(e)) continue;
      const f = filePath(e as Record<string, Benc>);
      if (!f) continue;
      if (isVideoFileName(f.path) && f.sizeBytes >= MIN_VIDEO_BYTES) {
        files.push({
          index: idx + 1,
          path: f.path,
          name: f.path.slice(f.path.lastIndexOf("/") + 1),
          sizeBytes: f.sizeBytes,
        });
        kept++;
      }
    }
    return { name, singleFile: false, videoFiles: files, totalFiles: entries.length };
  }
  // Single-file torrent: the file IS the torrent ("index" 1 for aria2).
  const length = Number(infoObj.length ?? 0);
  if (!name || !Number.isFinite(length) || length <= 0) return null;
  if (isVideoFileName(name) && length >= MIN_VIDEO_BYTES) {
    files.push({ index: 1, path: name, name, sizeBytes: length });
  }
  return { name, singleFile: true, videoFiles: files, totalFiles: 1 };
}

// ------------------------------------------------------------------ fetch + cache

const ITORRENTS_TTL = 6 * 3600; // file lists are immutable; TTL is a safety net
const FETCH_TIMEOUT_MS = 9_000;

/** The miss sentinel cached when itorrents has no metainfo for the hash. */
const MISS: PackFileList = { name: "", singleFile: false, videoFiles: [], totalFiles: 0 };

/** Fetch (and D1-kv cache) a torrent's inner video file list by infohash.
 *  Definitive misses (404 — itorrents never saw the hash, or the bytes are
 *  not a bencoded torrent) are cached like a hit: the metainfo for an
 *  infohash never changes, so re-asking every request would be pure waste.
 *  TRANSIENT failures (network, timeout, 5xx) THROW instead — getOrFetch
 *  then leaves the key uncached and the very next request retries. */
export async function getPackFileList(env: Env, infoHash: string, execCtx?: ExecutionContext): Promise<PackFileList | null> {
  if (!/^[a-f0-9]{40}$/.test(infoHash)) return null;
  const cached = await getOrFetch<PackFileList>(
    env,
    `v1:packfiles:${infoHash}`,
    ITORRENTS_TTL,
    async () => {
      const res = await fetch(`https://itorrents.org/torrent/${infoHash}.torrent`, {
        headers: { "user-agent": "niva-worker/1.0", accept: "application/x-bittorrent" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (res.status >= 500) throw new Error(`itorrents HTTP ${res.status}`); // transient
      if (!res.ok) return MISS; // 404 — permanent for this infohash
      const buf = new Uint8Array(await res.arrayBuffer());
      const parsed = buf.length >= 16 ? parseTorrentFileList(buf) : null;
      return parsed ?? MISS;
    },
    { namespace: "v1:packfiles", waitUntil: execCtx ? (p) => execCtx.waitUntil(p) : undefined },
  );
  if (!cached || cached.videoFiles.length === 0) return null;
  return cached;
}

// ------------------------------------------------------------------ episode matching

/** The inner files that really contain the wanted episode (or, for a
 *  season-only want, the season's episode files — capped). Pure. */
export function findEpisodeInPackFiles(
  list: PackFileList,
  want: EpisodeWant,
  cap = 6,
): PackVideoFile[] {
  const out: { f: PackVideoFile; m: ReturnType<typeof matchEpisode> }[] = [];
  for (const f of list.videoFiles) {
    let p: EpisodeInfo | null = parseReleaseEpisode(f.name);
    // Subtitle-only files were filtered at the list level; a nameless data
    // file cannot match anything — skip. Files with no S/E marker can never
    // be pinned to an episode ("Uno.mkv"), so they are skipped too: only
    // PROVABLE matches surface.
    if (!p || p.kind === "none") continue;
    const m = matchEpisode(p, want);
    if (!m || m.bucket !== "exact") continue;
    out.push({ f, m });
  }
  // Season-only want: prefer bigger files (real episodes over extras).
  if (want.episode == null && want.absolute == null && !want.airDate) {
    out.sort((a, b) => b.f.sizeBytes - a.f.sizeBytes);
  }
  return out.slice(0, cap).map((x) => x.f);
}
