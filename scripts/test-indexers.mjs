#!/usr/bin/env node
// scripts/test-indexers.mjs — live probe for every Niva torrent-indexer
// adapter (zero deps, plain fetch from Node ≥ 22).
//
//   node --experimental-transform-types scripts/test-indexers.mjs [query]
//
// Type stripping handles the adapters' TS; --experimental-transform-types is
// required because the shared import chain (http.ts / lib/kv.ts / lib/cache.ts)
// uses TS parameter properties, which plain --experimental-strip-types cannot
// rewrite. Node ≥ 23.6 strips types by default; the flag keeps older versions
// working.
//
// What it does:
//   1. Instantiates every adapter directly from backend/src/adapters/*.ts and
//      runs them ALL in parallel (allSettled) with a per-adapter timeout.
//   2. Prints a table: adapter | status | releases | top release
//      (name, seeders, size, magnet present?).
//   3. Probes searchAllSources once (the merged view) — it needs D1 (kv), so
//      a stub env marks it "skipped (needs D1)" instead of failing the run.
//
// Exit code: 0 when at least half the adapters responded, 1 otherwise.
// (newznab is flag-gated + secret-gated; the stub env shows it as skipped.)

import { register } from "node:module";

const ADAPTERS_DIR = new URL("../backend/src/adapters/", import.meta.url);

// The adapters use bundler-style extensionless relative imports (`./types`).
// Node ESM needs explicit extensions, so a tiny resolve hook appends `.ts` for
// relative specifiers coming from TypeScript files. register() applies it to
// the dynamic imports below (hooks run in their own thread; the hook itself is
// inlined as a data: URL to keep this a single-file, zero-dep script).
const TS_RESOLVE_HOOK = `
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
export async function resolve(specifier, context, nextResolve) {
  const parent = context.parentURL ?? "";
  if ((specifier.startsWith("./") || specifier.startsWith("../")) && /\\.(ts|mts|cts)$/.test(new URL(parent).pathname)) {
    const candidate = new URL(specifier, parent).href;
    if (!/\\.(ts|mts|cts)$/.test(candidate) && existsSync(fileURLToPath(candidate + ".ts"))) {
      return { url: candidate + ".ts", shortCircuit: true };
    }
    if (/\\.(ts|mts|cts)$/.test(candidate) && existsSync(fileURLToPath(candidate))) {
      return { url: candidate, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}
`;
register(`data:text/javascript;base64,${Buffer.from(TS_RESOLVE_HOOK).toString("base64")}`, import.meta.url);

const QUERY = process.argv.slice(2).join(" ") || "ubuntu";
const PER_ADAPTER_TIMEOUT_MS = 25_000;

const D1_ERR = new Error("needs D1");
const stubEnv = { DB: { prepare: () => { throw D1_ERR; } } };

