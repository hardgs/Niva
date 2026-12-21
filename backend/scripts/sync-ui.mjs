// Copies the shared UI sources (ui/public) into every consumer that bundles
// its own copy:
//   1. backend/public                — served as the official website/asset root
//   2. clients/desktop/ui-src        — the desktop app's owned interface layer
//   3. clients/mobile/.../assets/web — the Android app's owned interface layer
//
// Native clients are independent apps, NOT runtime mirrors of the PWA: they
// bundle these files by copy at build time and override where native wins
// (player surface, downloads, offline screens, settings, native players).
// Zero dependencies.
import { cpSync, mkdirSync, rmSync } from "node:fs";

const src = new URL("../../ui/public/", import.meta.url);

const targets = [
  new URL("../public/", import.meta.url),
  new URL("../../clients/desktop/ui-src/", import.meta.url),
  new URL("../../clients/mobile/app/src/main/assets/web/", import.meta.url),
];

for (const dst of targets) {
  rmSync(dst, { recursive: true, force: true });
  mkdirSync(dst, { recursive: true });
  cpSync(src, dst, { recursive: true });
}
console.log(
  "synced ui/public -> backend/public, clients/desktop/ui-src, clients/mobile/app/src/main/assets/web",
);
