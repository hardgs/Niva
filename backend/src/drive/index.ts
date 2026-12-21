// Google Drive storage layer (replaces R2).
//
//  - The library owner ("admin") connects their Google account once at
//    GET /auth/drive. Scope is drive.file: Niva can only see files it created
//    itself, never the rest of the Drive.
//  - The refresh token is stored AES-GCM-encrypted in D1 (kv table).
//  - Playback: /stream/* proxies Drive `files.get?alt=media` with HTTP Range.
//  - Runners (GitHub Actions) never hold Google credentials: they ask
//    POST /internal/drive-session (HMAC-signed) for a ~1 h access token.

import type { Env, UserRow } from "../env";
import { ConnectError, json } from "../http";
import { b64u, b64uDecode, cookie, dec, enc, hmacB64u, parseCookies, randomHex, timingSafeEq } from "../util";
import { requireUser, requireUserAutoRefresh, refreshedCookieHeaders, type RotatedSession } from "../auth/session";
import { consumeConnectTicket } from "../auth/connect-tickets";
import { kvGet, kvPut } from "../lib/kv";

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const KV_REFRESH = "drive_refresh_token";
const KV_FOLDER = "drive_folder_id";
const STATE_COOKIE = "niva_drive_state";
const FOLDER_NAME = "Niva Media";
const SESSION_MAX_SKEW_SECONDS = 300;

// ------------------------------------------------------------------ crypto

async function aesKey(secret: string, usage: ("encrypt" | "decrypt")[]): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest("SHA-256", enc.encode(`nova-drive-v1:${secret}`));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, usage);
}

/** AES-256-GCM seal: `v1.<iv>.<ciphertext>` (base64url). */
export async function sealSecret(secret: string, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(secret, ["encrypt"]), enc.encode(plain)));
  return `v1.${b64u(iv)}.${b64u(ct)}`;
}

export async function openSecret(secret: string, sealed: string): Promise<string> {
  const [v, iv, ct] = sealed.split(".");
  if (v !== "v1" || !iv || !ct) throw new Error("bad sealed value");
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: new Uint8Array(b64uDecode(iv)) },
    await aesKey(secret, ["decrypt"]),
    new Uint8Array(b64uDecode(ct)),
  );
  return dec.decode(plain);
}

// ------------------------------------------------------------------ admin

/**
 * The library admin (also the Drive owner): ADMIN_EMAIL when set, otherwise the
 * first account ever created.
 *
 * v11 fix: password accounts are stored with an EMPTY email, so comparing
 * ADMIN_EMAIL against `user.email` alone could never match and the admin was
 * treated as a regular user. ADMIN_EMAIL now matches the email, the username
 * (provider_uid) or the display name, case-insensitive. If ADMIN_EMAIL is set
 * but matches no account at all, the first account is the admin instead of
 * nobody being one.
 */
export async function isDriveAdmin(env: Env, user: UserRow): Promise<boolean> {
  const admin = (env.ADMIN_EMAIL ?? "").trim().toLowerCase();
  if (admin) {
    const ids = [user.email, user.provider_uid, user.name].map((v) => (v ?? "").trim().toLowerCase());
    if (ids.includes(admin)) return true;
    const anyMatch = await env.DB.prepare(
      "SELECT id FROM users WHERE lower(email) = ?1 OR lower(provider_uid) = ?1 OR lower(name) = ?1 LIMIT 1",
    ).bind(admin).first<{ id: string }>();
    if (anyMatch) return false;
  }
  const first = await env.DB.prepare("SELECT id FROM users ORDER BY created_at ASC, id ASC LIMIT 1").first<{ id: string }>();
  return first?.id === user.id;
}

// ------------------------------------------------------------------ tokens

let cached: { token: string; exp: number } | null = null;

export async function getDriveAccessToken(env: Env, opts: { fresh?: boolean } = {}): Promise<string> {
  if (!opts.fresh && cached && cached.exp - 60_000 > Date.now()) return cached.token;

  const sealed = await kvGet<string>(env, KV_REFRESH);
  if (!sealed) {
    throw new ConnectError("unavailable", "Google Drive is not connected yet — the library owner must open /auth/drive");
  }
  let refresh: string;
  try {
    refresh = await openSecret(env.JWT_SECRET, sealed);
  } catch {
    throw new ConnectError("unavailable", "stored Drive credentials cannot be decrypted (JWT_SECRET changed?) — reconnect at /auth/drive");
  }

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: refresh,
      grant_type: "refresh_token",
    }),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !data.access_token) {
    cached = null;
    if (data.error === "invalid_grant") {
      throw new ConnectError(
        "unavailable",
        "Google Drive authorization expired or was revoked — reconnect at /auth/drive (tip: set the OAuth consent screen to 'In production')",
      );
    }
    throw new ConnectError("unavailable", `Google token refresh failed (${data.error ?? res.status})`);
  }
  cached = { token: data.access_token, exp: Date.now() + (data.expires_in ?? 3600) * 1000 };
  return data.access_token;
}

