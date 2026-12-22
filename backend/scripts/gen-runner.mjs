// Embeds the runner files in the Worker so "Set up repository" can push them.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
const root = new URL("../../", import.meta.url);
const paths = [".github/workflows/acquire.yml", ".github/workflows/subtitle.yml",
  ...readdirSync(new URL("backend/actions/", root)).filter((f) => /\.(sh|py)$/.test(f) && !f.startsWith("test_")).map((f) => `backend/actions/${f}`)];
const files = Object.fromEntries(paths.map((p) => [p, readFileSync(new URL(p, root), "utf8")]));
writeFileSync(new URL("backend/src/runner-files.ts", root), `export const RUNNER_FILES: Record<string, string> = ${JSON.stringify(files)};\n`);
