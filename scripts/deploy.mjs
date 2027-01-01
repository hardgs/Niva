#!/usr/bin/env node
// Niva — one-command, fully automatic deploy (clone -> live).
//
//   npm run go            (or: node scripts/deploy.mjs)
//
// Idempotent: safe to re-run for every update. It never rotates secrets that
// already exist, so users are not logged out by a redeploy.
//
// Steps: deps -> Cloudflare auth -> D1 -> migrations -> deploy ->
//        secrets -> GitHub runner wiring (if `gh` is logged in) -> health check.
//
// Optional inputs (env vars or a git-ignored `.env.deploy` file, KEY=VALUE):
//   CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID   skip the browser login
//   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET       Google click-auth
//   GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET       GitHub click-auth
//   ADMIN_EMAIL                                   library owner (may connect Google Drive)
//   GHA_TOKEN                                     dispatch jobs to GitHub Actions
//   OMDB_API_KEY                                  optional OMDb fallback (MPAA, legacy fingerprints)
//   TMDB_API_READ_ACCESS_TOKEN                    v49 PRIMARY metadata (Bearer token)
//   TMDB_API_KEY                                  v49 PRIMARY metadata (v3 API key, alternative)
// Flags: --rotate-internal   regenerate INTERNAL_HMAC_SECRET (Worker + GitHub)

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BACKEND = join(ROOT, "backend");
const WIN = process.platform === "win32";
const ROTATE = process.argv.includes("--rotate-internal");

const c = (n, s) => (process.stdout.isTTY ? `\x1b[${n}m${s}\x1b[0m` : s);
const say = (s) => console.log(c("36;1", `\n> ${s}`));
const ok = (s) => console.log(c("32", `  ok: ${s}`));
const warn = (s) => console.log(c("33", `  !: ${s}`));
const die = (s) => {
  console.error(c("31", `\n  error: ${s}`));
  process.exit(1);
};

