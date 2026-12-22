# Niva API

Base URL: your Worker origin (e.g. `https://niva.<subdomain>.workers.dev`).

## Sign-in

The product sign-in is **username + password. Period.** Google/GitHub OAuth
login was **removed** (v6): those providers exist only as one-click **service
connects** — "Connect to Google" for Drive storage, "Connect to GitHub" for
job runners — and every account authorizes its own services on the provider's
official page.

| Endpoint | Method | Description |
| --- | --- | --- |
| `/api/auth/login` | POST | **Username/password sign-in** (JSON body `{username, password}`; rate limited 10 / 10 min per IP). Browsers get cookies + redirect; native clients add **`x-niva-client: native`** and receive `{user, access_token, refresh_token, expires_in, session_id}` in the JSON body |
| `/api/auth/signup` | POST | Create a password account — **403 unless `ALLOW_SIGNUP="true"`** (households set it; strangers cannot join by default) |
| `/api/session` | GET | Cookie/bearer → `{user, access_token, expires_in, profiles}` |
| `/api/refresh` | POST | Rotates refresh token → new access token. Web clients send the `niva_rt` cookie and get the new refresh token back as a cookie only; native clients send `x-niva-refresh` (or Bearer) and receive `refresh_token` **in the body** (plus `session_id`) |
| `/api/logout` | POST | Revokes the presented refresh token, clears cookies |
| `/api/keys` | GET/POST | Per-account API keys (see below) |
| `/api/drive` | GET | Drive connection status for the signed-in user (`{connected, admin, usage:{limit, usage}}`) |
| `/api/connect` | GET | **Connected-services status** — `{drive:{connected}, github:{connected, login, last4}}` for the Settings page |
| `/api/connect/github/disconnect` | POST | Forgets this account's GitHub runner token |
| `/auth/drive` + `/auth/drive/callback` | GET | **Connect to Google** — official consent page, `drive.file` scope, links the owner's Drive storage |
| `/auth/github/connect` + `/auth/github/connect/callback` | GET | **Connect to GitHub** — official authorize page (`repo` scope), requires a Niva session; seals a per-account runner token in D1. Jobs dispatch with it (GHA_TOKEN stays a deploy fallback) |
| `/healthz` | GET | Liveness |

The old `/auth/google`, `/auth/github` (and their callbacks) **login routes
are gone** — requests fall through to the SPA shell, which shows the password
sign-in card.

Native clients (desktop / Android) sign in with `POST /api/auth/login` +
`x-niva-client: native` and store both tokens; refresh with
`POST /api/refresh` + `x-niva-refresh`. No WebView, no `/device.html` token
copy-paste anymore.

### Username/password sign-in

The password provider (`users.provider = 'password'`) is the platform
sign-in (docs/DECISIONS.md, 2026-12-21):

- `POST /api/auth/signup` is rejected with 403 unless the `ALLOW_SIGNUP` secret/var
  is exactly `"true"`. Usernames are `3–32` chars `[a-z0-9_.-]`; passwords `10–128` chars.
  The length policy is enforced **only when a password is set** (sign-up).
- `POST /api/auth/login` performs **no length validation** (v7): a stored
  password of any length signs in, and `Password: 10-128 characters` can
  never appear at the login screen. A wrong combination returns
  `Wrong username or password` (401).
- Hashes are PBKDF2-SHA256, 100,000 iterations (the Workers runtime maximum for
  PBKDF2), 16-byte random salt, stored in `user_passwords` (migration 0010).
- Sign-in derives the hash even for unknown usernames and compares with a
  timing-safe equal, so responses do not reveal which names exist.
- The route only accepts `content-type: application/json` bodies — a cross-site
  HTML form cannot send JSON, which blocks login CSRF. Rate limited 10 / 10 min
  per IP (docs/OPS.md).

### Per-account API keys (`/api/keys`)

`GET` lists the supported providers and stored keys (metadata only):

```json
{"providers": ["groq", "google", "openai", "openrouter"],
 "keys": [{"provider": "groq", "last4": "ab12"}]}
```

`POST {provider, value}` stores or replaces a key; `POST {provider, value: ""}`
deletes it. Values are validated (no whitespace, ≤ 500 chars), sealed with
AES-256-GCM (key = SHA-256 of the `KEYS_SECRET` secret) and stored in
`user_secrets` — the plaintext is never returned to any client, only `last4`.
Subtitle jobs use the job owner's stored Groq key when present
(`POST /internal/user-key`, below); the runner falls back to the repo-wide
`GROQ_API_KEY` Actions secret otherwise.

