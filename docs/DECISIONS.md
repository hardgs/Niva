# Niva — decision log (dated, context → decision → consequence)

## 2026-12-21 · Storage is Google Drive only (owner account, drive.file scope)

**Context:** Niva migrated off Cloudflare R2. The library owner connects their
Google account once at /auth/drive; media lives in the flat "Niva Media" Drive
folder. Runners hold no Google credentials — they mint a ~1 h access token via
POST /internal/drive-session (HMAC) and upload through niva_drive.py.

**Decision:** Google Drive is the only storage. No R2 bindings, no `R2_*`
secrets, no rclone, no other object storage, ever. "Drive Reality" is a design
constraint: 750 GB/day upload cap, owner's storage quota IS the budget,
0.3–1 s first byte (not a CDN), rate-limited parallel range reads.

**Consequence:** Batch uploads serialize; 403 upload-quota errors are
retryable-next-day (job returns to queued, nightly cron re-dispatches). No
bucket means no Logpush (ops logs live in bounded D1 tables). Backups go to
the sibling Drive folder "Niva Backups/" as small JSONL files.

## 2026-12-21 · Feature flags live in the D1 kv table, not Workers KV

**Context:** Niva binds no Cloudflare KV. The D1 `kv` table already stores the
sealed Drive refresh token. Flags need a single source of truth with default
OFF semantics.

**Decision:** `isEnabled(flag)` reads the D1 kv key `v1:flags:global` (JSON
object {flag: bool}); flags default OFF when the key or flag is absent.
Never `env.ENABLE_X`.

**Consequence:** All "TTL" semantics are emulated: kvPut stores {v, exp},
kvGet lazily deletes expired rows, an hourly cron sweeps in batches of 500.

## 2026-12-21 · watch_history primary key is episode-aware (season_key/episode_key)

**Context:** UPDATE 3a requires last-write-wins per (profile_id, title_id,
COALESCE(season,0), COALESCE(episode,0)). SQLite cannot put expressions in a
table-level PRIMARY KEY, and generated columns cannot be part of one.

**Decision:** Migration 0005 rewrites the table with materialized
`season_key`/`episode_key` columns (0 when unknown) in the PK. Legacy
file-keyed rows migrate onto key 0/0 with `file` preserved until the resolver
backfills it.

**Consequence:** UpsertHistory's conflict target changed accordingly; old
clients keep working (their writes land on the 0/0 key).

## 2026-12-21 · "Series watched" = last episode of the latest season

**Context:** UPDATE 2e defines a series as watched "when all episodes of the
latest season are watched (last episode's progress_fraction >= 0.90)".

**Decision:** The operative rule is the parenthetical: `isSeriesWatched` tests
the LAST episode of the latest season (≥ 0.90). Rewatches bump watch_count and
never reset completed_at.

**Consequence:** A viewer who skips the finale is not "caught up"; Watch Next
keeps surfacing it.

## 2026-12-21 · PIN hashing is PBKDF2-SHA256 (600k iterations), not Argon2id

**Context:** UPDATE 3f asked for Argon2id, but the Worker allows ZERO runtime
dependencies and Argon2id would need a WASM bundle.

**Decision:** PBKDF2-SHA256 via WebCrypto deriveBits, 600,000 iterations,
16-byte random salt, format `pbkdf2$600000$<salt>$<hash>`. PIN checked
server-side only. (The ENCRYPTED BACKUP is different: client-side native
crypto is allowed — desktop uses the Rust argon2 crate; the PWA uses
WebCrypto PBKDF2-SHA256 because the 120 KB budget forbids WASM. The kdf name
travels in the backup blob header so every client can decrypt what it made.)

**Consequence:** Native encrypted backups use Argon2id, web backups PBKDF2;
each blob is self-describing.

## 2026-12-21 · simkl incoming uses per-title summaries, not per-user calendars

**Context:** simkl user calendars require per-user OAuth tokens Niva does not
hold; the app key (SIMKL_CLIENT_ID) is available.

**Decision:** /api/incoming aggregates tv/summary next/last episodes for
titles followed by the profile. Response is Cache-Control: no-store and the
data is cached only in a per-isolate 5-minute map — never in the kv store.

**Consequence:** "New Episodes" badges and the calendar work per followed
title; a true simkl user calendar would need a future token dance.

## 2026-12-21 · RARBG adapter omitted

**Context:** UPDATE 9 lists "RARBG (or a public mirror — pick a maintained
one at implementation time)". No maintained public RARBG mirror existed at
implementation time.

