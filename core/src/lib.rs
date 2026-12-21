//! Niva core library.
//!
//! Mirrors the Worker-side algorithms so every client computes identical
//! results:
//! - [`proto`]      protobuf (proto3) wire codec driven by proto/niva/v1/wire.json
//! - [`connect`]    protobuf-over-HTTPS Connect client for niva.v1.Api (+ token refresh)
//! - [`downloader`] multi-connection Range downloader with `.part` resume
//! - [`cache`]      SQLite cache index with LRU eviction
//! - [`sync`]       last-write-wins merge for favorites / history
//! - [`subtitle`]   SRT parsing (timestamps + cues)
//! - [`scoring`]    release pick scoring (must match backend/src/search/knaben.ts)
//! - [`tokens`]     HMAC-SHA256 stream tokens (must match backend/src/stream)
//! - [`offline`]    download.json sidecar + offline watch-event queue (UPDATEs 2a/3a)
//! - [`vocab`]      Porter stemmer + per-word state (UPDATE 12)

pub mod cache;
pub mod connect;
pub mod downloader;
pub mod offline;
pub mod proto;
pub mod scoring;
pub mod subtitle;
pub mod sync;
pub mod tokens;
pub mod vocab;

pub use connect::{ConnectError, NivaClient};
pub use downloader::{download, DownloadError, DownloadResult};
pub use offline::{DownloadSidecar, SkipSegment, WatchEvent, WatchEventQueue};
pub use scoring::{score_release, MAX_SIZE_BYTES};
pub use subtitle::{parse_srt, Cue};
pub use sync::{merge_favorites, merge_history, Favorites, History, HistoryRecord};
pub use tokens::{sign_stream_token, verify_stream_token};
pub use vocab::{porter_stem, vocab_csv, VocabState};