## RPC — binary protobuf + Connect-JSON

Every unary RPC: `POST /niva.v1.Api/<Method>` — the Worker accepts BOTH wire
modes:

- **`content-type: application/proto`** — binary protobuf, the mode the Rust
  core (native desktop + Android) always uses. Schema: `proto/niva/v1/niva.proto`
  (contract) mirrored by `proto/niva/v1/wire.json` (the machine-readable table
  both hand-rolled codecs — `backend/src/rpc/proto.ts` and `core/src/proto.rs`
  — are driven by; cross-verified byte-for-byte by `core/src/proto.rs` tests and
  `scripts/proto-cross.mjs`). Responses come back as `application/proto`; errors
  are always JSON.
- **`content-type: application/json`** — Connect-JSON (proto-JSON), used by the
  browser PWA.

```bash
AT="<access token>"

# Search releases (multi-indexer merge, Niva scoring — top 25;
# Knaben-only fallback returns top 10)
curl -X POST "https://<host>/niva.v1.Api/SearchTitles" \
  -H "authorization: Bearer $AT" \
  -H "content-type: application/json" \
  -H "connect-protocol-version: 1" \
  -d '{"query":"dune 2021"}'

# v14 smart episode search — season+episode switch on the pattern filter:
# only releases that really contain the episode come back in `releases`
# (each stamped season/episode/match = exact|range|absolute|date|special),
# season packs that contain it land in `packs` (top 8). airDate matches
# date-based daily shows; absolute (client-computed from season lengths)
# matches anime "- 12" style releases. Without the explicit fields the
# filter also engages for S/E tokens inside the query ("show s01e02").
curl -X POST "https://<host>/niva.v1.Api/SearchTitles" \
  -H "authorization: Bearer $AT" \
  -H "content-type: application/json" \
  -H "connect-protocol-version: 1" \
  -d '{"query":"Breaking Bad s01e02","title":"Breaking Bad","year":2008,
       "imdbId":"tt0903747","season":1,"episode":2,
       "airDate":"2008-02-03","absolute":2}'
# → {"releases":[{"releaseName":"Breaking.Bad.S01E02...","match":"exact","season":1,"episode":2,...}],
#     "packs":[{"releaseName":"Breaking.Bad.S01.COMPLETE...","match":"pack",...}]}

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

# UPDATE 13 — per-track exports: every extracted track is its own Drive file
# and streams through the same RPC (listed in the release's `tracks`):
curl -X POST "https://<host>/niva.v1.Api/GetStreamToken" \
  -H "authorization: Bearer $AT" -H "content-type: application/json" \
  -H "connect-protocol-version: 1" \
  -d '{"titleId":"<uuid>","file":"Dune.2021.a01.jpn.ac3.mka"}'
# → {"url":"https://<host>/stream/<uuid>/Dune.2021.a01.jpn.ac3.mka", ...}
```

Responses are proto-JSON (camelCase, enum value names such as
`JOB_STATUS_RUNNING`). Errors follow the Connect error schema:

```json
{"code": "unauthenticated", "message": "invalid or expired access token"}
```

with the standard Connect HTTP status mapping (401/403/404/409/429/501...).

### The 63 unary RPCs (56 through v48 + 11 v49 recommendation/onboarding methods)

**Core (17)** — registered in `backend/src/rpc/api.ts`:

`GetMe` · `ListProfiles` · `CreateProfile` · `DeleteProfile` · `GetStreamToken`
· `ListTitles` · `GetTitle` · `SearchTitles` · `StartJob` · `GetJob` ·
`ListJobs` · `CancelJob` · `AddFavorite` · `RemoveFavorite` · `ListFavorites` ·
`UpsertHistory` · `ListHistory`

**UPDATE 1–13 additions (31)** — registered in `backend/src/rpc/api-v2.ts`:

