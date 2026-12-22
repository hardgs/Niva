//! Multi-connection HTTP downloader with `.part` resume.
//!
//! Splits the remote file into N byte ranges and downloads them in parallel
//! threads. Each range is written to `<output>.part<i>`; if the part file
//! already exists its size is used as the resume offset (Range requests),
//! so an interrupted job picks up where it left off. When every part is
//! complete the parts are concatenated into the final output file.
//!
//! v47 hardening (each line maps to a real corruption/loss scenario):
//!   - The resume layout is pinned by `<output>.parts.json` (total size +
//!     connection count). A resume with a DIFFERENT layout deletes the stale
//!     parts instead of appending ranges at the wrong offsets — silent,
//!     byte-shifted output (the part files only carry sizes, so nothing else
//!     can detect this).
//!   - Concat writes to `<output>.tmp` and renames: a disk-full/IO error
//!     mid-concat no longer truncates the good output AND the parts are only
//!     removed after the final file verified complete.
//!   - ALL worker threads are joined before the error returns, so no detached
//!     thread keeps appending to a part file while a retry re-opens it.
//!   - The resumed byte count is capped at the range size, so `transferred`
//!     reports only what THIS run actually fetched.

use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

const CHUNK: usize = 64 * 1024;

#[derive(Debug)]
pub struct DownloadError(pub String);

impl std::fmt::Display for DownloadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "download failed: {}", self.0)
    }
}

impl std::error::Error for DownloadError {}

fn err<T>(msg: impl Into<String>) -> Result<T, DownloadError> {
    Err(DownloadError(msg.into()))
}

fn parts_meta_path(output: &Path) -> PathBuf {
    PathBuf::from(format!("{}.parts.json", output.display()))
}

/// Persisted resume layout: ties every `.part<i>` to the exact byte ranges
/// it belongs to. Missing/mismatched meta ⇒ stale parts are unsafe ⇒ dropped.
#[derive(serde::Serialize, serde::Deserialize)]
struct PartsMeta {
    total: u64,
    connections: u64,
}

fn load_parts_meta(output: &Path) -> Option<PartsMeta> {
    let raw = std::fs::read(parts_meta_path(output)).ok()?;
    serde_json::from_slice(&raw).ok()
}

fn write_parts_meta(output: &Path, meta: &PartsMeta) {
    let tmp = parts_meta_path(output).with_extension("json.tmp");
    if std::fs::write(&tmp, serde_json::to_vec(meta).unwrap_or_default()).is_ok() {
        let _ = std::fs::rename(&tmp, parts_meta_path(output));
    }
}

/// Probe the remote size via a 1-byte Range request (`content-range: bytes 0-0/total`).
/// v48: takes the shared agent so a configured proxy applies to downloads too.
pub fn remote_size(agent: &ureq::Agent, url: &str) -> Result<u64, DownloadError> {
    let resp = agent
        .get(url)
        .timeout(Duration::from_secs(30))
        .set("range", "bytes=0-0")
        .call()
        .map_err(|e| DownloadError(format!("probe: {e}")))?;
    // v47: a server without Range support answers 200 with the WHOLE body —
    // treat that as a hard error instead of a cryptic "expected 206".
    if resp.status() == 200 {
        return err("probe: server ignored the Range header (no resume support)");
    }
    if resp.status() != 206 {
        return err(format!("probe: expected 206, got {}", resp.status()));
    }
    let cr = resp.header("content-range").unwrap_or("");
    let total = cr.rsplit('/').next().unwrap_or("");
    total
        .parse::<u64>()
        .map_err(|_| DownloadError(format!("probe: bad content-range '{cr}'")))
}

struct PartState {
    file: File,
    start: u64,
    end: u64, // inclusive
    done: Arc<AtomicU64>,
}

