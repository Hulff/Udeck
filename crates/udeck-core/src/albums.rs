use std::collections::HashSet;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use chrono::Utc;
use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use strsim::normalized_levenshtein;
use tokio::sync::Mutex;

use crate::db::Database;
use crate::error::{CoreError, CoreResult};
use crate::ports::{is_topic_channel, SearchCandidate};
use crate::rules::normalize_text;

const MB_BASE_URL: &str = "https://musicbrainz.org/ws/2";

fn video_suffix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)\s*[\(\[](?:official\s*(?:music\s*)?(?:video|audio|visualizer|visualiser|lyric\s*video|lyrics)?|lyric\s*video|lyrics|audio(?:\s*only)?|visualizer|visualiser|video|mv|hd|4k|1080p|hq|clipe\s*oficial|video\s*oficial|letra|mp3_\d+k?|m4a_\d+k?|explicit|clean|remaster(?:ed)?(?:\s*\d{4})?|(?:feat\.?|ft\.?|prod\.?)\s+[^\)\]]+)[\)\]]|\s*[\|｜]\s*.*$|\s*-yt\.savetube\.me\b|\s+(?:official\s*(?:music\s*)?(?:audio|video|visualizer|visualiser|lyric\s*video)|lyric\s*video|visualizer|visualiser)\b|\s+(?:feat\.?|ft\.?)\s+[^-|]+$",
        )
        .expect("valid video suffix regex")
    })
}

fn yt_playlist_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^https?://(?:www\.|music\.)?youtube\.com/playlist\?.*list=[A-Za-z0-9_-]+")
            .expect("valid yt playlist regex")
    })
}