`UpdateWatchPosition` (accepts a `batch[]` of up to 100 queued offline events)
· `SetWatchlist` · `ListWatchlist` · `SwitchProfile` · `SetProfilePin` ·
`SetProfileVisibility` · `CreatePlaylist` · `UpdatePlaylist` · `DeletePlaylist`
· `ListPlaylists` (includes smart: unfinished/short/rewatchable/leaving_soon)
· `AddToPlaylist` · `RemoveFromPlaylist` · `ReorderPlaylistItem` ·
`GetSharedPlaylist` · `SetTitleRating` · `RecommendMore` · `NeverShowAgain` ·
`SeedProfile` · `SuggestTitles` · `ListHomeRows` · `MarkWatched` ·
`ImportLetterboxd` · `ImportTrakt` · `ExportProfile` · `CreateHandoff` ·
`ClaimHandoff` · `GetPlayerSettings` · `SetPlayerSettings` ·
`ListPendingDownloads` · `ListNotifications` · `DecideForMe`

Streaming: `WatchJob` is declared server-streaming in `niva.proto` and is
delivered over WebSocket (below).

## WebSocket — `/ws/jobs?token=<access token>`

The socket is served by the **JobHub Durable Object** (UPDATE 8): job updates are
pushed within ~200 ms of the runner callback (the DO is notified after the D1
write). If the DO binding is unavailable the stateless polling hub takes over
with a 2 s D1 snapshot cadence — the frame format is identical.

JSON frames:

| Direction | Frame |
| --- | --- |
| server → client | `{"type":"hello","userId":"...","t":...}` |
| server → client | `{"type":"jobs","jobs":[Job...]}` (pushed on change; ~200 ms via the DO, 2 s in the polling fallback) |
| client → server | `{"type":"ping"}` → `{"type":"pong","t":...}` |

Job objects use the same proto-JSON shape as the RPCs. Clients reconnect with
exponential backoff (1→2→4→8…60 s) and fall back to `GET /api/jobs?since=<ts>`
polling.

## Streaming playback

```
GET /stream/{titleId}/{file}?t=<signed token>
Range: bytes=0-            (optional; suffix ranges supported)
```

- Token: `base64url(titleId|file|subject|expUnix) + "." + base64url(HMAC-SHA256)`
  — valid 1 hour, single file, issued only by `GetStreamToken`.
- Full responses are `200`, ranged responses `206` with `Content-Range`;
  unsatisfiable ranges return `416`.
- Browser-supported containers (mp4/webm) play in the web player; MKV/HEVC
  10-bit plays in the desktop client via libmpv (today: webview player with
  a spawned system-mpv fallback — embedded libmpv lands in Phase 13).

## Runner callbacks (internal)

```
POST /internal/job-update
x-niva-signature: base64url(HMAC-SHA256(INTERNAL_HMAC_SECRET, rawBody))
```

Every `/internal/*` route verifies the same `x-niva-signature` header over the
raw body:

| Route | Purpose |
| --- | --- |
| `POST /internal/job-update` | job status/stage/progress + library metadata merge |
| `POST /internal/drive-session` | ~1 h Google Drive access token + folder id for uploads |
| `POST /internal/scene-sync` | scene-segment ingest (manual import path) |
| `POST /internal/transcript-sync` | ASR chunks → FTS5 transcript index |
| `POST /internal/user-key` | returns the **job owner's** stored Groq key (`{jobId}` → plaintext, `no-store`) so runners do not need a repo-wide `GROQ_API_KEY`; empty body when the user stored none (the runner's `user-key.sh` then falls back to `$GROQ_API_KEY`) |

