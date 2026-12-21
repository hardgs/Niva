//! Language learning (UPDATE 12): light stemmer + per-word state.
//!
//! Mirrors `porterStem` in backend/src/api/tools.ts so web, desktop and
//! Android compute identical lemmas. No full NLP dependency — a ~50-line
//! Porter-style stemmer is the whole engine.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Light English stemmer (Porter-style suffix stripping).
pub fn porter_stem(word: &str) -> String {
    let w = word.to_lowercase();
    if w.len() < 4 {
        return w;
    }
    let mut out = if let Some(stripped) = w.strip_suffix("sses") {
        format!("{stripped}ss")
    } else if let Some(stripped) = w.strip_suffix("ies") {
        format!("{stripped}i")
    } else if w.ends_with("ss") {
        w.clone()
    } else if let Some(stripped) = w.strip_suffix('s') {
        if stripped.ends_with('s') { w.clone() } else { stripped.to_string() }
    } else {
        w.clone()
    };
    if out.ends_with("ll") && out.len() > 4 {
        out.pop();
    }
    if out.ends_with("eed") {
        // Use strip_suffix (char-safe): byte slicing &out[..len-3] panics when
        // a multi-byte char sits inside the cut (non-English subtitle words).
        if let Some(stripped) = out.strip_suffix("eed") {
            out = format!("{stripped}ee");
        }
    } else if out.ends_with("ed") || out.ends_with("ing") {
        let stem = if out.ends_with("ed") {
            out.strip_suffix("ed").unwrap_or(&out).to_string()
        } else {
            out.strip_suffix("ing").unwrap_or(&out).to_string()
        };
        let has_vowel = stem.chars().any(|c| matches!(c, 'a' | 'e' | 'i' | 'o' | 'u'));
        if stem.chars().count() >= 3 && has_vowel {
            let mut s = stem;
            if s.ends_with("at") || s.ends_with("bl") || s.ends_with("iz") {
                s.push('e');
            } else {
                let bytes = s.as_bytes();
                if bytes.len() >= 2 && bytes[bytes.len() - 1] == bytes[bytes.len() - 2] {
                    s.pop();
                }
            }
            out = s;
        }
    }
    for (suffix, replacement) in [
        ("ational", "ate"), ("izer", "ize"), ("tional", "tion"), ("enci", "ence"),
        ("anci", "ance"), ("fulness", "ful"), ("iveness", "ive"), ("ousness", "ous"),
        ("aliti", "al"), ("alize", "al"),
    ] {
        if let Some(stripped) = out.strip_suffix(suffix) {
            out = format!("{stripped}{replacement}");
            break;
        }
    }
    if out.ends_with('y') && out.len() > 2 {
        let stem = &out[..out.len() - 1];
        if let Some(last) = stem.chars().last() {
            if !matches!(last, 'a' | 'e' | 'i' | 'o' | 'u') {
                out = format!("{stem}i");
            }
        }
    }
    if out.is_empty() { w } else { out }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VocabState {
    Known,
    Learning,
    Unknown,
}

/// Per-language lemma → state map, persisted locally and pushed to
/// profile_vocab through POST /api/vocab.
pub type Vocab = BTreeMap<String, VocabState>;

/// CSV export for GET /api/vocab/export parity (Anki-friendly; no direct Anki
/// export — CSV only, per UPDATE 12).
pub fn vocab_csv(vocab: &Vocab) -> String {
    let mut out = String::from("lemma,state\n");
    for (lemma, state) in vocab {
        out.push_str(&format!("{},{}\n", lemma, serde_json::to_string(state).unwrap_or_default().trim_matches('"')));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stems_like_the_worker() {
        assert_eq!(porter_stem("watching"), "watch");
        assert_eq!(porter_stem("watched"), "watch");
        assert_eq!(porter_stem("watch"), "watch");
        assert_eq!(porter_stem("running"), "run");
        assert_eq!(porter_stem("runs"), "run");
        assert_eq!(porter_stem("the"), "the");
    }

    #[test]
    fn csv_round_trips_states() {
        let mut vocab = Vocab::new();
        vocab.insert("watch".into(), VocabState::Known);
        vocab.insert("sacrebleu".into(), VocabState::Learning);
        let csv = vocab_csv(&vocab);
        assert!(csv.contains("watch,known"));
        assert!(csv.contains("sacrebleu,learning"));
    }
}