pub fn escape_lucene(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        if matches!(
            ch,
            '+' | '-'
                | '&'
                | '|'
                | '!'
                | '('
                | ')'
                | '{'
                | '}'
                | '['
                | ']'
                | '^'
                | '"'
                | '~'
                | '*'
                | '?'
                | ':'
                | '\\'
                | '/'
        ) {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

pub fn title_similarity(query_title: &str, candidate_title: &str) -> f64 {
    let q = normalize_text(&strip_video_suffixes(query_title));
    let c = normalize_text(&strip_video_suffixes(candidate_title));
    if q.is_empty() || c.is_empty() {
        return 0.0;
    }
    if q == c {
        return 100.0;
    }
    let mut score = normalized_levenshtein(&q, &c) * 100.0;
    let min_len = q.len().min(c.len());
    if min_len >= 4 && (q.contains(&c) || c.contains(&q)) {
        score = score.max(90.0);
    }
    let q_tokens: HashSet<&str> = q.split_whitespace().collect();
    let c_tokens: HashSet<&str> = c.split_whitespace().collect();
    let min_tokens = q_tokens.len().min(c_tokens.len());
    if min_tokens >= 2 {
        let overlap = q_tokens.intersection(&c_tokens).count();
        let ratio = overlap as f64 / min_tokens as f64;
        if ratio >= 0.75 {
            score = score.max(ratio * 92.0);
        }
    }
    score
}

pub fn strip_video_suffixes(text: &str) -> String {
    let cleaned = video_suffix_re().replace_all(text, " ");
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn strip_channel_suffixes(text: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)\s*(?:-\s*)?(?:official artist channel|topic|tema)\s*$")
            .expect("valid channel suffix regex")
    });
    re.replace(text, "").trim().to_string()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AlbumAnalysisTrackStatus {
    InLibrary,
    PossibleDuplicate,
    Missing,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlbumAnalysisTrack {
    pub position: usize,
    pub title: String,
    pub artist: String,
    pub duration_sec: Option<i64>,
    pub recording_id: Option<String>,
    pub status: AlbumAnalysisTrackStatus,
    pub matched_track_id: Option<String>,
    pub matched_title: Option<String>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlbumAnalysisResult {
    pub release_group_id: String,
    pub release_id: String,
    pub title: String,
    pub artist: String,
    pub have_count: usize,
    pub total_count: usize,
    pub missing_count: usize,
    pub possible_duplicate_count: usize,
    pub editions: Vec<AlbumEditionInfo>,
    pub tracks: Vec<AlbumAnalysisTrack>,
}

/// Read-only comparison of MusicBrainz album tracks against the local library.
/// Priority: (1) MusicBrainz recording ID, (2) normalized title + artist + duration (±15s),
/// (3) borderline title similarity (>= 72%) flagged as `PossibleDuplicate`.
pub fn analyze_album_against_library(
    mb_tracks: &[AlbumTrackItem],
    library_tracks: &[crate::db::TrackRecord],
    library_recording_ids: Option<&std::collections::HashMap<String, String>>,
) -> AlbumAnalysisResult {
    let active_lib: Vec<&crate::db::TrackRecord> = library_tracks
        .iter()
        .filter(|t| !t.status.eq_ignore_ascii_case("missing"))
        .collect();

    let mut tracks = Vec::with_capacity(mb_tracks.len());
    let mut have_count = 0usize;
    let mut missing_count = 0usize;
    let mut possible_duplicate_count = 0usize;

    for mb in mb_tracks {
        // 1. Exact ID match
        let id_match = mb.recording_id.as_deref().and_then(|rec_id| {
            library_recording_ids.and_then(|map| {
                active_lib
                    .iter()
                    .find(|t| map.get(&t.id).map(String::as_str) == Some(rec_id))
                    .copied()
            })
        });

        if let Some(lib) = id_match {
            have_count += 1;
            tracks.push(AlbumAnalysisTrack {
                position: mb.position,
                title: mb.title.clone(),
                artist: mb.artist.clone(),
                duration_sec: mb.duration_sec,
                recording_id: mb.recording_id.clone(),
                status: AlbumAnalysisTrackStatus::InLibrary,
                matched_track_id: Some(lib.id.clone()),
                matched_title: Some(lib.title.clone()),
                reason: Some("musicbrainz_id".to_string()),
            });
            continue;
        }

        // 2. Title + artist + duration match, or borderline possible duplicate
        let mut best_in_lib: Option<(&crate::db::TrackRecord, f64)> = None;
        let mut best_dup: Option<(&crate::db::TrackRecord, f64, &'static str)> = None;

        for lib in &active_lib {
            let t_sim = title_similarity(&mb.title, &lib.title);
            if t_sim < 72.0 {
                continue;
            }
            let a_sim = if mb.artist.trim().is_empty() || lib.artist.trim().is_empty() {
                100.0
            } else {
                title_similarity(&mb.artist, &lib.artist)
            };
            let dur_ok = match (mb.duration_sec, lib.duration_sec) {
                (Some(a), b) if a > 0 && b > 0 => (a - b).abs() <= 15,
                _ => true,
            };

            if t_sim >= 88.0 && a_sim >= 75.0 && dur_ok {
                if best_in_lib.is_none_or(|(_, s)| t_sim > s) {
                    best_in_lib = Some((lib, t_sim));
                }
            } else {
                let reason = if !dur_ok {
                    "duration_mismatch"
                } else if a_sim < 75.0 {
                    "artist_mismatch"
                } else {
                    "fuzzy_title"
                };
                if best_dup.is_none_or(|(_, s, _)| t_sim > s) {
                    best_dup = Some((lib, t_sim, reason));
                }
            }
        }

        if let Some((lib, _)) = best_in_lib {
            have_count += 1;
            tracks.push(AlbumAnalysisTrack {
                position: mb.position,
                title: mb.title.clone(),
                artist: mb.artist.clone(),
                duration_sec: mb.duration_sec,
                recording_id: mb.recording_id.clone(),
                status: AlbumAnalysisTrackStatus::InLibrary,
                matched_track_id: Some(lib.id.clone()),
                matched_title: Some(lib.title.clone()),
                reason: Some("metadata_match".to_string()),
            });
        } else if let Some((lib, _, reason)) = best_dup {
            possible_duplicate_count += 1;
            tracks.push(AlbumAnalysisTrack {
                position: mb.position,
                title: mb.title.clone(),
                artist: mb.artist.clone(),
                duration_sec: mb.duration_sec,
                recording_id: mb.recording_id.clone(),
                status: AlbumAnalysisTrackStatus::PossibleDuplicate,
                matched_track_id: Some(lib.id.clone()),
                matched_title: Some(lib.title.clone()),
                reason: Some(reason.to_string()),
            });
        } else {
            missing_count += 1;
            tracks.push(AlbumAnalysisTrack {
                position: mb.position,
                title: mb.title.clone(),
                artist: mb.artist.clone(),
                duration_sec: mb.duration_sec,
                recording_id: mb.recording_id.clone(),
                status: AlbumAnalysisTrackStatus::Missing,
                matched_track_id: None,
                matched_title: None,
                reason: None,
            });
        }
    }

    AlbumAnalysisResult {
        release_group_id: String::new(),
        release_id: String::new(),
        title: String::new(),
        artist: String::new(),
        have_count,
        total_count: tracks.len(),
        missing_count,
        possible_duplicate_count,
        editions: Vec::new(),
        tracks,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrackMatchStatus {
    Found,
    LowConfidence,
    NotFound,
}

impl TrackMatchStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Found => "found",
            Self::LowConfidence => "low_confidence",
            Self::NotFound => "not_found",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScoredTrackSource {
    pub candidate: SearchCandidate,
    pub score: f64,
    pub duration_delta_sec: Option<u32>,
    #[serde(skip)]
    pub relevance: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrackSourceMatch {
    pub status: TrackMatchStatus,
    pub chosen: Option<ScoredTrackSource>,
    pub alternatives: Vec<ScoredTrackSource>,
}

fn strip_leading_artist_prefix(title: &str, expected_artist: &str) -> String {
    let norm_artist = normalize_text(expected_artist);
    if norm_artist.is_empty() {
        return title.to_string();
    }
    if let Some((left, right)) = title.split_once(" - ") {
        let norm_left = normalize_text(left);
        if norm_left == norm_artist || norm_left.contains(&norm_artist) {
            return right.trim().to_string();
        }
    }
    title.to_string()
}

fn contains_penalty_phrase(norm_hay: &str, phrase: &str) -> bool {
    if phrase.contains(' ') {
        format!(" {norm_hay} ").contains(&format!(" {phrase} "))
    } else {
        norm_hay.split_whitespace().any(|w| w == phrase)
    }
}

/// Unified album-track source matcher ported from the Python scoring rules:
/// - ignores case, accents, punctuation, video/channel noise, and leading "Artist - "
/// - prioritizes official audio ("- Topic", "official audio", "vevo") and close duration
/// - penalizes live/ao vivo/karaoke/cover/slowed/sped up/reverb/remix/nightcore with word boundaries
/// - keeps low-confidence matches as `LowConfidence` (pending) with alternatives instead of dropping
pub fn match_track_sources(
    expected_title: &str,
    expected_artist: &str,
    expected_duration_sec: Option<u32>,
    candidates: &[SearchCandidate],
    allow_live: bool,
) -> TrackSourceMatch {
    if candidates.is_empty() {
        return TrackSourceMatch {
            status: TrackMatchStatus::NotFound,
            chosen: None,
            alternatives: Vec::new(),
        };
    }

    let norm_expected_title = normalize_text(&strip_video_suffixes(expected_title));
    let norm_expected_artist = normalize_text(&strip_channel_suffixes(expected_artist));
    let norm_expected_combined = normalize_text(&format!("{norm_expected_artist} {norm_expected_title}"));

    let mut scored: Vec<ScoredTrackSource> = candidates
        .iter()
        .map(|cand| {
            let clean_title = strip_video_suffixes(&strip_leading_artist_prefix(&cand.title, expected_artist));
            let clean_artist = strip_channel_suffixes(&cand.artist);

            let title_sim = title_similarity(expected_title, &clean_title);
            let artist_sim = if norm_expected_artist.is_empty() {
                100.0
            } else {
                title_similarity(expected_artist, &clean_artist)
            };
            let combined_sim = title_similarity(
                &norm_expected_combined,
                &format!("{clean_artist} {clean_title}"),
            );
            let mut score = (title_sim * 0.72 + artist_sim * 0.28).max(combined_sim);
            let relevance = score;

            let cand_artist_lower = cand.artist.to_ascii_lowercase();
            let cand_title_lower = cand.title.to_ascii_lowercase();
            let is_topic = cand.is_topic || is_topic_channel(&cand.artist);
            let duration_delta_sec = expected_duration_sec
                .zip(cand.duration_sec)
                .map(|(a, b)| a.abs_diff(b));

            // Prioritize Topic/official audio only when title, artist, and duration match.
            let metadata_matches = title_sim >= 60.0 && artist_sim >= 60.0;
            let duration_matches = duration_delta_sec.is_none_or(|d| d <= 15);
            if (is_topic && metadata_matches && duration_matches)
                || cand_title_lower.contains("official audio")
                || cand_artist_lower.contains("vevo")
            {
                score += 15.0;
            }
            if let Some(delta) = duration_delta_sec {
                if delta <= 5 {
                    score += 20.0;
                } else if delta <= 15 {
                    score += 5.0;
                } else if delta <= 25 {
                    score -= 10.0;
                } else {
                    score -= 35.0;
                }
            }

            let norm_raw_title = normalize_text(&cand.title);
            let penalty_markers = [
                "live",
                "ao vivo",
                "cover",
                "karaoke",
                "remix",
                "sped up",
                "slowed",
                "reverb",
                "nightcore",
                "visualizer",
                "8d",
            ];
            let penalized = penalty_markers.iter().any(|marker| {
                if (*marker == "live" || *marker == "ao vivo") && allow_live {
                    return false;
                }
                contains_penalty_phrase(&norm_raw_title, marker)
                    && !contains_penalty_phrase(&norm_expected_title, marker)
            });
            if penalized {
                score -= 30.0;
            }

            ScoredTrackSource {
                candidate: cand.clone(),
                score: score.clamp(0.0, 100.0),
                duration_delta_sec,
                relevance,
            }
        })
        .collect();

    scored.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| {
                a.duration_delta_sec
                    .unwrap_or(u32::MAX)
                    .cmp(&b.duration_delta_sec.unwrap_or(u32::MAX))
            })
            .then_with(|| a.candidate.candidate_id.cmp(&b.candidate.candidate_id))
    });

    let best_idx = scored
        .iter()
        .position(|s| s.score >= 65.0 && s.duration_delta_sec.is_none_or(|d| d <= 15));

    if let Some(idx) = best_idx {
        let chosen = scored.remove(idx);
        let alternatives = scored.into_iter().take(5).collect();
        TrackSourceMatch {
            status: TrackMatchStatus::Found,
            chosen: Some(chosen),
            alternatives,
        }
    } else if scored.iter().any(|s| s.relevance >= 60.0 || s.score >= 35.0) {
        let alternatives = scored.into_iter().take(5).collect();
        TrackSourceMatch {
            status: TrackMatchStatus::LowConfidence,
            chosen: None,
            alternatives,
        }
    } else {
        let alternatives = scored.into_iter().take(5).collect();
        TrackSourceMatch {
            status: TrackMatchStatus::NotFound,
            chosen: None,
            alternatives,
        }
    }
}

/// Score and rank search results against a MusicBrainz recording. Duration is
/// required to be within three seconds when both sources provide it.
pub fn score_search_candidates(
    expected_title: &str,
    expected_artist: &str,
    expected_duration_sec: Option<u32>,
    candidates: &[SearchCandidate],
    threshold: f64,
) -> Option<(SearchCandidate, f64)> {
    let expected = normalize_text(expected_title);
    let mut ranked: Vec<(SearchCandidate, f64)> = candidates
        .iter()
        .filter_map(|candidate| {
            if let (Some(a), Some(b)) = (expected_duration_sec, candidate.duration_sec) {
                if a.abs_diff(b) > 3 {
                    return None;
                }
            }
            let title = normalize_text(&strip_video_suffixes(&strip_channel_suffixes(
                &candidate.title,
            )));
            let artist = normalize_text(&candidate.artist);
            let title_score = if expected.is_empty() {
                0.0
            } else {
                normalized_levenshtein(&expected, &title)
            };
            let artist_score = normalized_levenshtein(&normalize_text(expected_artist), &artist);
            let mut score = (title_score * 70.0 + artist_score * 30.0) * 0.01;
            let hay = normalize_text(&candidate.title);
            let is_topic = candidate.is_topic || is_topic_channel(&candidate.artist);
            if hay.contains("official")
                || hay.contains("topic")
                || (is_topic && title_score >= 60.0 && artist_score >= 50.0)
            {
                score += 0.08;
            }
            for bad in ["live", "cover", "remix", "lyrics", "karaoke"] {
                if hay.split_whitespace().any(|w| w == bad)
                    && !expected.split_whitespace().any(|w| w == bad)
                {
                    score -= 0.20;
                }
            }
            Some((candidate.clone(), score.clamp(0.0, 1.0)))
        })
        .collect();
    ranked.sort_by(|a, b| {
        b.1.total_cmp(&a.1)
            .then_with(|| a.0.candidate_id.cmp(&b.0.candidate_id))
    });
    ranked.into_iter().find(|(_, score)| *score >= threshold)
}

pub fn build_search_query_variants(artist: &str, title: &str) -> Vec<String> {
    let clean_artist = strip_video_suffixes(artist);
    let clean_title = strip_video_suffixes(title);
    let mut variants = Vec::new();
    if !clean_artist.is_empty() && !clean_title.is_empty() {
        variants.push(format!("{clean_artist} {clean_title}"));
        variants.push(format!("{clean_artist} - {clean_title}"));
    } else if !clean_title.is_empty() {
        variants.push(clean_title);
    }
    variants
}

/// Generate `(album, Some(artist))` fallback pairs when a user searches for an album
/// without a separate artist field (e.g. `"AM - Arctic Monkeys"` or `"AM Arctic Monkeys"`).
pub fn build_unsplit_album_query_fallbacks(raw_query: &str) -> Vec<(String, String)> {
    let trimmed = raw_query.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let mut pairs = Vec::new();
    let mut push_pair = |album: &str, artist: &str| {
        let a = album.trim();
        let art = artist.trim();
        if !a.is_empty() && !art.is_empty() && a.to_lowercase() != art.to_lowercase() {
            let candidate = (a.to_string(), art.to_string());
            if !pairs.contains(&candidate) {
                pairs.push(candidate);
            }
        }
    };

    for sep in [" - ", " – ", " — "] {
        if let Some((left, right)) = trimmed.split_once(sep) {
            push_pair(left, right);
            push_pair(right, left);
            return pairs;
        }
    }

    let tokens: Vec<&str> = trimmed.split_whitespace().collect();
    if tokens.len() >= 2 && tokens.len() <= 8 {
        // Try album-first splits (e.g. "AM" + "Arctic Monkeys") then artist-first splits.
        for split_at in 1..tokens.len().min(4) {
            let left = tokens[..split_at].join(" ");
            let right = tokens[split_at..].join(" ");
            push_pair(&left, &right);
        }
        if tokens.len() >= 3 {
            let artist_first = tokens[..tokens.len() - 1].join(" ");
            let album_last = tokens[tokens.len() - 1];
            push_pair(album_last, &artist_first);
        }
    }
    pairs.truncate(3);
    pairs
}

/// Extract a YouTube playlist URL from MusicBrainz URL relations ("free streaming" / "stream for free").
pub fn extract_youtube_playlist_url(relations: &[Value]) -> Option<String> {
    for rel in relations {
        let rel_type = rel
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();
        if rel_type != "free streaming" && rel_type != "stream for free" && rel_type != "streaming"
        {
            continue;
        }
        if let Some(res) = rel
            .get("url")
            .and_then(|u| u.get("resource"))
            .and_then(Value::as_str)
        {
            if yt_playlist_re().is_match(res.trim()) {
                return Some(res.trim().to_string());
            }
        }
    }
    None
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AlbumTrackItem {
    pub position: usize,
    pub title: String,
    pub artist: String,
    pub duration_sec: Option<i64>,
    pub recording_id: Option<String>,
}

pub fn apply_track_selection(
    tracks: &[AlbumTrackItem],
    include: Option<&[usize]>,
    exclude: Option<&[usize]>,
    range: Option<(usize, usize)>,
) -> Vec<AlbumTrackItem> {
    let mut selected: HashSet<usize> = if let Some((start, end)) = range {
        let lo = start.min(end);
        let hi = start.max(end);
        tracks
            .iter()
            .filter(|t| t.position >= lo && t.position <= hi)
            .map(|t| t.position)
            .collect()
    } else if let Some(inc) = include {
        inc.iter().copied().collect()
    } else {
        tracks.iter().map(|t| t.position).collect()
    };

    if let Some(exc) = exclude {
        for pos in exc {
            selected.remove(pos);
        }
    }

    tracks
        .iter()
        .filter(|t| selected.contains(&t.position))
        .cloned()
        .collect()
}

pub struct RateLimiter {
    interval: Duration,
    last_call: Mutex<Option<Instant>>,
}

impl RateLimiter {
    pub fn new(interval: Duration) -> Self {
        Self {
            interval,
            last_call: Mutex::new(None),
        }
    }

    pub async fn wait(&self) {
        let mut guard = self.last_call.lock().await;
        if let Some(prev) = *guard {
            let elapsed = prev.elapsed();
            if elapsed < self.interval {
                tokio::time::sleep(self.interval - elapsed).await;
            }
        }
        *guard = Some(Instant::now());
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArtistCandidate {
    pub id: String,
    pub name: String,
    pub disambiguation: String,
    pub score: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlbumCandidate {
    pub release_group_id: String,
    pub title: String,
    pub artist: String,
    pub primary_type: String,
    #[serde(default)]
    pub secondary_types: Vec<String>,
    pub first_release_date: String,
    pub score: f64,
    #[serde(default)]
    pub cover_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlbumEditionInfo {
    pub release_id: String,
    pub title: String,
    pub date: String,
    pub country: String,
    pub status: String,
    pub disambiguation: String,
    pub track_count: usize,
    pub is_standard: bool,
    pub score: i32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AlbumLookupTimings {
    pub musicbrainz_editions_ms: u64,
    pub musicbrainz_tracks_ms: u64,
    pub musicbrainz_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlbumTracksOutcome {
    pub release_group_id: String,
    pub release_id: String,
    pub title: String,
    pub artist: String,
    pub year: Option<i64>,
    pub primary_type: String,
    pub secondary_types: Vec<String>,
    pub editions: Vec<AlbumEditionInfo>,
    pub tracks: Vec<AlbumTrackItem>,
    pub cover_url: Option<String>,
    #[serde(default)]
    pub fallback_edition_used: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timings_ms: Option<AlbumLookupTimings>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlbumSearchOutcome {
    pub candidates: Vec<AlbumCandidate>,
    pub suggested_query: Option<String>,
    pub partial: bool,
    pub timed_out: bool,
}

static GLOBAL_MB_RATE_LIMITER: std::sync::OnceLock<Arc<RateLimiter>> =
    std::sync::OnceLock::new();

pub fn global_musicbrainz_rate_limiter() -> Arc<RateLimiter> {
    GLOBAL_MB_RATE_LIMITER
        .get_or_init(|| Arc::new(RateLimiter::new(Duration::from_millis(1050))))
        .clone()
}

#[derive(Clone, Default)]
pub struct MusicBrainzCancelToken {
    tx: Arc<tokio::sync::watch::Sender<bool>>,
}

impl MusicBrainzCancelToken {
    pub fn new() -> Self {
        let (tx, _) = tokio::sync::watch::channel(false);
        Self { tx: Arc::new(tx) }
    }

    pub fn cancel(&self) {
        let _ = self.tx.send(true);
    }

    pub fn is_cancelled(&self) -> bool {
        *self.tx.borrow()
    }

    pub async fn cancelled(&self) {
        let mut rx = self.tx.subscribe();
        if *rx.borrow() {
            return;
        }
        while rx.changed().await.is_ok() {
            if *rx.borrow() {
                return;
            }
        }
    }
}

/// Compute retry delay: respect `Retry-After` header when present, otherwise
/// exponential backoff 1s, 2s, 4s + jitter (0..250ms).
pub fn compute_musicbrainz_retry_delay(attempt: u32, retry_after_sec: Option<u64>) -> Duration {
    if let Some(secs) = retry_after_sec {
        return Duration::from_secs(secs.min(60));
    }
    let base_secs = 1u64 << attempt.min(2);
    let jitter_ms = (std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .subsec_nanos()
        % 250) as u64;
    Duration::from_secs(base_secs) + Duration::from_millis(jitter_ms)
}

pub struct MusicBrainzClient {
    http: Client,
    user_agent: String,
    base_url: String,
    limiter: Arc<RateLimiter>,
    cache_ttl_sec: i64,
}

impl MusicBrainzClient {
    pub fn new(user_agent: String, cache_ttl_sec: i64) -> CoreResult<Self> {
        let http = Client::builder()
            .timeout(Duration::from_secs(8))
            .build()
            .map_err(|e| CoreError::Download(format!("Failed to build HTTP client: {e}")))?;
        Ok(Self {
            http,
            user_agent,
            base_url: MB_BASE_URL.to_string(),
            limiter: global_musicbrainz_rate_limiter(),
            cache_ttl_sec,
        })
    }

    #[doc(hidden)]
    pub fn with_base_url_for_test(base_url: String) -> Self {
        Self {
            http: Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(5))
                .build()
                .expect("test http client"),
            user_agent: "UdeckTest/1.0".to_string(),
            base_url,
            limiter: Arc::new(RateLimiter::new(Duration::ZERO)),
            cache_ttl_sec: 3600,
        }
    }

    async fn get_json_cached(
        &self,
        db: Option<&Database>,
        cache_key: &str,
        url: &str,
    ) -> CoreResult<Value> {
        self.get_json_cached_with_query(db, cache_key, url, &[])
            .await
    }

    async fn get_json_cached_with_query(
        &self,
        db: Option<&Database>,
        cache_key: &str,
        url: &str,
        params: &[(&str, &str)],
    ) -> CoreResult<Value> {
        self.get_json_cached_with_query_options(db, cache_key, url, params, false)
            .await
    }

    pub async fn get_json_cancellable(
        &self,
        url: &str,
        cancel: &MusicBrainzCancelToken,
    ) -> CoreResult<Value> {
        self.get_json_cached_with_query_cancellable(None, "", url, &[], false, Some(cancel))
            .await
    }

    async fn get_json_cached_with_query_options(
        &self,
        db: Option<&Database>,
        cache_key: &str,
        url: &str,
        params: &[(&str, &str)],
        force_refresh: bool,
    ) -> CoreResult<Value> {
        self.get_json_cached_with_query_cancellable(
            db,
            cache_key,
            url,
            params,
            force_refresh,
            None,
        )
        .await
    }

    async fn get_json_cached_with_query_cancellable(
        &self,
        db: Option<&Database>,
        cache_key: &str,
        url: &str,
        params: &[(&str, &str)],
        force_refresh: bool,
        cancel: Option<&MusicBrainzCancelToken>,
    ) -> CoreResult<Value> {
        let now = Utc::now().timestamp();
        if !force_refresh && !cache_key.is_empty() {
            if let Some(database) = db {
                if let Some(cached) = database.get_album_cache(cache_key, now)? {
                    if let Ok(parsed) = serde_json::from_str::<Value>(&cached) {
                        return Ok(parsed);
                    }
                }
            }
        }

        let mut resp = None;
        let mut last_status: Option<u16> = None;
        for attempt in 0..4u32 {
            if cancel.is_some_and(|c| c.is_cancelled()) {
                return Err(CoreError::Download("MusicBrainz request cancelled".into()));
            }
            if let Some(c) = cancel {
                tokio::select! {
                    _ = self.limiter.wait() => {}
                    _ = c.cancelled() => {
                        return Err(CoreError::Download("MusicBrainz request cancelled".into()));
                    }
                }
            } else {
                self.limiter.wait().await;
            }
            let mut req = self
                .http
                .get(url)
                .header("User-Agent", &self.user_agent)
                .header("Accept", "application/json");
            if !params.is_empty() {
                req = req.query(params);
            }
            let r = if let Some(c) = cancel {
                tokio::select! {
                    res = req.send() => res,
                    _ = c.cancelled() => {
                        return Err(CoreError::Download("MusicBrainz request cancelled".into()));
                    }
                }
            } else {
                req.send().await
            }
            .map_err(|e| CoreError::Download(format!("MusicBrainz request failed: {e}")))?;
            let status_code = r.status().as_u16();
            if r.status().is_success() {
                resp = Some(r);
                break;
            }
            last_status = Some(status_code);
            if (status_code == 503 || status_code == 429) && attempt < 3 {
                let retry_after_sec = r
                    .headers()
                    .get("retry-after")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| s.trim().parse::<u64>().ok());
                let delay = compute_musicbrainz_retry_delay(attempt, retry_after_sec);
                if !delay.is_zero() {
                    if let Some(c) = cancel {
                        tokio::select! {
                            _ = tokio::time::sleep(delay) => {}
                            _ = c.cancelled() => {
                                return Err(CoreError::Download("MusicBrainz request cancelled".into()));
                            }
                        }
                    } else {
                        tokio::time::sleep(delay).await;
                    }
                }
                continue;
            }
            return Err(CoreError::Download(format!(
                "MusicBrainz HTTP {status_code}"
            )));
        }

        let resp = resp.ok_or_else(|| {
            CoreError::Download(format!("MusicBrainz HTTP {}", last_status.unwrap_or(503)))
        })?;

        let val: Value = resp
            .json()
            .await
            .map_err(|e| CoreError::Download(format!("MusicBrainz JSON decode failed: {e}")))?;

        if !cache_key.is_empty() {
            let empty = is_empty_catalog_response(&val);
            let ttl = if !empty {
                Some(self.cache_ttl_sec)
            } else if cache_key.starts_with("mb:rg:") {
                Some(60)
            } else {
                None
            };
            if let Some(ttl_sec) = ttl {
                if let Some(database) = db {
                    if let Ok(serialized) = serde_json::to_string(&val) {
                        let _ = database.set_album_cache(cache_key, &serialized, now, now + ttl_sec);
                    }
                }
            }
        }
        Ok(val)
    }

    pub async fn search_artists(
        &self,
        db: Option<&Database>,
        artist_name: &str,
        limit: usize,
    ) -> CoreResult<Vec<ArtistCandidate>> {
        let trimmed = artist_name.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        let escaped = escape_lucene(trimmed);
        let q = format!("artist:\"{escaped}\" OR alias:\"{escaped}\"");
        let url = format!("{}/artist", self.base_url);
        let limit_str = limit.to_string();
        let cache_key = format!("mb:artist:v2:{}", normalize_text(trimmed));
        let json = self
            .get_json_cached_with_query(
                db,
                &cache_key,
                &url,
                &[
                    ("query", q.as_str()),
                    ("limit", limit_str.as_str()),
                    ("fmt", "json"),
                ],
            )
            .await?;
        let mut artists = json
            .get("artists")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        if artists.is_empty() {
            let fuzzy_tokens: Vec<String> = trimmed
                .split_whitespace()
                .filter(|t| t.chars().count() >= 3)
                .map(|t| format!("{}~", escape_lucene(t)))
                .collect();
            if !fuzzy_tokens.is_empty() {
                let joined = fuzzy_tokens.join(" ");
                let fuzzy_q = format!("artist:({joined}) OR alias:({joined})");
                let fuzzy_key = format!("mb:artist:fuzzy:{}", normalize_text(trimmed));
                if let Ok(fuzzy_json) = self
                    .get_json_cached_with_query(
                        db,
                        &fuzzy_key,
                        &url,
                        &[
                            ("query", fuzzy_q.as_str()),
                            ("limit", limit_str.as_str()),
                            ("fmt", "json"),
                        ],
                    )
                    .await
                {
                    artists = fuzzy_json
                        .get("artists")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();
                }
            }
        }

        Ok(artists
            .into_iter()
            .filter_map(|a| {
                Some(ArtistCandidate {
                    id: a.get("id")?.as_str()?.to_string(),
                    name: a.get("name")?.as_str()?.to_string(),
                    disambiguation: a
                        .get("disambiguation")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    score: a.get("score").and_then(Value::as_i64).unwrap_or(0),
                })
            })
            .collect())
    }

    fn parse_album_candidate(rg: &Value, album_query: &str, fallback_artist: &str) -> Option<AlbumCandidate> {
        let title = rg.get("title")?.as_str()?.to_string();
        let artist_credit = rg
            .get("artist-credit")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .and_then(|first| first.get("name"))
            .and_then(Value::as_str)
            .unwrap_or(fallback_artist)
            .to_string();
        let secondary_types = rg
            .get("secondary-types")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let score = if album_query.trim().is_empty() {
            100.0
        } else {
            title_similarity(album_query, &title)
        };
        let rg_id = rg.get("id")?.as_str()?.to_string();
        Some(AlbumCandidate {
            cover_url: Some(format!(
                "https://coverartarchive.org/release-group/{rg_id}/front-500"
            )),
            release_group_id: rg_id,
            score,
            title,
            artist: artist_credit,
            primary_type: rg
                .get("primary-type")
                .and_then(Value::as_str)
                .unwrap_or("Album")
                .to_string(),
            secondary_types,
            first_release_date: rg
                .get("first-release-date")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        })
    }

    fn rank_album_candidates(
        candidates: &mut [AlbumCandidate],
        album_query: &str,
        artist_query: Option<&str>,
    ) {
        let norm_album = normalize_text(album_query);
        let norm_artist = artist_query.map(normalize_text).unwrap_or_default();
        candidates.sort_by(|a, b| {
            let key = |c: &AlbumCandidate| {
                let c_title = normalize_text(&c.title);
                let exact_title = u8::from(!norm_album.is_empty() && c_title == norm_album);
                let c_artist = normalize_text(&c.artist);
                let exact_artist = if norm_artist.is_empty() {
                    0u8
                } else if c_artist == norm_artist {
                    2
                } else if c_artist.contains(&norm_artist) || norm_artist.contains(&c_artist) {
                    1
                } else {
                    0
                };
                let is_secondary = c.secondary_types.iter().any(|s| {
                    matches!(
                        s.to_ascii_lowercase().as_str(),
                        "live" | "compilation" | "remix" | "dj-mix" | "mixtape/street"
                    )
                });
                let studio_rank = u8::from(!is_secondary);
                let primary_rank = match c.primary_type.to_ascii_lowercase().as_str() {
                    "album" => 3u8,
                    "ep" => 2,
                    "single" => 1,
                    _ => 0,
                };
                let score_int = (c.score * 10.0).round() as i64;
                (
                    exact_title,
                    exact_artist,
                    studio_rank,
                    primary_rank,
                    score_int,
                    c.first_release_date.clone(),
                )
            };
            key(b).cmp(&key(a))
        });
    }

    async fn search_artist_release_groups(
        &self,
        db: Option<&Database>,
        album_query: &str,
        artist_query: &str,
    ) -> CoreResult<Vec<AlbumCandidate>> {
        let artists = self.search_artists(db, artist_query, 5).await?;
        if artists.is_empty() {
            return Ok(Vec::new());
        }
        let norm_target = normalize_text(artist_query);
        let mut matched_artists: Vec<&ArtistCandidate> = artists
            .iter()
            .filter(|a| {
                let norm_name = normalize_text(&a.name);
                norm_name == norm_target
                    || a.score >= 85
                    || normalized_levenshtein(&norm_target, &norm_name) >= 0.85
            })
            .take(2)
            .collect();
        if matched_artists.is_empty() {
            matched_artists.push(&artists[0]);
        }

        let mut out = Vec::new();
        let mut seen = HashSet::new();
        for art in matched_artists {
            let url = format!("{}/release-group", self.base_url);
            let cache_key = format!("mb:artist_rgs:{}", art.id);
            let json = match self
                .get_json_cached_with_query(
                    db,
                    &cache_key,
                    &url,
                    &[
                        ("artist", art.id.as_str()),
                        ("limit", "100"),
                        ("fmt", "json"),
                    ],
                )
                .await
            {
                Ok(v) => v,
                Err(_) => continue,
            };
            let rgs = json
                .get("release-groups")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            for rg in &rgs {
                if let Some(cand) = Self::parse_album_candidate(rg, album_query, &art.name) {
                    let keep = album_query.trim().is_empty() || cand.score >= 60.0;
                    if keep && seen.insert(cand.release_group_id.clone()) {
                        out.push(cand);
                    }
                }
            }
        }
        Self::rank_album_candidates(&mut out, album_query, Some(artist_query));
        Ok(out)
    }

    pub async fn search_albums_detailed(
        &self,
        db: Option<&Database>,
        album_query: &str,
        artist: Option<&str>,
        limit: usize,
        deadline: Duration,
    ) -> CoreResult<AlbumSearchOutcome> {
        let trimmed_album = album_query.trim();
        let trimmed_artist = artist.map(str::trim).filter(|s| !s.is_empty());
        let deadline_at = tokio::time::Instant::now() + deadline;
        let mut timed_out = false;
        let mut partial = false;

        let mut candidates = Vec::new();
        if let Some(art) = trimmed_artist {
            match tokio::time::timeout_at(
                deadline_at,
                self.search_artist_release_groups(db, trimmed_album, art),
            )
            .await
            {
                Ok(Ok(artist_hits)) if !artist_hits.is_empty() => {
                    candidates = artist_hits;
                }
                Ok(_) => {}
                Err(_) => {
                    timed_out = true;
                }
            }
        }

        if candidates.is_empty() && !timed_out {
            let mut q = format!("releasegroup:\"{}\"", escape_lucene(trimmed_album));
            if let Some(art) = trimmed_artist {
                q.push_str(&format!(" AND artist:\"{}\"", escape_lucene(art)));
            }
            let limit_str = limit.max(20).to_string();
            let base_url = format!("{}/release-group", self.base_url);
            let cache_key = format!(
                "mb:rg:v3:{}:{}",
                normalize_text(trimmed_album),
                normalize_text(trimmed_artist.unwrap_or(""))
            );
            match tokio::time::timeout_at(
                deadline_at,
                self.get_json_cached_with_query(
                    db,
                    &cache_key,
                    &base_url,
                    &[
                        ("query", q.as_str()),
                        ("limit", limit_str.as_str()),
                        ("fmt", "json"),
                    ],
                ),
            )
            .await
            {
                Ok(Ok(json)) => {
                    let rgs = json
                        .get("release-groups")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();
                    candidates = rgs
                        .iter()
                        .filter_map(|rg| Self::parse_album_candidate(rg, album_query, ""))
                        .collect();
                }
                Ok(Err(e)) => return Err(e),
                Err(_) => {
                    timed_out = true;
                }
            }
        }

        let mut rank_album = album_query.to_string();
        let mut rank_artist: Option<String> = trimmed_artist.map(str::to_string);

        let mut best_score = candidates
            .iter()
            .map(|c| c.score)
            .fold(0.0_f64, f64::max);

        if !timed_out && (candidates.is_empty() || best_score < 85.0) && !trimmed_album.is_empty() {
            let fuzzy_tokens: Vec<String> = trimmed_album
                .split_whitespace()
                .filter(|t| t.chars().count() >= 3)
                .map(|t| format!("{}~", escape_lucene(t)))
                .collect();
            if !fuzzy_tokens.is_empty() {
                let joined = fuzzy_tokens.join(" ");
                let mut fuzzy_q = format!("releasegroup:({joined})");
                if let Some(art) = trimmed_artist {
                    fuzzy_q.push_str(&format!(" AND artist:\"{}\"", escape_lucene(art)));
                }
                let limit_str = limit.max(20).to_string();
                let base_url = format!("{}/release-group", self.base_url);
                let fuzzy_key = format!(
                    "mb:rg:fuzzy:{}:{}",
                    normalize_text(trimmed_album),
                    normalize_text(trimmed_artist.unwrap_or(""))
                );
                match tokio::time::timeout_at(
                    deadline_at,
                    self.get_json_cached_with_query(
                        db,
                        &fuzzy_key,
                        &base_url,
                        &[
                            ("query", fuzzy_q.as_str()),
                            ("limit", limit_str.as_str()),
                            ("fmt", "json"),
                        ],
                    ),
                )
                .await
                {
                    Ok(Ok(fuzzy_json)) => {
                        let extra = fuzzy_json
                            .get("release-groups")
                            .and_then(Value::as_array)
                            .cloned()
                            .unwrap_or_default();
                        let mut seen: HashSet<String> = candidates
                            .iter()
                            .map(|c| c.release_group_id.clone())
                            .collect();
                        for rg in &extra {
                            if let Some(cand) = Self::parse_album_candidate(rg, album_query, "") {
                                if seen.insert(cand.release_group_id.clone()) {
                                    candidates.push(cand);
                                }
                            }
                        }
                        best_score = candidates
                            .iter()
                            .map(|c| c.score)
                            .fold(0.0_f64, f64::max);
                    }
                    Ok(Err(_)) => {}
                    Err(_) => {
                        timed_out = true;
                        partial = !candidates.is_empty();
                    }
                }
            }
        }

        if !timed_out
            && trimmed_artist.is_none()
            && (candidates.is_empty() || best_score < 85.0)
            && !trimmed_album.is_empty()
        {
            for (fb_album, fb_artist) in build_unsplit_album_query_fallbacks(trimmed_album) {
                if timed_out {
                    break;
                }
                let q = format!(
                    "releasegroup:\"{}\" AND artist:\"{}\"",
                    escape_lucene(&fb_album),
                    escape_lucene(&fb_artist)
                );
                let limit_str = limit.max(20).to_string();
                let base_url = format!("{}/release-group", self.base_url);
                let fb_key = format!(
                    "mb:rg:unsplit:{}:{}",
                    normalize_text(&fb_album),
                    normalize_text(&fb_artist)
                );
                match tokio::time::timeout_at(
                    deadline_at,
                    self.get_json_cached_with_query(
                        db,
                        &fb_key,
                        &base_url,
                        &[
                            ("query", q.as_str()),
                            ("limit", limit_str.as_str()),
                            ("fmt", "json"),
                        ],
                    ),
                )
                .await
                {
                    Ok(Ok(fb_json)) => {
                        let extra = fb_json
                            .get("release-groups")
                            .and_then(Value::as_array)
                            .cloned()
                            .unwrap_or_default();
                        let parsed: Vec<AlbumCandidate> = extra
                            .iter()
                            .filter_map(|rg| Self::parse_album_candidate(rg, &fb_album, &fb_artist))
                            .collect();
                        let fb_best = parsed
                            .iter()
                            .map(|c| c.score)
                            .fold(0.0_f64, f64::max);
                        if !parsed.is_empty() && fb_best > best_score {
                            let mut seen: HashSet<String> = candidates
                                .iter()
                                .map(|c| c.release_group_id.clone())
                                .collect();
                            for cand in parsed {
                                if seen.insert(cand.release_group_id.clone()) {
                                    candidates.push(cand);
                                }
                            }
                            best_score = fb_best;
                            if fb_best >= 85.0 {
                                rank_album = fb_album;
                                rank_artist = Some(fb_artist);
                                break;
                            }
                        }
                    }
                    Ok(Err(_)) => {}
                    Err(_) => {
                        timed_out = true;
                        partial = !candidates.is_empty();
                    }
                }
            }
        }

        Self::rank_album_candidates(&mut candidates, &rank_album, rank_artist.as_deref());
        candidates.truncate(limit);

        let norm_query = normalize_text(trimmed_album);
        let suggested_query = candidates.first().and_then(|top| {
            if !norm_query.is_empty()
                && normalize_text(&top.title) != norm_query
                && top.score >= 70.0
            {
                Some(top.title.clone())
            } else {
                None
            }
        });

        Ok(AlbumSearchOutcome {
            candidates,
            suggested_query,
            partial,
            timed_out,
        })
    }

    pub async fn search_albums(
        &self,
        db: Option<&Database>,
        album_query: &str,
        artist: Option<&str>,
        limit: usize,
    ) -> CoreResult<Vec<AlbumCandidate>> {
        let outcome = self
            .search_albums_detailed(db, album_query, artist, limit, Duration::from_secs(12))
            .await?;
        Ok(outcome.candidates)
    }

    fn classify_edition(rel: &Value) -> Option<(AlbumEditionInfo, Vec<AlbumTrackItem>, String, String)> {
        let release_id = rel.get("id").and_then(Value::as_str)?.trim().to_string();
        if release_id.is_empty() {
            return None;
        }
        let title = rel
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let disambiguation = rel
            .get("disambiguation")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let status = rel
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let date = rel
            .get("date")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let country = rel
            .get("country")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let artist_credit = rel
            .get("artist-credit")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .and_then(|first| first.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();

        let mut tracks: Vec<AlbumTrackItem> = Vec::new();
        let media = rel
            .get("media")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for medium in media {
            let raw_tracks = medium
                .get("tracks")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            for (idx, tr) in raw_tracks.iter().enumerate() {
                let tr_title = tr
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if tr_title.is_empty() {
                    continue;
                }
                let pos = tracks.len() + 1;
                let _raw_pos = tr
                    .get("position")
                    .and_then(Value::as_u64)
                    .map(|p| p as usize)
                    .unwrap_or(idx + 1);
                let artist = tr
                    .get("artist-credit")
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.first())
                    .and_then(|first| first.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or(&artist_credit)
                    .to_string();
                let duration_sec = tr
                    .get("length")
                    .and_then(Value::as_u64)
                    .map(|ms| (ms / 1000) as i64);
                let recording_id = tr
                    .get("recording")
                    .and_then(|r| r.get("id"))
                    .and_then(Value::as_str)
                    .map(str::to_string);
                tracks.push(AlbumTrackItem {
                    position: pos,
                    title: tr_title,
                    artist,
                    duration_sec,
                    recording_id,
                });
            }
        }

        let hay = format!("{title} {disambiguation}").to_ascii_lowercase();
        let is_standard = ![
            "deluxe",
            "expanded",
            "special",
            "bonus",
            "remaster",
            "anniversary",
            "limited",
            "japanese",
            "japan",
            "collector",
            "exclusive",
            "tour",
            "target",
            "walmart",
            "itunes",
            "spotify",
            "b-side",
            "reissue",
            "clean",
            "promo",
        ]
        .iter()
        .any(|m| hay.contains(m));

        let mut score = 0i32;
        if status.eq_ignore_ascii_case("official") {
            score += 100;
        }
        if is_standard {
            score += 40;
        }
        if !status.eq_ignore_ascii_case("bootleg") && !status.eq_ignore_ascii_case("pseudo-release")
        {
            score += 10;
        }
        if !date.is_empty() {
            score += 5;
        }

        let info = AlbumEditionInfo {
            release_id,
            title,
            date,
            country,
            status,
            disambiguation,
            track_count: tracks.len(),
            is_standard,
            score,
        };
        Some((info, tracks, artist_credit, hay))
    }

    async fn fetch_release_by_id(
        &self,
        db: Option<&Database>,
        release_id: &str,
    ) -> CoreResult<Option<Value>> {
        let rid = release_id.trim();
        if rid.is_empty() {
            return Ok(None);
        }
        let url = format!("{}/release/{rid}", self.base_url);
        let cache_key = format!("mb:release:v1:{rid}");
        match self
            .get_json_cached_with_query(
                db,
                &cache_key,
                &url,
                &[("inc", "recordings+artist-credits+release-groups"), ("fmt", "json")],
            )
            .await
        {
            Ok(val) if val.get("id").and_then(Value::as_str).is_some() => Ok(Some(val)),
            Ok(_) => Ok(None),
            Err(e) => {
                let msg = e.to_string();
                if msg.contains("HTTP 404") || msg.contains("HTTP 400") {
                    Ok(None)
                } else {
                    Err(e)
                }
            }
        }
    }

    pub async fn get_album_tracks_detailed(
        &self,
        db: Option<&Database>,
        release_group_id: &str,
        preferred_release_id: Option<&str>,
    ) -> CoreResult<AlbumTracksOutcome> {
        let total_start = Instant::now();
        let rg_id = release_group_id.trim();
        let pref_id = preferred_release_id
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if rg_id.is_empty() && pref_id.is_none() {
            return Ok(AlbumTracksOutcome {
                release_group_id: String::new(),
                release_id: String::new(),
                title: String::new(),
                artist: String::new(),
                year: None,
                primary_type: "Album".to_string(),
                secondary_types: Vec::new(),
                editions: Vec::new(),
                tracks: Vec::new(),
                cover_url: None,
                fallback_edition_used: false,
                timings_ms: Some(AlbumLookupTimings::default()),
            });
        }
        let editions_start = Instant::now();
        let mut effective_rg_id = rg_id.to_string();
        let mut releases: Vec<Value> = Vec::new();
        let mut mb_error: Option<crate::error::CoreError> = None;

        if !rg_id.is_empty() {
            let url = format!("{}/release", self.base_url);
            let cache_key = format!("mb:rg_tracks:v2:{rg_id}");
            match self
                .get_json_cached_with_query(
                    db,
                    &cache_key,
                    &url,
                    &[
                        ("release-group", rg_id),
                        ("inc", "recordings+url-rels+artist-credits"),
                        ("limit", "25"),
                        ("fmt", "json"),
                    ],
                )
                .await
            {
                Ok(json) => {
                    releases = json
                        .get("releases")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();
                }
                Err(e) => {
                    let msg = e.to_string();
                    if msg.contains("HTTP 404") || msg.contains("HTTP 400") {
                        // Fall through to direct /release/{id} resolution below.
                    } else {
                        mb_error = Some(e);
                    }
                }
            }
        }

        // If release-group returned no releases (or caller passed a release_id in release_group_id
        // or only passed preferred_release_id), try resolving via /release/{id}.
        if releases.is_empty() && mb_error.is_none() {
            let candidate_release_id = if !rg_id.is_empty() {
                Some(rg_id)
            } else {
                pref_id
            };
            if let Some(cid) = candidate_release_id {
                if let Some(rel_val) = self.fetch_release_by_id(db, cid).await? {
                    if let Some(resolved_rg) = rel_val
                        .get("release-group")
                        .and_then(|rg| rg.get("id"))
                        .and_then(Value::as_str)
                        .filter(|s| !s.trim().is_empty())
                    {
                        effective_rg_id = resolved_rg.to_string();
                    }
                    releases.push(rel_val);
                }
            }
            if releases.is_empty() {
                if let Some(pid) = pref_id.filter(|p| Some(*p) != candidate_release_id) {
                    if let Some(rel_val) = self.fetch_release_by_id(db, pid).await? {
                        if let Some(resolved_rg) = rel_val
                            .get("release-group")
                            .and_then(|rg| rg.get("id"))
                            .and_then(Value::as_str)
                            .filter(|s| !s.trim().is_empty())
                        {
                            effective_rg_id = resolved_rg.to_string();
                        }
                        releases.push(rel_val);
                    }
                }
            }
        } else if let Some(err) = mb_error {
            return Err(err);
        }
        let musicbrainz_editions_ms = editions_start.elapsed().as_millis() as u64;

        let tracks_start = Instant::now();
        let mut parsed: Vec<(AlbumEditionInfo, Vec<AlbumTrackItem>, String)> = releases
            .iter()
            .filter_map(|rel| {
                let (info, tracks, artist, _) = Self::classify_edition(rel)?;
                if tracks.is_empty() {
                    return None;
                }
                Some((info, tracks, artist))
            })
            .collect();

        // Compute modal track count among official standard editions (ties break to the smaller
        // count so bonus-track editions do not displace the canonical standard release).
        let mut counts: std::collections::BTreeMap<usize, usize> = std::collections::BTreeMap::new();
        for (info, _, _) in &parsed {
            if info.status.eq_ignore_ascii_case("official") && info.is_standard {
                *counts.entry(info.track_count).or_insert(0) += 1;
            }
        }
        let modal_track_count = counts
            .into_iter()
            .max_by(|(tc_a, freq_a), (tc_b, freq_b)| {
                freq_a.cmp(freq_b).then_with(|| tc_b.cmp(tc_a))
            })
            .map(|(tc, _)| tc);

        if let Some(modal_tc) = modal_track_count {
            for (info, _, _) in &mut parsed {
                if info.track_count == modal_tc && info.is_standard {
                    info.score += 25;
                } else if info.track_count > modal_tc && info.track_count <= modal_tc + 6 {
                    info.score -= 15;
                }
            }
        }

        parsed.sort_by(|a, b| {
            b.0.score
                .cmp(&a.0.score)
                .then_with(|| b.0.is_standard.cmp(&a.0.is_standard))
                .then_with(|| a.0.date.cmp(&b.0.date))
                .then_with(|| a.0.track_count.cmp(&b.0.track_count))
                .then_with(|| a.0.release_id.cmp(&b.0.release_id))
        });

        let matched_pref_idx = pref_id
            .and_then(|pref| parsed.iter().position(|(info, _, _)| info.release_id == pref));
        let fallback_edition_used = pref_id.is_some() && matched_pref_idx.is_none() && !parsed.is_empty();
        let chosen_idx = matched_pref_idx.unwrap_or(0);

        let editions: Vec<AlbumEditionInfo> =
            parsed.iter().map(|(info, _, _)| info.clone()).collect();
        let (chosen_release_id, chosen_title, chosen_artist, chosen_year, chosen_tracks) =
            if let Some((info, tracks, artist)) = parsed.get(chosen_idx) {
                let year = info
                    .date
                    .get(..4)
                    .and_then(|y| y.parse::<i64>().ok());
                (
                    info.release_id.clone(),
                    info.title.clone(),
                    artist.clone(),
                    year,
                    tracks.clone(),
                )
            } else {
                (String::new(), String::new(), String::new(), None, Vec::new())
            };

        let cover_url = if !chosen_release_id.is_empty() {
            Some(format!(
                "https://coverartarchive.org/release/{chosen_release_id}/front-1200"
            ))
        } else if !effective_rg_id.is_empty() {
            Some(format!(
                "https://coverartarchive.org/release-group/{effective_rg_id}/front-1200"
            ))
        } else {
            None
        };
        let musicbrainz_tracks_ms = tracks_start.elapsed().as_millis() as u64;
        let musicbrainz_ms = total_start.elapsed().as_millis() as u64;

        Ok(AlbumTracksOutcome {
            release_group_id: effective_rg_id,
            release_id: chosen_release_id,
            title: chosen_title,
            artist: chosen_artist,
            year: chosen_year,
            primary_type: "Album".to_string(),
            secondary_types: Vec::new(),
            editions,
            tracks: chosen_tracks,
            cover_url,
            fallback_edition_used,
            timings_ms: Some(AlbumLookupTimings {
                musicbrainz_editions_ms,
                musicbrainz_tracks_ms,
                musicbrainz_ms,
            }),
        })
    }

    pub async fn get_album_tracks(
        &self,
        db: Option<&Database>,
        release_group_id: &str,
    ) -> CoreResult<Vec<AlbumTrackItem>> {
        let outcome = self
            .get_album_tracks_detailed(db, release_group_id, None)
            .await?;
        Ok(outcome.tracks)
    }

    pub async fn get_artist_latest(
        &self,
        db: Option<&Database>,
        artist_id: &str,
        count: usize,
    ) -> CoreResult<Vec<AlbumCandidate>> {
        let aid = artist_id.trim();
        if aid.is_empty() {
            return Ok(Vec::new());
        }
        let limit = count.clamp(1, 25);
        let url = format!(
            "{MB_BASE_URL}/release-group?artist={aid}&type=album|ep&limit={limit}&fmt=json"
        );
        let cache_key = format!("mb:artist_latest:{aid}:{limit}");
        let json = self.get_json_cached(db, &cache_key, &url).await?;
        let rgs = json
            .get("release-groups")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let mut items: Vec<AlbumCandidate> = rgs
            .iter()
            .filter_map(|rg| Self::parse_album_candidate(rg, "", ""))
            .collect();
        items.sort_by(|a, b| b.first_release_date.cmp(&a.first_release_date));
        items.truncate(limit);
        Ok(items)
    }

    pub async fn suggest_track_metadata(
        &self,
        db: Option<&Database>,
        track: &crate::db::TrackRecord,
    ) -> Value {
        self.suggest_track_metadata_with_options(db, track, false)
            .await
    }

    pub async fn suggest_track_metadata_with_options(
        &self,
        db: Option<&Database>,
        track: &crate::db::TrackRecord,
        force_refresh: bool,
    ) -> Value {
        let (title_clean, artist_clean) =
            clean_musicbrainz_query_parts(&track.title, &track.artist);

        let before = serde_json::json!({
            "title": track.title,
            "artist": track.artist,
            "albumArtist": track.album_artist,
            "album": track.album,
            "year": track.year,
            "trackNumber": track.track_number,
            "discNumber": track.disc_number,
            "hasCover": track.has_cover,
        });

        if title_clean.is_empty() && artist_clean.is_empty() {
            return serde_json::json!({
                "matched": false,
                "failure": { "reason": "incomplete_metadata" },
                "before": before,
            });
        }

        let album_raw = track.album.trim();
        let album_norm = normalize_text(album_raw);
        let album_active = !album_norm.is_empty()
            && !matches!(album_norm.as_str(), "desconhecido" | "sem album" | "unknown album");

        let mut query_parts = Vec::new();
        if !title_clean.is_empty() {
            query_parts.push(format!("recording:\"{}\"", escape_lucene(&title_clean)));
        }
        if !artist_clean.is_empty() && !artist_clean.eq_ignore_ascii_case("desconhecido") {
            query_parts.push(format!("artist:\"{}\"", escape_lucene(&artist_clean)));
        }
        if album_active {
            query_parts.push(format!("release:\"{}\"", escape_lucene(album_raw)));
        }
        let lucene_query = query_parts.join(" AND ");
        let base_url = format!("{}/recording", self.base_url);
        let cache_key = if album_active {
            format!(
                "mb:recording:v3:{}:{}:{}",
                normalize_text(&title_clean),
                normalize_text(&artist_clean),
                album_norm,
            )
        } else {
            format!(
                "mb:recording:v3:{}:{}",
                normalize_text(&title_clean),
                normalize_text(&artist_clean),
            )
        };

        let primary = self
            .get_json_cached_with_query_options(
                db,
                &cache_key,
                &base_url,
                &[("query", &lucene_query), ("limit", "8"), ("fmt", "json")],
                force_refresh,
            )
            .await;

        let json_res = match primary {
            Ok(mut json) => {
                let is_empty_recordings = |val: &Value| {
                    val.get("recordings")
                        .and_then(Value::as_array)
                        .map(|a| a.is_empty())
                        .unwrap_or(true)
                };

                if is_empty_recordings(&json) && album_active && !title_clean.is_empty() {
                    let mut no_album_parts = vec![format!("recording:\"{}\"", escape_lucene(&title_clean))];
                    if !artist_clean.is_empty() && !artist_clean.eq_ignore_ascii_case("desconhecido") {
                        no_album_parts.push(format!("artist:\"{}\"", escape_lucene(&artist_clean)));
                    }
                    let no_album_q = no_album_parts.join(" AND ");
                    let no_album_key = format!(
                        "mb:recording:v2:{}:{}",
                        normalize_text(&title_clean),
                        normalize_text(&artist_clean),
                    );
                    if let Ok(next_json) = self
                        .get_json_cached_with_query_options(
                            db,
                            &no_album_key,
                            &base_url,
                            &[("query", &no_album_q), ("limit", "8"), ("fmt", "json")],
                            force_refresh,
                        )
                        .await
                    {
                        json = next_json;
                    }
                }

                if is_empty_recordings(&json) && !title_clean.is_empty() && !artist_clean.is_empty() {
                    let fallback_q = format!("recording:\"{}\"", escape_lucene(&title_clean));
                    let fallback_key =
                        format!("mb:recording:v2:title:{}", normalize_text(&title_clean));
                    self.get_json_cached_with_query_options(
                        db,
                        &fallback_key,
                        &base_url,
                        &[("query", &fallback_q), ("limit", "8"), ("fmt", "json")],
                        force_refresh,
                    )
                    .await
                    .or(Ok(json))
                } else {
                    Ok(json)
                }
            }
            Err(e) => Err(e),
        };

        match json_res {
            Ok(json) => build_recording_suggestion_from_json(&json, track, &before),
            Err(err) => {
                let msg = err.to_string();
                let status = parse_http_status_code(&msg);
                serde_json::json!({
                    "matched": false,
                    "failure": {
                        "reason": "catalog_unavailable",
                        "catalog_status": status,
                    },
                    "before": before,
                })
            }
        }
    }

    /// Resolve ranked MusicBrainz releases for Cover Art Archive lookup by track or album.
    pub async fn search_releases_for_cover(
        &self,
        db: Option<&Database>,
        artist: &str,
        album: &str,
        track: Option<&str>,
    ) -> CoreResult<Vec<(String, Option<String>, String, String, Option<i64>, Option<String>, bool)>> {
        let track_clean = track.map(str::trim).unwrap_or("");
        if !track_clean.is_empty() {
            let synthetic = crate::db::TrackRecord {
                id: String::new(),
                path: String::new(),
                title: track_clean.to_string(),
                artist: artist.trim().to_string(),
                album: album.trim().to_string(),
                album_artist: String::new(),
                track_number: None,
                disc_number: None,
                year: None,
                genre: String::new(),
                labels: Vec::new(),
                duration_sec: 0,
                bitrate_kbps: 0,
                codec: String::new(),
                file_size_bytes: 0,
                has_cover: false,
                fingerprint: None,
                is_live: false,
                status: "present".to_string(),
                created_at: 0,
            };
            let suggestion = self
                .suggest_track_metadata_with_options(db, &synthetic, false)
                .await;
            if let Some(opts) = suggestion.get("releaseOptions").and_then(Value::as_array) {
                let out = opts
                    .iter()
                    .filter_map(|o| {
                        let rid = o.get("releaseId")?.as_str()?.to_string();
                        let rg_id = o
                            .get("releaseGroupId")
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        let title = o.get("title")?.as_str()?.to_string();
                        let aa = o
                            .get("albumArtist")
                            .and_then(Value::as_str)
                            .unwrap_or(artist)
                            .to_string();
                        let year = o.get("year").and_then(Value::as_i64);
                        let is_comp = o
                            .get("isCompilation")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        let rtype = if is_comp {
                            Some("Compilation".to_string())
                        } else {
                            o.get("primaryType")
                                .and_then(Value::as_str)
                                .map(str::to_string)
                        };
                        Some((rid, rg_id, title, aa, year, rtype, is_comp))
                    })
                    .take(6)
                    .collect::<Vec<_>>();
                if !out.is_empty() {
                    return Ok(out);
                }
            }
        }

        if !album.trim().is_empty() {
            let artist_opt = (!artist.trim().is_empty()).then_some(artist.trim());
            let cands = self.search_albums(db, album.trim(), artist_opt, 6).await?;
            return Ok(cands
                .into_iter()
                .map(|c| {
                    let year = c
                        .first_release_date
                        .get(0..4)
                        .and_then(|y| y.parse::<i64>().ok());
                    let is_comp = c.primary_type.eq_ignore_ascii_case("compilation")
                        || c.artist.eq_ignore_ascii_case("various artists");
                    let rtype = (!c.primary_type.is_empty()).then_some(c.primary_type);
                    (
                        c.release_group_id.clone(),
                        Some(c.release_group_id),
                        c.title,
                        c.artist,
                        year,
                        rtype,
                        is_comp,
                    )
                })
                .collect());
        }

        Ok(Vec::new())
    }
}

pub fn clean_musicbrainz_query_parts(raw_title: &str, raw_artist: &str) -> (String, String) {
    static TRACK_NUM_PREFIX_RE: OnceLock<Regex> = OnceLock::new();
    let prefix_re = TRACK_NUM_PREFIX_RE
        .get_or_init(|| Regex::new(r"^\d{1,3}\s*[.\-_)]\s+").expect("valid track prefix regex"));

    let mut artist = raw_artist
        .trim()
        .trim_matches('\u{feff}')
        .trim()
        .to_string();
    if artist.len() > 8 {
        let split_idx = artist.len() - 8;
        if artist.is_char_boundary(split_idx)
            && artist[split_idx..].eq_ignore_ascii_case(" - topic")
        {
            artist = artist[..split_idx].trim().to_string();
        }
    }
    if artist.len() > 4 {
        let split_idx = artist.len() - 4;
        if artist.is_char_boundary(split_idx) && artist[split_idx..].eq_ignore_ascii_case("vevo") {
            let prefix = artist[..split_idx]
                .trim_end_matches(|c: char| c.is_whitespace() || c == '.' || c == '_' || c == '-');
            if !prefix.is_empty() {
                artist = prefix.trim().to_string();
            }
        }
    }
    artist = strip_video_suffixes(&artist);

    let mut title = strip_video_suffixes(raw_title.trim());
    title = prefix_re.replace(&title, "").trim().to_string();
    if let Some((maybe_artist, rest)) = title.split_once(" - ") {
        let ma = maybe_artist.trim();
        let rest_trimmed = rest.trim();
        if !rest_trimmed.is_empty() && (artist.is_empty() || ma.eq_ignore_ascii_case(&artist)) {
            if artist.is_empty() {
                artist = ma.to_string();
            }
            title = rest_trimmed.to_string();
        }
    }
    (title, artist)
}

pub fn is_empty_catalog_response(val: &Value) -> bool {
    for key in ["recordings", "release-groups", "artists"] {
        if let Some(arr) = val.get(key).and_then(Value::as_array) {
            return arr.is_empty();
        }
    }
    false
}

pub fn parse_http_status_code(err_msg: &str) -> Option<u16> {
    let idx = err_msg.find("HTTP ")?;
    let rest = &err_msg[idx + 5..];
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse::<u16>().ok()
}

pub const MUSICBRAINZ_DURATION_LIMIT_MS: i64 = 30_000;

pub fn build_recording_suggestion_from_json(
    json: &Value,
    track: &crate::db::TrackRecord,
    before: &Value,
) -> Value {
    let recordings = json
        .get("recordings")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    if recordings.is_empty() {
        return serde_json::json!({
            "matched": false,
            "failure": { "reason": "no_track_match" },
            "before": before,
        });
    }

    let local_title = normalize_text(&strip_video_suffixes(&track.title));
    let local_ms = (track.duration_sec > 0).then_some(track.duration_sec * 1000);
    let mut catalog_durations_ms: Vec<i64> = Vec::new();
    let mut best: Option<(f64, f64, Option<i64>, &Value)> = None;
    let mut duration_mismatch_found = false;
    let mut similar_tracks_found: usize = 0;

    for rec in &recordings {
        let rec_title = rec.get("title").and_then(Value::as_str).unwrap_or("");
        let title_sim = if local_title.is_empty() {
            0.7
        } else {
            normalized_levenshtein(&local_title, &normalize_text(rec_title))
        };
        if title_sim < 0.55 {
            continue;
        }
        similar_tracks_found += 1;
        let rec_ms = rec.get("length").and_then(Value::as_i64);
        if let Some(ms) = rec_ms {
            catalog_durations_ms.push(ms);
        }
        if let (Some(l_ms), Some(r_ms)) = (local_ms, rec_ms) {
            if (l_ms - r_ms).abs() > MUSICBRAINZ_DURATION_LIMIT_MS {
                duration_mismatch_found = true;
                continue;
            }
        }
        let mb_score = rec.get("score").and_then(Value::as_f64).unwrap_or(0.0) / 100.0;
        let combined = title_sim * 0.65 + mb_score * 0.35;
        if best.map(|(s, _, _, _)| combined > s).unwrap_or(true) {
            best = Some((combined, title_sim, rec_ms, rec));
        }
    }

    let Some((best_score, best_title_sim, best_catalog_ms, rec)) = best else {
        if duration_mismatch_found && !catalog_durations_ms.is_empty() {
            return serde_json::json!({
                "matched": false,
                "failure": {
                    "reason": "duration_mismatch",
                    "local_duration_ms": local_ms,
                    "catalog_durations_ms": catalog_durations_ms,
                    "similar_tracks_found": similar_tracks_found,
                },
                "attempted": {
                    "album_searched": if track.album.trim().is_empty() { Value::Null } else { Value::String(track.album.clone()) },
                    "similar_tracks_found": similar_tracks_found,
                },
                "before": before,
            });
        }
        return serde_json::json!({
            "matched": false,
            "failure": {
                "reason": "no_track_match",
                "similar_tracks_found": similar_tracks_found,
            },
            "attempted": {
                "album_searched": if track.album.trim().is_empty() { Value::Null } else { Value::String(track.album.clone()) },
                "similar_tracks_found": similar_tracks_found,
            },
            "before": before,
        });
    };

    let recording_id = rec.get("id").and_then(Value::as_str).map(str::to_string);
    let rec_title = rec
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or(&track.title)
        .to_string();
    let rec_artist = rec
        .get("artist-credit")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(|first| first.get("name"))
        .and_then(Value::as_str)
        .unwrap_or(&track.artist)
        .to_string();

    #[derive(Clone)]
    struct ReleaseOptionInternal {
        release_id: String,
        release_group_id: Option<String>,
        title: String,
        album_artist: String,
        year: Option<i64>,
        primary_type: Option<String>,
        secondary_types: Vec<String>,
        is_various: bool,
        is_compilation: bool,
        is_own_artist: bool,
        track_number: Option<i64>,
        disc_number: Option<i64>,
        cover_url: String,
    }

    let rec_artist_norm = normalize_text(&rec_artist);
    let track_artist_norm = normalize_text(&track.artist);
    let mut source_recordings: Vec<&Value> = vec![rec];
    for candidate_rec in &recordings {
        if std::ptr::eq(candidate_rec, rec) {
            continue;
        }
        let c_title = candidate_rec.get("title").and_then(Value::as_str).unwrap_or("");
        let c_sim = if local_title.is_empty() {
            0.7
        } else {
            normalized_levenshtein(&local_title, &normalize_text(c_title))
        };
        if c_sim < 0.85 {
            continue;
        }
        if let (Some(l_ms), Some(r_ms)) = (local_ms, candidate_rec.get("length").and_then(Value::as_i64)) {
            if (l_ms - r_ms).abs() > MUSICBRAINZ_DURATION_LIMIT_MS {
                continue;
            }
        }
        let c_artist = candidate_rec
            .get("artist-credit")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .and_then(|first| first.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("");
        if !rec_artist_norm.is_empty() && normalize_text(c_artist) != rec_artist_norm {
            continue;
        }
        source_recordings.push(candidate_rec);
    }

    let mut seen_releases = std::collections::HashSet::<(String, Option<i64>, Option<i64>)>::new();
    let mut release_options: Vec<ReleaseOptionInternal> = Vec::new();

    for src_rec in source_recordings {
        let Some(releases) = src_rec.get("releases").and_then(Value::as_array) else {
            continue;
        };
        for rel in releases {
            let Some(rid) = rel.get("id").and_then(Value::as_str).map(str::to_string) else {
                continue;
            };
            let title = rel
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&track.album)
                .to_string();
            if title.is_empty() {
                continue;
            }
            let rg = rel.get("release-group");
            let rg_id = rg
                .and_then(|g| g.get("id"))
                .and_then(Value::as_str)
                .map(str::to_string);
            let primary_type = rg
                .and_then(|g| g.get("primary-type"))
                .and_then(Value::as_str)
                .map(str::to_string);
            let secondary_types: Vec<String> = rg
                .and_then(|g| g.get("secondary-types"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();

            let rel_artist = rel
                .get("artist-credit")
                .and_then(Value::as_array)
                .map(|arr| {
                    let mut joined = String::new();
                    for item in arr {
                        if let Some(name) = item.get("name").and_then(Value::as_str) {
                            joined.push_str(name);
                            if let Some(jp) = item.get("joinphrase").and_then(Value::as_str) {
                                joined.push_str(jp);
                            }
                        }
                    }
                    joined.trim().to_string()
                })
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| rec_artist.clone());

            let rel_artist_norm = normalize_text(&rel_artist);
            let is_various = matches!(
                rel_artist_norm.as_str(),
                "various artists" | "varios artistas"
            );
            let is_secondary = is_various
                || secondary_types.iter().any(|s| {
                    matches!(
                        s.to_ascii_lowercase().as_str(),
                        "compilation"
                            | "live"
                            | "remix"
                            | "soundtrack"
                            | "demo"
                            | "dj-mix"
                            | "spokenword"
                            | "interview"
                            | "audio drama"
                            | "audiobook"
                    )
                });
            let status_str = rel.get("status").and_then(Value::as_str).unwrap_or("");
            let is_non_official = !status_str.is_empty() && !status_str.eq_ignore_ascii_case("official");
            let is_compilation = is_secondary || is_non_official;
            let is_own_artist = !is_various
                && ((!rec_artist_norm.is_empty() && rel_artist_norm == rec_artist_norm)
                    || (!track_artist_norm.is_empty() && rel_artist_norm == track_artist_norm));

            let year = rel
                .get("date")
                .and_then(Value::as_str)
                .and_then(|d| d.get(0..4))
                .and_then(|y| y.parse::<i64>().ok());

            let first_medium = rel
                .get("media")
                .and_then(Value::as_array)
                .and_then(|m| m.first());
            let track_number = first_medium
                .and_then(|m| m.get("track"))
                .and_then(Value::as_array)
                .and_then(|t| t.first())
                .and_then(|t| {
                    t.get("number")
                        .and_then(Value::as_str)
                        .and_then(|n| n.parse::<i64>().ok())
                        .or_else(|| t.get("position").and_then(Value::as_i64))
                });
            let disc_number = first_medium
                .and_then(|m| m.get("position"))
                .and_then(Value::as_i64);

            let dedupe_key = (
                rg_id.clone().unwrap_or_else(|| rid.clone()),
                track_number,
                disc_number,
            );
            if !seen_releases.insert(dedupe_key) {
                continue;
            }

            let cover_url = rg_id
                .as_ref()
                .map(|g| format!("https://coverartarchive.org/release-group/{g}/front-1200"))
                .unwrap_or_else(|| format!("https://coverartarchive.org/release/{rid}/front-1200"));

            release_options.push(ReleaseOptionInternal {
                release_id: rid,
                release_group_id: rg_id,
                title,
                album_artist: rel_artist,
                year,
                primary_type,
                secondary_types,
                is_various,
                is_compilation,
                is_own_artist,
                track_number,
                disc_number,
                cover_url,
            });
        }
    }

    let track_album_norm = normalize_text(&track.album);
    release_options.sort_by(|a, b| {
        let tier = |r: &ReleaseOptionInternal| -> u8 {
            if r.is_own_artist && !r.is_compilation {
                match r.primary_type.as_deref().map(str::to_ascii_lowercase).as_deref() {
                    Some("album") => 0,
                    Some("ep") => 1,
                    Some("single") => 2,
                    _ => 3,
                }
            } else if !r.is_compilation && !r.is_various {
                4
            } else {
                5
            }
        };
        let album_match = |r: &ReleaseOptionInternal| -> u8 {
            u8::from(!track_album_norm.is_empty() && normalize_text(&r.title) == track_album_norm)
        };
        tier(a)
            .cmp(&tier(b))
            .then_with(|| album_match(b).cmp(&album_match(a)))
            .then_with(|| a.year.unwrap_or(9999).cmp(&b.year.unwrap_or(9999)))
            .then_with(|| a.disc_number.unwrap_or(99).cmp(&b.disc_number.unwrap_or(99)))
            .then_with(|| a.track_number.unwrap_or(999).cmp(&b.track_number.unwrap_or(999)))
            .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
    });

    let auto_release = release_options.iter().find(|r| !r.is_compilation);
    let selected_release_id = auto_release.map(|r| r.release_id.clone());
    let release_id = auto_release.map(|r| r.release_id.clone());
    let release_group_id = auto_release.and_then(|r| r.release_group_id.clone());
    let rec_album = auto_release
        .map(|r| r.title.clone())
        .unwrap_or_else(|| track.album.clone());
    let rec_album_artist = auto_release
        .map(|r| r.album_artist.clone())
        .unwrap_or_else(|| {
            if track.album_artist.is_empty() {
                rec_artist.clone()
            } else {
                track.album_artist.clone()
            }
        });
    let rec_year = auto_release.and_then(|r| r.year).or(track.year);
    let track_number = auto_release.and_then(|r| r.track_number).or(track.track_number);
    let disc_number = auto_release.and_then(|r| r.disc_number).or(track.disc_number);
    let cover_ref = if !track.has_cover {
        auto_release.map(|r| r.cover_url.clone())
    } else {
        None
    };

    let release_options_json: Vec<Value> = release_options
        .iter()
        .map(|r| {
            serde_json::json!({
                "releaseId": r.release_id,
                "releaseGroupId": r.release_group_id,
                "title": r.title,
                "albumArtist": r.album_artist,
                "year": r.year,
                "primaryType": r.primary_type,
                "secondaryTypes": r.secondary_types,
                "isCompilation": r.is_compilation,
                "isOwnArtist": r.is_own_artist,
                "trackNumber": r.track_number,
                "discNumber": r.disc_number,
                "coverUrl": r.cover_url,
            })
        })
        .collect();

    let after = serde_json::json!({
        "title": rec_title,
        "artist": rec_artist,
        "albumArtist": rec_album_artist,
        "album": rec_album,
        "year": rec_year,
        "trackNumber": track_number,
        "discNumber": disc_number,
    });

    let mut patch = serde_json::json!({
        "title": rec_title,
        "artist": rec_artist,
        "albumArtist": rec_album_artist,
        "album": rec_album,
        "year": rec_year,
        "trackNumber": track_number,
        "discNumber": disc_number,
    });
    if let Some(ref c) = cover_ref {
        patch["coverRef"] = Value::String(c.clone());
    }

    let title_similarity_pct = (best_title_sim * 100.0).round() as i64;
    serde_json::json!({
        "matched": true,
        "releaseGroupId": release_group_id,
        "releaseId": release_id,
        "recordingId": recording_id,
        "selectedReleaseId": selected_release_id,
        "releaseOptions": release_options_json,
        "confidence": if best_score >= 0.85 { "high" } else { "medium" },
        "attempted": {
            "album_searched": if track.album.trim().is_empty() { Value::Null } else { Value::String(track.album.clone()) },
            "album_used": auto_release.map(|r| Value::String(r.title.clone())).unwrap_or(Value::Null),
            "title_similarity": title_similarity_pct,
            "local_duration_ms": local_ms,
            "catalog_duration_ms": best_catalog_ms,
            "similar_tracks_found": similar_tracks_found,
        },
        "before": before,
        "after": after,
        "patch": patch,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn candidate(id: &str, title: &str, artist: &str, duration: Option<u32>) -> SearchCandidate {
        SearchCandidate {
            candidate_id: id.into(),
            title: title.into(),
            artist: artist.into(),
            duration_sec: duration,
            is_topic: is_topic_channel(artist),
        }
    }

    #[test]
    fn candidate_scorer_covers_duration_ties_bonuses_penalties_and_threshold() {
        assert!(score_search_candidates(
            "Song",
            "Artist",
            Some(100),
            &[candidate("ok", "Song", "Artist", Some(103))],
            0.5
        )
        .is_some());
        assert!(score_search_candidates(
            "Song",
            "Artist",
            Some(100),
            &[candidate("bad", "Song", "Artist", Some(104))],
            0.0
        )
        .is_none());
        let tied = [
            candidate("z", "Song", "Artist", None),
            candidate("a", "Song", "Artist", None),
        ];
        assert_eq!(
            score_search_candidates("Song", "Artist", None, &tied, 0.0)
                .unwrap()
                .0
                .candidate_id,
            "a"
        );
        let plain = score_search_candidates(
            "Song",
            "Artist",
            None,
            &[candidate("p", "Song", "Artist Band", None)],
            0.0,
        )
        .unwrap()
        .1;
        let official = score_search_candidates(
            "Song",
            "Artist",
            None,
            &[candidate(
                "o",
                "Song - Official Artist Channel",
                "Artist Band",
                None,
            )],
            0.0,
        )
        .unwrap()
        .1;
        let topic = score_search_candidates(
            "Song",
            "Artist",
            None,
            &[candidate("t", "Song - Topic", "Artist Band", None)],
            0.0,
        )
        .unwrap()
        .1;
        let live = score_search_candidates(
            "Song Live",
            "Artist",
            None,
            &[candidate("l", "Song Live", "Artist", None)],
            0.0,
        )
        .unwrap()
        .1;
        assert!((official - plain - 0.08).abs() < 1e-9 && (topic - plain - 0.08).abs() < 1e-9);
        let penalized = score_search_candidates(
            "Song",
            "Artist",
            None,
            &[candidate("e", "Song Live", "Artist", None)],
            0.0,
        )
        .unwrap()
        .1;
        assert!(live > penalized);
        assert!(score_search_candidates(
            "Song",
            "Artist",
            None,
            &[candidate("x", "Other", "Else", None)],
            0.99
        )
        .is_none());
    }

    #[test]
    fn extracts_youtube_playlist_from_stream_for_free_relations() {
        let rels = vec![
            serde_json::json!({
                "type": "free streaming",
                "url": { "resource": "https://open.spotify.com/album/1TGVYEYICRGYuy9syckm48" }
            }),
            serde_json::json!({
                "type": "free streaming",
                "url": { "resource": "https://music.youtube.com/playlist?list=OLAK5uy_nRoXVbHdkrvEtwwW_jh1LzXAKOaEoseXw" }
            }),
        ];
        assert_eq!(
            extract_youtube_playlist_url(&rels).as_deref(),
            Some(
                "https://music.youtube.com/playlist?list=OLAK5uy_nRoXVbHdkrvEtwwW_jh1LzXAKOaEoseXw"
            )
        );
    }

    #[test]
    fn applies_track_selection_include_exclude_and_range() {
        let tracks: Vec<AlbumTrackItem> = (1..=5)
            .map(|p| AlbumTrackItem {
                position: p,
                title: format!("Track {p}"),
                artist: "Artist".into(),
                duration_sec: Some(200),
                recording_id: None,
            })
            .collect();

        let sel = apply_track_selection(&tracks, None, Some(&[3]), Some((2, 4)));
        let positions: Vec<usize> = sel.into_iter().map(|t| t.position).collect();
        assert_eq!(positions, vec![2, 4]);
    }

    #[test]
    fn strips_video_suffixes_and_caches_in_sqlite() {
        assert_eq!(
            strip_video_suffixes("ABC feat. Sophia Black (Official Music Video)"),
            "ABC"
        );
        assert_eq!(strip_video_suffixes("ABC feat. Sophia Black"), "ABC");
        let db = Database::open_in_memory().expect("db");
        db.set_album_cache("k1", r#"{"ok":true}"#, 100, 200)
            .expect("set cache");
        assert!(db.get_album_cache("k1", 150).unwrap().is_some());
        assert!(db.get_album_cache("k1", 250).unwrap().is_none());
    }

    #[test]
    fn builds_musicbrainz_suggestion_and_detects_duration_mismatch() {
        let track = crate::db::TrackRecord {
            id: "t1".into(),
            path: "/m/less_i_know.m4a".into(),
            title: "The Less I Know the Better".into(),
            artist: "Tame Impala".into(),
            album: "".into(),
            album_artist: "".into(),
            track_number: None,
            disc_number: None,
            year: None,
            genre: "".into(),
            labels: vec![],
            duration_sec: 216,
            bitrate_kbps: 256,
            codec: "m4a".into(),
            file_size_bytes: 1024,
            has_cover: false,
            fingerprint: None,
            is_live: false,
            status: "present".into(),
            created_at: 0,
        };
        let before = serde_json::json!({
            "title": track.title,
            "artist": track.artist,
            "albumArtist": track.album_artist,
            "album": track.album,
            "year": track.year,
            "trackNumber": track.track_number,
            "discNumber": track.disc_number,
            "hasCover": track.has_cover,
        });
        let ok_json = serde_json::json!({
            "recordings": [{
                "id": "rec-1",
                "score": 100,
                "title": "The Less I Know the Better",
                "length": 216000,
                "artist-credit": [{ "name": "Tame Impala" }],
                "releases": [{
                    "id": "rel-1",
                    "title": "Currents",
                    "date": "2015-07-17",
                    "release-group": { "id": "rg-1" },
                    "media": [{ "position": 1, "track": [{ "number": "7" }] }]
                }]
            }]
        });
        let suggestion = build_recording_suggestion_from_json(&ok_json, &track, &before);
        assert_eq!(suggestion["matched"], true);
        assert_eq!(suggestion["patch"]["album"], "Currents");
        assert_eq!(suggestion["patch"]["year"], 2015);
        assert_eq!(suggestion["patch"]["trackNumber"], 7);
        assert_eq!(
            suggestion["patch"]["coverRef"],
            "https://coverartarchive.org/release-group/rg-1/front-1200"
        );

        let within_30s_json = serde_json::json!({
            "recordings": [{
                "id": "rec-25s",
                "score": 95,
                "title": "The Less I Know the Better",
                "length": 241000,
                "artist-credit": [{ "name": "Tame Impala" }],
                "releases": [{
                    "id": "rel-1",
                    "title": "Currents",
                    "date": "2015-07-17",
                    "release-group": { "id": "rg-1" },
                    "media": [{ "position": 1, "track": [{ "number": "7" }] }]
                }]
            }]
        });
        let within_30s = build_recording_suggestion_from_json(&within_30s_json, &track, &before);
        assert_eq!(within_30s["matched"], true, "25s difference should match within 30s limit");

        let mismatch_json = serde_json::json!({
            "recordings": [{
                "id": "rec-2",
                "score": 95,
                "title": "The Less I Know the Better",
                "length": 252000
            }]
        });
        let mismatch = build_recording_suggestion_from_json(&mismatch_json, &track, &before);
        assert_eq!(mismatch["matched"], false);
        assert_eq!(mismatch["failure"]["reason"], "duration_mismatch");
        assert_eq!(parse_http_status_code("MusicBrainz HTTP 503"), Some(503));

        let (ct, ca) = clean_musicbrainz_query_parts(
            "02. Baco Exu do Blues - Queima Minha Pele (Official Audio)",
            "Baco Exu do Blues - Topic",
        );
        assert_eq!(ct, "Queima Minha Pele");
        assert_eq!(ca, "Baco Exu do Blues");
    }

    async fn spawn_mock_mb_server(responses: Vec<&'static str>) -> (String, Arc<std::sync::atomic::AtomicUsize>) {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind mock server");
        let addr = listener.local_addr().expect("local addr");
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = hits.clone();

        tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let idx = hits_clone.fetch_add(1, Ordering::SeqCst);
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf).await;
                let body = responses.get(idx).copied().unwrap_or(r#"{"recordings":[]}"#);
                let reply = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(reply.as_bytes()).await;
            }
        });

        (format!("http://{addr}"), hits)
    }

    #[tokio::test]
    async fn suggest_track_metadata_retries_after_empty_response_and_supports_force_refresh() {
        use std::sync::atomic::Ordering;

        let matched_body = r#"{"recordings":[{"id":"rec-1","score":100,"title":"Let It Happen","length":467000,"artist-credit":[{"name":"Tame Impala"}],"releases":[{"id":"rel-1","title":"Currents","date":"2015-07-17","release-group":{"id":"rg-1"},"media":[{"position":1,"track":[{"number":"1"}]}]}]}]}"#;
        let mismatch_body = r#"{"recordings":[{"id":"rec-wrong","score":20,"title":"Completely Different","length":100000}]}"#;
        let empty_body = r#"{"recordings":[]}"#;

        let (base_url, hits) =
            spawn_mock_mb_server(vec![empty_body, empty_body, matched_body]).await;
        let client = MusicBrainzClient::with_base_url_for_test(base_url);
        let db = Database::open_in_memory().expect("in-memory db");
        let track = crate::db::TrackRecord {
            id: "t-retry".into(),
            path: "/m/let_it_happen.m4a".into(),
            title: "Let It Happen".into(),
            artist: "Tame Impala".into(),
            album: "".into(),
            album_artist: "".into(),
            track_number: None,
            disc_number: None,
            year: None,
            genre: "".into(),
            labels: vec![],
            duration_sec: 467,
            bitrate_kbps: 256,
            codec: "m4a".into(),
            file_size_bytes: 1024,
            has_cover: false,
            fingerprint: None,
            is_live: false,
            status: "present".into(),
            created_at: 0,
        };

        // Call 1 returns empty recordings (primary + title fallback = 2 requests) -> no_track_match
        let first = client.suggest_track_metadata(Some(&db), &track).await;
        assert_eq!(first["matched"], false);
        assert_eq!(hits.load(Ordering::SeqCst), 2);

        // Call 2 MUST NOT replay cached empty response; must hit server again and match
        let second = client.suggest_track_metadata(Some(&db), &track).await;
        assert_eq!(second["matched"], true, "retry after empty response should hit API and match");
        assert!(hits.load(Ordering::SeqCst) >= 3);

        // Force-refresh bypasses cached non-empty mismatch
        let (base_url2, hits2) =
            spawn_mock_mb_server(vec![mismatch_body, matched_body]).await;
        let client2 = MusicBrainzClient::with_base_url_for_test(base_url2);
        let db2 = Database::open_in_memory().expect("in-memory db 2");
        let miss = client2
            .suggest_track_metadata_with_options(Some(&db2), &track, false)
            .await;
        assert_eq!(miss["matched"], false);
        assert_eq!(hits2.load(Ordering::SeqCst), 1);

        let refreshed = client2
            .suggest_track_metadata_with_options(Some(&db2), &track, true)
            .await;
        assert_eq!(refreshed["matched"], true);
        assert_eq!(hits2.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn ranks_own_artist_releases_before_compilations_and_never_auto_selects_compilation() {
        let track = crate::db::TrackRecord {
            id: "t-comp".into(),
            path: "/m/blow_your_mind.m4a".into(),
            title: "Blow Your Mind (Mwah)".into(),
            artist: "Dua Lipa".into(),
            album: "".into(),
            album_artist: "".into(),
            track_number: None,
            disc_number: None,
            year: None,
            genre: "".into(),
            labels: vec![],
            duration_sec: 178,
            bitrate_kbps: 256,
            codec: "m4a".into(),
            file_size_bytes: 1024,
            has_cover: false,
            fingerprint: None,
            is_live: false,
            status: "present".into(),
            created_at: 0,
        };
        let before = serde_json::json!({
            "title": track.title,
            "artist": track.artist,
            "albumArtist": "",
            "album": "",
            "year": null,
            "trackNumber": null,
            "discNumber": null,
            "hasCover": false,
        });

        // Compilation appears FIRST in MusicBrainz response, studio Album second
        let json = serde_json::json!({
            "recordings": [{
                "id": "rec-bym",
                "score": 100,
                "title": "Blow Your Mind (Mwah)",
                "length": 178000,
                "artist-credit": [{"name": "Dua Lipa"}],
                "releases": [
                    {
                        "id": "rel-comp",
                        "title": "Hit's Winter!",
                        "date": "2017-01-01",
                        "artist-credit": [{"name": "Various Artists"}],
                        "release-group": {"id": "rg-comp", "primary-type": "Album", "secondary-types": ["Compilation"]},
                        "media": [{"position": 1, "track": [{"number": "12"}]}]
                    },
                    {
                        "id": "rel-single",
                        "title": "Blow Your Mind (Mwah)",
                        "date": "2016-08-26",
                        "artist-credit": [{"name": "Dua Lipa"}],
                        "release-group": {"id": "rg-single", "primary-type": "Single", "secondary-types": []},
                        "media": [{"position": 1, "track": [{"number": "1"}]}]
                    },
                    {
                        "id": "rel-album",
                        "title": "Dua Lipa",
                        "date": "2017-06-02",
                        "artist-credit": [{"name": "Dua Lipa"}],
                        "release-group": {"id": "rg-album", "primary-type": "Album", "secondary-types": []},
                        "media": [{"position": 1, "track": [{"number": "10"}]}]
                    }
                ]
            }]
        });

        let out = build_recording_suggestion_from_json(&json, &track, &before);
        assert_eq!(out["matched"], true);
        assert_eq!(out["selectedReleaseId"], "rel-album");
        assert_eq!(out["patch"]["album"], "Dua Lipa");
        assert_eq!(out["attempted"]["title_similarity"], 100);
        let opts = out["releaseOptions"].as_array().expect("releaseOptions");
        assert_eq!(opts.len(), 3);
        assert_eq!(opts[0]["releaseId"], "rel-album");
        assert_eq!(opts[1]["releaseId"], "rel-single");
        assert_eq!(opts[2]["releaseId"], "rel-comp");
        assert_eq!(opts[2]["isCompilation"], true);

        // When ONLY compilations exist, never auto-select one
        let comp_only = serde_json::json!({
            "recordings": [{
                "id": "rec-bym",
                "score": 100,
                "title": "Blow Your Mind (Mwah)",
                "length": 178000,
                "artist-credit": [{"name": "Dua Lipa"}],
                "releases": [
                    {
                        "id": "rel-comp",
                        "title": "Hit's Winter!",
                        "date": "2017-01-01",
                        "artist-credit": [{"name": "Various Artists"}],
                        "release-group": {"id": "rg-comp", "primary-type": "Album", "secondary-types": ["Compilation"]},
                        "media": [{"position": 1, "track": [{"number": "12"}]}]
                    }
                ]
            }]
        });
        let comp_out = build_recording_suggestion_from_json(&comp_only, &track, &before);
        assert_eq!(comp_out["matched"], true);
        assert!(comp_out["selectedReleaseId"].is_null());
        assert_eq!(comp_out["patch"]["album"], "");
        assert_eq!(comp_out["releaseOptions"].as_array().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn search_albums_am_arctic_monkeys_ranks_studio_album_first() {
        let artist_resp = r#"{"artists":[{"id":"art-arctic","name":"Arctic Monkeys","disambiguation":"","score":100}]}"#;
        let discography_resp = r#"{"release-groups":[
            {"id":"rg-live","title":"Live at the Royal Albert Hall","primary-type":"Album","secondary-types":["Live"],"first-release-date":"2020-12-04","artist-credit":[{"name":"Arctic Monkeys"}]},
            {"id":"rg-single","title":"R U Mine?","primary-type":"Single","secondary-types":[],"first-release-date":"2012-02-27","artist-credit":[{"name":"Arctic Monkeys"}]},
            {"id":"rg-am","title":"AM","primary-type":"Album","secondary-types":[],"first-release-date":"2013-09-09","artist-credit":[{"name":"Arctic Monkeys"}]}
        ]}"#;
        let (base_url, _hits) = spawn_mock_mb_server(vec![artist_resp, discography_resp]).await;
        let client = MusicBrainzClient::with_base_url_for_test(base_url);
        let results = client
            .search_albums(None, "AM", Some("Arctic Monkeys"), 8)
            .await
            .expect("search_albums");
        assert!(!results.is_empty(), "expected AM to be found");
        assert_eq!(results[0].release_group_id, "rg-am");
        assert_eq!(results[0].title, "AM");
        assert_eq!(results[0].artist, "Arctic Monkeys");
    }

    #[tokio::test]
    async fn search_albums_unsplit_am_arctic_monkeys_and_hyphen_variants() {
        let variants = build_unsplit_album_query_fallbacks("AM - Arctic Monkeys");
        assert_eq!(variants[0], ("AM".to_string(), "Arctic Monkeys".to_string()));
        assert_eq!(variants[1], ("Arctic Monkeys".to_string(), "AM".to_string()));

        let space_variants = build_unsplit_album_query_fallbacks("AM Arctic Monkeys");
        assert!(space_variants.contains(&("AM".to_string(), "Arctic Monkeys".to_string())));

        let empty_exact = r#"{"release-groups":[]}"#;
        let empty_fuzzy = r#"{"release-groups":[]}"#;
        let unsplit_hit = r#"{"release-groups":[
            {"id":"rg-am","title":"AM","primary-type":"Album","secondary-types":[],"first-release-date":"2013-09-09","artist-credit":[{"name":"Arctic Monkeys"}]}
        ]}"#;
        let (base_url, _hits) = spawn_mock_mb_server(vec![empty_exact, empty_fuzzy, unsplit_hit]).await;
        let client = MusicBrainzClient::with_base_url_for_test(base_url);
        let outcome = client
            .search_albums_detailed(None, "AM Arctic Monkeys", None, 8, Duration::from_secs(5))
            .await
            .expect("search_albums_detailed unsplit");
        assert!(!outcome.candidates.is_empty(), "expected AM to be found via unsplit fallback");
        assert_eq!(outcome.candidates[0].release_group_id, "rg-am");
        assert_eq!(outcome.candidates[0].title, "AM");
        assert_eq!(outcome.candidates[0].artist, "Arctic Monkeys");
    }

    #[tokio::test]
    async fn search_albums_way_foward_typo_returns_way_forward_and_suggestion() {
        let empty_exact = r#"{"release-groups":[]}"#;
        let fuzzy_resp = r#"{"release-groups":[
            {"id":"rg-wf","title":"Way Forward","primary-type":"Album","secondary-types":[],"first-release-date":"2023-01-01","artist-credit":[{"name":"Distant"}]}
        ]}"#;
        let (base_url, _hits) = spawn_mock_mb_server(vec![empty_exact, fuzzy_resp]).await;
        let client = MusicBrainzClient::with_base_url_for_test(base_url);
        let outcome = client
            .search_albums_detailed(None, "Way foward", None, 8, Duration::from_secs(5))
            .await
            .expect("search_albums_detailed");
        assert!(!outcome.candidates.is_empty(), "expected fuzzy match for Way foward");
        assert_eq!(outcome.candidates[0].title, "Way Forward");
        assert_eq!(outcome.suggested_query.as_deref(), Some("Way Forward"));
    }

    #[tokio::test]
    async fn search_albums_detailed_respects_deadline_and_returns_partial() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let mut req_idx = 0usize;
            while let Ok((mut stream, _)) = listener.accept().await {
                req_idx += 1;
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf).await;
                if req_idx == 1 {
                    let body = r#"{"release-groups":[{"id":"rg-partial","title":"Way Forward Remix","primary-type":"Album","secondary-types":[],"first-release-date":"2023-01-01","artist-credit":[{"name":"Distant"}]}]}"#;
                    let reply = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(reply.as_bytes()).await;
                } else {
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    let body = r#"{"release-groups":[]}"#;
                    let reply = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(reply.as_bytes()).await;
                }
            }
        });

        let client = MusicBrainzClient::with_base_url_for_test(format!("http://{addr}"));
        let started = Instant::now();
        let outcome = client
            .search_albums_detailed(None, "Way foward", None, 8, Duration::from_millis(250))
            .await
            .expect("should return partial on deadline");
        assert!(started.elapsed() < Duration::from_secs(1));
        assert!(outcome.timed_out);
        assert!(outcome.partial);
        assert_eq!(outcome.candidates.len(), 1);
        assert_eq!(outcome.candidates[0].release_group_id, "rg-partial");
    }

    #[tokio::test]
    async fn get_album_tracks_detailed_ranks_standard_official_and_handles_zero_editions() {
        let releases_resp = r#"{"releases":[
            {"id":"rel-deluxe","title":"AM (Deluxe Edition)","status":"Official","date":"2013-09-09","country":"GB","artist-credit":[{"name":"Arctic Monkeys"}],"media":[{"tracks":[{"position":1,"title":"Do I Wanna Know?","length":272000,"recording":{"id":"rec-1"}},{"position":2,"title":"Bonus Track","length":180000,"recording":{"id":"rec-b"}}]}]},
            {"id":"rel-std","title":"AM","status":"Official","date":"2013-09-09","country":"GB","artist-credit":[{"name":"Arctic Monkeys"}],"media":[{"tracks":[{"position":1,"title":"Do I Wanna Know?","length":272000,"recording":{"id":"rec-1"}}]}]}
        ]}"#;
        let empty_resp = r#"{"releases":[]}"#;
        let (base_url, _hits) = spawn_mock_mb_server(vec![releases_resp, empty_resp]).await;
        let client = MusicBrainzClient::with_base_url_for_test(base_url);

        let out = client
            .get_album_tracks_detailed(None, "rg-am", None)
            .await
            .expect("detailed tracks");
        assert_eq!(out.editions.len(), 2);
        assert_eq!(out.release_id, "rel-std");
        assert!(out.editions[0].is_standard);
        assert_eq!(out.tracks.len(), 1);

        let empty_out = client
            .get_album_tracks_detailed(None, "rg-empty", None)
            .await
            .expect("empty editions should not error");
        assert!(empty_out.editions.is_empty());
        assert!(empty_out.tracks.is_empty());
    }

    #[tokio::test]
    async fn get_album_tracks_detailed_falls_back_when_preferred_edition_is_empty_and_resolves_release_id_in_rg_field() {
        // (b) Preferred edition has 0 tracks -> must fall back to standard edition with tracks and set fallback_edition_used = true
        let releases_with_empty_pref = r#"{"releases":[
            {"id":"rel-empty","title":"AM","status":"Official","date":"2013-09-09","country":"GB","artist-credit":[{"name":"Arctic Monkeys"}],"media":[]},
            {"id":"rel-valid","title":"AM","status":"Official","date":"2013-09-09","country":"GB","artist-credit":[{"name":"Arctic Monkeys"}],"media":[{"tracks":[{"position":1,"title":"Do I Wanna Know?","length":272000,"recording":{"id":"rec-1"}}]}]}
        ]}"#;
        let (base_url_b, _hits_b) = spawn_mock_mb_server(vec![releases_with_empty_pref]).await;
        let client_b = MusicBrainzClient::with_base_url_for_test(base_url_b);
        let out_b = client_b
            .get_album_tracks_detailed(None, "rg-am", Some("rel-empty"))
            .await
            .expect("fallback edition");
        assert_eq!(out_b.release_id, "rel-valid");
        assert!(out_b.fallback_edition_used, "must mark fallback_edition_used when preferred release had no tracks");
        assert_eq!(out_b.tracks.len(), 1);

        // (c) A release_id mistakenly passed inside release_group_id -> must resolve via /release/{id}
        let empty_rg_resp = r#"{"releases":[]}"#;
        let single_release_resp = r#"{"id":"rel-direct","title":"AM","status":"Official","date":"2013-09-09","country":"GB","artist-credit":[{"name":"Arctic Monkeys"}],"release-group":{"id":"rg-real"},"media":[{"tracks":[{"position":1,"title":"R U Mine?","length":201000,"recording":{"id":"rec-2"}}]}]}"#;
        let (base_url_c, hits_c) = spawn_mock_mb_server(vec![empty_rg_resp, single_release_resp]).await;
        let client_c = MusicBrainzClient::with_base_url_for_test(base_url_c);
        let out_c = client_c
            .get_album_tracks_detailed(None, "rel-direct", None)
            .await
            .expect("resolve release_id passed in release_group_id");
        assert_eq!(out_c.release_id, "rel-direct");
        assert_eq!(out_c.tracks.len(), 1);
        assert_eq!(out_c.tracks[0].title, "R U Mine?");
        assert!(hits_c.load(std::sync::atomic::Ordering::SeqCst) >= 2);
    }

    #[tokio::test]
    async fn prioritizes_standard_12_track_am_edition_over_14_track_bonus_and_japan_editions() {
        let mk_tracks = |count: usize| -> String {
            (1..=count)
                .map(|i| {
                    format!(
                        r#"{{"position":{i},"title":"Track {i}","length":210000,"recording":{{"id":"rec-{i}"}}}}"#
                    )
                })
                .collect::<Vec<_>>()
                .join(",")
        };
        let t12 = mk_tracks(12);
        let t14 = mk_tracks(14);
        let releases_resp = format!(
            r#"{{"releases":[
                {{"id":"rel-deluxe-14","title":"AM (Deluxe Edition)","status":"Official","date":"2013-09-09","country":"GB","disambiguation":"","artist-credit":[{{"name":"Arctic Monkeys"}}],"media":[{{"tracks":[{t14}]}}]}},
                {{"id":"rel-japan-14","title":"AM","status":"Official","date":"2013-09-04","country":"JP","disambiguation":"Japan","artist-credit":[{{"name":"Arctic Monkeys"}}],"media":[{{"tracks":[{t14}]}}]}},
                {{"id":"rel-unlabeled-bonus-14","title":"AM","status":"Official","date":"2013-09-09","country":"XW","disambiguation":"","artist-credit":[{{"name":"Arctic Monkeys"}}],"media":[{{"tracks":[{t14}]}}]}},
                {{"id":"rel-std-gb-12","title":"AM","status":"Official","date":"2013-09-09","country":"GB","disambiguation":"","artist-credit":[{{"name":"Arctic Monkeys"}}],"media":[{{"tracks":[{t12}]}}]}},
                {{"id":"rel-std-us-12","title":"AM","status":"Official","date":"2013-09-10","country":"US","disambiguation":"","artist-credit":[{{"name":"Arctic Monkeys"}}],"media":[{{"tracks":[{t12}]}}]}}
            ]}}"#
        );
        let leaked: &'static str = Box::leak(releases_resp.into_boxed_str());
        let (base_url, _hits) = spawn_mock_mb_server(vec![leaked]).await;
        let client = MusicBrainzClient::with_base_url_for_test(base_url);
        let out = client
            .get_album_tracks_detailed(None, "rg-am-12", None)
            .await
            .expect("am editions");
        assert_eq!(out.editions.len(), 5);
        assert_eq!(out.tracks.len(), 12, "must pick 12-track standard AM over 14-track bonus/japan/deluxe");
        assert!(out.editions[0].is_standard);
        assert_eq!(out.editions[0].track_count, 12);
        let japan = out.editions.iter().find(|e| e.release_id == "rel-japan-14").unwrap();
        assert!(!japan.is_standard, "Japan bonus edition must not be marked is_standard");
        let deluxe = out.editions.iter().find(|e| e.release_id == "rel-deluxe-14").unwrap();
        assert!(!deluxe.is_standard, "Deluxe edition must not be marked is_standard");
    }

    #[test]
    fn match_track_sources_handles_duration_word_boundaries_official_audio_and_low_confidence() {
        let cand = |id: &str, title: &str, artist: &str, dur: Option<u32>| SearchCandidate {
            candidate_id: id.into(),
            title: title.into(),
            artist: artist.into(),
            duration_sec: dur,
            is_topic: is_topic_channel(artist),
        };

        // 1. Duration delta 8s (previously killed by 3s cliff) + "- Topic" + accents/punctuation
        let res1 = match_track_sources(
            "Café & Açúcar",
            "Artista Exemplo",
            Some(200),
            &[
                cand("c-live", "Café & Açúcar (Ao Vivo)", "Artista Exemplo", Some(200)),
                cand("c-topic", "Cafe e Acucar (Official Audio)", "Artista Exemplo - Topic", Some(208)),
            ],
            false,
        );
        assert_eq!(res1.status, TrackMatchStatus::Found);
        assert_eq!(res1.chosen.as_ref().unwrap().candidate.candidate_id, "c-topic");

        // 2. Word boundary: "Alive" must NOT be penalized as "live"
        let res2 = match_track_sources(
            "Alive",
            "Pearl Jam",
            Some(340),
            &[
                cand("c-karaoke", "Pearl Jam - Alive (Karaoke Version)", "Karaoke", Some(340)),
                cand("c-ok", "Pearl Jam - Alive [Official Audio]", "Pearl Jam - Topic", Some(342)),
            ],
            false,
        );
        assert_eq!(res2.status, TrackMatchStatus::Found);
        assert_eq!(res2.chosen.as_ref().unwrap().candidate.candidate_id, "c-ok");

        // 3. Slowed / cover / live penalized -> low_confidence when only weak match exists
        let res3 = match_track_sources(
            "Do I Wanna Know?",
            "Arctic Monkeys",
            Some(272),
            &[cand("c-slowed", "Do I Wanna Know? (Slowed + Reverb)", "Random", Some(310))],
            false,
        );
        assert_eq!(res3.status, TrackMatchStatus::LowConfidence);
        assert!(res3.chosen.is_none());
        assert_eq!(res3.alternatives.len(), 1);
    }

    #[test]
    fn analyze_album_against_library_matches_by_id_then_metadata_and_flags_possible_duplicates() {
        let mk_lib = |id: &str, title: &str, artist: &str, dur: i64| crate::db::TrackRecord {
            id: id.into(),
            path: format!("/m/{id}.m4a"),
            title: title.into(),
            artist: artist.into(),
            album: "AM".into(),
            album_artist: "Arctic Monkeys".into(),
            track_number: None,
            disc_number: None,
            year: Some(2013),
            genre: "".into(),
            labels: vec![],
            duration_sec: dur,
            bitrate_kbps: 256,
            codec: "m4a".into(),
            file_size_bytes: 1000,
            has_cover: false,
            fingerprint: None,
            is_live: false,
            status: "present".into(),
            created_at: 0,
        };
        let lib = vec![
            mk_lib("lib-1", "Do I Wanna Know?", "Arctic Monkeys", 272),
            mk_lib("lib-2", "R U Mine? (Live)", "Arctic Monkeys", 260),
        ];
        let mb_tracks = vec![
            AlbumTrackItem { position: 1, title: "Do I Wanna Know?".into(), artist: "Arctic Monkeys".into(), duration_sec: Some(272), recording_id: Some("rec-1".into()) },
            AlbumTrackItem { position: 2, title: "R U Mine?".into(), artist: "Arctic Monkeys".into(), duration_sec: Some(201), recording_id: Some("rec-2".into()) },
            AlbumTrackItem { position: 3, title: "One for the Road".into(), artist: "Arctic Monkeys".into(), duration_sec: Some(206), recording_id: Some("rec-3".into()) },
        ];
        let analysis = analyze_album_against_library(&mb_tracks, &lib, None);
        assert_eq!(analysis.total_count, 3);
        assert_eq!(analysis.have_count, 1);
        assert_eq!(analysis.possible_duplicate_count, 1);
        assert_eq!(analysis.missing_count, 1);
        assert_eq!(analysis.tracks[0].status, AlbumAnalysisTrackStatus::InLibrary);
        assert_eq!(analysis.tracks[1].status, AlbumAnalysisTrackStatus::PossibleDuplicate);
        assert_eq!(analysis.tracks[2].status, AlbumAnalysisTrackStatus::Missing);
    }

    #[test]
    fn do_i_wanna_know_prefers_am_studio_track_1_over_live_track_13() {
        let track = crate::db::TrackRecord {
            id: "t-diwk".into(),
            path: "/m/diwk.m4a".into(),
            title: "Do I Wanna Know?".into(),
            artist: "Arctic Monkeys".into(),
            album: "AM".into(),
            album_artist: "Arctic Monkeys".into(),
            track_number: Some(13),
            disc_number: Some(1),
            year: Some(2013),
            genre: "".into(),
            labels: vec![],
            duration_sec: 272,
            bitrate_kbps: 256,
            codec: "m4a".into(),
            file_size_bytes: 1024,
            has_cover: false,
            fingerprint: None,
            is_live: false,
            status: "present".into(),
            created_at: 0,
        };
        let before = serde_json::json!({
            "title": track.title,
            "artist": track.artist,
            "albumArtist": track.album_artist,
            "album": track.album,
            "year": 2013,
            "trackNumber": 13,
            "discNumber": 1,
            "hasCover": false,
        });
        let json = serde_json::json!({
            "recordings": [{
                "id": "rec-diwk",
                "score": 100,
                "title": "Do I Wanna Know?",
                "length": 272000,
                "artist-credit": [{"name": "Arctic Monkeys"}],
                "releases": [
                    {
                        "id": "rel-live",
                        "title": "Live at the Royal Albert Hall",
                        "status": "Official",
                        "date": "2013-01-01",
                        "artist-credit": [{"name": "Arctic Monkeys"}],
                        "release-group": {"id": "rg-live", "primary-type": "Album", "secondary-types": ["Live"]},
                        "media": [{"position": 1, "track": [{"number": "13"}]}]
                    },
                    {
                        "id": "rel-am",
                        "title": "AM",
                        "status": "Official",
                        "date": "2013-09-09",
                        "artist-credit": [{"name": "Arctic Monkeys"}],
                        "release-group": {"id": "rg-am", "primary-type": "Album", "secondary-types": []},
                        "media": [{"position": 1, "track": [{"number": "1"}]}]
                    }
                ]
            }]
        });
        let out = build_recording_suggestion_from_json(&json, &track, &before);
        assert_eq!(out["selectedReleaseId"], "rel-am");
        assert_eq!(out["patch"]["trackNumber"], 1);
    }

    #[test]
    fn musicbrainz_user_agent_includes_app_name_version_and_contact() {
        let cfg = crate::config::AppConfig::new(
            std::path::PathBuf::from("/tmp/udeck-data"),
            std::path::PathBuf::from("/tmp/udeck-music"),
        );
        assert!(cfg.musicbrainz_user_agent.starts_with("Udeck/"));
        assert!(cfg.musicbrainz_user_agent.contains(env!("CARGO_PKG_VERSION")));
        assert!(
            cfg.musicbrainz_user_agent.contains("https://")
                || cfg.musicbrainz_user_agent.contains("@"),
            "User-Agent must include contact URL or email: {}",
            cfg.musicbrainz_user_agent
        );
    }

    #[tokio::test]
    async fn musicbrainz_global_rate_limit_queue_enforces_1rps_across_clients() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let timestamps = std::sync::Arc::new(std::sync::Mutex::new(Vec::<Instant>::new()));
        let ts_clone = std::sync::Arc::clone(&timestamps);

        tokio::spawn(async move {
            for _ in 0..2 {
                if let Ok((mut stream, _)) = listener.accept().await {
                    let mut buf = [0u8; 2048];
                    let _ = stream.read(&mut buf).await;
                    ts_clone.lock().unwrap().push(Instant::now());
                    let body = r#"{"artists":[]}"#;
                    let reply = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(reply.as_bytes()).await;
                }
            }
        });

        let mut client_a = MusicBrainzClient::new("UdeckTest/1.0 (https://udeck.app)".into(), 60)
            .expect("client a");
        client_a.base_url = format!("http://{addr}");
        client_a.http = Client::builder().no_proxy().timeout(Duration::from_secs(5)).build().unwrap();
        let mut client_b = MusicBrainzClient::new("UdeckTest/1.0 (https://udeck.app)".into(), 60)
            .expect("client b");
        client_b.base_url = format!("http://{addr}");
        client_b.http = Client::builder().no_proxy().timeout(Duration::from_secs(5)).build().unwrap();

        let (res_a, res_b) = tokio::join!(
            client_a.search_artists(None, "Artist A", 1),
            client_b.search_artists(None, "Artist B", 1),
        );
        res_a.expect("res_a");
        res_b.expect("res_b");

        let recorded = timestamps.lock().unwrap();
        assert_eq!(recorded.len(), 2);
        let gap = recorded[1].duration_since(recorded[0]);
        assert!(
            gap >= Duration::from_millis(950),
            "Expected global >= 1 req/s queue across clients, got gap {:?}",
            gap
        );
    }

    #[tokio::test]
    async fn musicbrainz_503_retries_up_to_3_times_4_attempts_and_respects_retry_after() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let attempts = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let attempts_clone = std::sync::Arc::clone(&attempts);
        let seen_ua = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
        let seen_ua_clone = std::sync::Arc::clone(&seen_ua);

        tokio::spawn(async move {
            for idx in 0..4 {
                if let Ok((mut stream, _)) = listener.accept().await {
                    let mut buf = [0u8; 4096];
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    let req_str = String::from_utf8_lossy(&buf[..n]);
                    if idx == 0 {
                        for line in req_str.lines() {
                            if line.to_ascii_lowercase().starts_with("user-agent:") {
                                *seen_ua_clone.lock().unwrap() = line.to_string();
                            }
                        }
                    }
                    attempts_clone.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    if idx < 3 {
                        let reply = "HTTP/1.1 503 Service Unavailable\r\nRetry-After: 0\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                        let _ = stream.write_all(reply.as_bytes()).await;
                    } else {
                        let body = r#"{"artists":[{"id":"a1","name":"Daft Punk","disambiguation":"","score":100}]}"#;
                        let reply = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let _ = stream.write_all(reply.as_bytes()).await;
                    }
                }
            }
        });

        let client = MusicBrainzClient::with_base_url_for_test(format!("http://{addr}"));
        let artists = client
            .search_artists(None, "Daft Punk", 1)
            .await
            .expect("should succeed on 4th attempt after 3 retries");
        assert_eq!(attempts.load(std::sync::atomic::Ordering::SeqCst), 4);
        assert_eq!(artists.len(), 1);
        assert!(seen_ua.lock().unwrap().contains("UdeckTest/1.0"));

        // Verify exponential backoff schedule: 1s, 2s, 4s + jitter
        for attempt_idx in 0..3u32 {
            let d = compute_musicbrainz_retry_delay(attempt_idx, None);
            let base = Duration::from_secs(1u64 << attempt_idx);
            assert!(d >= base && d <= base + Duration::from_millis(500), "attempt {attempt_idx}: {d:?}");
        }
        assert_eq!(
            compute_musicbrainz_retry_delay(0, Some(3)),
            Duration::from_secs(3),
            "Retry-After header must be respected"
        );
    }

    #[tokio::test]
    async fn musicbrainz_503_retry_aborts_on_cancellation() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move {
            for _ in 0..4 {
                if let Ok((mut stream, _)) = listener.accept().await {
                    let mut buf = [0u8; 2048];
                    let _ = stream.read(&mut buf).await;
                    let reply = "HTTP/1.1 503 Service Unavailable\r\nRetry-After: 5\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                    let _ = stream.write_all(reply.as_bytes()).await;
                }
            }
        });

        let client = MusicBrainzClient::with_base_url_for_test(format!("http://{addr}"));
        let cancel = MusicBrainzCancelToken::new();
        let cancel_clone = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(80)).await;
            cancel_clone.cancel();
        });

        let started = Instant::now();
        let res = client
            .get_json_cancellable(&format!("{}/artist?query=test&fmt=json", client.base_url), &cancel)
            .await;
        let err_msg = res.expect_err("expected cancellation error").to_string();
        assert!(
            err_msg.contains("cancelled"),
            "Expected cancellation error, got: {err_msg}"
        );
        assert!(
            started.elapsed() < Duration::from_millis(1000),
            "Expected immediate abort on cancellation, took {:?}",
            started.elapsed()
        );
    }
}
