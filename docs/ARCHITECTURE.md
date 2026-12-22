# Niva Architecture

Niva is a personal discovery platform: an **IMDb-like catalog** powered by many
metadata APIs, a **Netflix-style home** for browsing it, a **smart torrent
acquisition pipeline** with AI subtitles, and **three independent clients**
that stream from — or download to — the owner's Google Drive. One Worker is
the control plane; clients never touch storage or third-party APIs directly.

## Components

```
             ┌──────────────────────────────────────────────────────────────┐
             │                     Cloudflare Worker                        │
             │                                                              │
  metadata ──┼─▶ catalog (D1 `titles`) ◀─ IMDb Suggestion (tt ids, posters) │
  APIs       │        ▲                     OMDb (MPAA/genres/cast/runtime)  │
             │        │                     Parents Guide / Screenwise      │
             │  discovery rows               SkipDB/IntroDB (intro/recap)    │
             │  (ListHomeRows,               Simkl (air dates)              │
             │   /api/discover)              Trakt (history sync)           │
             │                                                              │
  web PWA ───┼─▶ /niva.v1.Api/<Method>  (52 unary RPCs: Connect-JSON from
  desktop ───┤        the PWA, binary protobuf from the Rust core)  │
  android ───┤        D1: users, profiles, favorites, history, watchlist,   │
             │            playlists, jobs, titles, refresh_tokens,          │
             │            user_passwords + user_secrets                     │
             │                                                              │
             │──▶ /ws/jobs ─▶ JobHub Durable Object (~200 ms job push)      │
             │──▶ /stream/{title}/{file}?t= ─▶ Google Drive (Range, 206)    │
             │        HMAC token: title|file|sub|exp (1 h)                  │
             │◀── /internal/job-update ── HMAC x-niva-signature ────┐       │
             └──────────────────────────────────────────────────────┼───────┘
                                                                    │
                                           GitHub Actions runners ──┘
                                           acquire.yml / subtitle.yml
                                           aria2c → remux → Groq ASR →
                                           agentic translate → Drive upload
```

## The catalog — our IMDb-like DB

The `titles` table in D1 **is** Niva's movie database. A title row carries
`name`, `year`, `kind` (movie/series), `imdb_id`, `aliases`, `mpaa`,
`runtime_minutes`, `poster_url`, `parsed_season/episode`, `chapters`,
`hdr_format`, `source_health`, a recommendations `fingerprint`, and a
`releases` JSON array (one entry per acquired file). Titles enter the catalog
four ways: from search suggestions, as `StartJob` shells, from runner reports
(`/internal/job-update` merges release metadata), and from imports
(Trakt/Letterboxd, with unresolved rows in `title_wanted`).

| Enrichment API | Provides | Auth |
| --- | --- | --- |
| IMDb Suggestion (`v3.sg.media-imdb.com/suggestion`) | canonical tt ids, aliases, poster art | keyless |
| OMDb | MPAA, genres, director, cast, runtime, ratings, plot | `OMDB_API_KEY` |
| IMDb Parents Guide (via imdbapi.dev) | content advisories | keyless |
| Screenwise | safe/wholesome scores + recommended age | keyless |
| SkipDB.tv / IntroDB | intro, recap, outro, preview segments | keyless |
| Simkl | next/last episode air dates ("coming soon", calendar) | `SIMKL_CLIENT_ID` |
| Trakt | watch-history sync, one-time import | user OAuth (device flow) |
| dictionaryapi.dev / Wiktionary | definitions for the language trainer | keyless |

Metadata responses are cached in the D1 `kv` table (24 h, SWR) — see
docs/CACHE.md. Recommendations are content-based: a weighted-Jaccard
fingerprint `{genres 0.35, director 0.20, keywords 0.20, cast 0.15,
decade 0.10}` powers `RecommendMore`, `/api/decide`, mood buckets and the
kids/moral gates (`lib/gate.ts` fails closed).

Known enrichment gaps (tracked in the roadmap): `poster_url` is never written
by the backend yet (clients lazy-load the IMDb Suggestion image), and
`followed` / `leaving_soon_at` have no writer, so leaving-soon auto-download
is dormant.

## Discovery — the home experience

