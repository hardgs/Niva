//! Minimal SRT subtitle parser — offsets in milliseconds.

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cue {
    pub index: u32,
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
}

/// Parse `00:01:23,456 --> 00:01:25,000` style timestamps to milliseconds.
fn parse_timestamp(s: &str) -> Option<u64> {
    let s = s.trim();
    let (hms, ms) = s.split_once(',')?;
    let mut hms = hms.split(':');
    let h: u64 = hms.next()?.trim().parse().ok()?;
    let m: u64 = hms.next()?.trim().parse().ok()?;
    let sec: u64 = hms.next()?.trim().parse().ok()?;
    let ms: u64 = ms.trim().parse().ok()?;
    if hms.next().is_some() {
        return None;
    }
    Some(h * 3_600_000 + m * 60_000 + sec * 1000 + ms)
}

pub fn parse_srt(data: &str) -> Vec<Cue> {
    let mut cues = Vec::new();
    let mut block: Vec<&str> = Vec::new();

    let flush = |block: &mut Vec<&str>, cues: &mut Vec<Cue>| {
        if block.len() < 2 {
            block.clear();
            return;
        }
        let index: u32 = block[0].trim().parse().unwrap_or(0);
        let arrow = block.iter().position(|l| l.contains("-->"));
        if let Some(pos) = arrow {
            let timing = block[pos];
            let mut parts = timing.split("-->");
            let start = parts.next().and_then(parse_timestamp);
            let end = parts.next().and_then(parse_timestamp);
            if let (Some(start_ms), Some(end_ms)) = (start, end) {
                let text = block[pos + 1..].join("\n").trim().to_string();
                if !text.is_empty() {
                    cues.push(Cue { index, start_ms, end_ms, text });
                }
            }
        }
        block.clear();
    };

    for line in data.lines() {
        if line.trim().is_empty() {
            flush(&mut block, &mut cues);
        } else {
            block.push(line);
        }
    }
    flush(&mut block, &mut cues);
    cues
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "1\n00:00:01,000 --> 00:00:02,500\nHello there.\n\n2\n00:00:03,000 --> 00:00:04,000\nGeneral Kenobi.\n";

    #[test]
    fn parses_two_cues() {
        let cues = parse_srt(SAMPLE);
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].start_ms, 1_000);
        assert_eq!(cues[1].text, "General Kenobi.");
    }
}
