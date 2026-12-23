# Niva Download Pipeline Design (v55)

## Current architecture (unchanged shape)

User → Worker (StartJob) → GitHub dispatch → plan job → run job (matrix) →
done job → Worker finalize → UI.

## Proposed changes

### 1. Eliminate redundant metadata acquisition

- `plan_episodes.py` now checks `fileIndex` first: a pinned pack file needs
  no metadata round trip.
- It then tries the public itorrents.org HTTPS mirror (~1 s) and parses the
  bencoded `info.files` list in Python, instead of running aria2 metadata-only.
- Only if both fail does it fall back to the original aria2 metadata-only
  path (with a shorter 120 s/300 s ceiling).

### 2. Metainfo reuse on the runner

- The download step extracts the infohash from the magnet and tries
  `https://itorrents.org/torrent/<hash>.torrent` (15 s, 5 MB cap) before
  calling aria2. If it succeeds, aria2 receives the .torrent file directly and
  skips the metadata round trip. On failure it falls back to the magnet.

### 3. aria2 tuning (measured defaults pending real runs)

- Removed HTTP-only options (`--max-connection-per-server`, `--split`,
  `--min-split-size`) that do not affect BitTorrent.
- Removed the unreachable I2P tracker.
- Reduced `--bt-max-peers` from 300 to 150.
- Reduced `--bt-stop-timeout` from 900 s to 300 s.
- Added `--bt-tracker-connect-timeout=10` and `--bt-tracker-timeout=15`.
- Kept DHT, LPD, IPv6 disable, file-allocation=none, disk-cache=64M.

### 4. GitHub Actions startup

- Install aria2/ffmpeg only when missing.
- Tool existence is checked with `command -v`.

### 5. Failure classification

- The download step captures aria2's exit code and reports a specific class
  (see docs/DOWNLOAD_FAILURE_TAXONOMY.md) before exiting.
- Google Drive quota (exit 75) still reports "queued" (retryable next day).

### 6. Cancellation

- Unchanged: watch-cancel.sh polls the Worker every 20 s and cancels the
  GitHub run. Exit code 7 from aria2 is classified as INTERRUPTED.

## Responsibilities

- Worker: validation, release scoring, dispatch, caching (pack file lists).
- Runner: metainfo fetch, download, processing, upload, reporting.
- UI: shows stage and error class.