Body (`job-update`):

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
                            "hasSubtitle": true,
                            "tracks": [{ "kind": "video", "index": 0,
                                         "ordinal": 0, "codec": "h264",
                                         "language": "", "title": "",
                                         "file": "Dune.2021.v00.h264.mkv",
                                         "size": 3900000000, "web": false },
                                       { "kind": "audio", "index": 1,
                                         "ordinal": 0, "codec": "aac",
                                         "language": "eng", "title": "English 5.1",
                                         "file": "Dune.2021.a00.eng.aac.m4a",
                                         "size": 210000000, "web": true }] }] }
}
```

UPDATE 13 — the acquire runner extracts EVERY track with stream copy (no
transcode) into a per-title Drive folder (`Niva Media/<Name> (<year>) ·
<Release>/`) and reports the `tracks` array above. `kind` is
`video | audio | subtitle`, `web` marks browser-playable audio containers
(`m4a/mp3/flac/opus/ogg` — `.mka`/AC3/DTS is ExoPlayer + desktop only).
The transcription always uses ONE audio track: the one whose title/language
says EN or English, else the first audio stream.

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
+ FTS5, handoffs + vocab + public-profile moderation tables. Migration
**0010_password_keys.sql** adds `user_passwords` (PBKDF2 username/password
sign-in) and `user_secrets` (AES-GCM-sealed per-account API keys).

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

### Admin storage cleanup
- `GET /api/cleanup` — **admin only** (Drive admin check). Returns the owner's
  Drive storage usage plus up to 20 cleanup suggestions: titles not followed,
  not on any watchlist/favorites, and unwatched for 60 days (or last watched
  ≥ 30 days ago), largest first. Never deletes anything by itself.
- `POST /api/cleanup {titleId}` — deletes **one** title's Drive files (explicit
  confirmation in the UI), removes the `drive_files` rows and clears the
  releases' `file`/`hasSubtitle` mapping. If Drive refuses a delete (except
  404) the record is kept so nothing is orphaned; answers 502.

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

### Year in Review (UPDATE 13a)
- `GET /api/year-in-review` — stats for the profile (24 h cache).
- `POST /api/year-in-review/share` — mints a share token.
- `GET /api/year-in-review/shared?token=` — public share view (no `profile_id`).

### Public (UPDATE 13 / 2b — no auth)
- `GET /p/{shareToken}` — shared playlist.
- `GET /u/{username}` — opt-in public profile (flag-gated).
- `GET /api/report` is **not** public: `POST /api/report` (auth) +
  `GET /api/admin/reports` / `POST /api/admin/reports/{id}/resolve`
  (admin token).

### Recommendations + onboarding (v49)

Transport note: all v49 methods are registered on the same Connect-JSON
dispatcher and are consumed as **Connect-JSON** (`content-type:
application/json`) by the web PWA. They have no binary wire schema yet —
native clients that need them call the same `POST /niva.v1.Api/<Method>`
endpoint with JSON (native JSON transport is already supported) or wait for
the wire.json schema additions.

- `ListRecommended {profileId, limit?, refresh?}` → `{items:[{titleId,name,
  year,kind,imdbId,poster,score,reason}], personalized}`. Snapshot-served by
  default (hot path, no compute); `refresh:true` may compute synchronously
  from cached fingerprints. Reasons are data-derived ("Because you enjoy
  horror titles") — never invented.
- `GetTasteProfile {profileId}` → vector summary: topGenres/topPeople,
  confidence, preferredGenres, dislikedGenres, onboarding state.
- `UpdateTastePreferences {profileId, preferredGenres?, dislikedGenres?,
  preferredLangs?, era?, runtimePref?, typePref?}` → explicit preferences
  (strong weight), invalidates snapshots.
- `RecordTasteFeedback {profileId, titleId, action}` with
  `action ∈ like|dislike|save|skip|not_interested`. Real titles become
  ratings/suppressions; `tmdb:` discovery cards are stored in the onboarding
  answers. All signals bump the taste version.
- `GetOnboardingState {profileId}` → `{step, completed, started, answers}`
  (per profile; resumable).
- `SaveOnboardingStep {profileId, step, answers}` → merges the top-level
  answers keys and persists; idempotent, safe to re-send.
- `CompleteOnboarding {profileId, answers?}` → marks complete, builds the
  cold-start taste vector, seeds the first home snapshot and returns the
  initial recommendation set.
- `ResetOnboarding {profileId, keepAnswers?}` → re-runs the wizard; ratings
  and history untouched.
- `ListGenres {}` → `{movie:[{id,name}], tv:…}` — TMDB lists (7 d cache),
  static fallback without a token.
- `ListOnboardingTitles {profileId, genres?}` → up to 18 poster cards spread
  across the chosen genres (TMDB discover round-robin; catalog-seed fallback
  without a token; 6 h per-profile cache).
- `ListInitialRecommendations {profileId}` → cold-start shelf from the saved
  onboarding answers.
- `GET /api/ops/diagnostics` — **admin only** (`x-niva-admin`): cache hit
  ratio 24 h, TMDB call/error counters (sampled), recommendation compute
  volume, snapshot freshness, KV binding status, EXPLAIN QUERY PLAN audit +
  table sizes.

## Deep links (UPDATE 6c/6d/6q)

- `#/watch/{titleId}?t=1830` — seek to 1830 s (clamped to runtime − 5).
- `&skip=intro` — apply the intro skip on load.
- `&mute=1` — start muted.
- `&release=<file_idx>` — select a specific cut from the chooser.
- Native: `niva://watch/{titleId}?t=…` and `niva://handoff/{code}` (Android
  intent filter registered).
