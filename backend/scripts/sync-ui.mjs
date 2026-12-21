// Copies the shared UI sources (ui/public) into every consumer that bundles
// its own copy:
//   1. backend/public                — served as the official website/asset root
//   2. clients/desktop/ui-src        — the desktop app's owned interface layer
//   3. clients/mobile/ui-dist        — the Android (Tauri) app's webview UI
//
// Native clients are independent apps, NOT runtime mirrors of the PWA: they
// bundle these files by copy at build time and override where native wins
// (Android playback is ExoPlayer via the NivaAndroid bridge; desktop playback
// is mpv). Zero dependencies.
import { cpSync, mkdirSync, rmSync } from "node:fs";

const src = new URL("../../ui/public/", import.meta.url);

const targets = [
  new URL("../public/", import.meta.url),
  new URL("../../clients/desktop/ui-src/", import.meta.url),
  new URL("../../clients/mobile/ui-dist/", import.meta.url),
];

for (const dst of targets) {
  rmSync(dst, { recursive: true, force: true });
  mkdirSync(dst, { recursive: true });
  cpSync(src, dst, { recursive: true });
}
// Android has no same-origin backend: it starts on a "enter address" page.
cpSync(
  new URL("../../clients/mobile/connect.html", import.meta.url),
  new URL("../../clients/mobile/ui-dist/index.html", import.meta.url),
);
console.log(
  "synced ui/public -> backend/public, clients/desktop/ui-src, clients/mobile/ui-dist",
);
