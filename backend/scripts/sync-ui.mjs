// Copies the shared UI sources (ui/public) into every consumer that bundles
// its own copy:
//   1. backend/public                — served as the official website/asset root
//   2. clients/desktop/ui-src        — the desktop app's owned interface layer
//   3. clients/mobile/ui-dist        — the Android (Tauri) app's webview UI
//
// v15: the desktop app now serves the SAME synced UI (tauri.conf.json
// frontendDist points at ui-src). Before, sync-ui wrote ui-src while the
// desktop served a stale, diverged ui-dist — the desktop client was frozen
// at a pre-catalog build and missed every UI fix since. connect.html rides
// along to BOTH native bundles: the shared app.js redirects to it on boot
// when no backend address is stored (see app.js boot()).
//
// Native clients are independent apps, NOT runtime mirrors of the PWA: they
// bundle these files by copy at build time and override where native wins
// (Android playback is ExoPlayer via the NivaAndroid bridge; desktop playback
// hands off to local mpv with a webview <video> fallback). Zero dependencies.
import "./gen-runner.mjs";
import { cpSync, mkdirSync, rmSync } from "node:fs";

// Web client (backend/public) ships the new ui-next build (ui/public).
// Native clients (desktop/mobile) still ship the legacy vanilla client
// (ui/legacy) until ui-next gains the native boot/connect flow.
const webSrc = new URL("../../ui/public/", import.meta.url);
const nativeSrc = new URL("../../ui/legacy/", import.meta.url);

// Web
{
  const dst = new URL("../public/", import.meta.url);
  rmSync(dst, { recursive: true, force: true });
  mkdirSync(dst, { recursive: true });
  cpSync(webSrc, dst, { recursive: true });
}

// Native
for (const dst of [
  new URL("../../clients/desktop/ui-src/", import.meta.url),
  new URL("../../clients/mobile/ui-dist/", import.meta.url),
]) {
  rmSync(dst, { recursive: true, force: true });
  mkdirSync(dst, { recursive: true });
  cpSync(nativeSrc, dst, { recursive: true });
}
// The connect screen stays on the local origin and hands over to the Rust
// core — the webview never navigates to the backend origin. Both native
// clients need it NEXT TO index.html (app.js redirects to ./connect.html).
const connectSrc = new URL("../../clients/mobile/connect.html", import.meta.url);
for (const dst of [
  new URL("../../clients/mobile/ui-dist/", import.meta.url),
  new URL("../../clients/desktop/ui-src/", import.meta.url),
]) {
  cpSync(connectSrc, new URL("connect.html", dst));
}
console.log(
  "synced ui/public -> backend/public (ui-next); ui/legacy -> clients/desktop/ui-src, clients/mobile/ui-dist (+connect.html)",
);