The home screen (`#/home`) renders a featured hero (Continue Watching[0] or
newest title) plus shelves, in order: Continue Watching, Watch Next
(`ListHomeRows`), Recommended for you (`/api/discover` mood buckets ×
runtime), Recently added, Popular in your library (rewatch counts), Recently
watched, Family collection (`/api/family/row`, strictest kids/moral gate
wins), Favorites, Watchlist, the interactive "Finish tonight" bedtime shelf,
and "Coming soon" / "New this week" from Simkl (`/api/incoming`). Empty
shelves are never rendered; every tile carries progress bars, resume chips
and season/episode chips. Discover (`#/discover`) adds mood browsing, the
`DecideForMe` weighted-random picker, and playlist mood suggestions.

## From search to screen — the watch flow

This is the heart of the product:

1. **Smart search.** `SearchTitles` fans out to every indexer through
   `backend/src/adapters/` — **Knaben** (primary API), **YTS** (JSON API),
   **TorrentGalaxy** and **1337x** (fail-soft HTML scrapes), **Newznab**
   (Usenet, `flag_usenet_enabled`, default OFF). All sources run in
   parallel (`Promise.allSettled`), fail soft to `[]`, and results are
   deduped by infohash (else release/quality/codec), with seeders taking the
   max across sources. Merged results are cached 1 h with SWR.
2. **Ranking — file size matters.** Every candidate gets a score in `[0,1]`:
   `0.40·HEVC/x265 + 0.25·1080p + 0.20·min(seeders/100, 1) +
   0.15·(size ≤ 8 GiB)`, plus `+0.05` per additional confirming source
   (cap `+0.15`) and `+0.05` for Usenet. Releases over **8 GiB are filtered
   out**; the merged list returns the **top 25** (Knaben-only fallback: top
   10). The UI shows release name, source, **exact size**, seeders chip,
   reason chips and a score bar so the choice is informed.
3. **Pick a file + AI subtitle option.** You pick one release. The acquire
   panel's **"Also generate subtitles"** toggle (default ON) sets
   `makeSubtitle: true` — that is the AI-subtitle option.
4. **Pipeline effects.** `StartJob` creates the title shell and dispatches
   `repository_dispatch` to the runners. Stages, reported live over
   `/ws/jobs` (~200 ms): `search → acquire → transcribe → translate → sync →
   mirror → finalize`.
   - **acquire**: aria2c download (no seeding) → remux MKV→MP4 (stream copy).
   - **transcribe**: ffmpeg audio extract (mono 16 kHz, 10-minute chunks) →
     Groq ASR (`whisper-large-v3`, SRT output, time-shifted).
   - **translate**: agentic line-by-line translation (`llama-3.3-70b-versatile`,
     temp 0.2, batches of 40). The LLM **never sees timestamps** — cues are
     stripped to numbered lines and timing re-attached; failures fall back to
     the original line. Optional dual subtitles (`{file}.srt` + `{file}.orig.srt`)
     and a JSONL transcript for FTS5 search.
   - **finalize**: resumable upload to Drive (`niva_drive.py`, 32 MiB chunks,
     PATCH-replace same-name files; 403 quota → exit 75 → nightly requeue) →
     HMAC callback registers the release + Drive file ids.
5. **Three outcomes.** The finalized title is **ready to watch** (stream via
   signed URLs), **ready to download** (clients pull it for offline playback
   with the `download.json` sidecar), or **prepared on Drive** only — you
   decide per title; nothing forces playback.

## Storage

