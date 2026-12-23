# Niva Download Performance Research

## Scope

This document records the investigation of Niva's full acquisition pipeline:
Worker validation → release selection → job creation → GitHub dispatch → runner
setup → metadata acquisition → peer discovery → download → verification →
FFmpeg processing → subtitle processing → Google Drive upload → completion.

## Lifecycle map (current, before this round)

1. User requests a download (StartJob RPC).
2. Worker validates input, upserts a title shell, inserts a queued job.
3. Worker dispatches a repository_dispatch to GitHub Actions.
4. `plan` job: shallow checkout, installs aria2 if missing, runs
   `plan_episodes.py` which performs an aria2 metadata-only round trip
   (DHT/tracker) to list video files inside the torrent, then prints the
   matrix.
5. `run` job (matrix, up to 3 parallel episodes): shallow checkout, installs
   aria2 + ffmpeg, starts watch-cancel.sh, reports "running", checks Drive,
   downloads via aria2 (magnet → metadata round trip AGAIN → peers → bytes),
   picks largest media file, remuxes MKV→MP4, probes with ffprobe, extracts
   every track, runs the subtitle pipeline (optional), uploads each file to
   Drive serially, builds manifest, finalizes.
6. `done` job reports final status.

## Identified bottlenecks (verified against source)

1. **Redundant metadata acquisition.** `plan_episodes.py` runs an aria2
   metadata-only download (240 s ceiling) to list files. The `run` job then
   passes the same magnet to aria2, which performs the metadata round trip a
   second time. Two metadata round trips per job.
2. **I2P tracker in the tracker list** (`opentracker.i2p.art`) is unreachable
   from a GitHub runner and wastes tracker timeout budget.
3. **HTTP-only aria2 options** (`--max-connection-per-server`, `--split`,
   `--min-split-size`) do not affect BitTorrent transfers but were set.
4. **`--bt-stop-timeout=900`** lets a dead swarm hold a runner for 15 minutes
   before aria2 gives up.
5. **Tool installation unconditionally** runs apt-get even on images that
   already ship aria2/ffmpeg.
6. **`--bt-max-peers=300`** is higher than useful for a single-file download
   and adds peer-management overhead.
7. **Plan job always runs aria2 metadata** even for a single movie or a
   pinned pack file, where the file list is already known.
8. **No failure classification**: a generic "runner failed" was reported for
   every failure; aria2 exit codes were discarded.
9. **No metainfo reuse**: the Worker already fetches the .torrent from
   itorrents.org for pack file lists, but the runner re-fetched metadata
   via DHT.

## What was measured

- No aria2 or ffmpeg binary is present in this development container, so
  live aria2 benchmarks could not be run here. Tuning choices are taken from
  the aria2 manual and from the observed workflow design. The runner-side
  changes are validated by YAML inspection only; real measurement must happen
  in GitHub Actions.
- Worker-side changes (search waves, pack file list cache) already have
  unit tests in backend/tests.

## Changes made this round

See docs/DOWNLOAD_PIPELINE_DESIGN.md and the changelog.
