# Niva moderation (UPDATE 13c — public UGC)

Niva's public surface is deliberately small: opt-in public profiles, shared
playlists, public favorites and Year-in-Review shares. There are no comments,
no follow graph and no feed. Everything public is reportable.

## Report flow

1. **Report button** on public profiles, playlists and shared views →
   `POST /api/report {targetType, targetId, reason, profileId?}`.
   `targetType` accepts `profile | playlist | reaction | review`
   (`reaction`/`review` are reserved for future public surfaces); `reason` is
   capped at 500 chars.
2. **Rate limit:** 5 reports/day per profile (429 + Retry-After beyond).
3. **Auto-hide:** 3 open reports on the same target → the target is hidden
   from public view pending review (`auto_hide` logged in the structured
   logs). Reporters are not notified.
4. **Operator queue:** `GET /api/admin/reports` (header
   `x-niva-admin: <ADMIN_TOKEN>`) lists reports as JSON — JSON-only for now,
   the operator uses curl; a proper admin UI is a separate future update.
   `POST /api/admin/reports/:id/resolve {action: "hide" | "allow"}`.
5. Resolved-hide targets stay hidden. Resolved-allow targets stay public (a
   re-hidden profile gets its visibility restored only by resolve-allow).

## SLA

Public reports are reviewed within **48 hours**.

## Takedown contact

TBD — do not fabricate an address. Set `ADMIN_EMAIL` and publish a real
contact before enabling `flag_public_profiles_enabled`.

## Feature flag

Public profiles ship OFF (`v1:flags:global.flag_public_profiles_enabled`).
While OFF, every public route (`/u/*`, public profile JSON) returns 404.
