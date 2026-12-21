//! Multi-connection HTTP downloader with `.part` resume.
//!
//! Splits the remote file into N byte ranges and downloads them in parallel
//! threads. Each range is written to `<output>.part<i>`; if the part file
//! already exists its size is used as the resume offset (Range requests),
//! so an interrupted job picks up where it left off. When every part is
//! complete the parts are concatenated into the final output file.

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

/// Probe the remote size via a 1-byte Range request (`content-range: bytes 0-0/total`).
pub fn remote_size(url: &str) -> Result<u64, DownloadError> {
    let resp = ureq::get(url)
        .timeout(Duration::from_secs(30))
        .set("range", "bytes=0-0")
        .call()
        .map_err(|e| DownloadError(format!("probe: {e}")))?;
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

fn download_part(url: &str, state: PartState) -> Result<(), DownloadError> {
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
    let resp = ureq::get(url)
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
/// Existing `<output>.part<i>` files are resumed. Connections is clamped to
/// [1, 16].
pub fn download(url: &str, output: &Path, connections: u32) -> Result<DownloadResult, DownloadError> {
    let connections = connections.clamp(1, 16) as u64;
    let total = remote_size(url)?;
    if total == 0 {
        return err("remote file is empty");
    }

    let part_size = total.div_ceil(connections);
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
        let resumed = existing.min(end - start + 1);
        progress.fetch_add(resumed, Ordering::Relaxed);
        let state = PartState {
            file,
            start,
            end,
            done: Arc::clone(&progress),
        };
        let url = url.to_string();
        handles.push(std::thread::spawn(move || download_part(&url, state)));
    }

    for h in handles {
        h.join().map_err(|_| DownloadError("worker thread panicked".into()))??;
    }

    // Concatenate parts into the final file.
    let mut out = File::create(output).map_err(|e| DownloadError(format!("create output: {e}")))?;
    for i in 0..connections {
        let part_path = PathBuf::from(format!("{}.part{}", output.display(), i));
        if !part_path.exists() {
            break;
        }
        let mut part = File::open(&part_path).map_err(|e| DownloadError(e.to_string()))?;
        std::io::copy(&mut part, &mut out).map_err(|e| DownloadError(e.to_string()))?;
        let _ = std::fs::remove_file(&part_path);
    }
    let copied = out.metadata().map(|m| m.len()).unwrap_or(0);
    if copied != total {
        return err(format!("size mismatch after concat: {copied} != {total}"));
    }

    Ok(DownloadResult {
        path: output.to_path_buf(),
        bytes: total,
        transferred: progress.load(Ordering::Relaxed),
    })
}

#[cfg(test)]
mod tests {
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
}
