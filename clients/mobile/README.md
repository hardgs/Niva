# Niva Mobile — Tauri 2 (Android)

The Android client of the Niva platform. One Rust core shared with the desktop
app (`niva-core`): binary protobuf RPC over HTTPS, token refresh, stream URL
signing — all through the same crate. The webview routes EVERY call through
the core via Tauri IPC (`niva_call` / `niva_rest` / `niva_refresh`) and never
opens an external connection itself. The webview runs the **shared UI** (`ui-dist`, synced
from `ui/public` by `backend/scripts/sync-ui.mjs`), so the catalog experience
(home rows, IMDb details, seasons + episodes, torrent picker) is identical to
the PWA.

## Playback — libmpv (v15+)

Playback goes through **libmpv** (the Media3/ExoPlayer design was replaced in
v15). The Kotlin bridge (`NivaMpv`) is installed by
`android-patch/MainActivity.kt`:

```
webview UI ──window.NivaMpv.open(url, sub, start)──▶  MpvEngine (dev.jdtech.mpv)
MpvEngine ── libmpv draws on a Surface behind the transparent webview,
             the shared player UI (player.js) drives it via .cmd()/.state()
```

| Layer | What it does |
| --- | --- |
| `get_stream_url(server, titleId, file, access)` | Signed `/stream/...?t=` URL for mpv |
| `window.NivaMpv.open/cmd/state/stop` | JS bridge: playback, remote control, position polling |
| `window.NivaMpv.download/openFile/removeFile` | v47: offline downloads into the app-private dir (Range resume, progress via `window.__nivaDlProgress`) |

v47 fixes: the player is released on `onDestroy` (no background audio /
Activity leak), surface callbacks guard against stale players, malformed
bridge input no longer crashes the app, real immersive fullscreen while
playing, and the CA store is exported once per install instead of on every
playback.

## Build (GitHub Actions or locally)

The Android project itself is generated, never checked in:

```bash
node scripts/sync-ui.mjs                      # shared UI -> clients/mobile/ui-dist
cd clients/mobile
npx @tauri-apps/cli android init              # generates src-tauri/gen/android
cd ../.. && node scripts/android-patch.mjs    # injects NivaAndroid bridge + ExoPlayer
cd clients/mobile
npx @tauri-apps/cli android build --apk \
  --target aarch64 --target armv7
```

The tag workflow (`.github/workflows/release.yml`) runs exactly this on every
`v*` tag and uploads the APKs to the GitHub Release, signing them with
`ANDROID_KEYSTORE_*` secrets when configured (`scripts/android-keystore.mjs`
creates such a keystore).

## Commands exposed to the webview

| Command | Purpose |
| --- | --- |
| `niva_call(server, method, body, access, refresh)` | Unary `niva.v1.Api` RPC via niva-core — binary protobuf (`application/proto`); returns `{ result, accessToken, refreshToken }` (persist the pair when it rotates) |
| `niva_refresh(server, refresh)` | Rotate the session (returns the new token pair) |
| `niva_rest(server, method, path, body, access)` | JSON REST passthrough (`/api/*`, `/healthz`) through the core |
| `get_stream_url(server, titleId, file, access)` | Signed `/stream/...?t=` URL for ExoPlayer |
| `open_in_browser(url)` | Service connects (Google Drive / GitHub) on the provider's official page |
| `window.NivaAndroid.play/toast` | JS bridge: ExoPlayer playback + native toasts |
