# Niva API

Base URL: your Worker origin (e.g. `https://niva.<subdomain>.workers.dev`).

## Sign-in (click-auth)

| Endpoint | Method | Description |
| --- | --- | --- |
| `/auth/google` | GET | 302 → Google authorize (web flow; `?flow=device` for clients) |
| `/auth/google/callback` | GET | OAuth callback, sets session, 302 → `/#/auth` |
| `/auth/github`, `/auth/github/callback` | GET | Same for GitHub |
| `/api/session` | GET | Cookie/bearer → `{user, access_token, expires_in, profiles}` |
| `/api/refresh` | POST | Rotates refresh token → new access token (cookies) |
| `/api/logout` | POST | Revokes the presented refresh token, clears cookies |
| `/healthz` | GET | Liveness |

For clients (desktop/mobile) append `?flow=device` to the authorize URL; the
callback lands on `/device.html` with one-time `at`/`rt` tokens to paste.

## RPC — Connect-JSON

Every unary RPC: `POST /niva.v1.Api/<Method>`

```bash
AT="<access token>"

# Search releases (Knaben, Niva scoring, top 10)
curl -X POST "https://<host>/niva.v1.Api/SearchTitles" \
  -H "authorization: Bearer $AT" \
  -H "content-type: application/json" \
  -H "connect-protocol-version: 1" \
  -d '{"query":"dune 2021"}'

# Acquire best release + subtitles
curl -X POST "https://<host>/niva.v1.Api/StartJob" \
  -H "authorization: Bearer $AT" -H "content-type: application/json" \
  -H "connect-protocol-version: 1" \
  -d '{"kind":"acquire","magnet":"magnet:?xt=urn:btih:...","releaseName":"Dune.2021.1080p.x265...",
       "titleName":"Dune","year":2021,"makeSubtitle":true}'

# Get a signed stream URL
curl -X POST "https://<host>/niva.v1.Api/GetStreamToken" \
  -H "authorization: Bearer $AT" -H "content-type: application/json" \
  -H "connect-protocol-version: 1" \
  -d '{"titleId":"<uuid>","file":"Dune.2021.mp4"}'
# → {"url":"https://<host>/stream/<uuid>/Dune.2021.mp4","token":"...","mode":"STREAM_MODE_DIRECT","expiresAt":...}
```

Responses are proto-JSON (camelCase, enum value names such as
`JOB_STATUS_RUNNING`). Errors follow the Connect error schema:

```json
{"code": "unauthenticated", "message": "invalid or expired access token"}
```

with the standard Connect HTTP status mapping (401/403/404/409/429/501...).

### The 17 unary RPCs

`GetMe` · `ListProfiles` · `CreateProfile` · `DeleteProfile` · `GetStreamToken`
· `ListTitles` · `GetTitle` · `SearchTitles` · `StartJob` · `GetJob` ·
`ListJobs` · `CancelJob` · `AddFavorite` · `RemoveFavorite` · `ListFavorites` ·
`UpsertHistory` · `ListHistory`

Streaming: `WatchJob` is declared server-streaming in `niva.proto` and is
delivered over WebSocket (below).

## WebSocket — `/ws/jobs?token=<access token>`

JSON frames:

| Direction | Frame |
| --- | --- |
| server → client | `{"type":"hello","userId":"...","t":...}` |
| server → client | `{"type":"jobs","jobs":[Job...]}` (pushed when changed, 2 s cadence) |
| client → server | `{"type":"ping"}` → `{"type":"pong","t":...}` |

Job objects use the same proto-JSON shape as the RPCs.

## Streaming playback

```
GET /stream/{titleId}/{file}?t=<signed token>
Range: bytes=0-            (optional; suffix ranges supported)
```

- Token: `base64url(titleId|file|subject|expUnix) + "." + base64url(HMAC-SHA256)`
  — valid 1 hour, single file, issued only by `GetStreamToken`.
- Full responses are `200`, ranged responses `206` with `Content-Range`;
  unsatisfiable ranges return `416`.
- Browser-supported containers (mp4/webm) play in the web player; MKV needs the
  desktop client (planned, libmpv).

## Runner callbacks (internal)

```
POST /internal/job-update
x-niva-signature: base64url(HMAC-SHA256(INTERNAL_HMAC_SECRET, rawBody))
```

Body:

```json
{
  "jobId": "...", "status": "running", "stage": "acquire",
  "progress": 0.4, "detail": "aria2: 42%", "error": "",
  "titleId": "...",
  "title": { "name": "Dune", "year": 2021, "kind": "movie",
             "releases": [{ "releaseName": "...", "source": "knaben",
                            "sizeBytes": 4200000000, "seeders": 0,
                            "magnet": "", "infohash": "", "score": 0,
                            "reasons": [], "file": "Dune.2021.mp4",
                            "hasSubtitle": true }] }
}
```

`status` values: `queued | running | done | failed | cancelled`.
`stage` values: `search | acquire | transcribe | translate | sync | mirror | finalize`.
Unknown stages/statuses are rejected; invalid signatures get 401.

