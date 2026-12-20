// R2 streaming layer.
//
// Rule (non-negotiable): Google Drive is the cold archive — it is NEVER used
// for playback. Streaming always reads from R2 (MEDIA binding) through
// short-lived HMAC-SHA256 signed tokens. The Worker verifies the token and
// serves HTTP Range requests so players can seek.

import type { Env } from "../env";
import { ConnectError, connectErrorResponse } from "../http";
import { b64u, b64uDecode, dec, enc, hmacB64u, timingSafeEq } from "../util";

const TOKEN_TTL_SECONDS = 3600;

const MIME: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
  srt: "application/x-subrip",
  vtt: "text/vtt",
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

  const key = `${titleId}/${file}`;
  const head = await env.MEDIA.head(key);
  if (!head) return connectErrorResponse("not_found", "object not found");
  const size = head.size;

  const rangeHeader = req.headers.get("range");
  let range: RangeSpec | null = null;
  if (rangeHeader) {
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
  headers.set("accept-ranges", "bytes");
  headers.set("etag", head.httpEtag);
  headers.set("cache-control", "private, max-age=3600");

  const obj = range
    ? await env.MEDIA.get(key, { range: { offset: range.start, length: range.end - range.start + 1 } })
    : await env.MEDIA.get(key);
  if (!obj || !obj.body) return connectErrorResponse("not_found", "object not found");

  if (range) {
    headers.set("content-range", `bytes ${range.start}-${range.end}/${size}`);
    headers.set("content-length", String(range.end - range.start + 1));
    return new Response(obj.body, { status: 206, headers });
  }
  headers.set("content-length", String(size));
  return new Response(obj.body, { status: 200, headers });
}