**Decision:** Multi-indexer merge ships with knaben + YTS + TorrentGalaxy +
1337x (+ Newznab behind flag_usenet_enabled). Adapters fail soft, so a
future RARBG mirror is one new file away.

**Consequence:** Source-confirmation bonus still counts up to 3 extras.

## 2026-12-21 · Scene-skip data is manual-import only

**Context:** UPDATE 3d wanted nightly ingestion from GetSkipIt / SceneSkipper,
but neither exposes a programmatic API Niva is permitted to call.

**Decision:** Scene segments live at v1:scenes:{imdb_id} and are ingested
exclusively through POST /internal/scene-sync (HMAC-authenticated). Nothing
is scraped without permission.

**Consequence:** Operators run their own export jobs; the player treats a
missing key as "no scenes" (no button, no error).

## 2026-12-21 · Handoff is a snapshot, not a live mirror

**Context:** UPDATE 11 explicitly rules out watch-together / party features.

**Decision:** session_handoffs stores a single state snapshot (position,
tracks, speed, quality ceiling, chapters) with a 90 s single-use code.
Claim deletes the row; a second claim gets 410 Gone. Position drift while
the target takes > 30 s to claim is approximated, not synced.

**Consequence:** No cross-device scrubbing, no pause mirroring.

## 2026-12-21 · Dictionary lookups proxy to public sources with a 30-day cache

**Context:** UPDATE 12b needs {word, lemma, definition, part_of_speech}. A
full dictionary in the Worker would blow the bundle budget.

**Decision:** GET /api/dict/lookup proxies dictionaryapi.dev (English) or the
Wiktionary REST API (other languages), cached 30 days in the D1 kv table.
The light stemmer (Porter-style) is mirrored in TypeScript and Rust.

**Consequence:** Offline lookups need one prior online pass per word.

## 2026-12-21 · is_kid stays in sync with profiles.kind

**Context:** Migration 0005 introduces profiles.kind ('adult'|'kids'|'moral')
and maps existing is_kid=1 rows to 'kids'.

**Decision:** Keep the is_kid column and keep it in sync on every write;
old clients read is_kid, new clients read kind.

**Consequence:** No backfill window needed; the column can be dropped in a
future update once every client reads `kind`.

## 2026-12-21 · Project renamed Nova → Niva (kept: the `nova-drive-v1` crypto label)

**Context:** Full rebrand of the product, repo packages, RPC namespace
(`niva.v1`), worker name (`niva`), D1 name (`niva-db`), Android package
(`app.niva.mobile`), desktop identifier (`app.niva.desktop`), cookies
(`niva_at`/`niva_rt`), PWA storage keys (`niva.*`), Drive folders
("Niva Media" / "Niva Backups") and runner secrets (`NIVA_WORKER_URL`,
`NIVA_INTERNAL_SECRET`).

**Decision:** Everything renames EXCEPT the AES key-derivation label
`nova-drive-v1:` in `backend/src/drive/index.ts`. That string feeds
`sha256("nova-drive-v1:" + JWT_SECRET)` used to seal the owner's Drive
refresh token — renaming it would make every stored ciphertext undecryptable
and force a Drive reconnect for zero functional gain.

**Consequence:** Web/native users sign in once more (cookies and localStorage
keys changed); GitHub repo secrets must be re-created under the `NIVA_*`
names (`npm run go` sets `NIVA_WORKER_URL` automatically; re-run
`npm run go -- --rotate-internal` once to sync the new
`NIVA_INTERNAL_SECRET` to both sides). Existing D1 databases keep working —
only the `database_name` label in `wrangler.jsonc` changed; `npm run go`
re-binds the existing database id. Signed JWTs issued before the rename are
rejected (issuer changed) — a one-time re-login.

## 2026-12-21 · Sign-in is username + password; OAuth is for service connect only