## D1 schema

9 tables after 0002 — `users`, `profiles`, `favorites`, `watch_history`,
`jobs`, `refresh_tokens`, `titles`, `kv`, `drive_files` (see
`backend/migrations/0001_init.sql` and `0002_drive.sql`). UPDATEs 1–13 add
migrations 0003–0009: aliases/mpaa columns, playlists + watchlist + ratings,
episode-keyed watch_history + events + kids/moral profiles, fingerprints +
oauth_tokens, chapters/HDR/source-health + sessions + ops tables, transcripts
+ FTS5, handoffs + vocab + public-profile moderation tables.

---

## New routes (UPDATEs 1–13)

All authenticated routes accept `Authorization: Bearer <access>` unless noted.
Errors follow `{code, message, error_id?}`; rate-limited routes return 429 +
`Retry-After`.

### Watch sync (UPDATE 3a)
- `PUT /watch-progress` — body `{profileId, titleId, season?, episode?,
  positionSeconds, durationSeconds, eventAt?, eventId?, deviceId?,
  sinceEventAt?}`. Idempotent on event_id; last-write-wins per
  (profile, title, season, episode). Returns `{row, missedEvents, deduplicated}`.
- `GET /api/time-machine?profile_id=&title_id=&days=30` — position timeline.
- `POST /api/time-machine/restore` — `{profileId, eventId}`; the restore
  appends a new event (undoable).

### Skipping (UPDATE 3c/3d)
- `GET /api/skip/{imdbId}?s=&e=&duration=&numbering=` — SkipDB segments
  (seconds in/out; IntroDB fallback; estimate fallback).
- `GET /api/scenes/{imdbId}` — scene-level segments.
- `GET /api/parents/{imdbId}` / `GET /api/screenwise/{imdbId}` — gate data.
- `POST /internal/scene-sync` (HMAC) — scene ingest.

### simkl + calendar (UPDATE 3e/3i)
- `GET /api/incoming?profile_id=` — **no-store**; comingSoon + newThisWeek.
- `GET /api/calendar?month=YYYY-MM&profile_id=` — month grid data.

### Discovery (UPDATE 5)
- `POST /api/decide` — one weighted-random content-based pick (or curated
  fallback), profile-gated.
- `GET /api/discover?mood=&max_minutes=&profile_id=` — mood buckets × runtime.
- `GET /api/family/row` — cross-profile row, strictest gate wins.
- `POST /api/playlists/suggest` — one-line mood prompt → ≤ 20 titles.

### Imports + Trakt (UPDATE 5f)
- `POST /api/import/letterboxd` (multipart CSV or text/csv body).
- `POST /api/import/trakt` · `POST /api/trakt/connect` ·
  `POST /api/trakt/connect/confirm` · `POST /api/trakt/disconnect` ·
  `GET /api/trakt/status` · `POST /api/trakt/sync` · `POST /api/trakt/webhook`
  (Trakt-SHA256 signature verified).

### Account + ops (UPDATE 7)
- `GET /api/sessions` · `POST /api/sessions/{id}/revoke` ·
  `POST /api/sessions/revoke-all`.
- `GET /api/export` — full JSON bundle.
- `GET /api/ops/metrics` · `GET /api/ops/backup?date=YYYY-MM-DD`
  (header `x-niva-admin`).
- `POST /api/backup/encrypted` — ciphertext-only upload.

### Tools (UPDATEs 6/10/11/12)
- `GET /api/jobs?since=` — WS polling fallback.
- `POST /api/handoff/create` / `POST /api/handoff/claim` (90 s single-use
  codes; flag_handoff_enabled).
- `GET /api/dict/lookup?word=&lang=` · `POST /api/vocab` ·
  `GET /api/vocab/export?language=`.
- `GET /api/subtitle-pairs?title_id=&file=` — dual-subtitle cue pairs.
- `GET /api/transcript-search?q=&profile_id=` — FTS5 MATCH with `<mark>`
  snippet; supports AND OR NOT "phrase" and prefix `foo*`.
- `GET /api/notifications` · `POST /api/notifications/read` · `GET /api/flags`.

### Public (UPDATE 13 / 2b — no auth)
- `GET /p/{shareToken}` — shared playlist.
- `GET /u/{username}` — opt-in public profile (flag-gated).
- `GET /api/year-in-review/shared?token=` — Year-in-Review share.
- `GET /api/report` is **not** public: `POST /api/report` (auth) +
  `GET /api/admin/reports` / `POST /api/admin/reports/{id}/resolve`
  (admin token).

## Deep links (UPDATE 6c/6d/6q)

- `#/watch/{titleId}?t=1830` — seek to 1830 s (clamped to runtime − 5).
- `&skip=intro` — apply the intro skip on load.
- `&mute=1` — start muted.
- `&release=<file_idx>` — select a specific cut from the chooser.
- Native: `niva://watch/{titleId}?t=…` and `niva://handoff/{code}` (Android
  intent filter registered).
