# Niva Mobile — Tauri 2 (Android)

The Android client of the Niva platform. One Rust core shared with the desktop
app (`niva-core`): binary protobuf RPC over HTTPS, token refresh, stream URL
signing — all through the same crate. The webview routes EVERY call through
the core via Tauri IPC (`niva_call` / `niva_rest` / `niva_refresh`) and never
opens an external connection itself. The webview runs the **shared UI** (`ui-dist`, synced
from `ui/public` by `backend/scripts/sync-ui.mjs`), so the catalog experience
(home rows, IMDb details, seasons + episodes, torrent picker) is identical to
the PWA.

## Playback — ExoPlayer, not libmpv

Android does NOT use libmpv (that is the desktop's player). Playback goes
through **Media3 / ExoPlayer**:

```
webview UI  ──window.NivaAndroid.play(url, title, subUrl)──▶  NivaBridge
NivaBridge ──Intent──▶  PlayerActivity (Media3 ExoPlayer, full-screen)
PlayerActivity ──▶ signed stream URL (/stream/<titleId>/<file>?t=<token>)
```

`MainActivity` extends the Tauri-generated `TauriActivity` and installs the
bridge on `onWebViewCreate`. `PlayerActivity` is full-screen sensor-landscape
with an optional external VTT subtitle sidecar (also a signed /stream URL).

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