| Layer | System | Role |
| --- | --- | --- |
| Media + subtitles | Google Drive (owner's account) | Single source of truth **and** playback source. Folder "Niva Media", flat, one Drive file per library file. |
| Metadata | Cloudflare D1 | The catalog, users, profiles, favorites, history, jobs, refresh tokens, `drive_files` (titleId+file → Drive file id), `kv` (sealed Drive refresh token), `user_passwords` + `user_secrets`. |

Access model: the library owner (`ADMIN_EMAIL`, default = first user) presses
**Connect to Google** at `/auth/drive` and allows the non-sensitive
`drive.file` scope, so Niva can only touch files it created itself. The
refresh token is AES-256-GCM encrypted in D1 (key derived from `JWT_SECRET`).
Runners hold **no** Google credentials: `POST /internal/drive-session`
(HMAC + timestamp) returns a ~1 h access token and the folder id.

Honest limits of Drive as a streaming origin: first byte is slower than a CDN
(typically 0.3–1 s), Google can rate-limit heavy parallel reads of one file
(the Worker answers 429 then), and Drive is meant for personal use — Google's
terms apply to what you store. Files are `{file base}.mp4` + `{file base}.srt`.

## Auth model — password-first, connect buttons for services

**Shipped (v6):**

- **Sign-in = username + password only.** The landing page shows a username
  card — no Google/GitHub login buttons. The OAuth **login** routes
  (`/auth/google`, `/auth/github`) and their callbacks were **removed from
  the Worker**; requests fall through to the SPA, which shows the password
  card. Households open sign-up with `ALLOW_SIGNUP="true"`.
- **Service connect = official OAuth pages, one click, per account.**
  "Connect to Google" links Drive storage (`/auth/drive`, `drive.file` scope).
  "Connect to GitHub" (`/auth/github/connect`, `repo` scope) seals the
  account's runner token in D1 (`kv`, AES-256-GCM); `GET /api/connect` reports
  status and `POST /api/connect/github/disconnect` forgets it. Job dispatch
  prefers the job owner's token and falls back to `GHA_TOKEN`. No user ever
  creates or pastes a token.
- **Native clients** sign in with `POST /api/auth/login` +
  `x-niva-client: native` → `{user, access_token, refresh_token, session_id}`
  in the JSON body (`issueSessionJson`); refresh uses `x-niva-refresh` as
  before. No WebView login, no `/device.html` copy-paste.

Mechanics (unchanged by the flip):

- **Access token**: HS256 JWT, 15 minutes, `{sub, email, name, iss: "niva",
  aud: "niva-api"}` — `Authorization: Bearer` (API/WS) or `niva_at` cookie.
- **Refresh token**: 32 random bytes, 30 days, SHA-256-hashed in D1
  (`refresh_tokens`), rotated on every use, cookie scoped to `/api`; native
  clients get it in the body of `POST /api/refresh` (header
  `x-niva-refresh`). Browser JS never touches it.
- **Device hand-off**: `?flow=device` shows one-time tokens on
  `/device.html` for TV/native paste-in (legacy path; the native apps now
  sign in with username + password directly).
- **Per-account API keys**: `GET/POST /api/keys` seals groq / google /
  openai / openrouter keys with AES-256-GCM in `user_secrets`; only `last4`
  returns to a client. Subtitle jobs fetch the job owner's Groq key via
  HMAC `POST /internal/user-key`, falling back to the repo `GROQ_API_KEY`.

## Streaming model

`GET /stream/{titleId}/{file}?t=<token>`:

1. HMAC-SHA256 verification of `titleId|file|subject|exp` (1 hour TTL,
   timing-safe compare).
2. Look up the Drive file id + size in D1 (`drive_files`), then forward the
   byte range to `files.get?alt=media` (the Worker adds the OAuth token;
   clients never see it).
3. Proper `206 Partial Content` + `Content-Range` so every player can seek;
   suffix ranges (`bytes=-N`) supported; unsatisfiable ranges → `416`.

Tokens are short-lived and per-file; there is nothing to pirate beyond the
hour, and nothing to replay across files.

## Native clients — independent, not PWA mirrors

The contract for every client:

- **Everything routes through the local Rust core.** The webview (its own
  local UI bundle) talks ONLY to the core via Tauri IPC (`niva_call` /
  `niva_rest` / `niva_refresh`) — it never opens an external connection
  itself, and CORS never enters the picture. The core owns every HTTPS
  request and speaks **binary protobuf** for the RPC layer
  (`POST /niva.v1.Api/<Method>` with `content-type: application/proto`,
  driven by `proto/niva/v1/wire.json`, byte-compatible with the Worker's
  codec). REST (`/api/*`, token refresh) stays JSON by contract — it is
  outside the proto message space.
- **Talk to the Worker only** — the core connects exclusively to the user's
  configured Niva backend: RPC (protobuf), REST, `/ws/jobs`, and signed
  `/stream/*` URLs. No client embeds the PWA runtime or scrapes the website.
- **Own their native player.** Desktop embeds **libmpv** with its own native
  controls (HEVC 10-bit / MKV need no remux grace). Android uses
  **Media3/ExoPlayer** with **chapters and skip segments as first-class
  controls** (plus speed, audio/subtitle tracks).
- **Offline-first.** Downloads are resumable multi-connection Range fetches
  (`core/src/downloader.rs`, 1–16 connections, `.part` resume) written with a
  `download.json` sidecar (metadata, skip segments, 90-day expiry). Watch
  events queue locally (bounded 300) and flush with last-write-wins +
  idempotent `event_id`s — download now, watch next time with no network.
- **Share UI files by copy.** Native apps bundle the web UI sources
  (`ui/public`) as their base interface layer — a straight copy at build
  time — then override where native wins: player surface, downloads, offline
  screens, settings. The clients stay independent builds; nothing mirrors the
  PWA at runtime.

Current state (v6 fixes applied):

| Client | Now | Remaining gaps |
| --- | --- | --- |
| Desktop (Tauri 2) | own UI (`ui-dist`) with a **connect wizard** (backend URL + `/healthz` test → username/password sign-in via `x-niva-client: native`; manual token paste survives as an advanced path), Netflix-style shelves, **smart search** dialog (ranked releases with the size first, AI-subtitle toggle, watch/download/prepare follow-up), themes, `open_in_browser` command for the Connect buttons; playback via spawned mpv with resume (`--start`), fixed dual subs (`--sub-file` × 2 + `--secondary-sid=auto` — the old `--secondary-sub-file` flag never existed), and a **JSON-IPC position tracker** that posts `UpdateWatchPosition` every 10 s | libmpv is linked as a spawned process (its own window + controls) rather than embedded in the Tauri window; watch sync is unix-only (Windows named-pipe IPC pending) |
| Android (Kotlin) | native XML screens, `NivaApi` Connect client, **password `LoginActivity`** (`x-niva-client: native`; the OAuth WebView login was deleted), deep links `niva://watch/{titleId}` + `niva://handoff/{code}`, Media3 ExoPlayer with a **native control overlay**: Skip Intro/Recap button (segments), chapter prev/next + chapter list (`title.chapters`), pitch-preserving speed cycling; offline flush bug fixed — batches send ≤ 100 events and remove exactly those (the old code could drop up to 200) | bundled shared UI copy lives in `app/src/main/assets/web` (consumed by native screens); `Downloads.kt` offline manager is still unwired; no per-profile PIN UI |

## Job pipeline (dispatch + progress)

- `StartJob` → `repository_dispatch` (`niva-acquire` / `niva-subtitle`) with
  `{jobId, kind, magnet, releaseName, titleName, year, makeSubtitle, titleId,
  source}`. Authorization: the **job owner's Connect-to-GitHub token**
  (sealed per account in D1) first, the deploy-level `GHA_TOKEN` as fallback.
- Runners report via HMAC-signed `POST /internal/job-update`
  (`status: queued|running|done|failed|cancelled`, `stage`, `progress`,
  `detail`, `error`, `result` ≤ 8000 chars) which also merges release
  metadata into the catalog title and `drive_files`.
- `/ws/jobs` is served by the **JobHub Durable Object** (one per user,
  SQLite-backed): D1 write first, then DO fan-out (~200 ms). A stateless 2 s
  D1 polling hub and `GET /api/jobs?since=` polling remain as fallbacks.
- Nightly cron: D1→Drive backup, leaving-soon queue, requeue of quota-stalled
  jobs (Drive 403 upload-quota → exit 75 → retry next day).

### The subtitle rule

```
SRT ──▶ [strip timing] ──▶ numbered plain-text lines ──▶ LLM batches (40)
    ──▶ re-attach original cue timings ──▶ translated SRT
```

Implementation: `backend/actions/subtitle_pipeline.py`. ASR chunks are
10-minute mono 16 kHz WAVs, each transcribed separately and time-shifted.

## Threat-model notes

- Clients hold only Niva tokens; provider OAuth secrets live in Worker
  secrets. Password hashes (PBKDF2-SHA256 100k, 16-byte salt) live in D1 —
  never in a client; unknown usernames still derive a hash so account
  existence is not observable.
- Runner callbacks are HMAC-authenticated and can only touch the job table
  and library metadata — never user data.
- Stream tokens cannot be minted by clients (server-side secret).
- Refresh tokens are stored hashed; a D1 leak does not leak usable sessions.
- CORS is open on RPC/auth endpoints (needed by the native clients); cookies
  stay SameSite=Lax + Secure on HTTPS.

## Performance posture

- Website: vanilla JS, no framework, no build step; SW-cached static assets
  (precache `niva-static-v7`); CI gate at 120 KB gzipped (currently
  66.8 KB, `npm run budget`).
- Worker: zero runtime npm dependencies — cold starts stay minimal and
  `npm install` cannot break deploys.
- Lighthouse targets: performance ≥ 90, accessibility ≥ 95, best-practices ≥ 95.

---

## UPDATE 8 — JobHub Durable Object (2026-12-21)

`/ws/jobs` is served by the **JobHub** Durable Object
(`backend/src/durable/job-hub.ts`, binding `JOB_HUB`, SQLite-backed via
`new_sqlite_classes` — Workers Free plan compatible). One instance per user
(`idFromName(user_id)`). In-memory sockets + snapshot re-hydrated from D1;
**D1 stays the source of truth**. `/internal/job-update` writes D1 first,
then notifies the DO, which fans the fresh snapshot to connected sockets in
~200 ms. Frame format unchanged; clients reconnect with exponential backoff
(1→60 s) and fall back to `GET /api/jobs?since=`. Cost note: one DO per user
is fine at family scale; sharding is a documented future option.

## UPDATE 9 — Multi-indexer acquisition (2026-12-21)

Search merges multiple indexers through `backend/src/adapters/` (knaben
primary, yts JSON, torrentgalaxy + 1337x fail-soft scrapes, newznab/Usenet
behind `flag_usenet_enabled`, default OFF; RARBG omitted pending a maintained
mirror). Dedup by info_hash first, then (imdb_id, season, episode, quality,
codec); seeders/leechers take the max across sources; scoring = base formula
+ source-confirmation bonus (cap +0.15) + usenet bonus, capped at 1.0; top 25.
The Worker only knows the indexer (NEWZNAB_URL/KEY); download credentials
live in GitHub Actions secrets; Usenet failure falls back to a torrent source
for the same title. Retention filter ≥ 365 days.

## UPDATE 4 — Caching layer (2026-12-21)

`backend/src/lib/cache.ts` getOrFetch over the D1 kv table: SWR +
single-flight + D1 lock-row stampede protection + 7-day stale-serve + >90 KB
passthrough. TTL table and never-cache list: docs/CACHE.md. Ops logging:
docs/OPS.md.

## UPDATE 14 — Smart episode search (2026-12-22)

Click an episode, get that episode. `SearchTitles` (only) gained an episode
mode: when `season`/`episode` arrive — explicitly or as tokens parsed out of
the raw query (`Show s01e02`, `1x05`, trailing `s01`) — the merged fan-out is
post-filtered by `backend/src/adapters/episodes.ts`, a release-name pattern
engine that understands the whole numbering vocabulary:

| Vocabulary | Recognized | Matched as |
| --- | --- | --- |
| Seasonal | `S01E05`, `S01.E05`/`S01 E05`, `S01E05-E08` (ranges), `1x05`, `Season 2 Episode 5`, bare `E05`/`EP.5`/`Episode 5` | `exact` / `range` |
| Packs | `S01`, `Season 3`, `Complete First Season`, `S01-S05`, `Seasons 1-5`, `Complete Series` | `pack` (separate bucket) |
| Daily shows | `2026.12.21`, `12-21-2026` — compared with the episode's `airDate` | `date` |
| Anime | `[Group] Show - 12v2 [1080p]`, `.-.12.`, `Show 12 [`, `Show #12` — compared with the client-computed `absolute` (season lengths summed) or a season-1 heuristic | `absolute` |
| Specials | `S00E05`, `OVA`, `Special 5`, `SP 5` | `special` (season 0) |

Guarded against look-alikes (`1920x1080`, `x264/x265`, `AAC2.0`, bare
`.2013.` years, `S.W.A.T`, `10bit`, decimal channel counts). Every match must
also be **title-safe**: the wanted title appears in the release's title region
as an ordered token subsequence (diacritic-folded), so a same-episode release
of another show can never leak in. The response splits: `releases` =
exact-episode files (top 25, stamped `season`/`episode`/`match`), `packs` =
season packs that contain the episode (top 8). The webview picker renders
matches first, the pack shelf second, and offers an unfiltered re-search when
nothing matched; subtitle-only torrents are dropped.

Two new sources joined the 18-adapter parallel fan-out (both keyless,
fail-soft, live-verified from the sandbox): **Torlock** via its official
Torznab API (`/torznab/api` — `t=search`, structured `t=tvsearch` with
`season`/`ep`; the HTML site is Cloudflare-walled but the Torznab path is
not) and **The Black Hole Bay** (`theblackholebay.lol/api/search`, a public
JSON aggregator that itself fans out to live indexers + its local index +
DHT). The indexer's own S/E narrowing is NOT trusted anywhere — the filter
is authoritative (both new sources were probed returning cross-episode and
pack rows for explicit season/ep queries, exactly why it exists).


## The recommendation engine (v49)

```
signals ──▶ TasteVector (profile_taste, versioned)  ──▶ scoreTitle(fp)  ──▶ MMR re-rank ──▶ snapshot
ratings      weighted maps: genres/keywords/          parts per         diversity      rec_snapshots
completions  people/langs/decades/runtimes/type       dimension         penalties      per profile+shelf
watchlist    SIGNAL_WEIGHTS (configurable)            + penalties                      keyed by
favorites    120-day half-life decay                  explain() =                      tasteVersion
onboarding   explicit prefs = stable weight           REAL metadata                    + day bucket
             confidence 0..1                          overlap only
```

- **Fingerprints** (`recs/fingerprint.ts`): v2 envelopes with TMDB-stable ids
  (genres, REAL keywords, director, creators, top-8 cast, language, decade,
  runtime bucket, countries, type). Legacy OMDb-string fingerprints are
  parsed into name-keyed entities and keep scoring forever. Batch resolution
  uses bounded concurrency; request paths read CACHED fingerprints only
  (`allowRemote:false`) — upstream TMDB fetches belong to the background
  enrichment job (hourly small batch + nightly sweep) or explicit
  user-triggered refreshes.
- **Taste vectors** (`recs/taste.ts`): built from ratings, completions,
  abandoned starts, watchlist, favorites, suppressions and onboarding answers;
  clamped per entity, normalized per section, versioned. Every interaction
  bumps the version (throttled for position heartbeats), which rotates the
  snapshot keys — that is the whole cache-invalidation story.
- **Scoring + diversity** (`recs/engine.ts`): weighted parts, hard penalties
  for disliked genres and era/runtime mismatches, MMR (λ = 0.72) with
  genre/decade/person/franchise concentration penalties, deterministic
  ordering. Explanations come only from real overlaps. Kids/Moral gates apply
  to the final slice. TMDB discover can extend the candidate pool only where
  explicitly requested (onboarding breadth / thin catalogs) — never inside a
  scoring loop.
- **Serving**: hot paths (BrowseCatalog, ListRecommended) read the per-profile
  snapshot; a missing snapshot honestly degrades to "Popular picks". Nightly
  jobs recompute snapshots for active profiles.

## Storage layers (v49)

| Store | What lives there | Why |
|---|---|---|
| D1 (durable) | users, profiles, history, ratings, watchlist, favorites, taste vectors, onboarding state, rec snapshots, titles + TMDB ids, kv table | transactional truth; relational queries |
| Workers KV (optional) | TMDB payloads, fingerprints, catalog details, genre lists, search, onboarding discovery | globally replicated high-read cache; TTL-managed; best-effort on top of D1 |
| Cache API (edge) | `/api/coming`, `/api/auth/config`, `/api/flags` | public, identical-for-everyone GETs |
| Durable Object (JobHub) | per-user job fan-out (WS) | coordination only — never ordinary reads |
| R2 / Workers AI | NOT used | R2 would duplicate Drive storage; AI stays optional and out of the rec path |
