-- Google Drive storage (replaces R2) + fix: jobs.detail is written by /internal/job-update
-- and read by the WebSocket hub, but 0001 never created the column.

ALTER TABLE jobs ADD COLUMN detail TEXT NOT NULL DEFAULT '';

-- Small key/value store (Drive refresh token is kept here, AES-GCM encrypted).
CREATE TABLE IF NOT EXISTS kv (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Maps a library file (titleId + file name) to its Google Drive file id.
CREATE TABLE IF NOT EXISTS drive_files (
  title_id   TEXT NOT NULL,
  file       TEXT NOT NULL,
  drive_id   TEXT NOT NULL,
  size       INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (title_id, file)
);
