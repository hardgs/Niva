// Minimal HS256 JWT implementation on WebCrypto — no dependencies.

import { b64u, b64uDecode, dec, enc } from "../util";

const ISSUER = "niva";
const AUDIENCE = "niva-api";

export interface JwtPayload {
  sub: string;
  email?: string;
  name?: string;
  iss: string;
  aud: string;
  iat: number;
  exp: number;
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signJwt(
  payload: { sub: string; email?: string; name?: string },
  secret: string,
  ttlSeconds: number,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64u(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body: JwtPayload = {
    ...payload,
    iss: ISSUER,
    aud: AUDIENCE,
    iat: now,
    exp: now + ttlSeconds,
  };
  const data = `${header}.${b64u(enc.encode(JSON.stringify(body)))}`;
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(data));
  return `${data}.${b64u(new Uint8Array(sig))}`;
}

export async function verifyJwt(token: string, secret: string): Promise<JwtPayload | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;

  // Re-sign and compare (constant-time over equal-length base64 strings).
  const expected = b64u(
    new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(`${header}.${body}`))),
  );
  let diff = 0;
  if (sig.length !== expected.length) return null;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0) return null;

  try {
    const payload = JSON.parse(dec.decode(b64uDecode(body))) as JwtPayload;
    if (payload.iss !== ISSUER || payload.aud !== AUDIENCE) return null;
    if (typeof payload.exp !== "number" || payload.exp * 1000 < Date.now()) return null;
    if (typeof payload.sub !== "string" || payload.sub.length === 0) return null;
    return payload;
  } catch {
    return null;
  }
}
