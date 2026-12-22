#!/usr/bin/env node
// Idempotent Cloudflare provisioning for CI deploys.
//
// Creates the D1 database (niva-db) and the Workers KV namespace (KV) if they
// do not exist yet and writes their ids into backend/wrangler.jsonc.
// Authentication is handled entirely by wrangler: set CLOUDFLARE_API_TOKEN and
// (optionally) CLOUDFLARE_ACCOUNT_ID — nothing else to configure.
//
// Zero dependencies — shells out to the wrangler already installed by npm ci.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const BACKEND = fileURLToPath(new URL("../backend/", import.meta.url));
const WRANGLER_JSONC = fileURLToPath(new URL("../backend/wrangler.jsonc", import.meta.url));
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const WIN = process.platform === "win32";

// v49 FIX (DEP0190): same as scripts/deploy.mjs — never combine `shell: true`
// with an args array. Windows gets one correctly quoted command string; other
// platforms pass the array with the shell off.
function winQuote(arg) {
  if (arg === "") return '""';
  if (!/[\s"&|<>^%!,;]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
}

function wrangler(args, { allowFail = false } = {}) {
  try {
    const opts = {
      cwd: BACKEND,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 16 * 1024 * 1024,
    };
    return WIN
      ? execFileSync([ "npx", "--yes", "wrangler", ...args ].map(winQuote).join(" "), { ...opts, shell: true })
      : execFileSync("npx", [ "--yes", "wrangler", ...args ], { ...opts, shell: false });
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

// ---------------------------------------------------------------- KV (v49) --
// The real Workers KV namespace behind the two-tier cache. FREE-PLAN SAFE:
// the namespace is free, reads 100k/day free, writes 1k/day free — lib/kv.ts
// treats it as best-effort on top of D1, so an exhausted quota degrades,
// never fails.
//
// v49 FIX: when the namespace cannot be created (token scope, API outage,
// offline …) the old code only printed a warning and left the
// `REPLACE_WITH_KV_ID` placeholder in backend/wrangler.jsonc — the deploy
// then died on Cloudflare error 10042 ("KV namespace 'REPLACE_WITH_KV_ID'
// is not valid") even though every code path was supposed to keep working
// on the D1 kv table. Now the fallback is real: the binding is REMOVED from
// the config (idempotently), the deploy proceeds on D1, and the next run
// that CAN provision re-inserts the binding with the real id.
let kvId = "";
let kvListError = "";
try {
  const list = JSON.parse(wrangler(["kv", "namespace", "list", "--json"]));
  const ns = (Array.isArray(list) ? list : []).find((n) => n.title === "niva-KV" || n.title?.endsWith(":KV"));
  kvId = ns?.id ?? "";
  if (kvId) console.log("found existing KV namespace niva-KV");
} catch (err) {
  kvListError = String(err?.stderr || err?.message || err).slice(0, 200);
  /* list failed — fall through to create */
}
if (!kvId) {
  console.log("creating KV namespace niva-KV …");
  const out = wrangler(["kv", "namespace", "create", "KV"], { allowFail: true });
  kvId = (out.match(UUID_RE) || [])[0] ?? "";
  if (!kvId) {
    // Surface WHY (the old code swallowed this silently).
    const reason = (out.trim().split("\n").filter((l) => /error|denied|invalid|fail/i.test(l))[0] ?? (out.trim().slice(0, 200) || kvListError) ?? "unknown error").slice(0, 200);
    console.log(`warn: KV namespace create failed: ${reason}`);
    try {
      const list = JSON.parse(wrangler(["kv", "namespace", "list", "--json"], { allowFail: true }));
      const ns = (Array.isArray(list) ? list : []).find((n) => n.title === "niva-KV" || n.title?.endsWith(":KV"));
      kvId = ns?.id ?? "";
    } catch {
      /* give up below */
    }
  }
}

// Sync backend/wrangler.jsonc with the provisioning result.
//  - kvId found  -> binding present with the real id (replaces the
//                    placeholder, or re-inserts the block after a previous
//                    strip — auto-recovery once KV becomes provisionable).
//  - kvId missing -> binding (and its placeholder) removed so `wrangler
//                    deploy` succeeds on the D1 kv table, exactly what the
//                    comment above the block promises.
function kvBindingPresent(cfg) {
  return /"kv_namespaces"\s*:/.test(cfg);
}

function setKvBinding(cfg, id) {
  if (id) {
    if (kvBindingPresent(cfg)) {
      // v49 FIX: `REPLACE_WITH_KV_ID` appears in a COMMENT above the binding
      // first — the old `cfg.replace("REPLACE_WITH_KV_ID", id)` rewrote the
      // comment and left the JSON value as the literal placeholder, so even
      // a SUCCESSFUL create still produced "KV namespace 'REPLACE_WITH_KV_ID'
      // is not valid" on deploy. Replace the JSON value specifically.
      if (/"id"\s*:\s*"REPLACE_WITH_KV_ID"/.test(cfg)) {
        return cfg.replace(/("id"\s*:\s*)"REPLACE_WITH_KV_ID"/, `$1"${id}"`);
      }
      return cfg; // already has a real id
    }
    // Binding was stripped by a previous failed run — re-insert it right
    // after the d1_databases block (d1 has no nested arrays, so the bracket
    // scan is safe). Also drop the "not provisioned" note that strip left.
    const cleaned = cfg
      .replace(/^\s*\/\/ v49 — real Workers KV is OPTIONAL[^\n]*\n(?:[ \t]*\/\/[^\n]*\n){2}\n?/, "")
      .replace(/\n{3,}/g, "\n\n");
    const block = [
      "",
      "  // v49 — real Workers KV (idempotent: scripts/provision.mjs keeps this",
      "  // block in sync; remove it to run on the D1 kv table only).",
      "  \"kv_namespaces\": [",
      "    { \"binding\": \"KV\", \"id\": \"" + id + "\" }",
      "  ],",
    ].join("\n");
    return cleaned.replace(/("d1_databases"\s*:\s*\[[^\]]*\],)/, `$1\n${block}`);
  }
  if (!kvBindingPresent(cfg)) return cfg; // nothing to strip
  // Line-based surgical strip: drop the JSON member and ONLY the contiguous
  // run of `// … KV …` comment lines directly above it, replacing that whole
  // region with a short state note. Everything else is byte-identical.
  const note = [
    "  // v49 — real Workers KV is OPTIONAL and not provisioned (see the create",
    "  // warning above). The binding was removed so `wrangler deploy` works on",
    "  // the D1 kv table; re-run `npm run go` once KV is available to re-enable it.",
  ];
  const eol = cfg.includes("\r\n") ? "\r\n" : "\n";
  const lines = cfg.split(/\r?\n/);
  const memberIdx = lines.findIndex((l) => /^\s*"kv_namespaces"\s*:/.test(l));
  if (memberIdx === -1) return cfg;
  // The member may span multiple lines (`"kv_namespaces": [\n … \n],`).
  let end = memberIdx;
  while (end < lines.length && !/\],?\s*$/.test(lines[end].replace(/\/\/.*$/, ""))) end++;
  end = Math.min(end + 1, lines.length);
  // Walk back over the contiguous `//` comment run directly above the
  // member (it is this block's own comment — a blank line ends the run).
  let start = memberIdx;
  while (start > 0 && /^\s*\/\//.test(lines[start - 1])) start--;
  const replaced = [
    ...lines.slice(0, start),
    ...note,
    ...lines.slice(end),
  ];
  return replaced.join(eol);
}

const cfg2 = readFileSync(WRANGLER_JSONC, "utf8");
if (!kvId) {
  // KV is OPTIONAL: Niva runs fully on the D1 kv table without it.
  if (/REPLACE_WITH_KV_ID/.test(cfg2) || kvBindingPresent(cfg2)) {
    writeFileSync(WRANGLER_JSONC, setKvBinding(cfg2, ""));
    console.log("warn: could not provision the KV namespace — REMOVED the binding so the deploy proceeds on the D1 kv table (Niva remains fully functional)");
  } else {
    console.log("warn: KV namespace not provisioned (binding already removed — continuing on the D1 kv table)");
  }
} else {
  writeFileSync(WRANGLER_JSONC, setKvBinding(cfg2, kvId));
  console.log(`backend/wrangler.jsonc: kv id = ${kvId}`);
}

console.log("provision done");
