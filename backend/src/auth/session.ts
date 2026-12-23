// Session lifecycle: issue (password sign-in), refresh (rotation), logout.
//
// Access token : JWT HS256, 15 min, Bearer header or niva_at cookie.
// Refresh token: 32 random bytes, 30 days, stored SHA-256-hashed in D1,
//                HttpOnly niva_rt cookie (Path=/api) for the web client.
// Native clients (desktop / Android) authenticate with POST /api/auth/login
// and the `x-niva-client: native` header and receive BOTH tokens in the JSON
// body (issueSessionJson below) — they have no cookie jar to receive them in.

import { isDriveAdmin } from "../drive";
import { cookie, parseCookies, randomToken, sha256Hex, uuid } from "../util";
import type { Env, UserRow } from "../env";
import { ConnectError, json } from "../http";
import { signJwt, verifyJwt } from "./jwt";
import { ensureDefaultProfile } from "../lib/profiles";

export const AT_COOKIE = "niva_at";
export const RT_COOKIE = "niva_rt";
export const AT_TTL_SECONDS = 15 * 60;
export const RT_TTL_SECONDS = 30 * 24 * 3600;

export function toUser(row: UserRow) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    avatar_url: row.avatar_url,
    provider: row.provider,
    created_at: row.created_at,
  };
}

