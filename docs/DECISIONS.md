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
