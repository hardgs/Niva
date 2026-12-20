//! Nova desktop — Tauri 2 commands.
//!
//! The webview UI (../ui-dist) talks to the Worker directly over
//! Connect-JSON for library browsing; native commands here add what the
//! webview cannot do: playback via mpv, resumable multi-connection
//! downloads and long-running job watching — all backed by nova-core.

use nova_core::connect::NovaClient;
use nova_core::{download, DownloadResult};
use serde_json::Value;
use std::path::PathBuf;

/// Builds a client with the access token only. Refresh tokens rotate on use, so
/// only `nova_refresh` may spend one — the UI stores the rotated result.
fn client_for(server: &str, access: Option<&str>, _refresh: Option<&str>) -> NovaClient {
    let client = NovaClient::new(server);
    client.set_tokens(access, None);
    client
}

/// Unary nova.v1.Api RPC (Connect-JSON). Returns the raw response object.
#[tauri::command]
fn nova_call(
    server: String,
    method: String,
    body: Value,
    access: Option<String>,
    refresh: Option<String>,
) -> Result<Value, String> {
    let client = client_for(&server, access.as_deref(), refresh.as_deref());
    client.call(&method, &body).map_err(|e| e.to_string())
}

/// Rotate tokens: POST /api/refresh with the stored refresh token.
/// Returns `{ accessToken, refreshToken }` (refresh token is rotated server-side).
#[tauri::command]
fn nova_refresh(server: String, refresh: String) -> Result<Value, String> {
    let client = NovaClient::new(&server);
    client.set_tokens(None, Some(&refresh));
    match client.refresh_tokens() {
        Ok(true) => Ok(serde_json::json!({
            "accessToken": client.access_token().unwrap_or_default(),
            "refreshToken": client.refresh_token().unwrap_or(refresh),
        })),
        Ok(false) => Err("refresh rejected — sign in again".to_string()),
        Err(e) => Err(e.to_string()),
    }
}

/// Sign a stream token server-side and return the playable URL.
#[tauri::command]
fn get_stream_url(
    server: String,
    title_id: String,
    file: String,
    access: Option<String>,
    refresh: Option<String>,
) -> Result<String, String> {
    let client = client_for(&server, access.as_deref(), refresh.as_deref());
    client.stream_url(&title_id, &file).map_err(|e| e.to_string())
}

/// Watch a job until completion (polls GetJob every 2 s).
#[tauri::command]
fn watch_job(
    server: String,
    job_id: String,
    timeout_secs: u64,
    access: Option<String>,
    refresh: Option<String>,
) -> Result<Value, String> {
    let client = client_for(&server, access.as_deref(), refresh.as_deref());
    client.wait_job(&job_id, timeout_secs).map_err(|e| e.to_string())
}

/// Play a URL with mpv (must be installed on the host).
/// HEVC 10-bit does not play in every webview — mpv is the reliable path.
#[tauri::command]
fn play_with_mpv(url: String, title: Option<String>) -> Result<bool, String> {
    let mut cmd = std::process::Command::new("mpv");
    cmd.arg("--force-window=yes")
        .arg(&format!("--title={}", title.unwrap_or_else(|| "Nova".into())))
        .arg(&url)
        .spawn()
        .map_err(|e| format!("mpv not available: {e}"))?;
    Ok(true)
}

/// Resumable multi-connection download of a URL into `out_dir`.
#[tauri::command]
fn download_release(
    url: String,
    out_dir: String,
    connections: Option<u32>,
) -> Result<Value, String> {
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
        download(&url, &output, connections.unwrap_or(6)).map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "path": result.path.display().to_string(),
        "bytes": result.bytes,
        "transferred": result.transferred,
    }))
}

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            nova_call,
            nova_refresh,
            get_stream_url,
            watch_job,
            play_with_mpv,
            download_release
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
