// Streaming layer: Google Drive behind the Worker.
//
// Clients never talk to Google. They present a short-lived HMAC-SHA256 signed
// token; the Worker verifies it, maps (titleId, file) -> Drive file id (D1
// `drive_files`) and proxies `files.get?alt=media` with HTTP Range so players
// can seek.

import type { Env } from "../env";
import { connectErrorResponse } from "../http";
import { fetchDriveMedia } from "../drive";
import { b64u, b64uDecode, dec, enc, hmacB64u, timingSafeEq } from "../util";

const TOKEN_TTL_SECONDS = 3600;

const MIME: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
  srt: "application/x-subrip",
  vtt: "text/vtt",
  // UPDATE 13 — per-track exports (audio-only / subtitle-only files):
  mka: "audio/x-matroska",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  flac: "audio/flac",
  opus: "audio/opus",
  ogg: "audio/ogg",
  aac: "audio/aac",
  ass: "text/x-ssa",
};

export interface StreamClaim {
  titleId: string;
  file: string;
  sub: string;
  exp: number;
}

export async function signStreamToken(
  env: Env,
  titleId: string,
  file: string,
  sub: string,
): Promise<{ token: string; expiresAt: number }> {
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
  const payload = `${titleId}|${file}|${sub}|${exp}`;
  const p = b64u(enc.encode(payload));
  const sig = await hmacB64u(env.STREAM_HMAC_SECRET, p);
  return { token: `${p}.${sig}`, expiresAt: exp * 1000 };
}

export async function verifyStreamToken(env: Env, token: string): Promise<StreamClaim | null> {
  const [p, sig] = token.split(".");
  if (!p || !sig) return null;
  const expected = await hmacB64u(env.STREAM_HMAC_SECRET, p);
  if (!timingSafeEq(sig, expected)) return null;
  const parts = dec.decode(b64uDecode(p)).split("|");
  if (parts.length !== 4) return null;
  const [titleId, file, sub, expRaw] = parts;
  const exp = Number(expRaw);
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return null;
  return { titleId, file, sub, exp };
}

export interface RangeSpec {
  start: number;
  end: number; // inclusive
}

export function parseRange(header: string, size: number): RangeSpec | null | "invalid" {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return "invalid";
  const [, a, b] = m;
  if (a === "" && b === "") return "invalid";
  if (a === "") {
    // suffix range: last N bytes
    const suffix = Number(b);
    if (!Number.isFinite(suffix) || suffix <= 0) return "invalid";
    const start = Math.max(0, size - suffix);
    return { start, end: size - 1 };
  }
  const start = Number(a);
  if (!Number.isFinite(start) || start >= size) return "invalid";
  const end = b === "" ? size - 1 : Math.min(Number(b), size - 1);
  if (end < start) return "invalid";
  return { start, end };
}

export async function handleStream(req: Request, env: Env, url: URL): Promise<Response> {
  const m = /^\/stream\/([^/]+)\/(.+)$/.exec(url.pathname);
  if (!m) return connectErrorResponse("not_found", "malformed stream path");
  const titleId = decodeURIComponent(m[1]);
  const file = decodeURIComponent(m[2]);

  const token = url.searchParams.get("t") ?? "";
  const claim = await verifyStreamToken(env, token);
  if (!claim || claim.titleId !== titleId || claim.file !== file) {
    return connectErrorResponse("unauthenticated", "invalid or expired stream token");
  }

  // v17 per-user storage: stream through the Drive of the account that
  // OWNS this file (drive_files.owner; NULL = pre-v17 row → library owner).
  const row = await env.DB.prepare("SELECT drive_id, size, owner FROM drive_files WHERE title_id = ? AND file = ?")
    .bind(titleId, file)
    .first<{ drive_id: string; size: number; owner: string | null }>();
  if (!row) return connectErrorResponse("not_found", "file not found");
  const size = Number(row.size);
  // Files whose size the runner never reported (drive_files.size defaults 0)
  // cannot do range math — every Range header would parse as invalid against
  // size 0 and answer 416, killing playback/seek for those files. Serve them
  // as full-body 200 responses instead.
  const knownSize = Number.isFinite(size) && size > 0;

  const rangeHeader = req.headers.get("range");
  let range: RangeSpec | null = null;
  if (knownSize && rangeHeader) {
    const parsed = parseRange(rangeHeader, size);
    if (parsed === "invalid") {
      return new Response(null, {
        status: 416,
        headers: { "content-range": `bytes */${size}` },
      });
    }
    range = parsed;
  }

  const ext = file.split(".").pop()?.toLowerCase() ?? "";
  const headers = new Headers();
  headers.set("content-type", MIME[ext] ?? "application/octet-stream");
  if (knownSize) headers.set("accept-ranges", "bytes");
  headers.set("etag", `"${row.drive_id}-${size}"`);
  headers.set("cache-control", "private, max-age=3600");
  if (range) {
    headers.set("content-length", String(range.end - range.start + 1));
    headers.set("content-range", `bytes ${range.start}-${range.end}/${size}`);
  } else if (knownSize) {
    headers.set("content-length", String(size));
  }
  const status = range ? 206 : 200;

  if (req.method === "HEAD") return new Response(null, { status, headers });

  const upstream = await fetchDriveMedia(env, row.owner, row.drive_id, range ?? undefined);
  if (upstream.status === 404) return connectErrorResponse("not_found", "file was removed from Google Drive");
  if (upstream.status === 403 || upstream.status === 429) {
    return connectErrorResponse("resource_exhausted", "Google Drive rate limit or quota reached — try again later");
  }
  if (!upstream.ok || !upstream.body) return connectErrorResponse("unavailable", `Google Drive error (HTTP ${upstream.status})`);

  return new Response(upstream.body, { status, headers });
}