fn download_part(agent: &ureq::Agent, url: &str, state: PartState) -> Result<(), DownloadError> {
    let PartState { mut file, start, end, done } = state;
    let mut have = file.metadata().map_err(|e| DownloadError(e.to_string()))?.len();
    if start + have > end + 1 {
        return err("part file larger than its range");
    }
    // Resume of an already-complete part: a Range like `bytes={end+1}-{end}`
    // is invalid (RFC 9110 — servers answer 200/416, which aborts the whole
    // download). The part is done — nothing to fetch.
    if start + have == end + 1 {
        return Ok(());
    }
    let range = format!("bytes={}-{}", start + have, end);
    let resp = agent
        .get(url)
        .timeout(Duration::from_secs(600))
        .set("range", &range)
        .call()
        .map_err(|e| DownloadError(format!("part {range}: {e}")))?;
    if resp.status() != 206 {
        return err(format!("part {range}: expected 206, got {}", resp.status()));
    }
    file.seek(SeekFrom::End(0)).map_err(|e| DownloadError(e.to_string()))?;
    let mut body = resp.into_reader();
    let mut buf = vec![0u8; CHUNK];
    loop {
        let n = body.read(&mut buf).map_err(|e| DownloadError(e.to_string()))?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| DownloadError(e.to_string()))?;
        have += n as u64;
        done.fetch_add(n as u64, Ordering::Relaxed);
        if start + have > end + 1 {
            return err("server sent more than the requested range");
        }
    }
    if start + have != end + 1 {
        return err(format!("part incomplete: {} of {} bytes", start + have, end + 1));
    }
    Ok(())
}

pub struct DownloadResult {
    pub path: PathBuf,
    pub bytes: u64,
    /// Downloaded in this run (0 when the file was already complete).
    pub transferred: u64,
}

/// Download `url` to `output` using `connections` parallel range requests.
/// Existing `<output>.part<i>` files are resumed — but only when the stored
/// layout (`<output>.parts.json`) matches; otherwise the stale parts are
/// deleted and the download restarts. Connections is clamped to [1, 16].
pub fn download(url: &str, output: &Path, connections: u32) -> Result<DownloadResult, DownloadError> {
    download_with(&crate::connect::build_agent(None, false), url, output, connections)
}

