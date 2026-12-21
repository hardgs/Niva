# Niva ops runbook (UPDATE 7)

## Observability

- **One structured JSON line per request** lands in `ops_logs` (D1) via
  `ctx.waitUntil`: `{level, route, method, status, duration_ms, cache,
  profile_id, upstream, upstream_status, error_id, t}`. Never PII: no emails,
  tokens, IPs or OAuth codes (profile_id is fine; IPs are salted-hashed in
  the sessions table only). Streaming responses skip the table to keep it
  bounded.
- **Retention:** 24 h (nightly prune) + hard cap ~50k rows.
- **NO Cloudflare Logpush** — it requires an external bucket destination and
  Niva runs bucket-free by design.
- `GET /api/ops/metrics` (header `x-niva-admin: <ADMIN_TOKEN>`) aggregates:
  requests/24 h, error rate, top-10 errors by count, cache hits, 429s,
  playback starts.

## Error tracking

Every unhandled error gets an `error_id` (8 chars). Responses carry
`{code, message, error_id}`; clients show "Something went wrong. Error ID:
<id>" with a copy button. Occurrences upsert into `error_events`
(message-hashed) — the metrics route reads the top-10 from the last 24 h.
No stack traces in responses.

## Sessions

`GET /api/sessions` lists devices (user-agent + hashed IP, refreshed on every
token rotation). `POST /api/sessions/:id/revoke` revokes one;
`POST /api/sessions/revoke-all` revokes everything except the current device.
Revoking device A kills its next refresh attempt → login screen.

## Backups

**Nightly D1 → Drive** (`30 2 * * *` cron): JSONL export of users, profiles,
watch_history, title_ratings, watchlist, favorites, playlists,
playlist_items, profile_rules, profile_badges, kv, drive_files → the Drive
folder **"Niva Backups/"** (created through the owner's drive.file session).
Skips refresh_tokens and jobs. Retention: 30 daily + 12 monthly; older Drive
files are deleted by the cron itself. The kv export includes the sealed Drive
refresh token — **ciphertext only; a restore needs the original JWT_SECRET.**

Restore (dry-run by default):

```
npm run restore -- --date=YYYY-MM-DD
# downloads via GET /api/ops/backup?date=… (ADMIN_TOKEN) and applies with
# wrangler d1 execute --remote
```

**Encrypted backup (per profile, UPDATE 7f):** the client derives the key
from a passphrase (desktop: Argon2id m=64MB t=3 p=4 via the Rust argon2
crate; web: PBKDF2-SHA256 600k via WebCrypto — no WASM allowed in the 120 KB
PWA; the kdf name + params travel in the blob header), encrypts the export
bundle with AES-256-GCM and uploads only ciphertext to
`Niva Backups/encrypted/<profile_id>/niva-backup.enc.json` via
`POST /api/backup/encrypted`. The Worker never sees plaintext or the
passphrase. Wrong passphrase fails cleanly client-side. If the passphrase
changes, re-encrypt and re-upload — old ciphertexts remain readable with the
old passphrase ("keep your old passphrase until the new backup is confirmed").

## Rate limits

Cloudflare dashboard (per IP): 100 req/min on `/api/*`, 20 req/min on `/auth/*`.

Application-level (D1 kv counters, `v1:ratelimit:{route}:{actor}:{window}`,
429 + `Retry-After`):

| Route | Limit |
|---|---|
| POST /api/auth/login · POST /api/auth/signup | 10 / 10 min / IP |
| POST /api/import/letterboxd | 5 / hour |
| POST /api/import/trakt | 10 / hour |
| POST /api/trakt/sync | 30 / hour |
| POST /api/playlists/suggest | 20 / hour |
| GET /api/export | 3 / day |
| POST /api/decide | 30 / hour / profile |
| POST /api/backup/encrypted | 10 / day |
| POST /api/report | 5 / day / profile |
| GET /api/transcript-search | 120 / hour |
| GET /api/dict/lookup | 300 / hour |

The password routes count per IP (`cf-connecting-ip`); every other rule counts
per user or per profile.

## Smart cleanup (admin storage tool)

Drive quota is the household budget, so the owner gets a suggestion pass:

- `GET /api/cleanup` (Drive-admin only) returns the owner's current Drive
  storage (`about?fields=storageQuota`) plus up to 20 candidate titles:
  not followed, on no watchlist, not in favorites, and unwatched for 60 days
  (or last watched ≥ 30 days ago), largest first. **Suggestions only — nothing
  is deleted by a GET.**
- `POST /api/cleanup {titleId}` deletes the title's Drive files one by one
  (explicit UI confirmation), removes its `drive_files` rows and clears the
  releases' `file`/`hasSubtitle` flags so the library stays consistent. If
  Drive refuses a delete (anything but 404) the route stops with 502 and keeps
  the records — nothing is orphaned.

Never suggests anything on a watchlist, in favorites, or from a followed
series; per-title deletes only.

## Scheduled jobs (wrangler crons)

| Cron | Job |
|---|---|
| `0 * * * *` | kv TTL sweep (batches of 500) + ops_logs/error_events prune |
| `*/15 * * * *` | Trakt push + pull for connected users |
| `30 2 * * *` | D1 → Drive backup + retention, leaving-soon auto-download queue, re-dispatch of quota-stalled uploads |

## Drive quota incidents

niva_drive.py exits **75** on a 403 upload-quota error (750 GB/day per Google
account). The runner reports the job back as **queued** ("Drive upload quota
reached — retrying tomorrow") — never an instant failure — and the nightly
cron re-dispatches it after the window resets. Single ≤ 8 GiB releases stay
trivially under the 5 TB per-file ceiling.
