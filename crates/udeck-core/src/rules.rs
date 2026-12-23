use std::cmp::Ordering;
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

pub const NOISE_PATTERNS: &[&str] = &[
    r"official\s+music\s+video",
    r"official\s+video",
    r"video\s+oficial",
    r"clipe\s+oficial",
    r"official\s+audio",
    r"audio\s+oficial",
    r"official\s+visualizer",
    r"visualizer",
    r"vizualizer",
    r"lyric\s+video",
    r"lyrics",
    r"letra\s+oficial",
    r"letra",
    r"legendado",
    r"hd",
    r"4k",
    r"1080p",
    r"hq",
    r"remastered",
    r"topic",
];

pub const LIVE_KEYWORDS: &[&str] = &[
    "live",
    "ao vivo",
    "concert",
    "acoustic session",
    "unplugged",
    "acustico",
];

const ALL_NOISE_PHRASES: &[&str] = &[
    "official music video",
    "official video",
    "video oficial",
    "clipe oficial",
    "official audio",
    "audio oficial",
    "official visualizer",
    "visualizer",
    "vizualizer",
    "lyric video",
    "lyrics",
    "letra oficial",
    "letra",
    "legendado",
    "hd",
    "4k",
    "1080p",
    "hq",
    "remastered",
    "topic",
];

fn codec_family(codec: &str) -> i32 {
    match codec {
        "flac" | "alac" | "wav" => 3,
        "opus" | "m4a" | "aac" => 2,
        "mp3" => 1,
        _ => 0,
    }
}

fn codec_preference(codec: &str) -> i32 {
    match codec {
        "flac" => 7,
        "alac" => 6,
        "wav" => 5,
        "opus" => 4,
        "m4a" => 3,
        "aac" => 2,
        "mp3" => 1,
        _ => 0,
    }
}

fn is_lossless_codec(codec: &str) -> bool {
    matches!(codec, "flac" | "alac" | "wav")
}

fn bracket_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[\(\[\{][^\)\]\}]*[\)\]\}]").expect("valid bracket regex"))
}

fn noise_regexes() -> &'static [Regex] {
    static RE: OnceLock<Vec<Regex>> = OnceLock::new();
    RE.get_or_init(|| {
        NOISE_PATTERNS
            .iter()
            .map(|p| Regex::new(&format!(r"(?i)\b{p}\b")).expect("valid noise regex"))
            .collect()
    })
}

fn live_regexes() -> &'static [Regex] {
    static RE: OnceLock<Vec<Regex>> = OnceLock::new();
    RE.get_or_init(|| {
        LIVE_KEYWORDS
            .iter()
            .map(|kw| {
                Regex::new(&format!(r"(?i)\b{}\b", regex::escape(&normalize_text(kw))))
                    .expect("valid live regex")
            })
            .collect()
    })
}

