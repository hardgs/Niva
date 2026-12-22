//! Niva desktop — Tauri 2 commands.
//!
//! The webview UI routes its API traffic through THIS process
//! (niva_call / niva_rest / niva_refresh): the Rust core owns every external
//! connection and speaks **binary protobuf over HTTPS** for niva.v1.Api
//! (`application/proto`, see core/src/connect.rs). The webview never opens
//! RPC connections itself. Native commands add what the webview cannot do:
//! playback via embedded libmpv (own UI) and resumable multi-connection
//! offline downloads (v47: WIRED UP — the commands existed since v6 but no
//! UI ever called them, so "download for offline" silently did nothing on
//! the desktop client; the Downloads screen now drives them).
//!
//! v6 client contract: the desktop app is an independent client. It signs in
//! with username + password (`x-niva-client: native`) and never touches
//! Google/GitHub — "Connect to …" buttons open the provider's official page
//! in the system browser (`open_in_browser`, via tauri-plugin-opener —
//! never `cmd /c start`, which is command-injection-prone on Windows).
//!
//! Every network/filesystem command is `async` + `spawn_blocking`: blocking
//! ureq calls must never run on the main thread or they freeze the whole app.
//!
//! v47 cleanup: `play_with_mpv`, `play_with_options`, the hand-rolled `Mpv`
//! loader, `spawn_position_tracker` and `watch_job` were ~250 lines of dead
//! code (registered commands no UI ever invoked, several with their own
//! bugs). Removed — the embedded engine (engine.rs) is the one playback path.

mod engine;

use niva_core::connect::{build_agent, NivaClient};
use niva_core::offline::DownloadSidecar;
use niva_core::{download_with, DownloadResult};
use serde_json::Value;
use std::path::PathBuf;
use tauri::Manager;

/// v48 native network settings (Part 7 of the product spec): a persistent
/// per-device config in the app-data dir. `allow_insecure_tls` defaults OFF
/// and only ever widens THIS app's TLS checks — never a global change, never
/// a silent fallback (the UI shows an explicit warning before it can be
/// turned on). An invalid proxy URL is ignored by the core builder so a typo
/// can never brick connectivity.
#[derive(Default, Clone, serde::Serialize, serde::Deserialize)]
struct NetworkConfig {
    #[serde(default)]
    proxy: String,
    #[serde(default)]
    allow_insecure_tls: bool,
}

fn network_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("network.json"))
}

fn load_network(app: &tauri::AppHandle) -> NetworkConfig {
    let path = match network_path(app) {
        Ok(p) => p,
        Err(_) => return NetworkConfig::default(),
    };
    std::fs::read(&path)
        .ok()
        .and_then(|raw| serde_json::from_slice(&raw).ok())
        .unwrap_or_default()
}

/// Builds a client with the token pair AND the device's network settings.
/// The refresh token rotates on use, so long-lived commands get it too —
/// niva-core transparently refreshes on 401 and the UI reads the rotated
/// pair back from the command result.
fn client_for(
    server: &str,
    net: &NetworkConfig,
    access: Option<&str>,
    refresh: Option<&str>,
) -> NivaClient {
    let client = NivaClient::with_network(
        server,
        Some(net.proxy.as_str()),
        net.allow_insecure_tls,
    );
    client.set_tokens(access, refresh);
    client
}

/// Current native network configuration (Settings → Network reads this).
#[tauri::command]
fn niva_network(app: tauri::AppHandle) -> Result<Value, String> {
    let net = load_network(&app);
    Ok(serde_json::json!({
        "proxy": net.proxy,
        "allowInsecureTls": net.allow_insecure_tls,
    }))
}