// Load optional .env.deploy (never overrides real env vars).
// v17: inline `#`/`//` comments after UNQUOTED values are stripped —
// `ADMIN_EMAIL=you@gmail.com   # the owner` used to load the WHOLE line as
// the value, including the comment text (the v16 ADMIN_EMAIL mismatch).
// Quoted values keep everything between the quotes.
const envFile = join(ROOT, ".env.deploy");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) {
      const q = /^(['"])([\s\S]*)\1$/.exec(m[2]);
      process.env[m[1]] = q ? q[2] : m[2].replace(/\s+(#|\/\/).*$/, "").trim();
    }
  }
}

// OMDb key may also live in backend/.dev.vars (local dev): reuse it on deploy.
const devVars = join(BACKEND, ".dev.vars");
if (!process.env.OMDB_API_KEY && existsSync(devVars)) {
  const m = readFileSync(devVars, "utf8").match(/^\s*OMDB_API_KEY\s*=\s*(.*?)\s*$/m);
  if (m) process.env.OMDB_API_KEY = m[1].replace(/^["']|["']$/g, "");
}
// TMDB v3 key may also live in backend/.dev.vars (local dev): reuse it on deploy.
if (!process.env.TMDB_API_KEY && existsSync(devVars)) {
  const m = readFileSync(devVars, "utf8").match(/^\s*TMDB_API_KEY\s*=\s*(.*?)\s*$/m);
  if (m) process.env.TMDB_API_KEY = m[1].replace(/^["']|["']$/g, "");
}

// v49 FIX (DEP0190): spawning with `shell: true` AND an args array is
// deprecated (Node warns "arguments are not escaped, only concatenated") and
// breaks on any argument containing spaces. On Windows (where npx is a
// .cmd and cannot be spawned without a shell since CVE-2024-27980) we now
// build ONE correctly quoted command string; everywhere else the args are
// passed as an array with the shell OFF.
function winQuote(arg) {
  if (arg === "") return '""';
  if (!/[\s"&|<>^%!,;]/.test(arg)) return arg;
  // Standard Windows argument quoting: double internal backslashes before
  // quotes, escape the quotes, double a trailing backslash run.
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
}
function winCommandLine(cmd, args) {
  return [cmd, ...args].map(winQuote).join(" ");
}

function run(cmd, args, { cwd = ROOT, input, inherit = false, env } = {}) {
  const r = WIN
    ? spawnSync(winCommandLine(cmd, args), {
        cwd,
        input,
        encoding: "utf8",
        shell: true,
        env: { ...process.env, ...env },
        stdio: inherit ? "inherit" : ["pipe", "pipe", "pipe"],
        maxBuffer: 32 * 1024 * 1024,
      })
    : spawnSync(cmd, args, {
        cwd,
        input,
        encoding: "utf8",
        env: { ...process.env, ...env },
        stdio: inherit ? "inherit" : ["pipe", "pipe", "pipe"],
        maxBuffer: 32 * 1024 * 1024,
      });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`, status: r.status };
}
const wr = (args, opts) => run("npx", ["--yes", "wrangler", ...args], { cwd: BACKEND, ...opts });

// ---------------------------------------------------------------- 0. checks
const major = Number(process.versions.node.split(".")[0]);
if (major < 20) die(`Node.js 20+ required, found ${process.version}`);

// ---------------------------------------------------------------- 1. deps
say("Installing dependencies");
if (!existsSync(join(ROOT, "node_modules"))) {
  const lock = existsSync(join(ROOT, "package-lock.json"));
  const r = run("npm", [lock ? "ci" : "install", "--no-audit", "--no-fund"], { inherit: true });
  if (!r.ok) die("npm install failed");
}
ok("dependencies ready");

// ---------------------------------------------------------------- 2. auth
say("Cloudflare authentication");
const who = wr(["whoami"]);
if (who.ok && /logged in|associated with/i.test(who.out)) {
  ok("already authenticated");
} else if (process.env.CLOUDFLARE_API_TOKEN) {
  die("CLOUDFLARE_API_TOKEN is set but wrangler rejected it — check the token has Workers and D1 edit permissions");
} else {
  console.log("  a browser window will open — approve the login once…");
  if (!wr(["login"], { inherit: true }).ok) die("wrangler login failed");
  ok("logged in");
}

// ---------------------------------------------------------------- 3. D1
say("Provisioning D1 database (idempotent)");
if (!run("node", [join("scripts", "provision.mjs")], { inherit: true }).ok) die("provisioning failed");

// ---------------------------------------------------------------- 4. migrations
say("Applying database migrations");
const mig = wr(["d1", "migrations", "apply", "niva-db", "--remote"], { input: "y\n" });
if (!mig.ok) {
  console.log(mig.out);
  die("migrations failed");
}
ok("schema up to date");

// ---------------------------------------------------------------- 5. repo name (for job runners)
function detectRepo() {
  if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
  const gh = run("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"]);
  if (gh.ok && /^[\w.-]+\/[\w.-]+$/.test(gh.out.trim())) return gh.out.trim();
  const git = run("git", ["remote", "get-url", "origin"]);
  const m = git.ok && git.out.trim().match(/github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/);
  return m ? m[1] : "";
}
const repo = detectRepo();

// ---------------------------------------------------------------- 6. deploy
say("Deploying the Worker (website + API)");
run("node", [join("scripts", "sync-ui.mjs")], { cwd: BACKEND, inherit: true });
const deployArgs = ["deploy"];
if (repo) deployArgs.push("--var", `github_repo:${repo}`);
const dep = wr(deployArgs);
console.log(dep.out.split("\n").slice(-12).join("\n"));
if (!dep.ok) {
  if (/workers\.dev subdomain/i.test(dep.out)) {
    die("No workers.dev subdomain yet. Open https://dash.cloudflare.com → Workers & Pages once to pick one, then re-run.");
  }
  die("deploy failed — see output above");
}
const URL_ = (dep.out.match(/https:\/\/[a-zA-Z0-9.-]+\.workers\.dev/) || [])[0] || "";
if (!URL_) die("deployed, but could not detect the workers.dev URL");
ok(`live at ${URL_}`);

// ---------------------------------------------------------------- 7. secrets
say("Syncing secrets (existing ones are kept)");
const secretEnv = {};
const listed = wr(["secret", "list", "--format", "json"]);
let have = new Set();
try {
  have = new Set(JSON.parse(listed.out.slice(listed.out.indexOf("["))).map((s) => s.name));
} catch {
  /* push-secrets falls back to its own detection */
}
let newInternal = "";
if (ROTATE || !have.has("INTERNAL_HMAC_SECRET")) {
  newInternal = randomBytes(32).toString("hex"); // known value => can be shared with GitHub runners
  secretEnv.INTERNAL_HMAC_SECRET = newInternal;
}
if (!run("node", [join("scripts", "push-secrets.mjs")], { inherit: true, env: secretEnv }).ok) {
  die("secret sync failed");
}

// ---------------------------------------------------------------- 8. GitHub runners
say("Wiring GitHub Actions job runners");
const ghOk = run("gh", ["auth", "status"]).ok && !!repo;
if (!ghOk) {
  warn("GitHub CLI (`gh`) not logged in — skipping. Optional; only needed for acquire/subtitle jobs.");
} else {
  const setGh = (name, value) =>
    run("gh", ["secret", "set", name, "--repo", repo], { input: value }).ok
      ? ok(`GitHub secret ${name} set on ${repo}`)
      : warn(`could not set GitHub secret ${name}`);
  setGh("NIVA_WORKER_URL", URL_);
  if (newInternal) {
    setGh("INTERNAL_HMAC_SECRET", newInternal);
  } else {
    const names = run("gh", ["secret", "list", "--repo", repo, "--json", "name", "-q", ".[].name"]).out;
    if (!/INTERNAL_HMAC_SECRET/.test(names)) {
      warn("Worker already has INTERNAL_HMAC_SECRET but GitHub does not (secrets can't be read back).");
      warn("Run `npm run go -- --rotate-internal` once to sync both sides.");
    }
  }
  // Keep CI auto-deploy working if a token was provided.
  if (process.env.CLOUDFLARE_API_TOKEN) setGh("CLOUDFLARE_API_TOKEN", process.env.CLOUDFLARE_API_TOKEN);
}

// ---------------------------------------------------------------- 9. verify
say("Health check");
let healthy = false;
for (let i = 0; i < 8 && !healthy; i++) {
  try {
    const res = await fetch(`${URL_}/healthz`);
    healthy = res.ok && /"ok"/.test(await res.text());
  } catch {
    /* retry */
  }
  if (!healthy) await new Promise((r) => setTimeout(r, 2500));
}
healthy ? ok(`${URL_}/healthz responds`) : warn("health check not answering yet — propagation can take a minute");

// ---------------------------------------------------------------- summary
const haveOAuth = (p) => have.has(`${p}_CLIENT_ID`) || !!process.env[`${p}_CLIENT_ID`];
console.log(`\n${c("32;1", `Niva is live: ${URL_}`)}\n`);
if (!haveOAuth("GOOGLE") || !haveOAuth("GITHUB")) {
  console.log("  Service connects: provider dashboards can't be created by script. One-time step:");
  console.log(`    Google redirect URI:   ${URL_}/auth/drive/callback   (per-user Drive storage)`);
  console.log(`    GitHub callback URL:   ${URL_}/auth/github/connect/callback   (runners)`);
  console.log("    (No login OAuth: the platform sign-in is username + password.)");
  console.log("    then put the client id/secret in .env.deploy and re-run `npm run go`.\n");
}
console.log("  Storage = every user's own Google Drive (v17 — nothing shared). After the OAuth step above:");
console.log(`    each account signs in at ${URL_}, opens Settings and presses`);
console.log(`    "Connect to Google" — media lands in THEIR Drive's "Niva Media" folder.`);
console.log("    Google Cloud console -> OAuth consent screen -> set to \"In production\"");
console.log("    (in Testing mode Google expires each Drive login every 7 days).\n");
