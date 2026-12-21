#!/usr/bin/env node
// Syncs secrets into the Worker via `wrangler secret put`.
//
// - JWT_SECRET / STREAM_HMAC_SECRET / INTERNAL_HMAC_SECRET: taken from the
//   environment when provided; otherwise auto-generated ONCE (first deploy)
//   and left untouched afterwards, so sessions are never rotated by accident.
// - OAuth client ids/secrets and GHA_TOKEN are optional — they are only set
//   when present in the environment.
//
// Requires the Worker to exist (run after `wrangler deploy`).

import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const BACKEND = fileURLToPath(new URL("../backend/", import.meta.url));
// GitHub forbids repo secrets starting with GITHUB_, so CI passes GH_OAUTH_*.
for (const k of ["CLIENT_ID", "CLIENT_SECRET"]) {
  process.env[`GITHUB_${k}`] ||= process.env[`GH_OAUTH_${k}`] || "";
}
const AUTO_GENERATE = ["JWT_SECRET", "STREAM_HMAC_SECRET", "INTERNAL_HMAC_SECRET"];
const OPTIONAL = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
  "GHA_TOKEN",
  "OMDB_API_KEY",
  "ADMIN_EMAIL", // library owner who may connect Google Drive (default: first user to sign in)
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