/// Persist native network settings (Settings → Network). Explicit user
/// action; the config lands atomically (tmp + rename) so a crash mid-write
/// cannot leave a corrupt file behind.
#[tauri::command]
fn niva_set_network(
    app: tauri::AppHandle,
    proxy: String,
    allow_insecure_tls: bool,
) -> Result<Value, String> {
    let net = NetworkConfig {
        proxy: proxy.trim().to_string(),
        allow_insecure_tls,
    };
    let path = network_path(&app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("cannot create config dir: {e}"))?;
    }
    let raw = serde_json::to_vec_pretty(&net).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &raw).map_err(|e| format!("cannot write config: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("cannot swap config: {e}"))?;
    Ok(serde_json::json!({
        "proxy": net.proxy,
        "allowInsecureTls": net.allow_insecure_tls,
    }))
}

/// Unary niva.v1.Api RPC — binary protobuf over HTTPS via niva-core.
/// Returns the decoded response object.
#[tauri::command]
async fn niva_call(
    app: tauri::AppHandle,
    server: String,
    method: String,
    body: Value,
    access: Option<String>,
    refresh: Option<String>,
) -> Result<Value, String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let net = load_network(&app);
        let client = client_for(&server, &net, access.as_deref(), refresh.as_deref());
        client.call(&method, &body).map(|v| {
            serde_json::json!({
                "result": v,
                "accessToken": client.access_token(),
                "refreshToken": client.refresh_token(),
            })
        })
    })
    .await
    .map_err(|e| format!("task join: {e}"))?;
    result.map_err(|e| e.to_string())
}

/// Rotate tokens: POST /api/refresh with the stored refresh token.
/// Returns `{ accessToken, refreshToken }` (refresh token is rotated server-side).
#[tauri::command]
async fn niva_refresh(app: tauri::AppHandle, server: String, refresh: String) -> Result<Value, String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let net = load_network(&app);
        let client = client_for(&server, &net, None, Some(&refresh));
        match client.refresh_tokens() {
            Ok(true) => Ok(serde_json::json!({
                "accessToken": client.access_token().unwrap_or_default(),
                "refreshToken": client.refresh_token(),
            })),
            Ok(false) => Err("refresh rejected — sign in again".to_string()),
            Err(e) => Err(e.to_string()),
        }
    })
    .await
    .map_err(|e| format!("task join: {e}"))?;
    result
}

/// Generic REST passthrough (`/api/*`, `/healthz`): lets the webview reach
/// REST endpoints through the core instead of the network. JSON by default;
/// pass `contentType` (with the body wrapped as `{"__raw": ...}`) for raw
/// payloads like CSV imports. Returns `{ status, retryAfter, body }`.
/// v16: `refresh` is installed so POST /api/logout can revoke the rotating
/// refresh token server-side (x-niva-refresh — see NivaClient::rest).
#[tauri::command]
async fn niva_rest(
    app: tauri::AppHandle,
    server: String,
    method: String,
    path: String,
    body: Option<Value>,
    access: Option<String>,
    content_type: Option<String>,
    refresh: Option<String>,
) -> Result<Value, String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let net = load_network(&app);
        let client = client_for(&server, &net, access.as_deref(), refresh.as_deref());
        client
            .rest(&method, &path, body.as_ref(), access.as_deref(), content_type.as_deref())
            .map(|r| {
                serde_json::json!({
                    "status": r.status,
                    "retryAfter": r.retry_after,
                    "body": r.body,
                })
            })
    })
    .await
    .map_err(|e| format!("task join: {e}"))?;
    result.map_err(|e| e.to_string())
}

/// Open a URL in the system browser (used by the "Connect to Google" /
/// "Connect to GitHub" buttons so authorization happens on the provider's
/// official page, per account — never with hand-made tokens).
#[tauri::command]
fn open_in_browser(url: String) -> Result<bool, String> {
    // Only http(s) — this command exists to open OAuth pages.
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("only http(s) URLs can be opened".into());
    }
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| e.to_string())?;
    Ok(true)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default()
}

/// The per-user offline directory (v47): `<app data>/niva-offline`. The UI
/// asks once per session instead of hard-coding a platform path.
#[tauri::command]
fn offline_dir(app: tauri::AppHandle) -> Result<String, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("niva-offline");
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create offline dir: {e}"))?;
    Ok(dir.display().to_string())
}

