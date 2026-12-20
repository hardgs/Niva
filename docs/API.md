# Nova API

Base URL: your Worker origin (e.g. `https://nova.<subdomain>.workers.dev`).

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

Every unary RPC: `POST /nova.v1.Api/<Method>`

```bash
AT="<access token>"

# Search releases (Knaben, Nova scoring, top 10)
curl -X POST "https://<host>/nova.v1.Api/SearchTitles" \
  -H "authorization: Bearer $AT" \
  -H "content-type: application/json" \
  -H "connect-protocol-version: 1" \
  -d '{"query":"dune 2021"}'

# Acquire best release + subtitles
curl -X POST "https://<host>/nova.v1.Api/StartJob" \
  -H "authorization: Bearer $AT" -H "content-type: application/json" \
  -H "connect-protocol-version: 1" \
  -d '{"kind":"acquire","magnet":"magnet:?xt=urn:btih:...","releaseName":"Dune.2021.1080p.x265...",
       "titleName":"Dune","year":2021,"makeSubtitle":true}'

# Get a signed stream URL
curl -X POST "https://<host>/nova.v1.Api/GetStreamToken" \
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

Streaming: `WatchJob` is declared server-streaming in `nova.proto` and is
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
x-nova-signature: base64url(HMAC-SHA256(INTERNAL_HMAC_SECRET, rawBody))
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

7 tables — `users`, `profiles`, `favorites`, `watch_history`, `jobs`,
`refresh_tokens`, `titles` (see `backend/migrations/0001_init.sql` for columns
and indexes).