export function dropCachedDriveToken(): void {
  cached = null;
}

async function driveJson<T>(token: string, path: string, init: RequestInit = {}): Promise<{ status: number; data: T }> {
  const res = await fetch(`${DRIVE_API}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as T };
}

/** Root folder "Niva Media" (created on first use, re-created if the owner deleted it). */
export async function ensureRootFolder(env: Env, token: string): Promise<string> {
  const known = await kvGet<string>(env, KV_FOLDER);
  if (known) {
    const r = await driveJson<{ id?: string; trashed?: boolean }>(token, `/files/${encodeURIComponent(known)}?fields=id,trashed`);
    if (r.status === 200 && !r.data.trashed) return known;
  }
  const created = await driveJson<{ id?: string }>(token, "/files?fields=id", {
    method: "POST",
    body: JSON.stringify({ name: FOLDER_NAME, mimeType: "application/vnd.google-apps.folder" }),
  });
  if (!created.data.id) throw new ConnectError("unavailable", "could not create the Drive folder");
  await kvPut(env, KV_FOLDER, created.data.id);
  return created.data.id;
}

// ------------------------------------------------------- admin helpers (backups)

/** Find-or-create a subfolder under a parent (e.g. "Niva Backups"). Only sees
 *  folders Niva created itself (drive.file scope). */
export async function ensureSubFolder(env: Env, token: string, parent: string, name: string): Promise<string> {
  const q = `'${parent}' in parents and name = '${name.replace(/'/g, "\\'")}' and trashed = false`;
  const found = await driveJson<{ files?: { id?: string }[] }>(
    token,
    `/files?q=${encodeURIComponent(q)}&fields=files(id)&pageSize=5`,
  );
  const hit = found.data.files?.[0]?.id;
  if (hit) return hit;
  const created = await driveJson<{ id?: string }>(token, "/files?fields=id", {
    method: "POST",
    body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder", parents: [parent] }),
  });
  if (!created.data.id) throw new ConnectError("unavailable", `could not create Drive folder ${name}`);
  return created.data.id;
}

/** Multipart upload of a small text/JSON file (backups — never media). */
export async function uploadDriveText(
  token: string,
  opts: { name: string; content: string; mimeType?: string; parents: string[] },
): Promise<{ id: string }> {
  const boundary = `niva-${crypto.randomUUID()}`;
  const mime = opts.mimeType ?? "application/json";
  const body =
    `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n` +
    JSON.stringify({ name: opts.name, parents: opts.parents }) +
    `\r\n--${boundary}\r\ncontent-type: ${mime}\r\n\r\n` +
    opts.content +
    `\r\n--${boundary}--`;
  const res = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id&supportsAllDrives=true", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": `multipart/related; boundary=${boundary}`,
    },
    body,
  });
  const data = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
  if (!res.ok || !data.id) {
    throw new ConnectError("unavailable", `Drive upload failed (${res.status}): ${data.error?.message ?? "unknown"}`);
  }
  return { id: data.id };
}

export async function listDriveFolder(
  token: string,
  folderId: string,
): Promise<{ id: string; name: string; createdTime: string }[]> {
  const q = `'${folderId}' in parents and trashed = false`;
  const res = await driveJson<{ files?: { id: string; name: string; createdTime: string }[] }>(
    token,
    `/files?q=${encodeURIComponent(q)}&fields=files(id,name,createdTime)&pageSize=200&orderBy=createdTime_desc`,
  );
  return res.data.files ?? [];
}