/// Download a title with its `download.json` sidecar (UPDATE 2a): segments are
/// hydrated at download time so plane-mode intro-skip works. Downloads stream
/// through the signed /stream URL — the client never talks to Google.
/// v47: resumable — the core downloader keeps `.part<i>` files + a layout
/// meta next to the output, so an interrupted download continues instead of
/// restarting, and a layout change cannot corrupt the file.
#[tauri::command]
async fn download_title(
    app: tauri::AppHandle,
    url: String,
    out_dir: String,
    title: String,
    imdb_id: String,
    duration_seconds: f64,
    segments_json: Option<String>,
    watched_at_download: Option<f64>,
    season: Option<u32>,
    episode: Option<u32>,
    connections: Option<u32>,
) -> Result<Value, String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        // v48: downloads run on the SAME network rules as RPC (proxy from the
        // Settings → Network card; env proxy as fallback).
        let net = load_network(&app);
        let agent = build_agent(Some(net.proxy.as_str()), net.allow_insecure_tls);
        let file_name = url
            .split('?')
            .next()
            .unwrap_or("media")
            .rsplit('/')
            .next()
            .unwrap_or("media")
            .to_string();
        let dir = PathBuf::from(&out_dir);
        std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create dir: {e}"))?;
        let output = dir.join(&file_name);
        let result: DownloadResult =
            download_with(&agent, &url, &output, connections.unwrap_or(6)).map_err(|e| e.to_string())?;

        let segments: Vec<niva_core::offline::SkipSegment> = segments_json
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let now = now_ms();
        let sidecar = DownloadSidecar {
            title,
            imdb_id,
            season,
            episode,
            duration_seconds,
            skipdb_segments: segments,
            getskipit_segments: vec![],
            sceneskipper_segments: vec![],
            watched_at_download: watched_at_download.unwrap_or(0.0),
            expires_at: DownloadSidecar::default_expiry(now),
            downloaded_at: now,
        };
        sidecar
            .write_next_to(&result.path)
            .map_err(|e| format!("sidecar write failed: {e}"))?;

        Ok(serde_json::json!({
            "path": result.path.display().to_string(),
            "bytes": result.bytes,
            "transferred": result.transferred,
            "sidecar": "download.json",
        }))
    })
    .await
    .map_err(|e| format!("task join: {e}"))?;
    result
}

/// Delete one offline file (+ its sidecar) from the offline dir. Refuses
/// anything outside `out_dir` — the UI only ever passes paths it got from
/// `download_title`/`offline_dir`, but the command must not become a
/// delete-arbitrary-file primitive.
#[tauri::command]
fn delete_offline(out_dir: String, path: String) -> Result<bool, String> {
    let dir = PathBuf::from(&out_dir).canonicalize().map_err(|e| e.to_string())?;
    let target = PathBuf::from(&path);
    let resolved = if target.is_absolute() {
        target.canonicalize().map_err(|e| e.to_string())?
    } else {
        dir.join(&target).canonicalize().map_err(|e| e.to_string())?
    };
    if !resolved.starts_with(&dir) {
        return Err("path is outside the offline directory".into());
    }
    let sidecar = resolved.with_file_name("download.json");
    let _ = std::fs::remove_file(&sidecar);
    std::fs::remove_file(&resolved).map_err(|e| e.to_string())?;
    Ok(true)
}

/// Reveal an offline file in the OS file manager (Downloads screen helper).
#[tauri::command]
fn reveal_offline(path: String) -> Result<bool, String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err("file is gone — re-download it".into());
    }
    tauri_plugin_opener::reveal_item_in_dir(&p).map_err(|e| e.to_string())?;
    Ok(true)
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            niva_call,
            niva_refresh,
            niva_rest,
            niva_network,
            niva_set_network,
            engine::mpv_open,
            engine::mpv_cmd,
            engine::mpv_state,
            engine::mpv_stop,
            engine::mpv_window_fullscreen,
            open_in_browser,
            offline_dir,
            download_title,
            delete_offline,
            reveal_offline
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