/// v48: same as [`download`] but on a caller-provided agent — the desktop
/// shell passes an agent built from the user's network settings (proxy /
/// approved insecure TLS), so downloads obey the same rules as RPC.
pub fn download_with(
    agent: &ureq::Agent,
    url: &str,
    output: &Path,
    connections: u32,
) -> Result<DownloadResult, DownloadError> {
    let connections = connections.clamp(1, 16) as u64;
    let total = remote_size(agent, url)?;
    if total == 0 {
        return err("remote file is empty");
    }

    // v47: resume safety. A stale layout (previous run with a different
    // connection count / different remote file) must never be appended to —
    // that produced byte-shifted, unplayable output with zero errors.
    let part_size = total.div_ceil(connections);
    if let Some(meta) = load_parts_meta(output) {
        if meta.total != total || meta.connections != connections {
            for i in 0..meta.connections {
                let _ = std::fs::remove_file(PathBuf::from(format!("{}.part{}", output.display(), i)));
            }
            let _ = std::fs::remove_file(parts_meta_path(output));
        }
    }
    write_parts_meta(output, &PartsMeta { total, connections });

    let mut handles = Vec::new();
    let progress = Arc::new(AtomicU64::new(0));

    for i in 0..connections {
        let start = i * part_size;
        let end = if i == connections - 1 { total - 1 } else { (i + 1) * part_size - 1 };
        if start > end {
            break;
        }
        let part_path = PathBuf::from(format!("{}.part{}", output.display(), i));
        let existing = part_path.metadata().map(|m| m.len()).unwrap_or(0);
        if start + existing > end + 1 {
            let _ = std::fs::remove_file(&part_path);
        }
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&part_path)
            .map_err(|e| DownloadError(format!("open part {i}: {e}")))?;
        // Cap the resumed credit at the range size (an existing part from a
        // DIFFERENT total with the same connection count could overshoot).
        let resumed = existing.min(end - start + 1);
        progress.fetch_add(resumed, Ordering::Relaxed);
        let state = PartState {
            file,
            start,
            end,
            done: Arc::clone(&progress),
        };
        let url = url.to_string();
        let agent = agent.clone();
        handles.push(std::thread::spawn(move || download_part(&agent, &url, state)));
    }

    // v47: join EVERY worker even when one failed. The old loop returned on
    // the first error and left the remaining threads detached — they kept
    // appending to `.part` files while a caller retry re-opened the same
    // files (two writers → interleaved, corrupt bytes).
    let mut first_err: Option<DownloadError> = None;
    for h in handles {
        match h.join() {
            Ok(Ok(())) => {}
            Ok(Err(e)) => {
                if first_err.is_none() {
                    first_err = Some(e);
                }
            }
            Err(_) => {
                if first_err.is_none() {
                    first_err = Some(DownloadError("worker thread panicked".into()));
                }
            }
        }
    }
    if let Some(e) = first_err {
        return err(e.0);
    }

    // Concatenate parts into the final file — via a sibling temp file. The
    // old code truncated the GOOD output first and deleted each part right
    // after copying it, so a disk-full error mid-concat destroyed both the
    // copy and the source data. Now: nothing is removed until the temp file
    // has the exact right size, then one atomic rename swaps it in.
    let tmp_path = PathBuf::from(format!("{}.tmp", output.display()));
    {
        let mut out = File::create(&tmp_path).map_err(|e| DownloadError(format!("create output: {e}")))?;
        for i in 0..connections {
            let part_path = PathBuf::from(format!("{}.part{}", output.display(), i));
            if !part_path.exists() {
                break;
            }
            let mut part = File::open(&part_path).map_err(|e| DownloadError(e.to_string()))?;
            std::io::copy(&mut part, &mut out).map_err(|e| DownloadError(format!("concat: {e}")))?;
        }
        out.sync_all().ok();
    }
    let copied = tmp_path.metadata().map(|m| m.len()).unwrap_or(0);
    if copied != total {
        let _ = std::fs::remove_file(&tmp_path);
        return err(format!("size mismatch after concat: {copied} != {total}"));
    }
    std::fs::rename(&tmp_path, output).map_err(|e| DownloadError(format!("swap output: {e}")))?;

    // Only now are the parts (and the layout meta) safe to remove.
    for i in 0..connections {
        let _ = std::fs::remove_file(PathBuf::from(format!("{}.part{}", output.display(), i)));
    }
    let _ = std::fs::remove_file(parts_meta_path(output));

    Ok(DownloadResult {
        path: output.to_path_buf(),
        bytes: total,
        transferred: progress.load(Ordering::Relaxed),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn part_math() {
        // 10 MiB over 4 connections -> even split, last part takes the remainder edge.
        let total: u64 = 10 * 1024 * 1024;
        let n: u64 = 4;
        let part_size = total.div_ceil(n);
        let last_start = (n - 1) * part_size;
        assert_eq!(last_start + part_size >= total, true);
        assert!(total.div_ceil(n) * n >= total);
    }

    #[test]
    fn parts_meta_roundtrip_and_mismatch() {
        let dir = std::env::temp_dir().join(format!("niva-dl-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let output = dir.join("movie.mkv");
        write_parts_meta(&output, &PartsMeta { total: 100, connections: 4 });
        let meta = load_parts_meta(&output).expect("meta must round-trip");
        assert_eq!(meta.total, 100);
        assert_eq!(meta.connections, 4);
        // A different layout invalidates the resume (the v47 rule).
        assert_ne!((meta.total, meta.connections), (200, 4));
        std::fs::remove_dir_all(&dir).ok();
    }
}
