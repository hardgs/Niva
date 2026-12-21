// Service connect — OAuth against official provider pages, per account.
//
// Niva's product model (v6): the platform login is username + password ONLY
// (backend/src/api/credentials.ts). Google / GitHub are never login providers.
// They appear exclusively as one-click "Connect to …" buttons in Settings:
//
//   Connect to Google  -> /auth/drive            (Drive storage, drive.file)
//   Connect to GitHub  -> /auth/github/connect   (runner token, repo scope)
//
// Flow (GitHub runners):
//   Settings button -> GET /auth/github/connect      (requires a Niva session)
//                   -> 302 github.com/login/oauth/authorize + state cookie
//                   -> GET /auth/github/connect/callback?code&state
//                   -> code exchange -> access token sealed AES-GCM per user
//                   -> 302 /#/settings?connected=github
// The sealed token is what jobs/dispatch uses for repository_dispatch, so no
// user ever hand-makes a PAT (GHA_TOKEN stays as a deploy-level fallback).

import { cookie, parseCookies, randomHex } from "../util";
import type { Env } from "../env";
import { json } from "../http";
import { requireUser, requireUserAutoRefresh, refreshedCookieHeaders, type RotatedSession } from "./session";
import { consumeConnectTicket, issueConnectTicket } from "./connect-tickets";
import { sealSecret, driveRefreshKey, legacyDriveOwnerId } from "../drive";
import { kvGet, kvPut, kvDel } from "../lib/kv";

const STATE_COOKIE = "niva_gh_state";
const STATE_TTL = 600; // 10 minutes
const AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const TOKEN_URL = "https://github.com/login/oauth/access_token";
// `repo` covers repository_dispatch + reading workflow status. Nothing more.
const RUNNER_SCOPE = "repo";

/** kv record shape for the per-account GitHub runner token. */
export interface GithubRunnerSecret {
  sealed: string; // AES-256-GCM sealed access token (drive sealSecret format)
  login: string; // github account name, shown in Settings
  last4: string; // last 4 chars, shown in Settings
  connectedAt: number;
}

export function githubRunnerKey(userId: string): string {
  return `v1:github_runner:${userId}`;
}

export async function getGithubRunnerToken(env: Env, userId: string): Promise<string | null> {
  const rec = await kvGet<GithubRunnerSecret>(env, githubRunnerKey(userId));
  if (!rec?.sealed) return null;
  try {
    return await sealOpen(env, rec.sealed);
  } catch {
    return null; // JWT_SECRET changed — the user simply reconnects
  }
}

async function sealOpen(env: Env, sealed: string): Promise<string> {
  const { openSecret } = await import("../drive");
  return openSecret(env.JWT_SECRET, sealed);
}

// ------------------------------------------------------------------ connect

/** GET /auth/github/connect — must already hold a Niva session (web cookie or
 *  Bearer) OR a one-time connect ticket (v16): the native apps open this URL
 *  in the system browser with `?ticket=<id>` because they hold no cookies
 *  (see auth/connect-tickets.ts). Opens GitHub's official authorize page; no
 *  tokens are hand-made.
 *
 *  v19: the web-cookie path now uses requireUserAutoRefresh, same as the Drive
 *  flow — the 15-minute access cookie is routinely stale when a tab has been
 *  open for a while (the web app only rotates at boot), and the old plain
 *  requireUser turned that into a `sign_in_first` bounce straight back to the
 *  home page. With a valid 30-day refresh cookie the session is rotated right
 *  here and the re-armed cookies ride along on the GitHub 302. */
export async function beginGithubConnect(req: Request, env: Env, url: URL): Promise<Response> {
  let userId: string;
  let rotated: RotatedSession | null = null;
  const ticket = url.searchParams.get("ticket") ?? "";
  if (ticket) {
    // One-time, service-bound, 10-minute ticket from the native app.
    const user = await consumeConnectTicket(env, ticket, "github");
    if (!user) {
      return new Response(null, {
        status: 302,
        headers: { location: `${url.origin}/#/settings?connect_error=ticket_expired` },
      });
    }
    userId = user.id;
  } else {
    try {
      const auth = await requireUserAutoRefresh(env, req);
      userId = auth.user.id;
      rotated = auth.rotated;
    } catch {
      // Not signed in (or the refresh cookie is gone too). v19: bounce to the
      // sign-in card with `next` — after signing in the SPA continues straight
      // into the GitHub connect instead of dumping the user on the home page.
      return new Response(null, {
        status: 302,
        headers: { location: `${url.origin}/#/auth?error=sign_in_first&next=/auth/github/connect`, "cache-control": "no-store" },
      });
    }
  }
  if (!env.GITHUB_CLIENT_ID) {
    return new Response(null, {
      status: 302,
      headers: { location: `${url.origin}/#/settings?connect_error=github_not_configured` },
    });
  }
  const state = randomHex(16);
  const authorize = new URL(AUTHORIZE_URL);
  authorize.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  authorize.searchParams.set("redirect_uri", `${url.origin}/auth/github/connect/callback`);
  authorize.searchParams.set("scope", RUNNER_SCOPE);
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("allow_signup", "true");
  const res = new Response(null, {
    status: 302,
    headers: {
      location: authorize.toString(),
      "set-cookie": cookie(STATE_COOKIE, `${state}.${userId}`, {
        maxAge: STATE_TTL,
        path: "/",
        httpOnly: true,
        secure: url.protocol === "https:",
        sameSite: "Lax",
      }),
      "cache-control": "no-store",
    },
  });
  // v19: re-arm the (possibly rotated) browser session on the way out.
  for (const c of rotated ? refreshedCookieHeaders(rotated) : []) res.headers.append("set-cookie", c);
  return res;
}

