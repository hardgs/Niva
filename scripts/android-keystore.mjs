#!/usr/bin/env node
// One-time: create an Android signing key and store it as GitHub Actions secrets,
// so every CI / release APK is signed with the same key (installable as updates).
//
//   node scripts/android-keystore.mjs        (needs JDK `keytool` + logged-in `gh`)
//
// The keystore is also written to ./niva-release.jks — BACK IT UP and never commit
// it (it is git-ignored). Losing it means users must uninstall to update.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

const run = (cmd, args, input) =>
  spawnSync(cmd, args, { encoding: "utf8", input, shell: process.platform === "win32" });

const repo = (run("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"]).stdout || "").trim();
if (!repo) {
  console.error("gh not logged in / not in a GitHub repo — run `gh auth login` first");
  process.exit(1);
}
if (existsSync("niva-release.jks")) {
  console.error("niva-release.jks already exists — refusing to overwrite your signing key");
  process.exit(1);
}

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

const secrets = {
  ANDROID_KEYSTORE_BASE64: readFileSync("niva-release.jks").toString("base64"),
  ANDROID_KEYSTORE_PASSWORD: pass,
  ANDROID_KEY_ALIAS: alias,
  ANDROID_KEY_PASSWORD: pass,
};
for (const [k, v] of Object.entries(secrets)) {
  const r = run("gh", ["secret", "set", k, "--repo", repo], v);
  console.log(r.status === 0 ? `set ${k} on ${repo}` : `FAILED ${k}: ${r.stderr}`);
}
console.log("\nDone. Back up niva-release.jks (and the password in your password manager).");
