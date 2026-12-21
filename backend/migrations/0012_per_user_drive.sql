-- v17 — per-user Google Drive storage.
--
-- The product call changed: storage is NO LONGER the library owner's single
-- shared Drive. EVERY account connects its own Google Drive (Settings ->
-- Connect to Google); media a user acquires is stored in THEIR Drive
-- ("Niva Media" folder) and streamed back through the Worker with that
-- user's OAuth session.
--
-- drive_files.owner records WHICH account's Drive holds each file:
--   NULL  -> legacy rows uploaded under the owner-only model (resolved at
--            runtime to the first account, whose sealed refresh token the
--            pre-v17 `drive_refresh_token` kv key still holds).
--   <id>  -> the acquiring user; /stream/* and /internal/drive-session
--            refresh THAT user's token.
ALTER TABLE drive_files ADD COLUMN owner TEXT;

-- Per-user Drive connect state itself lives in the kv table, keyed
-- `drive_refresh_token:<userId>` / `drive_folder_id:<userId>` (sealed
-- AES-GCM), written by /auth/drive — no schema needed beyond owner.