/** GET /auth/github/connect/callback — exchanges the code, seals the runner
 *  token into D1 under the connecting account, and returns to Settings. */
export async function githubConnectCallback(req: Request, env: Env, url: URL): Promise<Response> {
  const back = (params: string): Response =>
    new Response(null, {
      status: 302,
      headers: { location: `${url.origin}/#/settings?${params}`, "cache-control": "no-store" },
    });

  const stateParam = url.searchParams.get("state") ?? "";
  const cookies = parseCookies(req);
  const [expectedState, userId] = (cookies[STATE_COOKIE] ?? "").split(".");
  if (!expectedState || !stateParam || !timingSafeEq(expectedState, stateParam) || !userId) {
    return back("connect_error=state_mismatch");
  }
  const providerError = url.searchParams.get("error");
  if (providerError) return back(`connect_error=${encodeURIComponent(providerError)}`);
  const code = url.searchParams.get("code");
  if (!code) return back("connect_error=missing_code");

  const tokenRes = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      code,
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      redirect_uri: `${url.origin}/auth/github/connect/callback`,
    }),
  });
  const tok = (await tokenRes.json().catch(() => ({}))) as { access_token?: string; error?: string };
  if (!tokenRes.ok || !tok.access_token) return back(`connect_error=exchange_failed`);

  // Verify the token and capture the account name for the Settings UI.
  const verifyRes = await fetch("https://api.github.com/user", {
    headers: { authorization: `Bearer ${tok.access_token}`, accept: "application/vnd.github+json", "user-agent": "niva-worker" },
  });
  if (!verifyRes.ok) return back("connect_error=verify_failed");
  const ghUser = (await verifyRes.json().catch(() => ({}))) as { login?: string };

  const rec: GithubRunnerSecret = {
    sealed: await sealSecret(env.JWT_SECRET, tok.access_token),
    login: ghUser.login ?? "github",
    last4: tok.access_token.slice(-4),
    connectedAt: Date.now(),
  };
  await kvPut(env, githubRunnerKey(userId), rec);
  return back("connected=github");
}

/** POST /api/connect/ticket { service } → { url } — one-time, 10-minute OAuth
 *  connect ticket (v16). Native apps call this through the core (Bearer
 *  auth, which they always have) and then open the returned URL in the
 *  system browser, where no Niva cookies exist. */
export async function handleConnectTicket(req: Request, env: Env, url: URL): Promise<Response> {
  const { user } = await requireUser(env, req);
  const body = (await req.json().catch(() => ({}))) as { service?: unknown };
  const service = String(body.service ?? "");
  if (service !== "github" && service !== "drive") {
    return json({ code: "invalid_argument", message: "service must be \"github\" or \"drive\"" }, 400);
  }
  const out = await issueConnectTicket(env, user, service, url.origin);
  return json(out, 200, { "cache-control": "no-store" });
}

// ------------------------------------------------------------------ status

/** GET /api/connect — Settings surface: which services THIS account has
 *  connected. v17: storage (Drive) is PER USER, exactly like the GitHub
 *  runner token — every account connects and disconnects its own Drive.
 *  `configured` tells the UI whether the server even has the OAuth client
 *  credentials (.env.deploy → npm run go → worker secrets); without them
 *  the Connect buttons can only ever bounce, so the UI explains instead. */
export async function handleConnectStatus(req: Request, env: Env): Promise<Response> {
  const { user } = await requireUser(env, req);
  const driveConfigured = !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
  let driveConnected = (await kvGet<string>(env, driveRefreshKey(user.id))) !== null;
  if (!driveConnected && (await legacyDriveOwnerId(env)) === user.id) {
    // pre-v17 library: the flat `drive_refresh_token` key belongs to the
    // first account — only that account reports it as its own connection.
    driveConnected = (await kvGet<string>(env, "drive_refresh_token")) !== null;
  }
  const gh = await kvGet<GithubRunnerSecret>(env, githubRunnerKey(user.id));
  const githubConfigured = !!env.GITHUB_CLIENT_ID;
  return json(
    {
      drive: { connected: driveConnected, configured: driveConfigured },
      github: gh
        ? { connected: true, login: gh.login, last4: gh.last4, connectedAt: gh.connectedAt, configured: githubConfigured }
        : { connected: false, configured: githubConfigured },
    },
    200,
    { "cache-control": "no-store" },
  );
}

/** POST /api/connect/github/disconnect — forget this account's runner token. */
export async function handleGithubDisconnect(req: Request, env: Env): Promise<Response> {
  const { user } = await requireUser(env, req);
  await kvDel(env, githubRunnerKey(user.id));
  return json({ ok: true });
}

function timingSafeEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
