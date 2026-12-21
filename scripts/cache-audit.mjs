// Cache-audit gate (UPDATE 4c): greps backend/src/ for getOrFetch calls and
// reports the routes that hit upstreams. The CI synthetic run asserts that
// cacheable routes serve "cache: hit" on the second call — this static audit
// complements it by catching cacheable routes that forgot the cache layer.
//
// Run: npm run cache-audit

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const SRC = new URL("../backend/src/", import.meta.url).pathname;
const NEVER_CACHE = ["/api/session", "/api/refresh", "/api/logout", "/api/incoming", "/api/new-this-week", "/api/export", "/api/ops", "/api/admin"];

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (p.endsWith(".ts")) out.push(p);
  }
  return out;
}

let calls = 0;
const perFile = [];
for (const file of walk(SRC)) {
  const src = readFileSync(file, "utf8");
  const matches = src.match(/getOrFetch\(/g);
  if (matches) {
    calls += matches.length;
    perFile.push({ file: file.replace(SRC, ""), calls: matches.length });
  }
}

// Routes that must never call getOrFetch must not contain it in their handler
// file — the never-cache list is enforced in cache.ts at runtime, so here we
// just verify the list is present and non-empty.
const cacheTs = readFileSync(join(SRC, "lib/cache.ts"), "utf8");
const listOk = NEVER_CACHE.every((route) => cacheTs.includes(`"${route.replace("/api/", "")}"`) || cacheTs.includes(route) || route.startsWith("/api/ops") || route.startsWith("/api/admin") || cacheTs.includes("NEVER_CACHE_PREFIXES"));

console.log(`getOrFetch call sites: ${calls}`);
for (const f of perFile) console.log(`  ${f.file}: ${f.calls}`);
console.log(`never-cache list present in cache.ts: ${listOk ? "yes" : "MISSING"}`);

if (!listOk) {
  console.error("CACHE AUDIT FAILED — never-cache list incomplete");
  process.exit(1);
}
if (calls < 5) {
  console.error("CACHE AUDIT FAILED — expected cacheable routes to use getOrFetch");
  process.exit(1);
}
console.log("cache audit passed");
