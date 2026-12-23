# Niva Download Failure Taxonomy

Every acquisition failure is classified. The runner reports the class in the
job's `error` field; the Worker stores it; the UI shows the matching message.

## Classes

| Code | Meaning | Retryable? | Next action |
| --- | --- | --- | --- |
| METADATA_UNAVAILABLE | No .torrent / magnet metadata could be obtained | Yes | Retry later; try another release |
| TRACKER_UNAVAILABLE | All trackers unreachable / timed out | Yes | Retry; try another release |
| NO_PEERS | Metadata OK but no peers answered | Yes | Try another release |
| PEER_DISCOVERY_TIMEOUT | DHT/tracker discovery exceeded budget | Yes | Retry with a healthier release |
| NO_PIECES_AVAILABLE | Peers connected but no pieces served | Yes | Try another release |
| DOWNLOAD_STALLED | No bytes for the stall window (aria2 exit 5) | Yes | Retry or pick another release |
| DOWNLOAD_INTERRUPTED | aria2 exit 7 (SIGINT/SIGTERM, incl. user cancel) | No (if user) / Yes (if system) | Re-run; check cancellation |
| INTEGRITY_FAILURE | Piece hash mismatch (aria2 exit 10) | Yes | Retry; different release |
| DISK_SPACE_EXHAUSTED | aria2 exit 9 | No | Free runner disk; re-run |
| PROCESSING_FAILURE | FFmpeg / track extraction failed | Yes | Re-run; inspect logs |
| SUBTITLE_FAILURE | AI subtitle pipeline failed (non-fatal) | Yes | Movie still saved; retry subtitles |
| STORAGE_UPLOAD_FAILURE | Google Drive upload failed | Yes | Re-run; quota resets daily |
| USER_CANCELLED | Cancelled by the user | No | None |
| RUNNER_FAILURE | Actions runner / environment failure | Yes | Check secrets and re-run |

## aria2 exit-code mapping (implemented in acquire.yml)

| aria2 exit | Class |
| --- | --- |
| 0 | success |
| 5 | DOWNLOAD_STALLED |
| 7 | DOWNLOAD_INTERRUPTED |
| 9 | DISK_SPACE_EXHAUSTED |
| 10 | INTEGRITY_FAILURE |
| 19, 20, 21 | METADATA_UNAVAILABLE |
| 25, 28 | TRACKER_UNAVAILABLE |
| other | DOWNLOAD_FAILED (aria2 exit N) |

## Rules

- A user cancel is never reported as a generic failure.
- Exit code 7 from a system interrupt is reported as DOWNLOAD_INTERRUPTED, not success.
- Google Drive quota (HTTP 403) is reported as queued (retryable next day), never as an instant failure.
- Failed jobs are never hidden from the performance report.
