#!/usr/bin/env node
// Idempotent Cloudflare provisioning for CI deploys.
//
// Creates the D1 database (niva-db) if it does not
// exist yet and writes the D1 id into backend/wrangler.jsonc. Authentication
// is handled entirely by wrangler: set CLOUDFLARE_API_TOKEN and (optionally)
// CLOUDFLARE_ACCOUNT_ID — nothing else to configure.
//
// Zero dependencies — shells out to the wrangler already installed by npm ci.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const BACKEND = fileURLToPath(new URL("../backend/", import.meta.url));
const WRANGLER_JSONC = fileURLToPath(new URL("../backend/wrangler.jsonc", import.meta.url));
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function wrangler(args, { allowFail = false } = {}) {
  try {
    return execFileSync("npx", ["wrangler", ...args], {
      cwd: BACKEND,
      shell: process.platform === "win32",
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err) {
    if (allowFail) return String(err.stdout || "") + String(err.stderr || "");
    throw err;
  }
}

function dbIdFrom(json) {
  const arr = Array.isArray(json) ? json : (json?.databases ?? []);
  const db = arr.find((d) => (d.name ?? d.database_name) === "niva-db");
  return db?.uuid ?? db?.database_id ?? "";
}

// ---------------------------------------------------------------- D1 ------
let d1Id = "";
try {
  d1Id = dbIdFrom(JSON.parse(wrangler(["d1", "list", "--json"])));
  if (d1Id) console.log("found existing D1 database niva-db");
} catch {
  /* list failed — fall through to create */
}

if (!d1Id) {
  console.log("creating D1 database niva-db …");
  const out = wrangler(["d1", "create", "niva-db"], { allowFail: true });
  d1Id = (out.match(UUID_RE) || [])[0] ?? "";
  if (!d1Id) {
    try {
      d1Id = dbIdFrom(JSON.parse(wrangler(["d1", "list", "--json"], { allowFail: true })));
    } catch {
      /* give up below */
    }
  }
}
if (!d1Id) throw new Error("could not create or find the niva-db D1 database");

const cfg = readFileSync(WRANGLER_JSONC, "utf8");
if (/REPLACE_WITH_D1_ID/.test(cfg)) {
  writeFileSync(WRANGLER_JSONC, cfg.replace("REPLACE_WITH_D1_ID", d1Id));
  console.log(`backend/wrangler.jsonc: database_id = ${d1Id}`);
} else {
  console.log("backend/wrangler.jsonc already has a database id");
}

console.log("provision done");
