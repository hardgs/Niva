# Niva Desktop — Tauri 2

The desktop client of the Niva platform. Independent app — it talks to the
Worker over binary protobuf RPC (`application/proto` via niva-core), REST and
signed stream URLs only; it is not a
mirror of the PWA. Rust shell (Tauri 2) + `niva-core` for everything native:
RPC, token refresh, resumable multi-connection downloads, playback.

## What is implemented

| Piece | Where | Notes |
| --- | --- | --- |
| Tauri commands | `src-tauri/src/lib.rs` | 9 commands: `niva_call`, `niva_refresh`, `get_stream_url`, `watch_job`, `play_with_mpv`, `play_with_options` (resume + fixed dual subs + IPC position tracker), `download_release`, `download_title`, `open_in_browser` |
| Webview UI | `ui-src/` | **The synced shared UI** (v15: the app previously served a stale diverged `ui-dist/` — pre-catalog, frozen 2026-12-21). Same shell as the PWA + Android: connect wizard (`connect.html`, backend URL + `/healthz` test → username/password sign-in), IMDb catalog with trailer modal + smart thumbnails, v14 episode-filtered release picker, themes, settings. Refreshed into `ui-src/` by `backend/scripts/sync-ui.mjs` (run it before `cargo build`) |
| Sign-in | Connect wizard | **Username + password, in-app** (`POST /api/auth/login` + `x-niva-client: native`). Manual token paste survives under "Advanced" for TV/headless setups. Services connect via `open_in_browser` on the provider's official page |
| Playback | mpv (spawned, its own window + controls) — v15: the shared player auto-detects the desktop shell and invokes `play_with_options` (resume `--start`, background IPC position tracker). mpv missing → in-webview `<video>` fallback; "Play in this window instead" pins the webview for the session | HEVC 10-bit / MKV safe; dual subtitles via `--sub-file` × 2 + `--secondary-sid=auto`; tracker posts `UpdateWatchPosition` every 10 s (unix) |
| Downloads | `niva-core/src/downloader.rs` | 1–16 connection Range download, `.part` resume, `download.json` sidecar (skip segments, 90-day expiry) |

## Fixed (2026-12-21)

- **"Add my backend"** is now the connect wizard: URL + test + password
  sign-in — no token paste in the happy path.
- `--secondary-sub-file` (never a valid mpv option) replaced with
  `--sub-file` × 2 + `--secondary-sid=auto` — dual subtitles work again.
- The UI pre-refreshes the access token (`ensureAccess()`) before every
  native command, so long job watches no longer hit JWT expiry.
- Watch position is saved during mpv playback (background IPC tracker).
- Download is offered for every release that has a file, subtitle or not.

## Still open

- libmpv runs as a spawned process (its own window + controls), not embedded
  inside the Tauri window.
- The IPC position tracker is unix-only (Windows named-pipe pending).
- Offline screen + `WatchEventQueue` (niva-core `cache.rs`/`sync.rs`) are
  compiled but unwired.
- `niva-core` `cache.rs` / `sync.rs` are compiled in but unused; no offline
  screen yet.

## Build

Prerequisites: Rust stable, plus the platform webkit/gtk dev packages.

```bash
# Ubuntu / Debian
sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev

# from the repo root
cargo build --release --manifest-path clients/desktop/src-tauri/Cargo.toml
```

Tagged releases (`.github/workflows/release.yml`) build installers on a
tag push and attach them to the GitHub Release. Full bundle
(.deb/.AppImage/.exe/.dmg) needs the Tauri CLI:

```bash
npm exec --yes @tauri-apps/cli@2 -- build --config clients/desktop/src-tauri/tauri.conf.json
```

## Run

```bash
cd clients/desktop/src-tauri && cargo run
```

1. First start opens **Settings** — paste your Worker URL
   (`https://niva.<your-subdomain>.workers.dev`).
2. Press *Copy login URL* → open it in your browser → complete sign-in →
   copy the access/refresh tokens from the device page.
3. Paste the tokens, *Save & connect* → your library appears.

## Non-negotiables honored

- Zero third-party credentials in the client — only Niva-signed, short-lived
  stream tokens are used for playback.
- Google Drive is never touched from the client; the Worker streams it with
  short-lived signed tokens.
- mpv stays **dynamically linked** (spawned system binary today; in-window
  embedding is the remaining Phase 13 item), keeping the desktop app
  LGPL-compliant.
