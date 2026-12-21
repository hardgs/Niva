// Probe + live end-to-end verification of the v17 pack intelligence:
//   1. real season-pack infohashes from the live adapters (torlock / blackholebay)
//   2. real .torrent metainfo bytes from itorrents.org
//   3. the REAL module chain: parseTorrentFileList -> findEpisodeInPackFiles
//      (same code SearchTitles runs; only the D1 cache layer is bypassed).
//
// Run from the repo root:
//   node --experimental-transform-types scripts/probe-filelist.mjs ["Better Call Saul S01"]
import { register } from "node:module";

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
  }
  return nextResolve(specifier, context);
}
`;
register(`data:text/javascript;base64,${Buffer.from(TS_RESOLVE_HOOK).toString("base64")}`, import.meta.url);

const filelist = await import("../backend/src/adapters/filelist.ts");
const torlock = await import("../backend/src/adapters/torlock.ts");

const QUERY = process.argv.slice(2).join(" ") || "Better Call Saul S01";
const rows = await torlock.torlockAdapter.search(QUERY, { season: 1 }).catch(() => []);
const packs = rows.filter((r) => /season|s0\d/i.test(r.releaseName) && /^[a-f0-9]{40}$/.test(r.infoHash)).slice(0, 2);
console.log(`query "${QUERY}": ${packs.length} live pack(s)`);
for (const p of packs) console.log("  ", p.infoHash, "|", p.releaseName.slice(0, 64));

for (const pack of packs) {
  const t0 = Date.now();
  const res = await fetch(`https://itorrents.org/torrent/${pack.infoHash}.torrent`, {
    headers: { "user-agent": "niva-worker/1.0", accept: "application/x-bittorrent" },
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!res || !res.ok) {
    console.log(`\n${pack.infoHash}: itorrents ${res ? res.status : "unreachable"}`);
    continue;
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  const list = filelist.parseTorrentFileList(buf);
  console.log(`\n== ${pack.releaseName.slice(0, 60)} ==`);
  console.log(`   itorrents ${res.status} in ${Date.now() - t0}ms, ${buf.length} bytes`);
  if (!list) { console.log("   parse failed"); continue; }
  console.log(`   ${list.totalFiles} files, ${list.videoFiles.length} video ->`, list.videoFiles.slice(0, 3).map((f) => f.name).join(" | "));
  for (const ep of [1, 5, 11]) {
    const hits = filelist.findEpisodeInPackFiles(list, { title: pack.releaseName, season: 1, episode: ep });
    console.log(`   want S01E${String(ep).padStart(2, "0")}: ${hits.length ? `file ${hits[0].index}/${list.totalFiles} -> ${hits[0].name} (${(hits[0].sizeBytes / 1e6).toFixed(0)} MB)` : "none"}`);
  }
}
