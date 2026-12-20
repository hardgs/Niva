//! Release pick scoring — mirrors backend/src/search/knaben.ts exactly.
//!
//! Weights (sum to 1.0):
//!   HEVC/x265        0.40
//!   1080p            0.25
//!   seeders          0.20  (seeders/100, capped at 1)
//!   size <= 8 GiB    0.15  (larger releases are filtered out upstream)

pub const MAX_SIZE_BYTES: u64 = 8 * 1024 * 1024 * 1024;
pub const TOP_N: usize = 10;

pub struct Scored {
    pub score: f64,
    pub reasons: Vec<&'static str>,
}

fn is_hevc(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.contains("x265") || lower.contains("h265") || lower.contains("h.265") || lower.contains("hevc")
}

fn is_1080p(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.contains("1080p")
}

pub fn score_release(release_name: &str, size_bytes: u64, seeders: u32) -> Scored {
    let mut score: f64 = 0.0;
    let mut reasons: Vec<&'static str> = Vec::new();

    if is_hevc(release_name) {
        score += 0.4;
        reasons.push("HEVC/x265");
    }
    if is_1080p(release_name) {
        score += 0.25;
        reasons.push("1080p");
    }
    let seed_score = (f64::from(seeders) / 100.0).min(1.0);
    score += 0.2 * seed_score;
    if seeders > 0 {
        reasons.push("seeders");
    }
    if size_bytes > 0 && size_bytes <= MAX_SIZE_BYTES {
        score += 0.15;
        reasons.push("size <= 8 GiB");
    }

    Scored {
        score: (score * 1000.0).round() / 1000.0,
        reasons,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hevc_1080p_caps() {
        let s = score_release("Movie.2021.1080p.WEB-DL.x265-GROUP", 6_000_000_000, 150);
        assert!((s.score - 1.0).abs() < 1e-9);
        assert_eq!(s.reasons.len(), 4);
    }

    #[test]
    fn low_seed_no_flags() {
        let s = score_release("Movie.2021.720p.WEB.x264-GROUP", 4_000_000_000, 3);
        assert!((s.score - 0.156).abs() < 1e-9);
    }
}