**Context:** The product was mis-framed (docs called it a "Google Drive
watcher") and the login screen led with one-click Google/GitHub OAuth.
Product direction: platform login must be dead simple — a username and a
password — while Google and GitHub remain as *services* you attach with one
click on their official pages ("Connect to Google" for Drive storage,
"Connect to GitHub" for job runners). Nobody should hand-craft or paste
tokens.

**Decision:** The sign-in surface is username/password only
(`POST /api/auth/login|signup` — already implemented: PBKDF2-SHA256 100k,
timing-safe with decoy derive, JSON-only CSRF guard, 10/10 min/IP rate
limit). All OAuth login buttons are removed from every client; the
`/auth/google|github` routes stay temporarily for existing sessions and for
the Drive connect flow. "Connect to Google" (`/auth/drive`, `drive.file`) and
a new "Connect to GitHub" button (runner authorization, replacing hand-made
`GHA_TOKEN` PATs) are the only OAuth entry points. `ALLOW_SIGNUP="true"`
becomes the recommended household default.

**Consequence:** Phase 12 work: flip the landing/auth UI, native clients get
password forms, GitHub-connect OAuth provisioning replaces the PAT setup in
DEPLOY.md. Existing password accounts and sessions keep working unchanged.

## 2026-12-21 · Native clients are independent apps, not PWA mirrors

**Context:** The desktop and Android clients were drifting toward either
"small launcher shells" or "embedded browser" designs, and earlier docs
called them mirrors of the website. They are neither: they are full clients
of the same backend with their own strengths.

**Decision:** Every client speaks the same contract — Connect-JSON RPC
(`/niva.v1.Api/*`), REST, `/ws/jobs`, signed `/stream/*` — and nothing else.
Native clients own their navigation, their **native players** (libmpv on
desktop, Media3/ExoPlayer on Android with chapters + skip controls), and
their **offline storage** (resumable downloads + `download.json` sidecar +
LWW watch-event queues). UI files are shared by **copying** `ui/public` into
each native app as the base interface layer at build time; native overrides
replace the player, downloads and offline surfaces. No client embeds a
webview-mirror of the PWA at runtime.

**Consequence:** Phases 13–14. The desktop launcher shell and the Android
native layouts both move to the shared-UI-files model; offline-first becomes
the default client behavior ("download now, watch next time offline").

## 2026-12-21 · Desktop playback embeds libmpv with native controls

**Context:** The desktop app today plays HTML5 in the webview and falls back
to spawning a **system mpv binary** as a child process. mpv windows have
their own OSC controls, but the integration is fragile (options passed
incorrectly, no position feedback, requires mpv on PATH). HEVC 10-bit / MKV
need it regardless.

**Decision:** Bundle/link **libmpv** (dynamically linked, LGPL-compliant —
no GPL source obligations transfer to Niva) and render its video surface
inside the Tauri window with **Niva's own control layer** (transport bar,
chapters, skip segments, dual subtitles, speed). Retain `play_with_mpv` as
an escape hatch only.

**Consequence:** Phase 13. Fixes needed before/with it: drop the invalid
`--secondary-sub-file` option, wire refresh tokens into long-running
commands, persist watch position during native playback, decouple the
download button from `hasSubtitle`.

## 2026-12-21 · Android playback is ExoPlayer with chapters + skips first-class

**Context:** The Android player already uses Media3/ExoPlayer but exposes no
chapters, no in-session skip buttons, no track selection, no subtitle
handling — features the backend already serves (`chapters` on the title row,
`/api/skip/{imdbId}` segments, `.srt` sidecars).

**Decision:** The Android player must expose chapters, skip-segment buttons
(intro/recap/outro — with the same auto-skip settings as the web player),
audio/subtitle track selection, speed control and side-loaded subtitles.
`Downloads.kt` (queue, Wi-Fi-only, sidecar writer) gets wired into real UI
for the offline-first flow. The Android app bundles the shared UI files and
signs in with username/password.

**Consequence:** Phase 14; the watch-queue 300→100 batch flush bug must be
fixed together with it (page the flush or raise the server cap).

## 2026-12-21 · Colors follow the color wheel (Newton harmony); themes are switchable

**Context:** The v5 "Cinema" palette hard-codes teal `--accent #5eead4` and
indigo `--accent-2 #818cf8` plus a fixed gradient — judged bad by the
product owner. There is exactly one dark theme and no switching mechanism
(`styles.css` defines variables only in `:root`).

**Decision:** Build a **theme engine** (a `data-theme` attribute layered on
the existing CSS custom properties; persisted per client) and derive every
palette with **color-wheel harmony rules**: one base hue, a **complementary**
accent (opposite on the wheel), **analogous** support tones, controlled
saturation/lightness for dark surfaces, WCAG AA contrast verified per theme
in CI. More motion is welcome (staggered shelf reveals, view transitions,
hover parallax) but must honor `prefers-reduced-motion`.

