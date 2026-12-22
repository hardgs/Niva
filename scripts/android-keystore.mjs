#!/usr/bin/env node
// One-time: create an Android signing key so every CI / release APK is signed
// with the same key (installable as updates). Works on Windows / macOS / Linux.
//
// Two ways to run:
//
//   1) Full automatic (needs the GitHub CLI, logged in, and your repo):
//        gh auth login                     (install: winget install GitHub.cli)
//        node scripts/android-keystore.mjs              (from a git clone)
//        node scripts/android-keystore.mjs yourname/niva  (anywhere, incl. the extracted zip)
//      → creates niva-release.jks and pushes the 4 ANDROID_KEYSTORE_* secrets.
//
//   2) No GitHub CLI — generate locally, paste 4 secrets on github.com:
//        node scripts/android-keystore.mjs --local
//      → creates niva-release.jks, niva-release.base64.txt and
//        niva-release.password, then prints step-by-step instructions.
//
// The keystore is written to ./niva-release.jks — BACK IT UP and never commit
// it (it is git-ignored). Losing it means users must uninstall to update.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const local = args.includes("--local") || args.includes("-l");
const repoArg = (args.find((a) => !a.startsWith("-")) || "").trim();

const run = (cmd, argv, input) =>
  spawnSync(cmd, argv, { encoding: "utf8", input, shell: process.platform === "win32" });

// --- repo ---------------------------------------------------------------
let repo = repoArg;
if (!local && !repo) {
  // gh repo view resolves owner/name from the current git checkout.
  repo = (run("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"]).stdout || "").trim();
}
if (!local && !repo) {
  console.error(
    "Could not detect your GitHub repo. Pick ONE of these:\n" +
      "  a) install the GitHub CLI and log in, then re-run from a git clone:\n" +
      "       winget install GitHub.cli   (open a NEW terminal after this)\n" +
      "       gh auth login\n" +
      "       node scripts/android-keystore.mjs\n" +
      "  b) pass the repo explicitly (works from the extracted zip too):\n" +
      "       node scripts/android-keystore.mjs yourname/niva\n" +
      "  c) skip gh entirely — generate locally and paste the secrets on github.com:\n" +
      "       node scripts/android-keystore.mjs --local"
  );
  process.exit(1);
}

// --- keytool ------------------------------------------------------------
if (run("keytool", ["-help"]).status !== 0) {
  console.error(
    "keytool not found — install a JDK and reopen the terminal:\n" +
      "  winget install EclipseAdoptium.Temurin.21.JDK    (Windows)\n" +
      "  brew install openjdk                              (macOS)\n" +
      "  sudo apt-get install default-jdk                  (Linux)"
  );
  process.exit(1);
}

if (existsSync("niva-release.jks")) {
  console.error("niva-release.jks already exists — refusing to overwrite your signing key");
  process.exit(1);
}

// --- generate -----------------------------------------------------------
const pass = randomBytes(18).toString("base64url");
const alias = "niva";
const kt = run("keytool", [
  "-genkeypair", "-v", "-keystore", "niva-release.jks", "-alias", alias,
  "-keyalg", "RSA", "-keysize", "4096", "-validity", "10000",
  "-storepass", pass, "-keypass", pass,
  "-dname", "CN=Niva, OU=Niva, O=Niva, C=US",
]);
if (kt.status !== 0) {
  console.error(kt.stderr || kt.stdout);
  process.exit(1);
}

const b64 = readFileSync("niva-release.jks").toString("base64");
// Helper files for the manual path (both are git-ignored / never commit them).
writeFileSync("niva-release.base64.txt", b64);
writeFileSync("niva-release.password", pass);
console.log("\nCreated niva-release.jks (alias " + alias + ")");
console.log("Store/key password: " + pass + "  (also saved to niva-release.password)");

// --- push or print ------------------------------------------------------
if (!local) {
  const secrets = {
    ANDROID_KEYSTORE_BASE64: b64,
    ANDROID_KEYSTORE_PASSWORD: pass,
    ANDROID_KEY_ALIAS: alias,
    ANDROID_KEY_PASSWORD: pass,
  };
  let failed = 0;
  for (const [k, v] of Object.entries(secrets)) {
    const r = run("gh", ["secret", "set", k, "--repo", repo], v);
    if (r.status === 0) console.log(`set ${k} on ${repo}`);
    else { failed++; console.log(`FAILED ${k}: ${(r.stderr || r.stdout || "").trim()}`); }
  }
  if (failed) {
    console.error(
      `\n${failed} secret(s) failed — if that is a gh login problem, the values are\n` +
      "already saved locally (niva-release.base64.txt / niva-release.password);\n" +
      "paste them manually: repo → Settings → Secrets and variables → Actions."
    );
    process.exit(1);
  }
} else {
  console.log(
    "\nNow add 4 secrets on github.com — open your repo → Settings →\n" +
    "Secrets and variables → Actions → “New repository secret”:\n" +
    "\n" +
    "  1. ANDROID_KEYSTORE_BASE64   = the ENTIRE contents of niva-release.base64.txt\n" +
    "  2. ANDROID_KEYSTORE_PASSWORD = " + pass + "\n" +
    "  3. ANDROID_KEY_ALIAS         = " + alias + "\n" +
    "  4. ANDROID_KEY_PASSWORD      = " + pass + "  (same as #2)\n" +
    "\n" +
    "Then re-run the Release workflow (Actions → Release → Run workflow →\n" +
    "your tag, or push a new tag). Every APK will be signed with THIS key.\n" +
    "\n" +
    "BACK UP niva-release.jks + the password somewhere safe — losing them\n" +
    "means installed apps can only update after uninstalling."
  );
}
console.log("\nDone. Back up niva-release.jks (and the password in your password manager).");
