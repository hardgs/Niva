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
  repo?: string; // per-account runner repository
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
      drive: { connected: driveConnected, configured: driveConfigured, templateId: env.gas_template_id || null },
      github: gh
        ? { connected: true, repo: gh.repo, login: gh.login, last4: gh.last4, connectedAt: gh.connectedAt, configured: githubConfigured }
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

/** POST /api/connect/github/token - this account's own token + runner repo. */
export async function handleGithubToken(req: Request, env: Env): Promise<Response> {
  const { user } = await requireUser(env, req);
  const b = (await req.json().catch(() => ({}))) as { token?: string; repo?: string };
  const token = String(b.token ?? "").trim();
  const repo = String(b.repo ?? "").trim().replace(/^https:\/\/github\.com\//, "").replace(/(\.git)?\/?$/, "");
  const bad = (message: string) => json({ code: "invalid_argument", message }, 400);
  if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return bad("Enter a token and a repository as owner/name");
  const res = await fetch(`https://api.github.com/repos/${repo}`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "niva-worker" },
  });
  if (!res.ok) return bad(`GitHub could not open ${repo} with this token (HTTP ${res.status})`);
  const info = (await res.json()) as { owner?: { login?: string }; permissions?: { push?: boolean } };
  if (!info.permissions?.push) return bad("This token's account cannot write to that repository");
  const rec: GithubRunnerSecret = {
    sealed: await sealSecret(env.JWT_SECRET, token),
    login: info.owner?.login ?? "github",
    last4: token.slice(-4),
    connectedAt: Date.now(),
    repo,
  };
  await kvPut(env, githubRunnerKey(user.id), rec);
  return json({ ok: true });
}

export async function getGithubRunnerRepo(env: Env, userId: string): Promise<string | null> {
  return (await kvGet<GithubRunnerSecret>(env, githubRunnerKey(userId)))?.repo ?? null;
}
