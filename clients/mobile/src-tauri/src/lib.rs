//! Niva mobile — Tauri 2 commands (Android).
//!
//! ONE shared core for every native client: this crate is a thin Tauri shell
//! over `niva-core` (the same protobuf Connect client / downloader / cache the
//! desktop app uses). The webview runs the shared UI (../ui-dist, synced from
//! ui/public by `backend/scripts/sync-ui.mjs`) for the whole catalog
//! experience — and routes ALL of its API traffic through these commands
//! (`window.__TAURI__.core.invoke`), so the webview itself never opens an
//! external connection: the Rust core owns every HTTPS request and speaks
//! **binary protobuf** for niva.v1.Api (`content-type: application/proto`,
//! see core/src/connect.rs). Playback on Android goes through **libmpv**
//! (the v47 reality — the old Media3/ExoPlayer design was replaced in v15):
//! the `NivaMpv` JS bridge installed by android-patch/MainActivity.kt drives
//! dev.jdtech.mpv on a surface behind the transparent webview, and (since
//! v47) also streams offline downloads to the app-private dir.

use niva_core::connect::NivaClient;
use serde_json::Value;

/// Builds a client with the token pair. Refresh tokens rotate on use; the
/// core auto-refreshes on 401 when a refresh token is installed and reports
/// the (possibly rotated) pair back to the UI, which persists it.
fn client_for(server: &str, access: Option<&str>, refresh: Option<&str>) -> NivaClient {
    let client = NivaClient::new(server);
    client.set_tokens(access, refresh);
    client
}

/// Unary niva.v1.Api RPC — binary protobuf over HTTPS via niva-core.
/// Returns `{ result, accessToken, refreshToken }` (persist the pair when it
/// changed).
#[tauri::command]
async fn niva_call(
    server: String,
    method: String,
    body: Value,
    access: Option<String>,
    refresh: Option<String>,
) -> Result<Value, String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let client = client_for(&server, access.as_deref(), refresh.as_deref());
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

/// Generic REST passthrough (`/api/*`, `/healthz`) so the webview reaches
/// REST endpoints through the core instead of the network. JSON by default;
/// pass `contentType` (with the body wrapped as `{"__raw": ...}`) for raw
/// payloads like CSV imports. Returns `{ status, retryAfter, body }`.
/// v16: `refresh` is installed so POST /api/logout can revoke the rotating
/// refresh token server-side (x-niva-refresh — see NivaClient::rest).
#[tauri::command]
async fn niva_rest(
    server: String,
    method: String,
    path: String,
    body: Option<Value>,
    access: Option<String>,
    content_type: Option<String>,
    refresh: Option<String>,
) -> Result<Value, String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let client = client_for(&server, access.as_deref(), refresh.as_deref());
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

/// Rotate tokens: POST /api/refresh with the stored refresh token.
/// Returns `{ accessToken, refreshToken }` (the server rotates the refresh
/// token on every use, so the UI MUST persist the new pair).
#[tauri::command]
async fn niva_refresh(server: String, refresh: String) -> Result<Value, String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let client = NivaClient::new(&server);
        client.set_tokens(None, Some(&refresh));
        match client.refresh_tokens() {
            Ok(true) => Ok(serde_json::json!({
                "accessToken": client.access_token().unwrap_or_default(),
                "refreshToken": client.refresh_token().unwrap_or(refresh),
            })),
            Ok(false) => Err("refresh rejected — sign in again".to_string()),
            Err(e) => Err(e.to_string()),
        }
    })
    .await
    .map_err(|e| format!("task join: {e}"))?;
    result
}

/// Sign a stream token server-side and return the playable URL
/// (absolute — `/stream/<titleId>/<file>?t=<token>`, ExoPlayer-safe).
#[tauri::command]
async fn get_stream_url(
    server: String,
    title_id: String,
    file: String,
    access: Option<String>,
    refresh: Option<String>,
) -> Result<String, String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let client = client_for(&server, access.as_deref(), refresh.as_deref());
        client.stream_url(&title_id, &file).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("task join: {e}"))?;
    result
}

/// Open a URL in the system browser — used by the "Connect to Google" /
/// "Connect to GitHub" service buttons so OAuth happens on the provider's
/// official page (per account, never hand-made tokens).
#[tauri::command]
fn open_in_browser(url: String) -> Result<bool, String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("only http(s) URLs can be opened".into());
    }
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| e.to_string())?;
    Ok(true)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            niva_call, niva_rest, niva_refresh, get_stream_url, open_in_browser
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
