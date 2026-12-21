# Niva Architecture

## Components

```
             ┌──────────────────────────────────────────────────────────┐
             │                    Cloudflare Worker                     │
             │                                                          │
  Browser ───┼─▶ /auth/google|github ─▶ Google / GitHub (OAuth 2.0)     │
  PWA        │◀─ 302 + niva_at/niva_rt HttpOnly cookies                 │
  desktop    │                                                          │
  mobile     │──▶ /niva.v1.Api/<Method> ─▶ D1 (users, profiles,         │
             │        (Connect-JSON)        favorites, history, jobs,   │
             │                              refresh_tokens, titles)     │
             │                                                          │
             │──▶ /ws/jobs ─▶ D1 snapshot push (2s)                     │
             │                                                          │
             │──▶ /stream/{title}/{file}?t= ─▶ Google Drive (Range, 206)│
             │         HMAC token: title|file|sub|exp                   │
             │                                                          │
             │◀── /internal/job-update ── HMAC x-niva-signature ──┐     │
             └────────────────────────────────────────────────────┼─────┘
                                                                  │
                                        GitHub Actions runners ───┘
                                        acquire.yml / subtitle.yml
                                        aria2c → ffmpeg → Groq ASR →
                                        agentic translate → Google Drive
```

## Storage

| Layer | System | Role |
| --- | --- | --- |
| Media + subtitles | Google Drive (owner's account) | Single source of truth **and** playback source. Folder "Niva Media", flat, one Drive file per library file. |
| Metadata | Cloudflare D1 | Users, profiles, favorites, history, jobs, refresh tokens, library, `drive_files` (titleId+file → Drive file id), `kv` (encrypted Drive refresh token). |

Access model: the library owner (`ADMIN_EMAIL`, default = first user) connects Drive once
at `/auth/drive` with the non-sensitive `drive.file` scope, so Niva can only touch files
it created itself. The refresh token is AES-256-GCM encrypted in D1 (key derived from
`JWT_SECRET`). Runners hold **no** Google credentials: `POST /internal/drive-session`
(HMAC + timestamp) returns a ~1 h access token and the folder id; `backend/actions/niva_drive.py`
does resumable chunked uploads / downloads directly against the Drive API.

Honest limits of Drive as a streaming origin: first byte is slower than a CDN
(typically 0.3–1 s), Google can rate-limit heavy parallel reads of one file
(the Worker answers 429 then), and Drive is meant for personal use — Google's
terms apply to what you store. Files are `{file base}.mp4` + `{file base}.srt`.

`titles.releases` JSON column records each release with its `file` once
finalized — that is what makes a title playable.

## Auth model

- OAuth 2.0 authorization-code flow, provider-scoped state cookie
  (`niva_oauth_state`, HttpOnly, 10 min, CSRF-safe).
- One account per email: logging in with the other provider attaches to the
  same user row.
- **Access token**: HS256 JWT, 15 minutes, `{sub, email, name, iss: "niva",
  aud: "niva-api"}`. Sent as `Authorization: Bearer` (API/WS) or `niva_at`
  cookie.
- **Refresh token**: 32 random bytes, 30 days, stored SHA-256-hashed in D1
  (`refresh_tokens`), rotated on every use, HttpOnly cookie scoped to `/api`.
  Browser JS never touches it.
- Device flow (desktop/mobile): `?flow=device` returns one-time tokens on
  `/device.html` instead of cookies.

## Streaming model

`GET /stream/{titleId}/{file}?t=<token>`:

1. HMAC-SHA256 verification of `titleId|file|subject|exp` (1 hour TTL,
   timing-safe compare).
2. Look up the Drive file id + size in D1 (`drive_files`), then forward the byte
   range to `files.get?alt=media` (the Worker adds the OAuth token; clients never see it).
3. Proper `206 Partial Content` + `Content-Range` so every player can seek;
   suffix ranges (`bytes=-N`) supported; unsatisfiable ranges → `416`.

Tokens are short-lived and per-file; there is nothing to pirate beyond the
hour, and nothing to replay across files.

## Web player

- Progressive HTTP with HTTP Range seeking against `/stream/*` (206/416).
- Resume position is saved to watch history every 5 s and restored on load.
- **Subtitles**: the runner stores `Movie.srt` next to `Movie.mp4` in Drive. The
  player fetches it through a signed stream token (`GetStreamToken` accepts
  subtitle files derived from a ready release), converts SRT → WebVTT in the
  browser and attaches it as a `<track>` — no server-side conversion needed.

## Job pipeline

1. **Search**: Worker POSTs to the Knaben API (`https://api.knaben.org/v1`),
   filters to ≤ 8 GiB with a magnet, scores:
   `0.40·HEVC + 0.25·1080p + 0.20·min(seeders/100,1) + 0.15·(size ≤ 8 GiB)`,
   returns the top 10.
2. **StartJob**: creates/updates the library title immediately (so the runner
   knows the title id), inserts the job row, `repository_dispatch` to the
   GitHub repo.
3. **Runner** (`acquire.yml`): aria2c (no seeding) → remux MKV→MP4 (stream
   copy) → optional subtitle pipeline → `niva_drive.py upload` (Drive) →
   `finalize.sh` HMAC callback that also registers the Drive file ids.
4. **Callbacks**: `/internal/job-update` verifies `x-niva-signature`
   (HMAC-SHA256 over the raw body, base64url), updates job
   status/stage/progress, merges release metadata into the library title.
5. **Progress**: `/ws/jobs` snapshots the user's jobs from D1 every 2 s and
   pushes changed snapshots as JSON frames. Phase 4 upgrades this to a
   Durable Object fed by callbacks instead of polling.

### The subtitle rule

The translation LLM never receives timestamps:

```
SRT ──▶ [strip timing] ──▶ numbered plain-text lines ──▶ LLM batches (40)
    ──▶ re-attach original cue timings ──▶ translated SRT
```

Implementation: `backend/actions/subtitle_pipeline.py`. ASR chunks are 10-minute
mono 16 kHz WAVs, each transcribed separately and time-shifted.

## Threat-model notes

- Clients hold only Niva tokens; provider OAuth secrets live in Worker secrets.
- Runner callbacks are HMAC-authenticated and can only touch the job table and
  library metadata — never user data.
- Stream tokens cannot be minted by clients (server-side secret).
- Refresh tokens are stored hashed; leak of D1 does not leak usable sessions.
- CORS is open only on RPC/auth endpoints (needed for future desktop/mobile
  clients); cookies stay SameSite=Lax + Secure on HTTPS.

## Performance posture

- Website: vanilla JS, no framework, no build step; SW-cached static assets;
  CI gate at 120 KB gzipped (currently ~20 KB).
- Worker: zero runtime npm dependencies — cold starts stay minimal and
  `npm install` cannot break deploys.
- Lighthouse targets: performance ≥ 90, accessibility ≥ 95, best-practices ≥ 95.

---

## UPDATE 8 — JobHub Durable Object (2026-12-21)

`/ws/jobs` is now served by the **JobHub** Durable Object (`backend/src/durable/job-hub.ts`,
binding `JOB_HUB`, SQLite-backed via `new_sqlite_classes` — Workers Free plan compatible).
One instance per user (`idFromName(user_id)`).

- The DO holds **in-memory** state only (connected sockets + last snapshot) and
  re-hydrates from D1 on restart — **D1 stays the source of truth**; the DO is
  purely a notification channel. This is what keeps it SQLite-DO compatible.
- `/internal/job-update` writes D1 first, then notifies the DO (`/notify`), which
  fans the fresh snapshot to connected clients (~200 ms instead of the old 2 s poll).
- Client frame format is unchanged (snapshot + deltas). Clients reconnect with
  exponential backoff (1→2→4→8…60 s) and fall back to `GET /api/jobs?since=<ts>`.
- Cost note: DO pricing is per-instance-hour + request + duration. One DO per user
  is fine at typical family scale; sharding is a documented future option — not built.

## UPDATE 9 — Multi-indexer acquisition (2026-12-21)

Search now merges multiple indexers through `backend/src/adapters/`:

- Sources: **knaben** (primary), **yts** (JSON API), **torrentgalaxy** and
  **1337x** (fail-soft HTML scrapes), **newznab** (Usenet, `flag_usenet_enabled`,
  default OFF). RARBG is omitted pending a maintained public mirror.
- Dedup: by info_hash first, then (imdb_id, season, episode, quality, codec).
  Seeders/leechers take the max across sources; every confirming source is kept
  on the merged entry (health).
- Scoring (extends the original formula — 0.40 HEVC + 0.25 1080p + 0.20
  seeders/100 + 0.15 size ≤ 8 GiB): **+0.05 per additional confirming source,
  capped at +0.15**, plus **+0.05 for Usenet reliability**, total capped at 1.0.
- Usenet: the Worker only knows the INDEXER (NEWZNAB_URL/KEY); download
  credentials (USENET_HOST/USER/PASS) live in GitHub Actions secrets. The acquire
  runner branches on `source: torrent | newznab`; Usenet failure falls back to a
  torrent source for the same title when one exists. Retention filter ≥ 365 days
  (`v1:flags:global.usenet_min_retention_days`).

## UPDATE 4 — Caching layer (2026-12-21)

`backend/src/lib/cache.ts` getOrFetch over the D1 kv table: SWR + single-flight +
D1 lock-row stampede protection + 7-day stale-serve + >90 KB passthrough.
TTL table and never-cache list: docs/CACHE.md. Ops logging: docs/OPS.md.
