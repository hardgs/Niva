#!/usr/bin/env node
// Syncs secrets into the Worker via `wrangler secret put`.
//
// - Reads the git-ignored ROOT/.env.deploy itself (v16) — the same file
//   `npm run go` (scripts/deploy.mjs) reads — so BOTH deploy paths share one
//   source of truth. Real environment variables still win over the file.
// - JWT_SECRET / STREAM_HMAC_SECRET / INTERNAL_HMAC_SECRET / KEYS_SECRET:
//   taken from the environment (or .env.deploy) when provided; otherwise
//   auto-generated ONCE (first deploy) and left untouched afterwards, so
//   sessions and stored API keys are never rotated by accident. (v16:
//   KEYS_SECRET joined the auto-generated set — /api/keys 500s without it.)
// - OAuth ids/secrets, metadata keys and integrations are optional — they
//   are only set when present.
//
// Requires the Worker to exist (run after `wrangler deploy`).

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BACKEND = join(ROOT, "backend");

// v16: load the optional .env.deploy (never overrides real env vars). This is
// THE fix for "I put my API keys in .env.deploy and nothing happened": the
// GitHub Actions deploy never saw that file (it is git-ignored), and even
// local `npm run go` only forwarded a short list of names to this script.
// v17: unquoted values lose trailing `#`/`//` comments (quoted ones don't).
const envFile = join(ROOT, ".env.deploy");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) {
      const q = /^(['"])([\s\S]*)\1$/.exec(m[2]);
      process.env[m[1]] = q ? q[2] : m[2].replace(/\s+(#|\/\/).*$/, "").trim();
    }
  }
  console.log("loaded optional secrets from .env.deploy");
}

// GitHub forbids repo secrets starting with GITHUB_, so CI passes GH_OAUTH_*.
for (const k of ["CLIENT_ID", "CLIENT_SECRET"]) {
  process.env[`GITHUB_${k}`] ||= process.env[`GH_OAUTH_${k}`] || "";
}
const AUTO_GENERATE = ["JWT_SECRET", "STREAM_HMAC_SECRET", "INTERNAL_HMAC_SECRET", "KEYS_SECRET"];
const OPTIONAL = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
  "GHA_TOKEN",
  "TMDB_API_READ_ACCESS_TOKEN", // v49 — primary metadata provider (Bearer token)
  "TMDB_API_KEY", // v49 — primary metadata provider (v3 API key, alternative to read access token)
  "OMDB_API_KEY",
  "ADMIN_EMAIL", // library owner who may connect Google Drive (default: first user to sign in)
  "ALLOW_SIGNUP", // "true" opens username/password sign-up until the admin picks a mode in the dashboard
  "SIMKL_CLIENT_ID", // Coming Soon / New this week shelves for followed series
  "TRAKT_CLIENT_ID", // worldwide movie premieres in "Coming worldwide" + Trakt sync
  "TRAKT_CLIENT_SECRET",
  "NEWZNAB_URL", // Usenet indexer (search only; download creds stay on the runners)
  "NEWZNAB_API_KEY",
  "ADMIN_TOKEN", // /api/ops/* + /api/admin/* scripts access
  "DEFAULT_DOWNLOAD_QUOTA_BYTES",
];

function wranglerOut(args) {
  try {
    return execFileSync("npx", ["wrangler", ...args], {
      cwd: BACKEND,
      shell: process.platform === "win32",
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err) {
    return String(err.stdout || "") + String(err.stderr || "");
  }
}

const existing = new Set();
try {
  const raw = wranglerOut(["secret", "list", "--json"]);
  const arr = JSON.parse(raw);
  for (const s of Array.isArray(arr) ? arr : []) existing.add(s.name ?? String(s));
} catch {
  for (const m of wranglerOut(["secret", "list"]).matchAll(/([A-Z][A-Z0-9_]{2,})/g)) {
    existing.add(m[1]);
  }
}

function putSecret(name, value) {
  const res = spawnSync("npx", ["wrangler", "secret", "put", name], {
    cwd: BACKEND,
    shell: process.platform === "win32",
    input: `${value}\n`,
    encoding: "utf8",
  });
  if (res.status === 0) {
    console.log(`set: secret ${name}`);
  } else {
    console.error(`FAILED: secret ${name}`);
    console.error(String(res.stderr || res.stdout || ""));
    process.exitCode = 1;
  }
}

for (const name of AUTO_GENERATE) {
  const provided = process.env[name] || "";
  if (provided) {
    putSecret(name, provided);
    continue;
  }
  if (existing.has(name)) {
    console.log(`skip ${name}: already stored on the Worker`);
    continue;
  }
  console.log(`generating ${name} (not provided, not set yet)`);
  putSecret(name, randomBytes(32).toString("hex"));
}

// GitHub Actions forbids repository secrets named GITHUB_*, so CI passes the
// GitHub OAuth app credentials as GH_OAUTH_CLIENT_ID / GH_OAUTH_CLIENT_SECRET.
const ALIAS = { GITHUB_CLIENT_ID: "GH_OAUTH_CLIENT_ID", GITHUB_CLIENT_SECRET: "GH_OAUTH_CLIENT_SECRET" };

for (const name of OPTIONAL) {
  const value = process.env[name] || process.env[ALIAS[name] ?? ""] || "";
  if (!value) {
    console.log(`skip ${name}: optional, not provided`);
    continue;
  }
  putSecret(name, value);
}

console.log("secret sync done");
