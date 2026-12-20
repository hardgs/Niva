//! Last-write-wins (LWW) merge for favorites and watch history.
//!
//! Desktop and mobile both mutate local state offline; on sync the two
//! sides merge by keeping the record with the newest timestamp per key.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Generic LWW merge keyed by `K`, keeping the newer record.
pub fn merge_lww<K: Ord + Clone, V>(local: &mut BTreeMap<K, V>, remote: BTreeMap<K, V>, stamp: impl Fn(&V) -> u64) {
    for (k, rv) in remote {
        match local.get(&k) {
            Some(lv) if stamp(lv) >= stamp(&rv) => {}
            _ => {
                local.insert(k, rv);
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FavoriteRecord {
    pub title_id: String,
    pub added_at: u64,
    /// Tombstone for un-favoriting (so deletions also win by recency).
    pub deleted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HistoryRecord {
    pub title_id: String,
    pub file: String,
    pub position_seconds: f64,
    pub duration_seconds: f64,
    pub updated_at: u64,
}

pub type Favorites = BTreeMap<String, FavoriteRecord>;
pub type History = BTreeMap<String, HistoryRecord>; // key: title_id (last file wins)

pub fn merge_favorites(local: &mut Favorites, remote: Favorites) {
    merge_lww(local, remote, |v| v.added_at);
}

pub fn merge_history(local: &mut History, remote: History) {
    merge_lww(local, remote, |v| v.updated_at);
}

/// Serialize the merged maps to JSON for sync push/pull.
pub fn favorites_json(f: &Favorites) -> String {
    serde_json::to_string(f).unwrap_or_else(|_| "[]".to_string())
}

pub fn history_json(h: &History) -> String {
    serde_json::to_string(h).unwrap_or_else(|_| "[]".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newer_wins_on_favorites() {
        let mut local: Favorites = BTreeMap::new();
        local.insert(
            "t1".into(),
            FavoriteRecord { title_id: "t1".into(), added_at: 100, deleted: false },
        );
        let mut remote: Favorites = BTreeMap::new();
        remote.insert(
            "t1".into(),
            FavoriteRecord { title_id: "t1".into(), added_at: 200, deleted: true },
        );
        remote.insert(
            "t2".into(),
            FavoriteRecord { title_id: "t2".into(), added_at: 150, deleted: false },
        );
        merge_favorites(&mut local, remote);
        assert!(local["t1"].deleted); // remote newer
        assert!(local.contains_key("t2")); // added from remote
    }

    #[test]
    fn local_wins_when_newer() {
        let mut local: History = BTreeMap::new();
        local.insert(
            "t1".into(),
            HistoryRecord {
                title_id: "t1".into(),
                file: "a.mkv".into(),
                position_seconds: 42.0,
                duration_seconds: 100.0,
                updated_at: 500,
            },
        );
        let mut remote: History = BTreeMap::new();
        remote.insert(
            "t1".into(),
            HistoryRecord {
                title_id: "t1".into(),
                file: "a.mkv".into(),
                position_seconds: 10.0,
                duration_seconds: 100.0,
                updated_at: 300,
            },
        );
        merge_history(&mut local, remote);
        assert_eq!(local["t1"].position_seconds, 42.0);
    }
}
