//! Niva desktop — Tauri 2 commands.
//!
//! The webview UI (../ui-dist) talks to the Worker directly over
//! Connect-JSON for library browsing; native commands here add what the
//! webview cannot do: playback via mpv, resumable multi-connection
//! downloads and long-running job watching — all backed by niva-core.

use niva_core::connect::NivaClient;
use niva_core::{download, DownloadResult};
use niva_core::offline::DownloadSidecar;
use serde_json::Value;
use std::path::PathBuf;

/// Player options mirrored from the per-profile player_settings (UPDATE 6).
#[derive(Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct PlayerOptions {
    /// Skip silence > 0.5 s at -50 dB (mpv silencedetect; default off).
    skip_silence: bool,
    /// EBU R128 loudness normalization (default off).
    loudness_normalize: bool,
    /// Playback speed 0.5–3 (mpv preserves pitch by default).
    speed: Option<f64>,
    /// Subtitle sync offset in seconds (±30).
    sub_offset: Option<f64>,
    /// Secondary subtitle file (dual subtitles, UPDATE 12a: --secondary-sid).
    secondary_sub: Option<String>,
    /// Bandwidth cap in kbps (0 = unlimited).
    max_bandwidth_kbps: Option<u64>,
}

/// Builds a client with the access token only. Refresh tokens rotate on use, so
/// only `niva_refresh` may spend one — the UI stores the rotated result.
fn client_for(server: &str, access: Option<&str>, _refresh: Option<&str>) -> NivaClient {
    let client = NivaClient::new(server);
    client.set_tokens(access, None);
    client
}

/// Unary niva.v1.Api RPC (Connect-JSON). Returns the raw response object.
#[tauri::command]
fn niva_call(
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
        .arg(&format!("--title={}", title.unwrap_or_else(|| "Niva".into())))
        .arg(&url)
        .spawn()
        .map_err(|e| format!("mpv not available: {e}"))?;
    Ok(true)
}

/// Play with the per-profile player options (UPDATE 6): skip-silence,
/// loudness normalization, pitch-preserving speed, subtitle sync offset, dual
/// subtitles (--secondary-sid) and the bandwidth cap. mpv preserves pitch by
/// default, so 2× never sounds like chipmunks (UPDATE 6h).
#[tauri::command]
fn play_with_options(url: String, title: Option<String>, options: PlayerOptions) -> Result<bool, String> {
    let mut cmd = std::process::Command::new("mpv");
    cmd.arg("--force-window=yes")
        .arg(&format!("--title={}", title.unwrap_or_else(|| "Niva".into())));
    if options.skip_silence {
        // Detect silence > 0.5 s at -50 dB and skip it (UPDATE 6a).
        cmd.arg("--af=lavfi=[silencedetect=noise=-50dB:d=0.5]");
    }
    if options.loudness_normalize {
        // EBU R128 loudness (UPDATE 6i — not available on the web player).
        cmd.arg("--af=loudnorm");
    }
    if let Some(speed) = options.speed {
        cmd.arg(format!("--speed={speed}"));
    }
    if let Some(offset) = options.sub_offset {
        cmd.arg(format!("--sub-delay={offset}"));
    }
    if let Some(sub) = &options.secondary_sub {
        cmd.arg(format!("--sub-file={sub}"))
            .arg("--secondary-sub-file")
            .arg(sub)
            .arg("--secondary-sid=auto");
    }
    if let Some(kbps) = options.max_bandwidth_kbps {
        if kbps > 0 {
            cmd.arg(format!("--bandwidth={kbps}")); // UPDATE 6m (native only)
        }
    }
    cmd.arg(&url)
        .spawn()
        .map_err(|e| format!("mpv not available: {e}"))?;
    Ok(true)
}

/// Download a title with its `download.json` sidecar (UPDATE 2a): segments are
/// hydrated at download time so plane-mode intro-skip works. Downloads stream
/// through the signed /stream URL — the client never talks to Google.
#[tauri::command]
fn download_title(
    url: String,
    out_dir: String,
    title: String,
    imdb_id: String,
    duration_seconds: f64,
    segments_json: Option<String>,
    watched_at_download: Option<f64>,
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

    let segments: Vec<niva_core::offline::SkipSegment> = segments_json
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default();
    let sidecar = DownloadSidecar {
        title,
        imdb_id,
        season: None,
        episode: None,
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
            niva_call,
            niva_refresh,
            get_stream_url,
            watch_job,
            play_with_mpv,
            play_with_options,
            download_release,
            download_title
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
