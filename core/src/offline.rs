//! Offline support (UPDATEs 2a / 3a): the download sidecar and the offline
//! watch-event queue that flushes to PUT /watch-progress on reconnect.
//!
//! Downloads stream through the existing signed /stream/* URLs (downloader.rs
//! does resumable Range downloads) — clients never talk to Google. Segments
//! are hydrated at download time so plane-mode intro-skip works.

use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SkipSegment {
    pub kind: String, // intro | recap | outro | next_time_preview | nudity | gore | ...
    pub start_seconds: f64,
    pub end_seconds: f64,
    pub source: String, // skipdb | getskipit | sceneskipper | skipdb_estimate
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownloadSidecar {
    pub title: String,
    pub imdb_id: String,
    pub season: Option<u32>,
    pub episode: Option<u32>,
    pub duration_seconds: f64,
    pub skipdb_segments: Vec<SkipSegment>,
    pub getskipit_segments: Vec<SkipSegment>,
    pub sceneskipper_segments: Vec<SkipSegment>,
    pub watched_at_download: f64, // progress fraction when downloaded
    pub expires_at: u64,          // epoch ms; titles.leaving_soon_at or now + 90d
    pub downloaded_at: u64,
}

impl DownloadSidecar {
    /// The 90-day default expiry from UPDATE 2a (titles.leaving_soon_at when set).
    pub fn default_expiry(now_ms: u64) -> u64 {
        now_ms + 90 * 24 * 3600 * 1000
    }

    pub fn is_expired(&self, now_ms: u64) -> bool {
        self.expires_at < now_ms
    }

    /// Writes `download.json` next to the media file.
    pub fn write_next_to(&self, media_path: &Path) -> Result<(), std::io::Error> {
        let sidecar_path = media_path.with_file_name("download.json");
        std::fs::write(sidecar_path, serde_json::to_vec_pretty(self).unwrap_or_default())
    }
}

// ------------------------------------------------------------------ watch event queue

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct WatchEvent {
    pub event_id: String,
    pub title_id: String,
    pub season: Option<u32>,
    pub episode: Option<u32>,
    pub position_seconds: f64,
    pub duration_seconds: f64,
    pub event_at: u64, // epoch ms; last-write-wins per (profile,title,season,episode)
    pub device_id: String,
}

/// Append-only offline queue (the `pending_watch_events` table on native
/// clients; the PWA uses localStorage). Idempotent server-side on event_id —
/// a flushed duplicate is answered 200 OK with the current row, so a
/// crash-before-ack retry is always safe.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct WatchEventQueue {
    events: Vec<WatchEvent>,
}

impl WatchEventQueue {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push(&mut self, event: WatchEvent) {
        if self.events.len() >= 300 {
            self.events.remove(0); // bounded queue
        }
        self.events.push(event);
    }

    pub fn len(&self) -> usize {
        self.events.len()
    }

    pub fn is_empty(&self) -> bool {
        self.events.is_empty()
    }

    /// Takes up to `max` events for a flush attempt; dropped events are only
    /// removed on confirmed success.
    pub fn take_batch(&self, max: usize) -> &[WatchEvent] {
        let n = self.events.len().min(max);
        &self.events[..n]
    }

    /// Called after the batch was accepted (idempotent — even the duplicates
    /// count as delivered).
    pub fn ack(&mut self, count: usize) {
        let n = self.events.len().min(count);
        self.events.drain(..n);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn evt(id: &str, at: u64) -> WatchEvent {
        WatchEvent {
            event_id: id.into(),
            title_id: "t1".into(),
            season: None,
            episode: None,
            position_seconds: 42.0,
            duration_seconds: 100.0,
            event_at: at,
            device_id: "desktop".into(),
        }
    }

    #[test]
    fn queue_is_bounded_and_acked_in_order() {
        let mut q = WatchEventQueue::new();
        for i in 0..305 {
            q.push(evt(&format!("e{i}"), i));
        }
        assert_eq!(q.len(), 300); // bounded
        let batch = q.take_batch(20);
        assert_eq!(batch[0].event_id, "e5"); // oldest after eviction
        q.ack(20);
        assert_eq!(q.len(), 280);
    }

    #[test]
    fn sidecar_expires_after_90_days() {
        let now = 1_700_000_000_000u64;
        let sidecar = DownloadSidecar {
            title: "Movie".into(),
            imdb_id: "tt1".into(),
            season: None,
            episode: None,
            duration_seconds: 6000.0,
            skipdb_segments: vec![SkipSegment { kind: "intro".into(), start_seconds: 0.0, end_seconds: 42.0, source: "skipdb".into() }],
            getskipit_segments: vec![],
            sceneskipper_segments: vec![],
            watched_at_download: 0.0,
            expires_at: DownloadSidecar::default_expiry(now),
            downloaded_at: now,
        };
        assert!(!sidecar.is_expired(now + 89 * 24 * 3600 * 1000));
        assert!(sidecar.is_expired(now + 91 * 24 * 3600 * 1000));
    }
}
