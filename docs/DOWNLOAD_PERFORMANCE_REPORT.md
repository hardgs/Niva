# Niva Download Performance Report

## Before / after (this round)

| Area | Before | After | Status |
| --- | --- | --- | --- |
| Metadata round trips per job | 2 (plan + run) | 1 (plan uses HTTPS mirror; run reuses it) | Implemented |
| Plan step on pinned pack file | aria2 metadata round trip | instant (fileIndex path) | Implemented |
| Plan step on cached mirror | aria2 metadata round trip (up to 240 s) | HTTPS GET (~1 s) + Python parse | Implemented |
| Runner metadata acquisition | magnet → DHT/tracker (10-60 s) | itorrents .torrent (15 s cap, ~1 s typical) | Implemented |
| I2P tracker | present (unreachable) | removed | Implemented |
| HTTP-only aria2 options | set (no effect on BT) | removed | Implemented |
| bt-stop-timeout | 900 s | 300 s | Implemented |
| bt-max-peers | 300 | 150 | Implemented |
| Tool install | always apt-get | only when missing | Implemented |
| Failure reporting | generic "runner failed" | aria2 exit code → class | Implemented |

## Not measured

- No aria2/ffmpeg binary in this environment, so no live timing numbers.
- Real before/after timings must be captured in GitHub Actions and recorded
  in a future update. Do not treat the above as measured speedups.
- Peer discovery and throughput depend on the swarm; no claim is made that
  these changes improve transfer speed. They reduce dead time and redundant work.