/// Lowercase, NFKD accent-strip, keep alphanumeric/spaces, collapse whitespace.
pub fn normalize_text(text: &str) -> String {
    if text.is_empty() {
        return String::new();
    }
    let cleaned: String = text
        .nfkd()
        .filter(|c| !is_combining_mark(*c))
        .flat_map(char::to_lowercase)
        .filter(|c| c.is_alphanumeric() || c.is_whitespace())
        .collect();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Key used by duplicate review and library duplicate filtering.
pub fn duplicate_group_key(artist: &str, title: &str) -> Option<String> {
    let artist = normalize_text(artist);
    let title = normalize_text(title);
    if artist.is_empty() || title.is_empty() {
        None
    } else {
        Some(format!("{artist}::{title}"))
    }
}

/// Fold case and accents only; keep punctuation, spacing, and writing system.
pub fn normalize_name_for_comparison(text: &str) -> String {
    if text.is_empty() {
        return String::new();
    }
    let stripped: String = text
        .nfd()
        .filter(|c| !is_combining_mark(*c))
        .flat_map(char::to_lowercase)
        .collect();
    stripped.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Strip common YouTube noise markers and normalize identically to Python/TypeScript cleanTitleNoise.
pub fn clean_title_noise(text: &str, strip_live: bool) -> String {
    if text.is_empty() {
        return String::new();
    }

    let current = bracket_re().replace_all(text, |caps: &regex::Captures<'_>| {
        let full = caps.get(0).map(|m| m.as_str()).unwrap_or("");
        let inner = normalize_text(full);
        if ALL_NOISE_PHRASES.iter().any(|n| inner.contains(n)) {
            " ".to_string()
        } else if strip_live && LIVE_KEYWORDS.iter().any(|lv| inner.contains(lv)) {
            " ".to_string()
        } else {
            full.to_string()
        }
    });

    let mut normalized = normalize_text(&current);
    for re in noise_regexes() {
        normalized = re.replace_all(&normalized, " ").into_owned();
    }
    if strip_live {
        for re in live_regexes() {
            normalized = re.replace_all(&normalized, " ").into_owned();
        }
    }
    normalized.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn detect_is_live(
    title: &str,
    tags_text: &str,
    duration_sec: Option<i64>,
    reference_duration_sec: Option<i64>,
) -> bool {
    let combined = normalize_text(&format!("{title} {tags_text}"));
    if live_regexes().iter().any(|re| re.is_match(&combined)) {
        return true;
    }
    if let (Some(dur), Some(ref_dur)) = (duration_sec, reference_duration_sec) {
        if (dur - ref_dur).abs() > 15 {
            return true;
        }
    }
    false
}

#[derive(Debug, Clone, Deserialize)]
pub struct DuplicateCopyInput {
    pub index: usize,
    #[serde(default)]
    pub track_id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub tags_text: String,
    pub duration_sec: Option<i64>,
    pub bitrate_kbps: Option<i64>,
    #[serde(default)]
    pub codec: String,
    pub source_bitrate_kbps: Option<i64>,
    pub file_size_bytes: Option<i64>,
    #[serde(default)]
    pub has_cover: bool,
    #[serde(default)]
    pub has_complete_tags: bool,
    #[serde(default)]
    pub fingerprint_match: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DuplicateGroupInput {
    #[serde(default)]
    pub group_id: String,
    #[serde(default)]
    pub has_chromaprint: bool,
    #[serde(default)]
    pub copies: Vec<DuplicateCopyInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DuplicateGroupEvaluation {
    pub is_live: Vec<bool>,
    pub confidence_tier: String,
    pub rule_winner_index: usize,
    pub suggested_trash_indices: Vec<usize>,
    pub reason: String,
}

fn median_i64(values: &[i64]) -> Option<i64> {
    if values.is_empty() {
        return None;
    }
    let mut sorted = values.to_vec();
    sorted.sort_unstable();
    let mid = sorted.len() / 2;
    if sorted.len() % 2 == 1 {
        Some(sorted[mid])
    } else {
        Some((sorted[mid - 1] + sorted[mid]) / 2)
    }
}

pub fn evaluate_duplicate_group(group: &DuplicateGroupInput) -> DuplicateGroupEvaluation {
    if group.copies.is_empty() {
        return DuplicateGroupEvaluation {
            is_live: Vec::new(),
            confidence_tier: "possible".into(),
            rule_winner_index: 0,
            suggested_trash_indices: Vec::new(),
            reason: "Empty group".into(),
        };
    }

    let marker_is_live: Vec<bool> = group
        .copies
        .iter()
        .map(|c| detect_is_live(&c.title, &c.tags_text, None, None))
        .collect();

    let non_live_durs: Vec<i64> = group
        .copies
        .iter()
        .enumerate()
        .filter_map(|(i, c)| {
            if !marker_is_live[i] {
                c.duration_sec
            } else {
                None
            }
        })
        .collect();
    let all_durs: Vec<i64> = group.copies.iter().filter_map(|c| c.duration_sec).collect();

    let ref_duration = if non_live_durs.len() == 2 {
        non_live_durs.iter().copied().min()
    } else if !non_live_durs.is_empty() {
        median_i64(&non_live_durs)
    } else {
        median_i64(&all_durs)
    };

    let is_live: Vec<bool> = group
        .copies
        .iter()
        .map(|c| detect_is_live(&c.title, &c.tags_text, c.duration_sec, ref_duration))
        .collect();

    let any_live = is_live.iter().any(|&v| v);
    let all_live = is_live.iter().all(|&v| v);
    let mixed_live = any_live && !all_live;

    let confidence_tier = if mixed_live || !group.has_chromaprint {
        "possible".to_string()
    } else {
        let all_fp = group.copies.iter().all(|c| c.fingerprint_match);
        let spread = match (all_durs.iter().max(), all_durs.iter().min()) {
            (Some(mx), Some(mn)) => mx - mn,
            _ => 0,
        };
        if all_fp && spread <= 2 {
            "high".to_string()
        } else {
            "possible".to_string()
        }
    };

    let mut scored: Vec<_> = group
        .copies
        .iter()
        .enumerate()
        .map(|(idx, c)| {
            let codec = c.codec.to_ascii_lowercase();
            let lossless_flag = i32::from(is_lossless_codec(&codec));
            let fam = codec_family(&codec);
            let pref = codec_preference(&codec);
            let not_live_flag = i32::from(!is_live[idx]);

            let bitrate = c.bitrate_kbps.unwrap_or(0);
            let is_transcoded = c.source_bitrate_kbps.is_some_and(|src| src < bitrate);
            let not_transcoded = i32::from(!is_transcoded);
            let eff_bitrate = if is_transcoded {
                c.source_bitrate_kbps.unwrap_or(bitrate)
            } else {
                bitrate
            };

            let tag_score = i32::from(c.has_complete_tags) * 2 + i32::from(c.has_cover);
            let file_size = c.file_size_bytes.unwrap_or(0);

            let key = (
                not_live_flag,
                lossless_flag,
                not_transcoded,
                fam,
                eff_bitrate,
                tag_score,
                file_size,
                pref,
            );
            (key, c.index)
        })
        .collect();

    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| Ordering::Equal));
    let winner_index = scored[0].1;

    let (trash_indices, reason) = if mixed_live {
        (
            Vec::new(),
            "Mixed studio and live copies; never auto-trash across live boundary.".to_string(),
        )
    } else {
        let trash = group
            .copies
            .iter()
            .filter(|c| c.index != winner_index)
            .map(|c| c.index)
            .collect();
        let msg = if confidence_tier == "high" {
            "High confidence duplicate group; winner chosen by codec, bitrate, tags, and size."
        } else {
            "Possible duplicate group; candidates ranked for manual review."
        };
        (trash, msg.to_string())
    };

    DuplicateGroupEvaluation {
        is_live,
        confidence_tier,
        rule_winner_index: winner_index,
        suggested_trash_indices: trash_indices,
        reason,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn fixture_path(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../packages/contracts/fixtures")
            .join(name)
    }

    #[derive(Deserialize)]
    struct NormCase {
        input: String,
        expected_normalized: String,
        expected_cleaned: String,
    }

    #[derive(Deserialize)]
    struct LiveCase {
        title: String,
        tags_text: String,
        duration_sec: Option<i64>,
        reference_duration_sec: Option<i64>,
        expected_is_live: bool,
    }

    #[derive(Deserialize)]
    struct DupFixture {
        #[serde(flatten)]
        input: DuplicateGroupInput,
        expected_is_live: Vec<bool>,
        expected_tier: String,
        expected_keep_index: usize,
        expected_trash_indices: Vec<usize>,
    }

    #[test]
    fn parity_with_normalization_fixture() {
        let raw = fs::read_to_string(fixture_path("normalization.json")).expect("read norm fixture");
        let cases: Vec<NormCase> = serde_json::from_str(&raw).expect("parse norm fixture");
        for c in cases {
            assert_eq!(normalize_text(&c.input), c.expected_normalized, "input={}", c.input);
            assert_eq!(
                clean_title_noise(&c.input, false),
                c.expected_cleaned,
                "clean input={}",
                c.input
            );
        }
    }

    #[test]
    fn parity_with_live_detection_fixture() {
        let raw = fs::read_to_string(fixture_path("live_detection.json")).expect("read live fixture");
        let cases: Vec<LiveCase> = serde_json::from_str(&raw).expect("parse live fixture");
        for c in cases {
            assert_eq!(
                detect_is_live(&c.title, &c.tags_text, c.duration_sec, c.reference_duration_sec),
                c.expected_is_live,
                "title={}",
                c.title
            );
        }
    }

    #[test]
    fn parity_with_duplicates_fixture() {
        let raw = fs::read_to_string(fixture_path("duplicates.json")).expect("read dups fixture");
        let cases: Vec<DupFixture> = serde_json::from_str(&raw).expect("parse dups fixture");
        for c in cases {
            let eval = evaluate_duplicate_group(&c.input);
            assert_eq!(eval.is_live, c.expected_is_live, "group={}", c.input.group_id);
            assert_eq!(
                eval.confidence_tier, c.expected_tier,
                "group={}",
                c.input.group_id
            );
            assert_eq!(
                eval.rule_winner_index, c.expected_keep_index,
                "group={}",
                c.input.group_id
            );
            assert_eq!(
                eval.suggested_trash_indices, c.expected_trash_indices,
                "group={}",
                c.input.group_id
            );
        }
    }

    #[test]
    fn duplicate_group_key_normalizes_case_accents_and_punctuation() {
        let key = duplicate_group_key("Björk", "Jóga!");
        assert_eq!(key, Some("bjork::joga".to_string()));
        assert_eq!(key, duplicate_group_key("  bjork ", "Joga"));
    }

    #[test]
    fn duplicate_group_key_returns_none_when_artist_or_title_blank() {
        assert_eq!(duplicate_group_key("", "Song"), None);
        assert_eq!(duplicate_group_key("Artist", "   "), None);
        assert_eq!(duplicate_group_key("!!!", "Song"), None);
    }
}
