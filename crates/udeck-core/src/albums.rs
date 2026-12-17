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
use crate::rules::normalize_text;

const MB_BASE_URL: &str = "https://musicbrainz.org/ws/2";

fn video_suffix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)\s*[\(\[](?:official\s*(?:music\s*)?(?:video|audio|visualizer|lyric\s*video)?|lyric\s*video|audio|visualizer|hd|4k|1080p|hq|clipe\s*oficial|video\s*oficial|letra)[\)\]]|\s*\|\s*letra.*$",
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
            '+' | '-' | '&' | '|' | '!' | '(' | ')' | '{' | '}' | '[' | ']' | '^' | '"' | '~' | '*' | '?' | ':' | '\\' | '/'
        ) {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

pub fn title_similarity(query_title: &str, candidate_title: &str) -> f64 {
    let q = normalize_text(query_title);
    let c = normalize_text(candidate_title);
    if q.is_empty() || c.is_empty() {
        return 0.0;
    }
    if q == c {
        return 100.0;
    }
    normalized_levenshtein(&q, &c) * 100.0
}

pub fn strip_video_suffixes(text: &str) -> String {
    let cleaned = video_suffix_re().replace_all(text, " ");
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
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
    pub first_release_date: String,
    pub score: f64,
}

pub struct MusicBrainzClient {
    http: Client,
    user_agent: String,
    limiter: Arc<RateLimiter>,
    cache_ttl_sec: i64,
}

impl MusicBrainzClient {
    pub fn new(user_agent: String, cache_ttl_sec: i64) -> CoreResult<Self> {
        let http = Client::builder()
            .timeout(Duration::from_secs(12))
            .build()
            .map_err(|e| CoreError::Download(format!("Failed to build HTTP client: {e}")))?;
        Ok(Self {
            http,
            user_agent,
            limiter: Arc::new(RateLimiter::new(Duration::from_secs(1))),
            cache_ttl_sec,
        })
    }

    async fn get_json_cached(
        &self,
        db: Option<&Database>,
        cache_key: &str,
        url: &str,
    ) -> CoreResult<Value> {
        let now = Utc::now().timestamp();
        if let Some(database) = db {
            if let Some(cached) = database.get_album_cache(cache_key, now)? {
                if let Ok(parsed) = serde_json::from_str::<Value>(&cached) {
                    return Ok(parsed);
                }
            }
        }

        self.limiter.wait().await;
        let resp = self
            .http
            .get(url)
            .header("User-Agent", &self.user_agent)
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|e| CoreError::Download(format!("MusicBrainz request failed: {e}")))?;

        if !resp.status().is_success() {
            return Err(CoreError::Download(format!(
                "MusicBrainz HTTP {}",
                resp.status().as_u16()
            )));
        }

        let val: Value = resp
            .json()
            .await
            .map_err(|e| CoreError::Download(format!("MusicBrainz JSON decode failed: {e}")))?;

        if let Some(database) = db {
            if let Ok(serialized) = serde_json::to_string(&val) {
                let _ = database.set_album_cache(
                    cache_key,
                    &serialized,
                    now,
                    now + self.cache_ttl_sec,
                );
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
        let escaped = escape_lucene(artist_name.trim());
        let url = format!(
            "{MB_BASE_URL}/artist?query=artist:%22{escaped}%22&limit={limit}&fmt=json"
        );
        let cache_key = format!("mb:artist:{}", normalize_text(artist_name));
        let json = self.get_json_cached(db, &cache_key, &url).await?;
        let artists = json
            .get("artists")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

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

    pub async fn search_albums(
        &self,
        db: Option<&Database>,
        album_query: &str,
        artist: Option<&str>,
        limit: usize,
    ) -> CoreResult<Vec<AlbumCandidate>> {
        let mut q = format!("releasegroup:\"{}\"", escape_lucene(album_query.trim()));
        if let Some(art) = artist.filter(|s| !s.trim().is_empty()) {
            q.push_str(&format!(" AND artist:\"{}\"", escape_lucene(art.trim())));
        }
        let url = format!("{MB_BASE_URL}/release-group?query={q}&limit={limit}&fmt=json");
        let cache_key = format!(
            "mb:rg:{}:{}",
            normalize_text(album_query),
            normalize_text(artist.unwrap_or(""))
        );
        let json = self.get_json_cached(db, &cache_key, &url).await?;
        let rgs = json
            .get("release-groups")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        Ok(rgs
            .into_iter()
            .filter_map(|rg| {
                let title = rg.get("title")?.as_str()?.to_string();
                let artist_credit = rg
                    .get("artist-credit")
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.first())
                    .and_then(|first| first.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                Some(AlbumCandidate {
                    release_group_id: rg.get("id")?.as_str()?.to_string(),
                    score: title_similarity(album_query, &title),
                    title,
                    artist: artist_credit,
                    primary_type: rg
                        .get("primary-type")
                        .and_then(Value::as_str)
                        .unwrap_or("Album")
                        .to_string(),
                    first_release_date: rg
                        .get("first-release-date")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                })
            })
            .collect())
    }

    pub async fn get_album_tracks(
        &self,
        db: Option<&Database>,
        release_group_id: &str,
    ) -> CoreResult<Vec<AlbumTrackItem>> {
        let rg_id = release_group_id.trim();
        if rg_id.is_empty() {
            return Ok(Vec::new());
        }
        let url = format!(
            "{MB_BASE_URL}/release?release-group={rg_id}&inc=recordings+url-rels+artist-credits&limit=5&fmt=json"
        );
        let cache_key = format!("mb:rg_tracks:{rg_id}");
        let json = self.get_json_cached(db, &cache_key, &url).await?;
        let releases = json
            .get("releases")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let mut best_tracks: Vec<AlbumTrackItem> = Vec::new();
        for rel in releases {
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
                    let title = tr
                        .get("title")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if title.is_empty() {
                        continue;
                    }
                    let pos = tr
                        .get("position")
                        .and_then(Value::as_u64)
                        .map(|p| p as usize)
                        .unwrap_or(tracks.len() + idx + 1);
                    let artist = tr
                        .get("artist-credit")
                        .and_then(Value::as_array)
                        .and_then(|arr| arr.first())
                        .and_then(|first| first.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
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
                        title,
                        artist,
                        duration_sec,
                        recording_id,
                    });
                }
            }
            if tracks.len() > best_tracks.len() {
                best_tracks = tracks;
            }
        }
        Ok(best_tracks)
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
            .into_iter()
            .filter_map(|rg| {
                let title = rg.get("title")?.as_str()?.to_string();
                let artist_credit = rg
                    .get("artist-credit")
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.first())
                    .and_then(|first| first.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                Some(AlbumCandidate {
                    release_group_id: rg.get("id")?.as_str()?.to_string(),
                    score: 100.0,
                    title,
                    artist: artist_credit,
                    primary_type: rg
                        .get("primary-type")
                        .and_then(Value::as_str)
                        .unwrap_or("Album")
                        .to_string(),
                    first_release_date: rg
                        .get("first-release-date")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                })
            })
            .collect();
        items.sort_by(|a, b| b.first_release_date.cmp(&a.first_release_date));
        items.truncate(limit);
        Ok(items)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
            Some("https://music.youtube.com/playlist?list=OLAK5uy_nRoXVbHdkrvEtwwW_jh1LzXAKOaEoseXw")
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
            "ABC feat. Sophia Black"
        );
        let db = Database::open_in_memory().expect("db");
        db.set_album_cache("k1", r#"{"ok":true}"#, 100, 200)
            .expect("set cache");
        assert!(db.get_album_cache("k1", 150).unwrap().is_some());
        assert!(db.get_album_cache("k1", 250).unwrap().is_none());
    }
}
