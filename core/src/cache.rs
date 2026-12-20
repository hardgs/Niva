//! SQLite-backed cache index with LRU eviction.
//!
//! Tracks which media/subtitle files the client has cached locally
//! (path, size, timestamps) so the UI can show availability and the
//! cleaner can evict least-recently-used entries down to a byte budget.

use rusqlite::{params, Connection};
use std::path::Path;

pub struct CacheIndex {
    conn: Connection,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct CacheEntry {
    pub key: String,
    pub path: String,
    pub size: u64,
    pub cached_at: u64,
    pub last_access: u64,
}

impl CacheIndex {
    /// Open (or create) the index at `path` — e.g. the Tauri app data dir.
    pub fn open(path: &Path) -> Result<Self, rusqlite::Error> {
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE IF NOT EXISTS cache_entries (
               key         TEXT PRIMARY KEY,
               path        TEXT NOT NULL,
               size        INTEGER NOT NULL DEFAULT 0,
               cached_at   INTEGER NOT NULL DEFAULT 0,
               last_access INTEGER NOT NULL DEFAULT 0
             );
             CREATE INDEX IF NOT EXISTS idx_cache_access ON cache_entries(last_access);",
        )?;
        Ok(Self { conn })
    }

    pub fn put(&self, key: &str, path: &str, size: u64, now_ms: u64) -> Result<(), rusqlite::Error> {
        self.conn.execute(
            "INSERT INTO cache_entries (key, path, size, cached_at, last_access)
             VALUES (?1, ?2, ?3, ?4, ?4)
             ON CONFLICT(key) DO UPDATE SET path = ?2, size = ?3, last_access = ?4",
            params![key, path, size as i64, now_ms as i64],
        )?;
        Ok(())
    }

    /// Look up an entry and bump its last-access timestamp.
    pub fn get(&self, key: &str, now_ms: u64) -> Option<CacheEntry> {
        self.conn
            .query_row(
                "UPDATE cache_entries SET last_access = ?2 WHERE key = ?1 RETURNING key, path, size, cached_at, last_access",
                params![key, now_ms as i64],
                |r| {
                    Ok(CacheEntry {
                        key: r.get(0)?,
                        path: r.get(1)?,
                        size: r.get::<_, i64>(2)? as u64,
                        cached_at: r.get::<_, i64>(3)? as u64,
                        last_access: r.get::<_, i64>(4)? as u64,
                    })
                },
            )
            .ok()
    }

    pub fn remove(&self, key: &str) -> Result<bool, rusqlite::Error> {
        Ok(self
            .conn
            .execute("DELETE FROM cache_entries WHERE key = ?1", params![key])?
            > 0)
    }

    pub fn total_bytes(&self) -> Result<u64, rusqlite::Error> {
        self.conn
            .query_row("SELECT COALESCE(SUM(size), 0) FROM cache_entries", [], |r| {
                r.get::<_, i64>(0).map(|v| v as u64)
            })
    }

    pub fn len(&self) -> Result<usize, rusqlite::Error> {
        Ok(self
            .conn
            .query_row("SELECT COUNT(*) FROM cache_entries", [], |r| {
                r.get::<_, i64>(0).map(|v| v as usize)
            })?)
    }

    pub fn is_empty(&self) -> Result<bool, rusqlite::Error> {
        Ok(self.len()? == 0)
    }

    /// Evict least-recently-used entries (on disk too) until the index is
    /// within `max_bytes`. Returns the evicted keys.
    pub fn evict_lru(&self, max_bytes: u64, now_ms: u64) -> Result<Vec<String>, rusqlite::Error> {
        let mut evicted = Vec::new();
        let mut victims: Vec<(String, String)> = Vec::new();
        {
            let mut stmt = self
                .conn
                .prepare("SELECT key, path, size FROM cache_entries ORDER BY last_access ASC")?;
            let mut rows = stmt.query([])?;
            let mut total = self.total_bytes()?;
            while total > max_bytes {
                let Some(row) = rows.next()? else { break };
                let key: String = row.get(0)?;
                let path: String = row.get(1)?;
                let size: i64 = row.get(2)?;
                victims.push((key, path));
                total = total.saturating_sub(size as u64);
            }
        }
        for (key, path) in victims {
            let _ = std::fs::remove_file(&path);
            self.remove(&key)?;
            evicted.push(key);
        }
        let _ = now_ms;
        Ok(evicted)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_db(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("nova-cache-test-{tag}-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        dir.join("cache.sqlite3")
    }

    #[test]
    fn put_get_evict() {
        let db = tmp_db("a");
        let _ = std::fs::remove_file(&db);
        let idx = CacheIndex::open(&db).unwrap();

        idx.put("k1", "/tmp/k1.mkv", 100, 1_000).unwrap();
        idx.put("k2", "/tmp/k2.mkv", 200, 2_000).unwrap();
        assert_eq!(idx.total_bytes().unwrap(), 300);
        assert_eq!(idx.len().unwrap(), 2);

        // get bumps access: k1 now most recent
        let e = idx.get("k1", 3_000).unwrap();
        assert_eq!(e.path, "/tmp/k1.mkv");
        assert_eq!(e.last_access, 3_000);

        // budget 250 -> k2 (LRU) evicted
        let evicted = idx.evict_lru(250, 4_000).unwrap();
        assert_eq!(evicted, vec!["k2".to_string()]);
        assert_eq!(idx.total_bytes().unwrap(), 100);
        assert!(idx.get("k2", 5_000).is_none());

        idx.remove("k1").unwrap();
        assert!(idx.is_empty().unwrap());
        let _ = std::fs::remove_file(&db);
    }
}
