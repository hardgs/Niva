//! Niva desktop — Tauri 2 commands.
//!
//! The webview UI (../ui-dist) routes its API traffic through THIS process
//! (niva_call / niva_rest / niva_refresh): the Rust core owns every external
//! connection and speaks **binary protobuf over HTTPS** for niva.v1.Api
//! (`application/proto`, see core/src/connect.rs). The webview never opens
//! RPC connections itself. Native commands add what the webview cannot do:
//! playback via mpv (with its own native controls), resumable multi-connection
//! downloads and long-running job watching — all backed by niva-core.
//!
//! v6 client contract: the desktop app is an independent client. It signs in
//! with username + password (`x-niva-client: native`) and never touches
//! Google/GitHub — "Connect to …" buttons open the provider's official page
//! in the system browser (`open_in_browser` below, via tauri-plugin-opener —
//! never `cmd /c start`, which is command-injection-prone on Windows).
//!
//! Every network/filesystem command is `async` + `spawn_blocking`: blocking
//! ureq calls must never run on the main thread or they freeze the whole app
//! (a 1 h `watch_job` poll used to hang the window for its entire duration).

mod engine;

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
    /// NOTE: silencedetect only MARKS silences in mpv's log — mpv has no
    /// standalone silence-skipping filter; this is detection-only.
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

/// Builds a client with the token pair. The refresh token rotates on use, so
/// long-lived commands (watch_job) get it too — niva-core transparently
/// refreshes on 401 and the UI reads the rotated pair back from the command
/// result (see `WithTokens`).
fn client_for(server: &str, access: Option<&str>, refresh: Option<&str>) -> NivaClient {
    let client = NivaClient::new(server);
    client.set_tokens(access, refresh);
    client
}

/// Result envelope for commands that may rotate the refresh token mid-flight:
/// the UI must persist `refreshToken` when it changes.
fn token_payload(client: &NivaClient, fallback_refresh: Option<&str>) -> Value {
    serde_json::json!({
        "accessToken": client.access_token().unwrap_or_default(),
        "refreshToken": client.refresh_token().or_else(|| fallback_refresh.map(str::to_string)).unwrap_or_default(),
    })
}

/// Unary niva.v1.Api RPC — binary protobuf over HTTPS via niva-core.
/// Returns the decoded response object.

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

