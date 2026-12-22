// Static payload size report. Informational only — there is no enforced
// size limit. Run with `npm run budget` to see the gzipped total.
import { readFileSync, readdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";

const EXTENSIONS = new Set([".html", ".css", ".js", ".webmanifest", ".svg"]);

const root = new URL("../ui/public/", import.meta.url).pathname;

function walk(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) total += walk(p);
    else if (EXTENSIONS.has(entry.name.slice(entry.name.lastIndexOf(".")))) {
      total += gzipSync(readFileSync(p)).length;
    }
  }
  return total;
}

const total = walk(root);
console.log(`static payload (gzipped): ${(total / 1024).toFixed(1)} KB (no limit)`);