const humanSize = (bytes) => {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(v >= 10 ? 1 : 2)} ${units[u]}`;
};

const pad = (s, n) => String(s ?? "").slice(0, n).padEnd(n);
const trunc = (s, n) => (String(s ?? "").length > n ? `${String(s).slice(0, n - 1)}…` : String(s ?? ""));

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), ms).unref?.()),
  ]);
}

async function loadAdapters() {
  const load = async (rel, pick) => {
    const mod = await import(new URL(rel, ADAPTERS_DIR).href);
    return { name: mod[pick].name, search: mod[pick].search };
  };
  const list = [
    load("yts.ts", "ytsAdapter"),
    load("torrentgalaxy.ts", "torrentGalaxyAdapter"),
    load("1337x.ts", "leetAdapter"),
    load("nyaa.ts", "nyaaAdapter"),
    load("archiveorg.ts", "archiveOrgAdapter"),
    load("piratebay.ts", "pirateBayAdapter"),
    load("eztv.ts", "eztvAdapter"),
    load("btdig.ts", "btdigAdapter"),
    load("solidtorrents.ts", "solidTorrentsAdapter"),
    load("limetorrents.ts", "limeTorrentsAdapter"),
    load("torrentio.ts", "torrentioAdapter"),
    load("tokyotosho.ts", "tokyoToshoAdapter"),
    load("bitsearch.ts", "bitSearchAdapter"),
    load("therarbg.ts", "rarbgAdapter"),
    load("torlock.ts", "torlockAdapter"),
    load("blackholebay.ts", "blackHoleBayAdapter"),
  ];
  const adapters = await Promise.all(list);
  // knaben is wrapped in adapters/index.ts (private) — wrap it here the same way.
  const { searchReleases } = await import(new URL("../backend/src/search/knaben.ts", import.meta.url).href);
  adapters.unshift({
    name: "knaben",
    async search(query) {
      return (await searchReleases(query)).map((c) => ({
        releaseName: c.releaseName,
        infoHash: c.infohash,
        sizeBytes: c.sizeBytes,
        seeders: c.seeders,
        magnetOrUrl: c.magnet,
      }));
    },
  });
  // newznab needs D1 flags + secrets — include it so the table lists every
  // source; the stub env makes it fail into "skipped (needs D1)".
  const { makeNewznabAdapter } = await import(new URL("newznab.ts", ADAPTERS_DIR).href);
  adapters.push({
    name: "newznab",
    async search(query) {
      const a = makeNewznabAdapter(stubEnv);
      return a.search(query, {});
    },
  });
  return adapters;
}

async function runAdapter(adapter) {
  const started = Date.now();
  try {
    const rows = await withTimeout(adapter.search(QUERY, {}), PER_ADAPTER_TIMEOUT_MS, adapter.name);
    return {
      name: adapter.name,
      status: "ok",
      releases: rows,
      ms: Date.now() - started,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const needsD1 = err === D1_ERR || /needs D1/.test(msg);
    return { name: adapter.name, status: needsD1 ? "skipped (needs D1)" : "error", error: msg, ms: Date.now() - started };
  }
}

async function probeMerged() {
  const { searchAllSources } = await import(new URL("../backend/src/adapters/index.ts", import.meta.url).href);
  const started = Date.now();
  const merged = await searchAllSources(stubEnv, QUERY, {});
  return { merged, ms: Date.now() - started };
}

async function main() {
  console.log(`# niva indexer probe — query: "${QUERY}" (node ${process.version})\n`);
  const adapters = await loadAdapters();
  const results = await Promise.all(adapters.map(runAdapter));

  console.log(`${pad("adapter", 15)} ${pad("status", 18)} ${pad("rel", 5)} ${pad("time", 8)} top release`);
  console.log("-".repeat(118));
  for (const r of results) {
    const top = r.releases?.[0];
    const topCell = top
      ? `${trunc(top.releaseName, 44)} | ${top.seeders}s | ${humanSize(top.sizeBytes)} | magnet:${/magnet:/.test(top.magnetOrUrl ?? "") ? "yes" : "NO"}`
      : r.status === "ok"
        ? "-"
        : trunc(r.error ?? "", 60);
    console.log(
      `${pad(r.name, 15)} ${pad(r.status, 18)} ${pad(r.releases?.length ?? 0, 5)} ${pad(`${r.ms}ms`, 8)} ${topCell}`,
    );
  }

  const responded = results.filter((r) => r.status === "ok").length;
  console.log(`\nresponded: ${responded}/${results.length} (need >= ${Math.ceil(results.length / 2)})`);

  // Merged view — requires D1 for the kv cache; degrade gracefully.
  try {
    const { merged, ms } = await probeMerged();
    const top = merged[0];
    console.log(
      `searchAllSources: ${merged.length} merged in ${ms}ms — top: ${
        top ? `${trunc(top.releaseName, 40)} (score ${top.score}, sources ${top.sources.join("+")})` : "-"
      }`,
    );
  } catch (err) {
    const needsD1 = err === D1_ERR || /needs D1/.test(err instanceof Error ? err.message : String(err));
    console.log(`searchAllSources: ${needsD1 ? "skipped (needs D1)" : `error: ${trunc(String(err?.message ?? err), 60)}`}`);
  }

  process.exitCode = responded * 2 >= results.length ? 0 : 1;
}

main().catch((err) => {
  console.error("probe crashed:", err);
  process.exit(1);
});