export async function deleteDriveFile(token: string, id: string): Promise<void> {
  await fetch(`${DRIVE_API}/files/${encodeURIComponent(id)}?supportsAllDrives=true`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${token}` },
  });
}

/** Owner storage usage (settings surfaces this — the owner IS the budget). */
export async function getDriveUsage(token: string): Promise<{ limit: number; usage: number } | null> {
  const res = await driveJson<{ storageQuota?: { limit?: string; usage?: string } }>(token, "/about?fields=storageQuota");
  if (res.status !== 200 || !res.data.storageQuota) return null;
  return {
    limit: Number(res.data.storageQuota.limit ?? 0),
    usage: Number(res.data.storageQuota.usage ?? 0),
  };
}

// ------------------------------------------------------------------ media proxy

/** Fetch a Drive file's bytes (optionally a byte range). Retries once on an expired token. */
export async function fetchDriveMedia(env: Env, driveId: string, range?: { start: number; end: number }): Promise<Response> {
  const call = async (): Promise<Response> => {
    const token = await getDriveAccessToken(env);
    const headers = new Headers({ authorization: `Bearer ${token}` });
    if (range) headers.set("range", `bytes=${range.start}-${range.end}`);
    return fetch(`${DRIVE_API}/files/${encodeURIComponent(driveId)}?alt=media&supportsAllDrives=true`, { headers });
  };
  let res = await call();
  if (res.status === 401) {
    dropCachedDriveToken();
    res = await call();
  }
  return res;
}

// ------------------------------------------------------------------ OAuth connect

function page(status: number, title: string, body: string): Response {
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font:16px system-ui;background:#0b0f19;color:#e7ecf5;display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:30rem;padding:2rem}a{color:#6c8cff}</style><main><h1>${title}</h1><p>${body}</p><p><a href="/">← Back to Niva</a></p></main>`;
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

/** Attach the re-armed session cookies when the route rotated the session
 *  (v10: keeps the Drive connect flow alive across the 15-minute access-cookie
 *  window — the user can sit on Google's consent screen as long as they like). */
function withRotatedCookies(res: Response, rotated: RotatedSession | null): Response {
  if (!rotated) return res;
  const out = new Headers(res.headers);
  for (const c of refreshedCookieHeaders(rotated)) out.append("set-cookie", c);
  return new Response(res.body, { status: res.status, headers: out });
}

async function adminOrPage(req: Request, env: Env, url: URL): Promise<{ user: UserRow; rotated: RotatedSession | null } | Response> {
  // v16: NATIVE CONNECT TICKETS first. The desktop / Android apps open the
  // OAuth page in the SYSTEM browser, which holds no Niva cookies — without
  // this branch every owner pressing "Connect to Google" from the app was
  // bounced straight back to the sign-in page. Tickets are single-use and
  // service-bound (auth/connect-tickets.ts).
  const ticket = url.searchParams.get("ticket") ?? "";
  if (ticket) {
    const user = await consumeConnectTicket(env, ticket, "drive");
    if (!user) {
      return page(
        410,
        "Ticket expired",
        "Start the connection again from the Niva app — connect tickets are single-use and valid for 10 minutes.",
      );
    }
    if (!(await isDriveAdmin(env, user))) {
      return page(403, "Not allowed", "Only the library owner can connect Google Drive.");
    }
    return { user, rotated: null };
  }
  let auth: Awaited<ReturnType<typeof requireUserAutoRefresh>>;
  try {
    auth = await requireUserAutoRefresh(env, req);
  } catch {
    // Not signed in (or the 30-day refresh cookie is gone too). The SPA's
    // #/auth route shows the sign-in card — and once signed in, the PWA's
    // Settings page offers the Drive connect button again.
    return new Response(null, {
      status: 302,
      headers: { location: "/#/auth?error=sign_in_first", "cache-control": "no-store" },
    });
  }
  if (!(await isDriveAdmin(env, auth.user))) {
    return page(403, "Not allowed", "Only the library owner can connect Google Drive.");
  }
  return { user: auth.user, rotated: auth.rotated };
}

export async function beginDriveConnect(req: Request, env: Env, url: URL): Promise<Response> {
  const auth = await adminOrPage(req, env, url);
  if (auth instanceof Response) return auth;
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    return page(503, "Google OAuth not configured", "Set GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET first (see docs/DEPLOY.md).");
  }
  const state = randomHex(16);
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.searchParams.set("client_id", env.GOOGLE_CLIENT_ID);
  u.searchParams.set("redirect_uri", `${url.origin}/auth/drive/callback`);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", DRIVE_SCOPE);
  u.searchParams.set("access_type", "offline");
  u.searchParams.set("prompt", "consent");
  u.searchParams.set("login_hint", auth.user.email);
  u.searchParams.set("state", state);
  const res = new Response(null, {
    status: 302,
    headers: {
      location: u.toString(),
      // v16: the state cookie now also carries the connecting user's id
      // (`state.userId`, same pattern as the GitHub flow) so the callback
      // survives a system-browser round trip where the user has no Niva
      // session at all (native-app connect tickets).
      "set-cookie": cookie(STATE_COOKIE, `${state}.${auth.user.id}`, { maxAge: 600, path: "/", httpOnly: true, secure: url.protocol === "https:", sameSite: "Lax" }),
      "cache-control": "no-store",
    },
  });
  return withRotatedCookies(res, auth.rotated);
}

export async function driveCallback(req: Request, env: Env, url: URL): Promise<Response> {
  // v16: the callback identifies the user from the HttpOnly state cookie —
  // exactly like the GitHub callback — so it works BOTH for web sessions and
  // for the native-app ticket flow (where the system browser never had a
  // session). The random state part is still compared with timingSafeEq and
  // the cookie is single-flow, 10 minutes, HttpOnly.
  const stateCookie = parseCookies(req)[STATE_COOKIE] ?? "";
  const dotAt = stateCookie.lastIndexOf(".");
  const expected = dotAt > 0 ? stateCookie.slice(0, dotAt) : "";
  const userId = dotAt > 0 ? stateCookie.slice(dotAt + 1) : "";
  const state = url.searchParams.get("state") ?? "";
  const stateOk = !!expected && !!state && !!userId && timingSafeEq(expected, state);
  if (!stateOk) {
    return withRotatedCookies(page(400, "Connection failed", "State mismatch — start again from /auth/drive."), null);
  }
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(userId).first<UserRow>();
  if (!user) {
    return withRotatedCookies(page(410, "Account gone", "This account no longer exists. Start again."), null);
  }
  if (!(await isDriveAdmin(env, user))) {
    return withRotatedCookies(page(403, "Not allowed", "Only the library owner can connect Google Drive."), null);
  }
  const err = url.searchParams.get("error");
  if (err) return withRotatedCookies(page(400, "Connection cancelled", `Google returned: ${err}`), null);
  const code = url.searchParams.get("code");
  if (!code) return withRotatedCookies(page(400, "Connection failed", "Missing authorization code."), null);

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: `${url.origin}/auth/drive/callback`,
      grant_type: "authorization_code",
    }),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; scope?: string; error?: string };
  if (!res.ok || !data.access_token) return withRotatedCookies(page(502, "Connection failed", `Google token exchange failed: ${data.error ?? res.status}`), null);
  if (!data.scope?.includes(DRIVE_SCOPE)) {
    return withRotatedCookies(page(400, "Permission missing", "The Drive permission was not granted. Start again and tick the Google Drive checkbox."), null);
  }
  if (!data.refresh_token) {
    return withRotatedCookies(
      page(
        400,
        "No refresh token",
        'Google did not return a refresh token. Remove Niva at <a href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a> and connect again.',
      ),
      null,
    );
  }

  await kvPut(env, KV_REFRESH, await sealSecret(env.JWT_SECRET, data.refresh_token));
  dropCachedDriveToken();
  await ensureRootFolder(env, data.access_token);
  return withRotatedCookies(page(200, "Google Drive connected ✓", 'Niva will store and stream your media from the "Niva Media" folder in your Drive.'), null);
}

