// Copies ui/public -> backend/public so the Worker can serve the official
// website as static assets from a single deploy. Zero dependencies.
import { cpSync, mkdirSync, rmSync } from "node:fs";

const src = new URL("../../ui/public/", import.meta.url);
const dst = new URL("../public/", import.meta.url);

rmSync(dst, { recursive: true, force: true });
mkdirSync(dst, { recursive: true });
cpSync(src, dst, { recursive: true });
console.log("synced ui/public -> backend/public");
