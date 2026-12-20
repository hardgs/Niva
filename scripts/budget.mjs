// CI budget gate: total gzipped size of the static web payload must stay
// under 120 KB (performance budget from the Nova spec).
import { readFileSync, readdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";

const BUDGET_BYTES = 120 * 1024;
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
const kb = (total / 1024).toFixed(1);
const limit = (BUDGET_BYTES / 1024).toFixed(0);
console.log(`static payload (gzipped): ${kb} KB / ${limit} KB budget`);
if (total > BUDGET_BYTES) {
  console.error("BUDGET EXCEEDED — shrink the web client before merging");
  process.exit(1);
}
