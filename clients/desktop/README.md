# Niva Desktop — Tauri 2

Native desktop client for Niva. Rust shell (Tauri 2) + built-in webview UI,
backed by `niva-core` for everything native: Connect-JSON RPC, token
refresh, resumable multi-connection downloads and mpv playback.

## What is implemented

| Piece | Where | Notes |
| --- | --- | --- |
| Tauri commands | `src-tauri/src/lib.rs` | `niva_call`, `niva_refresh`, `get_stream_url`, `watch_job`, `play_with_mpv`, `download_release` |
| Webview UI | `ui-dist/` | Library grid, search, add-media (magnet → job), player, job watcher — no build step, vanilla JS |
| Sign-in | one-click OAuth | `Sign in with Google / GitHub` via the device flow: app shows the login URL, browser completes the OAuth click, tokens are pasted back from `/device.html` |
| Playback | HTML5 video (webview) + mpv | HEVC 10-bit / MKV falls back to `mpv` when installed (`play_with_mpv`) |
| Downloads | `niva-core/src/downloader.rs` | Multi-connection Range download with `.part` resume |
| Cache + sync | `niva-core/src/cache.rs`, `sync.rs` | SQLite LRU cache index and last-write-wins favorites/history merge |

## Build

Prerequisites: Rust stable, plus the platform webkit/gtk dev packages.

```bash
# Ubuntu / Debian
sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev

# from the repo root
cargo build --release --manifest-path clients/desktop/src-tauri/Cargo.toml
```

CI builds the binary on every push and uploads it as the
`niva-desktop-binary` artifact (see `.github/workflows/ci.yml`). Full
bundle (`.deb` / `.dmg` / `.msi`) needs the Tauri CLI:

```bash
npm exec --yes @tauri-apps/cli@2 -- build --config clients/desktop/src-tauri/tauri.conf.json
```

## Run

```bash
cd clients/desktop/src-tauri && cargo run
```

1. First start opens **Settings** — paste your Worker URL
   (`https://niva.<your-subdomain>.workers.dev`).
2. Press *Copy login URL* → open it in your browser → click through the
   OAuth provider → copy the access/refresh tokens from the device page.
3. Paste the tokens, *Save & connect* → your library appears.

## Non-negotiables honored

- Zero third-party credentials in the client — only Niva-signed,
  short-lived stream tokens are used for playback.
- Google Drive is never touched from the client; the Worker streams it with short-lived signed tokens.
- The libmpv integration spawns a **dynamically linked** system mpv, keeping
  the desktop app LGPL-compliant.