export async function issueSessionResponse(
  env: Env,
  user: UserRow,
  flow: "web" | "device",
  origin: string,
  secure: boolean,
): Promise<Response> {
  const access = await signJwt({ sub: user.id, email: user.email, name: user.name }, env.JWT_SECRET, AT_TTL_SECONDS);
  const refresh = randomToken(32);
  await env.DB.prepare(
    "INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(uuid(), user.id, await sha256Hex(refresh), Date.now() + RT_TTL_SECONDS * 1000, Date.now())
    .run();

  if (flow === "device") {
    // Desktop/mobile phase: client reads tokens from /device.html (copy-paste).
    return new Response(null, {
      status: 302,
      headers: {
        location: `${origin}/device.html?at=${encodeURIComponent(access)}&rt=${encodeURIComponent(refresh)}`,
        "cache-control": "no-store",
      },
    });
  }

  const headers = new Headers({ location: `${origin}/#/home`, "cache-control": "no-store" });
  headers.append(
    "set-cookie",
    cookie(AT_COOKIE, access, { maxAge: AT_TTL_SECONDS, path: "/", httpOnly: true, secure, sameSite: "Lax" }),
  );
  // v10 fix: the refresh cookie used to be scoped to /api, which meant
  // /auth/drive and /auth/drive/callback (top-level navigations with no
  // Bearer header) could never refresh an expired 15-minute access cookie —
  // the Drive connect flow silently bounced the user back to the home page.
  // Path=/ keeps it HttpOnly (JS still cannot read it) and lets the OAuth
  // service-connect routes rotate the session themselves.
  headers.append(
    "set-cookie",
    cookie(RT_COOKIE, refresh, { maxAge: RT_TTL_SECONDS, path: "/", httpOnly: true, secure, sameSite: "Lax" }),
  );
  return new Response(null, { status: 302, headers });
}

/** JSON session issue for NATIVE clients (desktop / Android): both tokens in
 *  the body, no cookies, no redirect. Used by POST /api/auth/login when the
 *  client sends `x-niva-client: native`. The refresh token rotates on every
 *  use, so the client MUST persist the pair it receives here. */
export async function issueSessionJson(env: Env, user: UserRow, req: Request): Promise<Response> {
  const access = await signJwt({ sub: user.id, email: user.email, name: user.name }, env.JWT_SECRET, AT_TTL_SECONDS);
  const refresh = randomToken(32);
  const tokenId = uuid();
  await env.DB.prepare(
    "INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(tokenId, user.id, await sha256Hex(refresh), Date.now() + RT_TTL_SECONDS * 1000, Date.now())
    .run();
  // Session list (UPDATE 7c): one row per device, same as token refresh does.
  const ua = (req.headers.get("user-agent") ?? "").slice(0, 200);
  const ip = req.headers.get("cf-connecting-ip") ?? "";
  await env.DB.prepare(
    `INSERT INTO sessions (id, user_id, ua, ip_hash, created_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET last_seen_at = excluded.last_seen_at, ua = excluded.ua`,
  )
    .bind(tokenId, user.id, ua, await sha256Hex(`${env.JWT_SECRET}:ip:${ip}`), Date.now(), Date.now())
    .run()
    .catch(() => {
      /* pre-migration deploys have no sessions table — non-fatal */
    });
  return json(
    {
      user: toUser(user),
      access_token: access,
      refresh_token: refresh,
      expires_in: AT_TTL_SECONDS,
      session_id: tokenId,
    },
    200,
    { "cache-control": "no-store" },
  );
}

function bearerToken(req: Request): string | null {
  const h = req.headers.get("authorization");
  if (!h) return null;
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  return m ? m[1].trim() : null;
}

function tokenFromRequest(req: Request): { access: string | null; refresh: string | null } {
  const cookies = parseCookies(req);
  return {
    access: bearerToken(req) ?? cookies[AT_COOKIE] ?? null,
    refresh: cookies[RT_COOKIE] ?? null,
  };
}

export async function requireUser(
  env: Env,
  req: Request,
): Promise<{ payload: { sub: string; email?: string; name?: string }; user: UserRow }> {
  const { access } = tokenFromRequest(req);
  if (!access) throw new ConnectError("unauthenticated", "missing access token");
  const payload = await verifyJwt(access, env.JWT_SECRET);
  if (!payload) throw new ConnectError("unauthenticated", "invalid or expired access token");
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(payload.sub).first<UserRow>();
  if (!user) throw new ConnectError("unauthenticated", "user no longer exists");
  return { payload, user };
}

// ------------------------------------------------------------------ cookie auto-refresh (v10)

export interface RotatedSession {
  access: string;
  refresh: string;
  secure: boolean;
}

/** Rotate a refresh token (shared by POST /api/refresh and the top-level
 *  OAuth connect routes). Returns null when the token is unknown/expired. */
async function rotateRefreshToken(env: Env, refresh: string, req: Request): Promise<{ user: UserRow; rotated: RotatedSession; sessionId: string } | null> {
  const hash = await sha256Hex(refresh);
  const row = await env.DB.prepare(
    "SELECT * FROM refresh_tokens WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?",
  )
    .bind(hash, Date.now())
    .first<{ id: string; user_id: string }>();
  if (!row) return null;
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(row.user_id).first<UserRow>();
  if (!user) return null;

  await env.DB.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE id = ?").bind(Date.now(), row.id).run();
  const newRefresh = randomToken(32);
  const newTokenId = uuid();
  await env.DB.prepare(
    "INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(newTokenId, user.id, await sha256Hex(newRefresh), Date.now() + RT_TTL_SECONDS * 1000, Date.now())
    .run();
  const ua = req.headers.get("user-agent") ?? "";
  const ip = req.headers.get("cf-connecting-ip") ?? "";
  await env.DB.prepare(
    `INSERT INTO sessions (id, user_id, ua, ip_hash, created_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET last_seen_at = excluded.last_seen_at, ua = excluded.ua`,
  )
    .bind(newTokenId, user.id, ua.slice(0, 200), await sha256Hex(`${env.JWT_SECRET}:ip:${ip}`), Date.now(), Date.now())
    .run()
    .catch(() => {
      /* pre-migration deploys have no sessions table — non-fatal */
    });
  const access = await signJwt({ sub: user.id, email: user.email, name: user.name }, env.JWT_SECRET, AT_TTL_SECONDS);
  return {
    user,
    rotated: { access, refresh: newRefresh, secure: new URL(req.url).protocol === "https:" },
    sessionId: newTokenId,
  };
}

/** requireUser with one built-in second chance: top-level navigations (the
 *  Drive/GitHub connect pages) carry no Bearer header, and the 15-minute
 *  access cookie is routinely expired by the time the user comes back from
 *  Google's consent screen. When the 30-day refresh cookie is still valid,
 *  rotate the session here instead of bouncing the user to the sign-in card. */
export async function requireUserAutoRefresh(
  env: Env,
  req: Request,
): Promise<{ payload: { sub: string; email?: string; name?: string }; user: UserRow; rotated: RotatedSession | null }> {
  try {
    const { payload, user } = await requireUser(env, req);
    return { payload, user, rotated: null };
  } catch {
    const refresh = tokenFromRequest(req).refresh;
    if (!refresh) throw new ConnectError("unauthenticated", "missing access token");
    const result = await rotateRefreshToken(env, refresh, req);
    if (!result) throw new ConnectError("unauthenticated", "invalid or expired access token");
    const payload = await verifyJwt(result.rotated.access, env.JWT_SECRET);
    return { payload: payload!, user: result.user, rotated: result.rotated };
  }
}

/** Set-Cookie headers that re-arm the browser session after a rotation. */
export function refreshedCookieHeaders(rotated: RotatedSession): string[] {
  return [
    cookie(AT_COOKIE, rotated.access, { maxAge: AT_TTL_SECONDS, path: "/", httpOnly: true, secure: rotated.secure, sameSite: "Lax" }),
    cookie(RT_COOKIE, rotated.refresh, { maxAge: RT_TTL_SECONDS, path: "/", httpOnly: true, secure: rotated.secure, sameSite: "Lax" }),
  ];
}

// GET /api/session — cookie- or bearer-authenticated; returns a fresh access
// token plus the profile list so the client can bootstrap immediately.
export async function handleSession(req: Request, env: Env): Promise<Response> {
  const { user } = await requireUser(env, req);
  const access = await signJwt({ sub: user.id, email: user.email, name: user.name }, env.JWT_SECRET, AT_TTL_SECONDS);
  // v53: accounts created before the default-profile fix get one here too.
  await ensureDefaultProfile(env, user);
  const profiles = await env.DB.prepare(
    "SELECT * FROM profiles WHERE user_id = ? ORDER BY created_at ASC",
  )
    .bind(user.id)
    .all();
  // v12 fix: sanitize like the RPC path (toProfileJSON) — the previous raw
  // SELECT * leaked pin_hash (PBKDF2 of the profile PIN) and rules_json to
  // every client on bootstrap, and its snake_case rows did not even match
  // the shape the web UI reads (isKid/pinLocked/kind).
  const sanitized = (profiles.results ?? []).map((p) => {
    const row = p as Record<string, unknown>;
    return {
      id: String(row.id),
      userId: String(row.user_id),
      name: String(row.name),
      avatar: String(row.avatar ?? ""),
      isKid: Number(row.is_kid ?? 0) === 1,
      kind: String(row.kind ?? "adult"),
      timezone: String(row.timezone ?? "UTC"),
      pinLocked: !!row.pin_hash,
      visibility: String(row.visibility ?? "private"),
      publicUsername: row.public_username ? String(row.public_username) : "",
      createdAt: Number(row.created_at ?? 0),
    };
  });
  return json({
    user: { ...toUser(user), isAdmin: await isDriveAdmin(env, user) },
    access_token: access,
    expires_in: AT_TTL_SECONDS,
    profiles: sanitized,
  });
}

// POST /api/refresh — rotates the refresh token, returns a new access token.
// Web clients send the niva_rt cookie; native clients (desktop/mobile) send
// the refresh token in the x-niva-refresh header (or as a Bearer token).
export async function handleRefresh(req: Request, env: Env): Promise<Response> {
  const cookieRefresh = tokenFromRequest(req).refresh;
  const refresh = cookieRefresh ?? req.headers.get("x-niva-refresh")?.trim() ?? bearerToken(req);
  if (!refresh) return json({ code: "unauthenticated", message: "missing refresh token" }, 401);

  const result = await rotateRefreshToken(env, refresh, req);
  if (!result) return json({ code: "unauthenticated", message: "invalid or expired refresh token" }, 401);
  const { user, rotated } = result;

  // Native clients carry no cookie jar and the old token is now revoked, so they
  // must receive the rotated refresh token in the body. Web clients keep it in
  // the HttpOnly cookie only (never exposed to page JS).
  const body: Record<string, unknown> = { user: toUser(user), access_token: rotated.access, expires_in: AT_TTL_SECONDS, session_id: result.sessionId };
  if (!cookieRefresh) body.refresh_token = rotated.refresh;
  // v12 fix: refreshedCookieHeaders returns a string[] — spreading it into the
  // headers object produced junk {0:…,1:…} headers and no set-cookie, so the
  // rotated cookies never reached the browser (the presented refresh token is
  // already revoked at this point). Append each cookie instead.
  const res = json(body, 200);
  for (const c of refreshedCookieHeaders(rotated)) res.headers.append("set-cookie", c);
  return res;
}

// POST /api/logout — revokes the presented refresh token and clears cookies.
// v16: native clients (desktop / Android) carry no cookie jar — the Rust core
// sends their rotating refresh token in the `x-niva-refresh` header (same
// convention as /api/refresh). Without this branch, a native logout NEVER
// revoked anything: the refresh token stayed valid for its full 30 days and
// the Settings "sessions" list showed dead devices as active.
export async function handleLogout(req: Request, env: Env): Promise<Response> {
  const { refresh: cookieRefresh } = tokenFromRequest(req);
  const refresh = cookieRefresh ?? req.headers.get("x-niva-refresh")?.trim() ?? bearerToken(req);
  if (refresh) {
    await env.DB.prepare(
      "UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL",
    )
      .bind(Date.now(), await sha256Hex(refresh))
      .run();
  }
  const secure = new URL(req.url).protocol === "https:";
  const headers = new Headers();
  headers.append("set-cookie", cookie(AT_COOKIE, "", { maxAge: 0, path: "/", httpOnly: true, secure, sameSite: "Lax" }));
  // v12 fix: the refresh cookie is set with path:/ (v10), so it must also be
  // CLEARED with path:/ — a Max-Age=0 cookie on path:/api deletes nothing.
  headers.append("set-cookie", cookie(RT_COOKIE, "", { maxAge: 0, path: "/", httpOnly: true, secure, sameSite: "Lax" }));
  return json({ ok: true }, 200, headers);
}
