-- UPDATE 10 — transcript search (FTS5 is built into D1's SQLite).
-- One row per ASR chunk (~10-minute chunks → 2–6 rows per movie). The runner
-- also uploads {base}.transcript.jsonl to Drive; D1 holds the searchable index.

CREATE TABLE IF NOT EXISTS transcripts (
  rowid_id  INTEGER PRIMARY KEY,
  title_id  TEXT NOT NULL,
  season    INTEGER,
  episode   INTEGER,
  chunk_id  INTEGER NOT NULL DEFAULT 0,
  start_ms  INTEGER NOT NULL DEFAULT 0,
  end_ms    INTEGER NOT NULL DEFAULT 0,
  text      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_transcripts_title ON transcripts(title_id, COALESCE(season, 0), COALESCE(episode, 0));

CREATE VIRTUAL TABLE IF NOT EXISTS transcripts_fts USING fts5(
  text,
  content='transcripts',
  content_rowid='rowid_id'
);

-- Keep the FTS index in sync (external-content pattern).
CREATE TRIGGER IF NOT EXISTS transcripts_ai AFTER INSERT ON transcripts BEGIN
  INSERT INTO transcripts_fts(rowid, text) VALUES (new.rowid_id, new.text);
END;
CREATE TRIGGER IF NOT EXISTS transcripts_ad AFTER DELETE ON transcripts BEGIN
  INSERT INTO transcripts_fts(transcripts_fts, rowid, text) VALUES ('delete', old.rowid_id, old.text);
END;
CREATE TRIGGER IF NOT EXISTS transcripts_au AFTER UPDATE ON transcripts BEGIN
  INSERT INTO transcripts_fts(transcripts_fts, rowid, text) VALUES ('delete', old.rowid_id, old.text);
  INSERT INTO transcripts_fts(rowid, text) VALUES (new.rowid_id, new.text);
END;