export async function handleDriveStatus(req: Request, env: Env): Promise<Response> {
  const { user } = await requireUser(env, req);
  const connected = (await kvGet<string>(env, KV_REFRESH)) !== null;
  let usage: { limit: number; usage: number } | null = null;
  if (connected) {
    try {
      usage = await getDriveUsage(await getDriveAccessToken(env));
    } catch {
      /* usage is best-effort — token may need reconnect */
    }
  }
  return json({ connected, admin: await isDriveAdmin(env, user), usage });
}

// ------------------------------------------------------------------ runner session

/** Verifies `{ts}` freshness. Pure function so it can be unit-tested. */
export function tsFresh(ts: unknown, nowMs = Date.now()): boolean {
  return typeof ts === "number" && Number.isFinite(ts) && Math.abs(nowMs / 1000 - ts) <= SESSION_MAX_SKEW_SECONDS;
}

// POST /internal/drive-session  body {"ts": <unix seconds>, "titleId"?: "..."}  (HMAC like job-update)
export async function handleDriveSession(req: Request, env: Env): Promise<Response> {
  if (req.method !== "POST") return json({ code: "unimplemented", message: "POST only" }, 405);
  const raw = await req.text();
  const sig = req.headers.get("x-niva-signature") ?? "";
  if (!sig || !timingSafeEq(sig, await hmacB64u(env.INTERNAL_HMAC_SECRET, raw))) {
    return json({ code: "unauthenticated", message: "bad signature" }, 401);
  }
  let body: { ts?: number; titleId?: string };
  try {
    body = JSON.parse(raw) as { ts?: number; titleId?: string };
  } catch {
    return json({ code: "invalid_argument", message: "body is not valid JSON" }, 400);
  }
  if (!tsFresh(body.ts)) return json({ code: "unauthenticated", message: "stale or missing ts" }, 401);

  try {
    const token = await getDriveAccessToken(env, { fresh: true });
    const folderId = await ensureRootFolder(env, token);
    let files: unknown[] = [];
    if (body.titleId) {
      const rows = await env.DB.prepare("SELECT file, drive_id, size FROM drive_files WHERE title_id = ?").bind(body.titleId).all();
      files = (rows.results ?? []).map((r) => ({ name: r.file, driveId: r.drive_id, size: r.size }));
    }
    return json({ accessToken: token, expiresIn: 3000, folderId, files });
  } catch (e) {
    if (e instanceof ConnectError) return json({ code: e.code, message: e.message }, 503);
    throw e;
  }
}