**Consequence:** Phase 15. The teal/indigo pairing is replaced by the first
harmonic palette; light theme ships with the engine; Android's Material 3
colors and the desktop shell mirror the selected theme.

## 2026-12-21 · Release ranking keeps file size as a first-class factor

**Context:** The owner's directive: the candidate list must surface the
*best file*, and file size matters absolutely. The scorer already rewards
`size ≤ 8 GiB` (+0.15) and hard-filters anything larger, but "long range"
coverage (deep, fast searching across indexers) and informed manual choice
were under-documented.

**Decision:** Keep the ranking formula — `0.40·HEVC + 0.25·1080p +
0.20·min(seeders/100,1) + 0.15·size ≤ 8 GiB` (+0.05 per confirming source,
cap +0.15; +0.05 Usenet; top 25) — and always render exact size, seeders and
reason chips next to each candidate. Extend reach (Phase 16): multi-page
fan-out per indexer, season/episode-aware queries on the wire, size-range
filters in the UI. 1337x results must resolve to magnets or the adapter is
dropped.

**Consequence:** `SearchTitles` gains optional pagination/filter fields in a
backwards-compatible way (absent = today's behavior); the scoring constants
stay mirrored in `core/src/scoring.rs` so every client ranks identically.

## 2026-12-21 · OAuth login removed; services connect per account

**Context:** The owner's directive: platform login is username + password
only; nobody hand-makes tokens. Google and GitHub must be one-click
"Connect to …" buttons that open the provider's official page, each account
authorizing its own services (Drive storage, Groq/LLM keys, GitHub runners).

**Decision:** Delete the OAuth login routes (`/auth/google`, `/auth/github`
+ callbacks) from the Worker and every sign-in surface. Password auth
becomes the only platform login, extended with a native mode:
`POST /api/auth/login` + `x-niva-client: native` → both tokens in the JSON
body (`issueSessionJson`). GitHub authorization ships as
`GET /auth/github/connect` (`repo` scope) → sealed per-account runner token
in D1; `dispatchJob` prefers it over `GHA_TOKEN`. Drive keeps `/auth/drive`.
`GET /api/connect` + `POST /api/connect/github/disconnect` manage status.

**Consequence:** Existing OAuth-created users need a password account
(household scale, intentional). The Google app now serves only the Drive
connect; the GitHub app only the runner connect. Deploy prints the two
connect redirect URIs. `?flow=device` token paste remains as a legacy
path for TVs only.

## 2026-12-21 · Native clients sign in with password forms

**Context:** The desktop UI "can't add my backend" (manual URL + token
paste from `/device.html`) and Android still logged in through an OAuth
WebView — both contradicting the independent-client contract.

**Decision:** Desktop gets a connect wizard (backend URL + `/healthz` test →
username/password via the native header flow; manual token paste demoted to
"Advanced"). Android gets `LoginActivity` (password form; the WebView
activity is deleted). Both store the rotated token pair and refresh via
`x-niva-refresh`.

**Consequence:** No WebView/OAuth code in either client; `/device.html`
survives only as a TV fallback. The desktop mpv integration gains resume,
fixed dual subtitles (`--sub-file` × 2 + `--secondary-sid=auto`) and a JSON-IPC
watch-position tracker; Android's ExoPlayer surface gains skip/chapter/speed
controls and the flush bug (300-event queue vs 100-event server cap) is fixed.

## 2026-12-21 · Newton color-wheel themes replace the ad-hoc palette

**Context:** The owner judged the v5 teal/indigo coloring poor and asked for
themes built with the Newton color rule.

**Decision:** A `data-theme` engine over the existing custom properties with
four curated palettes — **Midnight** (dominant 228° indigo surfaces, 36°
amber complementary accent, 249° violet analogous support), **Noir**
(neutral charcoal + 172° teal accent + 352° coral support), **Daylight**
(light 225° surfaces + 220° blue accent + 25° orange support), **Matcha**
(green-black surfaces + 82° lime accent + 350° rose support). Persisted in
`niva.theme`, applied pre-paint to avoid flashes; Settings → Appearance
swatches on web and desktop; Android `colors.xml` mirrors Midnight. A motion
layer (staggered shelves, card lift, dialog/toast transitions, animated
gradient) ships alongside, disabled wholesale by `prefers-reduced-motion`.

**Consequence:** No arbitrary hex picks — every palette documents its wheel
positions; text pairs tuned for WCAG AA (axe gate stays green); budget grows
66.8 → 70.8 KB gzipped, still far under the 120 KB gate.
