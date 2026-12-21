//! Niva mobile — Tauri 2 commands (Android).
//!
//! ONE shared core for every native client: this crate is a thin Tauri shell
//! over `niva-core` (the same Connect client / downloader / cache the desktop
//! app uses). The webview runs the shared UI (../ui-dist, synced from
//! ui/public) for the whole catalog experience; playback on Android goes
//! through **ExoPlayer (Media3)** — NOT libmpv — via the `NivaAndroid` JS
//! bridge installed by android-patch/MainActivity.kt.

use niva_core::connect::NivaClient;
use serde_json::Value;

/// Builds a client with the access token only. Refresh tokens rotate on use,
/// so only `niva_refresh` may spend one — the UI stores the rotated result.
fn client_for(server: &str, access: Option<&str>) -> NivaClient {
    let client = NivaClient::new(server);
    client.set_tokens(access, None);
    client
}

/// Unary niva.v1.Api RPC (Connect-JSON). Returns the raw response object.
#[tauri::command]
fn niva_call(server: String, method: String, body: Value, access: Option<String>) -> Result<Value, String> {
    let client = client_for(&server, access.as_deref());
    client.call(&method, &body).map_err(|e| e.to_string())
}

/// Rotate tokens: POST /api/refresh with the stored refresh token.
/// Returns `{ accessToken, refreshToken }` (the server rotates the refresh
/// token on every use, so the UI MUST persist the new pair).
#[tauri::command]
fn niva_refresh(server: String, refresh: String) -> Result<Value, String> {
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
}

/// Sign a stream token server-side and return the playable URL
/// (`/stream/<titleId>/<file>?t=<token>` — query-token, ExoPlayer-safe).
#[tauri::command]
fn get_stream_url(server: String, title_id: String, file: String, access: Option<String>) -> Result<String, String> {
    let client = client_for(&server, access.as_deref());
    client.stream_url(&title_id, &file).map_err(|e| e.to_string())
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
        .invoke_handler(tauri::generate_handler![niva_call, niva_refresh, get_stream_url, open_in_browser])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