/// Rotate tokens: POST /api/refresh with the stored refresh token.
/// Returns `{ accessToken, refreshToken }` (refresh token is rotated server-side).
#[tauri::command]
async fn niva_refresh(server: String, refresh: String) -> Result<Value, String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let client = NivaClient::new(&server);
        client.set_tokens(None, Some(&refresh));
        match client.refresh_tokens() {
            Ok(true) => Ok(token_payload(&client, Some(&refresh))),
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

/// Sign a stream token server-side and return the playable URL
/// (absolute — the Worker answers with an absolute URL; niva-core never
/// double-prefixes the server base).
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

/// Watch a job until completion (polls GetJob every 2 s). Long-running — the
/// refresh token is installed so an access-token expiry mid-watch transparently
/// rotates instead of aborting the watch.
#[tauri::command]
async fn watch_job(
    server: String,
    job_id: String,
    timeout_secs: u64,
    access: Option<String>,
    refresh: Option<String>,
) -> Result<Value, String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let client = client_for(&server, access.as_deref(), refresh.as_deref());
        client.wait_job(&job_id, timeout_secs).map(|v| {
            serde_json::json!({
                "job": v,
                "accessToken": client.access_token(),
                "refreshToken": client.refresh_token(),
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

/// Background watch-position sync for external mpv playback.
///
/// mpv is started with `--input-ipc-server=<socket>`; this thread polls
/// `time-pos` every 10 s and posts `UpdateWatchPosition` as binary protobuf
/// through niva-core. Best effort by design: any failure (no socket, mpv
/// closed, offline) just ends the thread — playback itself is never disturbed.
/// Unix only; on Windows the watch thread is skipped (named-pipe IPC can be
/// added later).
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
    let mut cmd = Mpv::default();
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

    let mut cmd = Mpv::default();
    cmd.arg("--force-window=yes")
        .arg(&format!("--title={}", title.unwrap_or_else(|| "Niva".into())));
    if options.skip_silence {
        // Detect silence > 0.5 s at -50 dB (UPDATE 6a). Detection-only:
        // mpv marks the silences in its log, it does not skip them.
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
            // `--bandwidth` does NOT exist in mpv (it is an mplayer option —
            // passing it made mpv exit at startup and playback silently die).
            // The ffmpeg http protocol exposes the rate limit instead:
            // limit_rate is bytes/s.
            let bytes_per_sec = kbps.saturating_mul(1000) / 8;
            cmd.arg(format!("--stream-lavf-o=limit_rate={bytes_per_sec}")); // UPDATE 6m (native only)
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
    cmd.spawn()?;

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
async fn download_title(
    url: String,
    out_dir: String,
    title: String,
    imdb_id: String,
    duration_seconds: f64,
    segments_json: Option<String>,
    watched_at_download: Option<f64>,
    connections: Option<u32>,
) -> Result<Value, String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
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
    })
    .await
    .map_err(|e| format!("task join: {e}"))?;
    result
}

/// Resumable multi-connection download of a URL into `out_dir`.
#[tauri::command]
async fn download_release(
    url: String,
    out_dir: String,
    connections: Option<u32>,
) -> Result<Value, String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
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
    })
    .await
    .map_err(|e| format!("task join: {e}"))?;
    result
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            niva_call,
            niva_refresh,
            niva_rest,
            get_stream_url,
            watch_job,
            engine::mpv_open,
            engine::mpv_cmd,
            engine::mpv_state,
            engine::mpv_stop,
            play_with_mpv,
            play_with_options,
            download_release,
            download_title,
            open_in_browser
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// libmpv loaded in-process (no mpv executable). Options are collected like CLI
/// flags; spawn() opens mpv's own window on a background thread.
#[derive(Default)]
struct Mpv(Vec<String>);

impl Mpv {
    fn arg(&mut self, a: impl AsRef<str>) -> &mut Self {
        self.0.push(a.as_ref().to_string());
        self
    }

    fn spawn(&mut self) -> Result<(), String> {
        use std::ffi::{c_char, c_int, c_void, CString};
        type Handle = *mut c_void;
        const NAME: &str = if cfg!(windows) { "libmpv-2.dll" } else if cfg!(target_os = "macos") { "libmpv.2.dylib" } else { "libmpv.so.2" };
        const OLD_NAME: &str = "libmpv.so.1"; // Ubuntu 22.04
        #[repr(C)]
        struct Event { id: c_int, error: c_int, userdata: u64, data: *mut c_void }

        let args = std::mem::take(&mut self.0);
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let run = || -> Result<(), Box<dyn std::error::Error>> {
                unsafe {
                    let lib = libloading::Library::new(NAME).or_else(|e| libloading::Library::new(OLD_NAME).map_err(|_| e))?;
                    let create: libloading::Symbol<unsafe extern "C" fn() -> Handle> = lib.get(b"mpv_create")?;
                    let set: libloading::Symbol<unsafe extern "C" fn(Handle, *const c_char, *const c_char) -> c_int> = lib.get(b"mpv_set_option_string")?;
                    let init: libloading::Symbol<unsafe extern "C" fn(Handle) -> c_int> = lib.get(b"mpv_initialize")?;
                    let command: libloading::Symbol<unsafe extern "C" fn(Handle, *const *const c_char) -> c_int> = lib.get(b"mpv_command")?;
                    let wait: libloading::Symbol<unsafe extern "C" fn(Handle, f64) -> *const Event> = lib.get(b"mpv_wait_event")?;
                    let destroy: libloading::Symbol<unsafe extern "C" fn(Handle)> = lib.get(b"mpv_terminate_destroy")?;

                    let mpv = create();
                    if mpv.is_null() { return Err("mpv_create failed".into()); }
                    let option = |k: &str, v: &str| -> Result<(), std::ffi::NulError> {
                        set(mpv, CString::new(k)?.as_ptr(), CString::new(v)?.as_ptr());
                        Ok(())
                    };
                    for k in ["osc", "input-default-bindings", "input-vo-keyboard"] { option(k, "yes")?; }
                    let mut url = String::new();
                    for a in &args {
                        match a.strip_prefix("--") {
                            Some(flag) => {
                                let (k, v) = flag.split_once('=').unwrap_or((flag, "yes"));
                                option(if k == "sub-file" { "sub-files-append" } else { k }, v)?;
                            }
                            None => url = a.clone(),
                        }
                    }
                    if init(mpv) < 0 { destroy(mpv); return Err("mpv_initialize failed".into()); }
                    let load = CString::new("loadfile")?;
                    let url = CString::new(url)?;
                    let cmd = [load.as_ptr(), url.as_ptr(), std::ptr::null()];
                    if command(mpv, cmd.as_ptr()) < 0 { destroy(mpv); return Err("could not open the stream".into()); }
                    let _ = tx.send(Ok(()));
                    // 1 = shutdown (window closed), 7 = end of file
                    loop { if matches!((*wait(mpv, 1.0)).id, 1 | 7) { break; } }
                    destroy(mpv);
                }
                Ok(())
            };
            if let Err(e) = run() { let _ = tx.send(Err(format!("libmpv not available: {e}"))); }
        });
        rx.recv().map_err(|e| e.to_string())?
    }
}
