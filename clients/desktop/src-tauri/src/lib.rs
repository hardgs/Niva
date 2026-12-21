//! Niva desktop — Tauri 2 commands.
//!
//! The webview UI (../ui-dist) talks to the Worker directly over
//! Connect-JSON for library browsing; native commands here add what the
//! webview cannot do: playback via mpv (with its own native controls),
//! resumable multi-connection downloads and long-running job watching — all
//! backed by niva-core.
//!
//! v6 client contract: the desktop app is an independent client. It signs in
//! with username + password (`x-niva-client: native`, done in the webview via
//! fetch) and never touches Google/GitHub — "Connect to …" buttons open the
//! provider's official page in the system browser (`open_in_browser` below).

use niva_core::connect::NivaClient;
use niva_core::offline::DownloadSidecar;
use niva_core::{download, DownloadResult};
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
    /// Secondary subtitle file (dual subtitles — loaded as track 2 and
    /// selected via --secondary-sid; the previous `--secondary-sub-file`
    /// flag does not exist in mpv and made the dual-sub path dead).
    secondary_sub: Option<String>,
    /// Bandwidth cap in kbps (0 = unlimited).
    max_bandwidth_kbps: Option<u64>,
    /// Resume position in seconds (mpv `--start`).
    resume_seconds: Option<f64>,
    /// Server + title context for background watch-position sync while the
    /// external mpv window plays (mpv JSON IPC, unix only; best effort).
    track: Option<TrackContext>,
}

#[derive(Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct TrackContext {
    server: String,
    title_id: String,
    access: Option<String>,
    device_id: Option<String>,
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

/// Open a URL in the system browser (used by the "Connect to Google" /
/// "Connect to GitHub" buttons so authorization happens on the provider's
/// official page, per account — never with hand-made tokens).
#[tauri::command]
fn open_in_browser(url: String) -> Result<bool, String> {
    // Only http(s) — this command exists to open OAuth pages.
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("only http(s) URLs can be opened".into());
    }
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(&url);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("cmd");
        c.args(["/c", "start", "", &url]);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(&url);
        c
    };
    cmd.spawn().map_err(|e| format!("cannot open a browser: {e}"))?;
    Ok(true)
}

/// Background watch-position sync for external mpv playback.
///
/// mpv is started with `--input-ipc-server=<socket>`; this thread polls
/// `time-pos` every 10 s and posts `UpdateWatchPosition` over Connect-JSON.
/// Best effort by design: any failure (no socket, mpv closed, offline) just
/// ends the thread — playback itself is never disturbed. Unix only; on
/// Windows the watch thread is skipped (named-pipe IPC can be added later).
#[cfg(unix)]
fn spawn_position_tracker(sock: PathBuf, track: TrackContext) {
    std::thread::spawn(move || {
        use std::io::{BufRead, BufReader, Write};
        let client = NivaClient::new(&track.server);
        client.set_tokens(track.access.as_deref(), None);
        let device = track.device_id.clone().unwrap_or_else(|| "desktop".into());
        // mpv creates the socket shortly after spawn — retry for ~5 s.
        let mut reader = None;
        for _ in 0..10 {
            if let Ok(s) = std::os::unix::net::UnixStream::connect(&sock) {
                reader = Some(s);
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
        let mut stream = match reader {
            Some(s) => s,
            None => return,
        };
        let mut last: f64 = 0.0;
        loop {
            let req = "{\"command\":[\"get_property\",\"time-pos\"]}\n";
            if stream.write_all(req.as_bytes()).is_err() {
                return; // mpv closed the socket
            }
            let mut line = String::new();
            let mut buf = BufReader::new(stream.try_clone().expect("stream clone"));
            if buf.read_line(&mut line).is_err() {
                return;
            }
            if let Ok(v) = serde_json::from_str::<Value>(line.trim()) {
                if let Some(pos) = v.get("data").and_then(|d| d.as_f64()) {
                    if (pos - last).abs() >= 8.0 && pos > 0.0 {
                        last = pos;
                        let body = serde_json::json!({
                            "titleId": track.title_id,
                            "positionSeconds": pos,
                            "eventAt": now_ms(),
                            "deviceId": device,
                        });
                        // Idempotent on the server (LWW by event_at); failures
                        // are silently dropped — the next tick retries anyway.
                        let _ = client.call("UpdateWatchPosition", &body);
                    }
                }
            }
            std::thread::sleep(std::time::Duration::from_secs(10));
        }
    });
}

#[cfg(not(unix))]
fn spawn_position_tracker(_sock: PathBuf, _track: TrackContext) {}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default()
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
/// subtitles (`--sub-file` × 2 + `--secondary-sid=auto`), the bandwidth cap
/// and a resume position. When a track context is given, a background thread
/// keeps the server-side watch position in sync over mpv's JSON IPC.
/// mpv preserves pitch by default, so 2× never sounds like chipmunks (UPDATE 6h).
#[tauri::command]
fn play_with_options(url: String, title: Option<String>, options: PlayerOptions) -> Result<bool, String> {
    // JSON IPC socket for the background position tracker (unix only).
    #[cfg(unix)]
    let ipc_path: Option<PathBuf> = if options.track.is_some() {
        let mut p = std::env::temp_dir();
        p.push(format!("niva-mpv-{}.sock", std::process::id()));
        Some(p)
    } else {
        None
    };
    #[cfg(not(unix))]
    let ipc_path: Option<PathBuf> = None;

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
        // Dual subtitles: load the secondary file as an extra track and mark
        // it secondary. (`--secondary-sub-file` never existed in mpv.)
        cmd.arg(format!("--sub-file={sub}"))
            .arg("--secondary-sid=auto");
    }
    if let Some(kbps) = options.max_bandwidth_kbps {
        if kbps > 0 {
            cmd.arg(format!("--bandwidth={kbps}")); // UPDATE 6m (native only)
        }
    }
    if let Some(start) = options.resume_seconds {
        if start > 0.0 {
            cmd.arg(format!("--start={start}"));
        }
    }
    if let Some(sock) = &ipc_path {
        cmd.arg(format!("--input-ipc-server={}", sock.to_string_lossy()));
    }
    cmd.arg(&url);
    cmd.spawn().map_err(|e| format!("mpv not available: {e}"))?;

    // Keep the server-side position in sync while the external window plays.
    // Detached: the tracker thread ends when mpv closes its socket.
    if let Some(sock) = ipc_path {
        if let Some(track) = options.track {
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(300));
                spawn_position_tracker(sock, track);
            });
        }
    }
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
    let now = now_ms();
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
            download_title,
            open_in_browser
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
