// Click-auth OAuth for Google and GitHub.
//
// Flow (web):
//   UI button -> GET /auth/{provider}
//              -> 302 to provider authorize URL + HttpOnly state cookie
//              -> provider -> GET /auth/{provider}/callback?code&state
//              -> code exchange, profile fetch, D1 upsert
//              -> 302 to /#/auth with niva_at / niva_rt cookies set
//   The web client then reads GET /api/session (cookie-authenticated) and
//   holds the access token for Bearer calls.
//
// Flow (device/clients):
//   GET /auth/{provider}?flow=device -> callback returns the tokens on
//   /device.html for copy-paste (desktop/mobile apps come in later phases).

import { cookie, parseCookies, randomHex } from "../util";
import type { Env, UserRow } from "../env";
import { issueSessionResponse } from "./session";

export type Provider = "google" | "github";

const STATE_COOKIE = "niva_oauth_state";
const STATE_TTL = 600; // 10 minutes

function authorizeUrl(provider: Provider, env: Env, origin: string, state: string): string {
  const u = new URL(
    provider === "google"
      ? "https://accounts.google.com/o/oauth2/v2/auth"
      : "https://github.com/login/oauth/authorize",
  );
  u.searchParams.set("client_id", provider === "google" ? env.GOOGLE_CLIENT_ID : env.GITHUB_CLIENT_ID);
  u.searchParams.set("redirect_uri", `${origin}/auth/${provider}/callback`);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", provider === "google" ? "openid email profile" : "read:user user:email");
  u.searchParams.set("state", state);
  if (provider === "google") u.searchParams.set("prompt", "select_account");
  return u.toString();
}

export function beginOAuth(provider: Provider, env: Env, url: URL): Response {
  const flow = url.searchParams.get("flow") === "device" ? "device" : "web";
  const state = `${randomHex(16)}.${flow}`;
  const secure = url.protocol === "https:";
  const res = new Response(null, {
    status: 302,
    headers: {
      location: authorizeUrl(provider, env, url.origin, state.split(".")[0]),
      "set-cookie": cookie(STATE_COOKIE, state, {
        maxAge: STATE_TTL,
        path: "/",
        httpOnly: true,
        secure,
        sameSite: "Lax",
      }),
      "cache-control": "no-store",
    },
  });
  return res;
}

interface OAuthProfile {
  providerUid: string;
  email: string;
  name: string;
  avatar: string;
}

async function exchangeGoogle(env: Env, redirectUri: string, code: string): Promise<OAuthProfile> {
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });
  if (!tokenRes.ok) throw new Error(`google token exchange failed (${tokenRes.status})`);
  const tok = (await tokenRes.json()) as { access_token?: string };
  if (!tok.access_token) throw new Error("google token response missing access_token");

  const uiRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { authorization: `Bearer ${tok.access_token}` },
  });
  if (!uiRes.ok) throw new Error(`google userinfo failed (${uiRes.status})`);
  const p = (await uiRes.json()) as { sub: string; email?: string; name?: string; picture?: string };
  if (!p.email) throw new Error("google profile missing email");
  return { providerUid: p.sub, email: p.email, name: p.name || p.email, avatar: p.picture ?? "" };
}

async function exchangeGitHub(env: Env, redirectUri: string, code: string): Promise<OAuthProfile> {
  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      code,
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      redirect_uri: redirectUri,
    }),
  });
  if (!tokenRes.ok) throw new Error(`github token exchange failed (${tokenRes.status})`);
  const tok = (await tokenRes.json()) as { access_token?: string };
  if (!tok.access_token) throw new Error("github token response missing access_token");

  const headers = {
    authorization: `Bearer ${tok.access_token}`,
    accept: "application/vnd.github+json",
    "user-agent": "niva-worker",
  };
  const userRes = await fetch("https://api.github.com/user", { headers });
  if (!userRes.ok) throw new Error(`github user fetch failed (${userRes.status})`);
  const u = (await userRes.json()) as {
    id: number;
    login: string;
    name?: string;
    email?: string;
    avatar_url?: string;
  };

  let email = u.email ?? "";
  if (!email) {
    const emailRes = await fetch("https://api.github.com/user/emails", { headers });
    if (emailRes.ok) {
      const emails = (await emailRes.json()) as { email: string; primary: boolean; verified: boolean }[];
      const primary = emails.find((e) => e.primary && e.verified) ?? emails[0];
      email = primary?.email ?? `${u.login}@users.noreply.github.com`;
    } else {
      email = `${u.login}@users.noreply.github.com`;
    }
  }
  return { providerUid: String(u.id), email, name: u.name || u.login, avatar: u.avatar_url ?? "" };
}

function redirectError(origin: string, reason: string): Response {
  return new Response(null, {
    status: 302,
    headers: { location: `${origin}/#/auth?error=${encodeURIComponent(reason)}` },
  });
}

async function upsertUser(env: Env, provider: Provider, profile: OAuthProfile): Promise<UserRow> {
  const now = Date.now();

  const byProvider = await env.DB.prepare(
    "SELECT * FROM users WHERE provider = ? AND provider_uid = ?",
  )
    .bind(provider, profile.providerUid)
    .first<UserRow>();
  if (byProvider) {
    await env.DB.prepare(
      "UPDATE users SET email = ?, name = ?, avatar_url = ?, last_login_at = ? WHERE id = ?",
    )
      .bind(profile.email, profile.name, profile.avatar, now, byProvider.id)
      .run();
    return { ...byProvider, email: profile.email, name: profile.name, avatar_url: profile.avatar, last_login_at: now };
  }

  // One account per email, regardless of the provider used to sign in.
  const byEmail = await env.DB.prepare("SELECT * FROM users WHERE email = ?")
    .bind(profile.email)
    .first<UserRow>();
  if (byEmail) {
    await env.DB.prepare("UPDATE users SET last_login_at = ?, name = ?, avatar_url = ? WHERE id = ?")
      .bind(now, profile.name, profile.avatar, byEmail.id)
      .run();
    return { ...byEmail, name: profile.name, avatar_url: profile.avatar, last_login_at: now };
  }

  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO users (id, provider, provider_uid, email, name, avatar_url, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(id, provider, profile.providerUid, profile.email, profile.name, profile.avatar, now, now)
    .run();
  return {
    id,
    provider,
    provider_uid: profile.providerUid,
    email: profile.email,
    name: profile.name,
    avatar_url: profile.avatar,
    created_at: now,
    last_login_at: now,
  };
}

export async function oauthCallback(
  provider: Provider,
  req: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  const origin = url.origin;
  const stateParam = url.searchParams.get("state") ?? "";
  const cookies = parseCookies(req);
  const [expectedState, flow] = (cookies[STATE_COOKIE] ?? "").split(".");
  if (!expectedState || !stateParam || !timingSafeState(expectedState, stateParam)) {
    return redirectError(origin, "state_mismatch");
  }
  const providerError = url.searchParams.get("error");
  if (providerError) return redirectError(origin, providerError);
  const code = url.searchParams.get("code");
  if (!code) return redirectError(origin, "missing_code");

  const redirectUri = `${origin}/auth/${provider}/callback`;
  const profile =
    provider === "google" ? await exchangeGoogle(env, redirectUri, code) : await exchangeGitHub(env, redirectUri, code);
  const user = await upsertUser(env, provider, profile);

  const secure = url.protocol === "https:";
  return issueSessionResponse(env, user, flow === "device" ? "device" : "web", origin, secure);
}

function timingSafeState(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
