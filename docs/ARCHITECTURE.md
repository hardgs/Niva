# Nova Architecture

## Components

```
             ┌──────────────────────────────────────────────────────────┐
             │                    Cloudflare Worker                     │
             │                                                          │
  Browser ───┼─▶ /auth/google|github ─▶ Google / GitHub (OAuth 2.0)     │
  PWA        │◀─ 302 + nova_at/nova_rt HttpOnly cookies                 │
  desktop    │                                                          │
  mobile     │──▶ /nova.v1.Api/<Method> ─▶ D1 (users, profiles,         │
             │        (Connect-JSON)        favorites, history, jobs,   │
             │                              refresh_tokens, titles)     │
             │                                                          │
             │──▶ /ws/jobs ─▶ D1 snapshot push (2s)                     │
             │                                                          │
             │──▶ /stream/{title}/{file}?t= ─▶ R2 MEDIA (Range, 206)    │
             │         HMAC token: title|file|sub|exp                   │
             │                                                          │
             │◀── /internal/job-update ── HMAC x-nova-signature ──┐     │
             └────────────────────────────────────────────────────┼─────┘
                                                                  │
                                        GitHub Actions runners ───┘
                                        acquire.yml / subtitle.yml
                                        aria2c → ffmpeg → Groq ASR →
                                        agentic translate → R2 + Drive
```

## Storage split (non-negotiable)

| Layer | System | Role |
| --- | --- | --- |
| Cold archive | Google Drive | Final media + subtitles, mirrored by runners. Never read for playback. |
| Streaming | Cloudflare R2 (`MEDIA`) | The only playback source. Objects keyed `titleId/file`. |
| Metadata | Cloudflare D1 | Users, profiles, favorites, history, jobs, refresh tokens, library. |

R2 keys: `{titleId}/{file}` where `file` is the finalized media base name
(`Movie.2021.mp4`). Subtitles sit next to media (`{file base}.srt`). The
`titles.releases` JSON column records each release with its `file` once
finalized — that is what makes a title playable.

## Auth model

- OAuth 2.0 authorization-code flow, provider-scoped state cookie
  (`nova_oauth_state`, HttpOnly, 10 min, CSRF-safe).
- One account per email: logging in with the other provider attaches to the
  same user row.
- **Access token**: HS256 JWT, 15 minutes, `{sub, email, name, iss: "nova",
  aud: "nova-api"}`. Sent as `Authorization: Bearer` (API/WS) or `nova_at`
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
2. `HEAD` to learn the object size, then ranged `GET` against R2.
3. Proper `206 Partial Content` + `Content-Range` so every player can seek;
   suffix ranges (`bytes=-N`) supported; unsatisfiable ranges → `416`.

Tokens are short-lived and per-file; there is nothing to pirate beyond the
hour, and nothing to replay across files.

## Web player

- Progressive HTTP with HTTP Range seeking against `/stream/*` (206/416).
- Resume position is saved to watch history every 5 s and restored on load.
- **Subtitles**: the runner stores `Movie.srt` next to `Movie.mp4` in R2. The
  player fetches it through a signed stream token (`GetStreamToken` accepts
  subtitle files derived from a ready release), converts SRT → WebVTT in the
  browser and attaches it as a `<track>` — no server-side conversion needed.

## Job pipeline

1. **Search**: Worker POSTs to the Knaben API (`https://api.knaben.org/v1`),
   filters to ≤ 8 GiB with a magnet, scores:
   `0.40·HEVC + 0.25·1080p + 0.20·min(seeders/100,1) + 0.15·(size ≤ 8 GiB)`,
   returns the top 10.
2. **StartJob**: creates/updates the library title immediately (so the runner
   knows the R2 prefix), inserts the job row, `repository_dispatch` to the
   GitHub repo.
3. **Runner** (`acquire.yml`): aria2c (no seeding) → remux MKV→MP4 (stream
   copy) → optional subtitle pipeline → `aws s3 cp` to R2 → optional
   `rclone` mirror to Drive → `finalize.sh` HMAC callback.
4. **Callbacks**: `/internal/job-update` verifies `x-nova-signature`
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

- Clients hold only Nova tokens; provider OAuth secrets live in Worker secrets.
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
