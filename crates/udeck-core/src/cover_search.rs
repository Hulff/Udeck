use std::collections::HashSet;
use std::net::{IpAddr, SocketAddr};
use std::sync::OnceLock;
use std::time::Duration;

use regex::Regex;
use reqwest::{redirect::Policy, Client, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::albums::strip_channel_suffixes;
use crate::covers::MAX_COVER_BYTES;
use crate::error::{CoreError, CoreResult};
use crate::ports::is_topic_track;
use crate::rules::normalize_text;

pub const BATCH_AUTO_APPLY_THRESHOLD: u8 = 65;
const MAX_COVER_REDIRECTS: usize = 5;

fn is_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            let is_unspecified_net = a == 0;
            let is_cgnat = a == 100 && (64..=127).contains(&b);
            is_unspecified_net
                || is_cgnat
                || v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_multicast()
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_blocked_ip(IpAddr::V4(v4));
            }
            let seg0 = v6.segments()[0];
            let is_unique_local = (seg0 & 0xfe00) == 0xfc00;
            let is_link_local = (seg0 & 0xffc0) == 0xfe80;
            v6.is_unspecified()
                || v6.is_loopback()
                || is_unique_local
                || is_link_local
                || v6.is_multicast()
        }
    }
}

async fn validate_cover_download_url(
    raw_url: &str,
) -> CoreResult<(Url, Option<(String, Vec<SocketAddr>)>)> {
    let url = Url::parse(raw_url)
        .map_err(|e| CoreError::Validation(format!("Invalid cover URL: {e}")))?;
    match url.scheme() {
        "http" | "https" => {}
        scheme => {
            return Err(CoreError::Validation(format!(
                "Disallowed cover URL scheme: {scheme}"
            )));
        }
    }
    let Some(host_raw) = url.host_str() else {
        return Err(CoreError::Validation("Cover URL is missing a host".into()));
    };
    let host_unbracketed = host_raw
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(host_raw);
    if let Ok(ip) = host_unbracketed.parse::<IpAddr>() {
        if is_blocked_ip(ip) {
            return Err(CoreError::Validation(format!(
                "Blocked cover URL host IP: {ip}"
            )));
        }
        return Ok((url, None));
    }
    let host_lower = host_unbracketed.trim_end_matches('.').to_ascii_lowercase();
    if host_lower == "localhost" || host_lower.ends_with(".localhost") {
        return Err(CoreError::Validation(format!(
            "Blocked cover URL host: {host_raw}"
        )));
    }
    let port = url
        .port_or_known_default()
        .ok_or_else(|| CoreError::Validation("Cover URL has no known port".into()))?;
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host_unbracketed, port))
        .await
        .map_err(|e| CoreError::Download(format!("Failed to resolve cover host: {e}")))?
        .collect();
    if addrs.is_empty() {
        return Err(CoreError::Validation(format!(
            "Cover URL host did not resolve: {host_raw}"
        )));
    }
    for addr in &addrs {
        if is_blocked_ip(addr.ip()) {
            return Err(CoreError::Validation(format!(
                "Blocked cover URL resolved IP: {}",
                addr.ip()
            )));
        }
    }
    let host = host_unbracketed.to_string();
    Ok((url, Some((host, addrs))))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CoverSource {
    #[serde(rename = "coverartarchive")]
    CoverArtArchive,
    Itunes,
    Deezer,
    #[serde(rename = "youtube_topic")]
    YoutubeTopic,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoverCandidate {
    pub id: String,
    pub source: CoverSource,
    pub preview_url: String,
    pub full_url: String,
    pub width: u32,
    pub height: u32,
    pub album_title: String,
    pub artist_name: String,
    pub score: u8,
    #[serde(default)]
    pub year: Option<i64>,
    #[serde(default)]
    pub release_type: Option<String>,
    #[serde(default)]
    pub is_compilation: bool,
    #[serde(default)]
    pub is_topic: bool,
    #[serde(default)]
    pub needs_square_crop: bool,
}

fn leading_track_num_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\s*\d{1,3}[\.\)\-]\s+").expect("valid track num regex"))
}

fn bracket_noise_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)\s*[\(\[](?:official\s+(?:music\s+)?video|official\s+audio|audio\s+oficial|clipe\s+oficial|lyric\s+video|lyrics?|visualizer|deluxe(?:\s+edition)?|remaster(?:ed)?(?:\s+\d{4})?|\d{4}\s+remaster(?:ed)?|(?:feat|ft|featuring|part|participa[cç][aã]o)\.?\s+[^\)\]]*)[\)\]]",
        )
        .expect("valid bracket noise regex")
    })
}

fn trailing_feat_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\s+(?:feat|ft|featuring|part)\.?\s+.+$").expect("valid feat regex")
    })
}

pub fn normalize_cover_query(raw: &str) -> String {
    let mut s = leading_track_num_re().replace(raw.trim(), "").into_owned();
    s = bracket_noise_re().replace_all(&s, "").into_owned();
    s = trailing_feat_re().replace(&s, "").into_owned();
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn token_jaccard(a: &str, b: &str) -> f64 {
    let na = normalize_text(a);
    let nb = normalize_text(b);
    if na.is_empty() && nb.is_empty() {
        return 1.0;
    }
    if na.is_empty() || nb.is_empty() {
        return 0.0;
    }
    if na == nb {
        return 1.0;
    }
    let set_a: HashSet<&str> = na.split_whitespace().collect();
    let set_b: HashSet<&str> = nb.split_whitespace().collect();
    let inter = set_a.intersection(&set_b).count() as f64;
    let union = set_a.union(&set_b).count() as f64;
    if union == 0.0 {
        0.0
    } else {
        inter / union
    }
}

pub fn score_cover_match(
    query_artist: &str,
    query_album: &str,
    cand_artist: &str,
    cand_album: &str,
) -> u8 {
    let album_sim = token_jaccard(&normalize_cover_query(query_album), &normalize_cover_query(cand_album));
    let artist_sim = if query_artist.trim().is_empty() {
        1.0
    } else {
        token_jaccard(query_artist, cand_artist)
    };
    let combined = (album_sim * 0.65 + artist_sim * 0.35) * 100.0;
    combined.round().clamp(0.0, 100.0) as u8
}

fn candidate_id(source: &str, url: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(format!("{source}:{url}").as_bytes());
    let hex = format!("{:x}", hasher.finalize());
    format!("cand-{source}-{}", &hex[..12])
}

#[derive(Deserialize)]
struct ItunesResponse {
    #[serde(default)]
    results: Vec<ItunesItem>,
}

#[derive(Deserialize)]
struct ItunesItem {
    #[serde(rename = "collectionName", default)]
    collection_name: String,
    #[serde(rename = "artistName", default)]
    artist_name: String,
    #[serde(rename = "artworkUrl100", default)]
    artwork_url_100: String,
    #[serde(rename = "releaseDate", default)]
    release_date: String,
    #[serde(rename = "collectionType", default)]
    collection_type: String,
}

fn infer_itunes_release_type(
    collection_name: &str,
    artist_name: &str,
    collection_type: &str,
) -> (Option<String>, bool) {
    let lower_album = collection_name.trim().to_lowercase();
    let lower_artist = artist_name.trim().to_lowercase();
    let is_comp = collection_type.eq_ignore_ascii_case("Compilation")
        || lower_artist == "various artists"
        || lower_artist == "vários artistas"
        || lower_artist == "varios artistas";
    if is_comp {
        return (Some("Compilation".to_string()), true);
    }
    if lower_album.ends_with(" - single") {
        return (Some("Single".to_string()), false);
    }
    if lower_album.ends_with(" - ep") {
        return (Some("EP".to_string()), false);
    }
    if !collection_name.trim().is_empty() {
        return (Some("Album".to_string()), false);
    }
    (None, false)
}

pub fn parse_itunes_search_json(
    raw: &str,
    query_artist: &str,
    query_album: &str,
) -> CoreResult<Vec<CoverCandidate>> {
    let parsed: ItunesResponse = serde_json::from_str(raw)
        .map_err(|e| CoreError::Download(format!("Invalid iTunes JSON: {e}")))?;
    let mut out = Vec::new();
    let mut seen = HashSet::<(String, String)>::new();
    for item in parsed.results {
        if item.artwork_url_100.trim().is_empty() || item.collection_name.trim().is_empty() {
            continue;
        }
        let dedupe = (
            item.collection_name.trim().to_lowercase(),
            item.artist_name.trim().to_lowercase(),
        );
        if !seen.insert(dedupe) {
            continue;
        }
        let hi_res = item
            .artwork_url_100
            .replace("100x100bb", "600x600bb")
            .replace("100x100", "600x600");
        let score = if query_album.trim().is_empty() {
            token_jaccard(query_artist, &item.artist_name)
                .mul_add(40.0, 55.0)
                .round()
                .clamp(0.0, 100.0) as u8
        } else {
            score_cover_match(
                query_artist,
                query_album,
                &item.artist_name,
                &item.collection_name,
            )
        };
        let year = item
            .release_date
            .get(0..4)
            .and_then(|y| y.parse::<i64>().ok());
        let (release_type, is_compilation) = infer_itunes_release_type(
            &item.collection_name,
            &item.artist_name,
            &item.collection_type,
        );
        out.push(CoverCandidate {
            id: candidate_id("itunes", &hi_res),
            source: CoverSource::Itunes,
            preview_url: hi_res.clone(),
            full_url: hi_res,
            width: 600,
            height: 600,
            album_title: item.collection_name,
            artist_name: item.artist_name,
            score,
            year,
            release_type,
            is_compilation,
            is_topic: false,
            needs_square_crop: false,
        });
    }
    Ok(out)
}

#[derive(Deserialize)]
struct DeezerResponse {
    #[serde(default)]
    data: Vec<DeezerAlbum>,
}

#[derive(Deserialize)]
struct DeezerAlbum {
    #[serde(default)]
    id: Option<u64>,
    #[serde(default)]
    title: String,
    #[serde(default)]
    cover_medium: String,
    #[serde(default)]
    cover_big: String,
    #[serde(default)]
    cover_xl: String,
    #[serde(default)]
    record_type: Option<String>,
    #[serde(default)]
    release_date: Option<String>,
    artist: Option<DeezerArtist>,
}

#[derive(Deserialize)]
struct DeezerArtist {
    #[serde(default)]
    name: String,
}

#[derive(Deserialize)]
struct DeezerTrackResponse {
    #[serde(default)]
    data: Vec<DeezerTrackItem>,
}

#[derive(Deserialize)]
struct DeezerTrackItem {
    #[serde(default)]
    album: Option<DeezerAlbum>,
    #[serde(default)]
    artist: Option<DeezerArtist>,
}

fn map_deezer_record_type(rt: Option<&str>, artist_name: &str) -> (Option<String>, bool) {
    let lower_artist = artist_name.trim().to_lowercase();
    let is_va = lower_artist == "various artists"
        || lower_artist == "vários artistas"
        || lower_artist == "varios artistas";
    match rt.map(|s| s.trim().to_lowercase()).as_deref() {
        Some("compile") | Some("compilation") => (Some("Compilation".to_string()), true),
        Some("single") => (Some("Single".to_string()), is_va),
        Some("ep") => (Some("EP".to_string()), is_va),
        Some("album") => (Some(if is_va { "Compilation" } else { "Album" }.to_string()), is_va),
        _ => {
            if is_va {
                (Some("Compilation".to_string()), true)
            } else {
                (None, false)
            }
        }
    }
}

#[allow(clippy::type_complexity)]
pub fn parse_deezer_album_detail_json(raw: &str) -> Option<(Option<String>, Option<i64>, Option<String>, bool)> {
    let parsed: DeezerAlbum = serde_json::from_str(raw).ok()?;
    let artist = parsed.artist.map(|a| a.name).filter(|s| !s.trim().is_empty());
    let year = parsed
        .release_date
        .as_deref()
        .and_then(|d| d.get(0..4))
        .and_then(|y| y.parse::<i64>().ok());
    let (release_type, is_comp) = map_deezer_record_type(
        parsed.record_type.as_deref(),
        artist.as_deref().unwrap_or(""),
    );
    Some((release_type, year, artist, is_comp))
}

pub fn parse_deezer_track_search_json(
    raw: &str,
    query_artist: &str,
    query_album: &str,
) -> CoreResult<Vec<(Option<u64>, CoverCandidate)>> {
    let parsed: DeezerTrackResponse = serde_json::from_str(raw)
        .map_err(|e| CoreError::Download(format!("Invalid Deezer track JSON: {e}")))?;
    let mut out = Vec::new();
    let mut seen = HashSet::<(Option<u64>, String)>::new();
    for item in parsed.data {
        let Some(alb) = item.album else {
            continue;
        };
        let full = if !alb.cover_xl.is_empty() {
            alb.cover_xl.clone()
        } else if !alb.cover_big.is_empty() {
            alb.cover_big.clone()
        } else {
            alb.cover_medium.clone()
        };
        if full.is_empty() {
            continue;
        }
        if !seen.insert((alb.id, alb.title.trim().to_lowercase())) {
            continue;
        }
        let preview = if !alb.cover_big.is_empty() {
            alb.cover_big.clone()
        } else if !alb.cover_medium.is_empty() {
            alb.cover_medium.clone()
        } else {
            full.clone()
        };
        let artist_name = alb
            .artist
            .map(|a| a.name)
            .or_else(|| item.artist.map(|a| a.name))
            .unwrap_or_default();
        let (w, h) = if !alb.cover_xl.is_empty() {
            (1000, 1000)
        } else if !alb.cover_big.is_empty() {
            (500, 500)
        } else {
            (250, 250)
        };
        let score = if query_album.trim().is_empty() {
            token_jaccard(query_artist, &artist_name)
                .mul_add(40.0, 55.0)
                .round()
                .clamp(0.0, 100.0) as u8
        } else {
            score_cover_match(query_artist, query_album, &artist_name, &alb.title)
        };
        let (release_type, is_compilation) =
            map_deezer_record_type(alb.record_type.as_deref(), &artist_name);
        let year = alb
            .release_date
            .as_deref()
            .and_then(|d| d.get(0..4))
            .and_then(|y| y.parse::<i64>().ok());
        out.push((
            alb.id,
            CoverCandidate {
                id: candidate_id("deezer", &full),
                source: CoverSource::Deezer,
                preview_url: preview,
                full_url: full,
                width: w,
                height: h,
                album_title: alb.title,
                artist_name,
                score,
                year,
                release_type,
                is_compilation,
                is_topic: false,
                needs_square_crop: false,
            },
        ));
    }
    Ok(out)
}

pub fn parse_deezer_search_json(
    raw: &str,
    query_artist: &str,
    query_album: &str,
) -> CoreResult<Vec<CoverCandidate>> {
    let parsed: DeezerResponse = serde_json::from_str(raw)
        .map_err(|e| CoreError::Download(format!("Invalid Deezer JSON: {e}")))?;
    let mut out = Vec::new();
    for item in parsed.data {
        let full = if !item.cover_xl.is_empty() {
            item.cover_xl.clone()
        } else if !item.cover_big.is_empty() {
            item.cover_big.clone()
        } else {
            item.cover_medium.clone()
        };
        if full.is_empty() {
            continue;
        }
        let preview = if !item.cover_big.is_empty() {
            item.cover_big.clone()
        } else if !item.cover_medium.is_empty() {
            item.cover_medium.clone()
        } else {
            full.clone()
        };
        let artist_name = item.artist.map(|a| a.name).unwrap_or_default();
        let (w, h) = if !item.cover_xl.is_empty() {
            (1000, 1000)
        } else if !item.cover_big.is_empty() {
            (500, 500)
        } else {
            (250, 250)
        };
        let score = score_cover_match(query_artist, query_album, &artist_name, &item.title);
        let (release_type, is_compilation) =
            map_deezer_record_type(item.record_type.as_deref(), &artist_name);
        let year = item
            .release_date
            .as_deref()
            .and_then(|d| d.get(0..4))
            .and_then(|y| y.parse::<i64>().ok());
        out.push(CoverCandidate {
            id: candidate_id("deezer", &full),
            source: CoverSource::Deezer,
            preview_url: preview,
            full_url: full,
            width: w,
            height: h,
            album_title: item.title,
            artist_name,
            score,
            year,
            release_type,
            is_compilation,
            is_topic: false,
            needs_square_crop: false,
        });
    }
    Ok(out)
}

#[derive(Deserialize)]
struct CaaReleaseResponse {
    #[serde(default)]
    images: Vec<CaaImage>,
}

#[derive(Deserialize)]
struct CaaImage {
    #[serde(default)]
    front: bool,
    #[serde(default)]
    image: String,
    thumbnails: Option<CaaThumbnails>,
}

#[derive(Deserialize)]
struct CaaThumbnails {
    #[serde(rename = "1200", default)]
    px1200: String,
    #[serde(rename = "500", default)]
    px500: String,
    #[serde(default)]
    large: String,
}

pub fn parse_caa_release_json(
    raw: &str,
    query_artist: &str,
    query_album: &str,
) -> CoreResult<Vec<CoverCandidate>> {
    let parsed: CaaReleaseResponse = serde_json::from_str(raw)
        .map_err(|e| CoreError::Download(format!("Invalid CAA JSON: {e}")))?;
    let mut out = Vec::new();
    for img in parsed.images {
        if !img.front {
            continue;
        }
        let thumbs = img.thumbnails.as_ref();
        let (full_url, width, height) = if let Some(t) = thumbs.filter(|t| !t.px1200.is_empty()) {
            (t.px1200.clone(), 1200, 1200)
        } else if let Some(t) = thumbs.filter(|t| !t.px500.is_empty()) {
            (t.px500.clone(), 500, 500)
        } else if let Some(t) = thumbs.filter(|t| !t.large.is_empty()) {
            (t.large.clone(), 500, 500)
        } else {
            (img.image.clone(), 1000, 1000)
        };
        if full_url.is_empty() {
            continue;
        }
        let preview_url = thumbs
            .and_then(|t| {
                if !t.px500.is_empty() {
                    Some(t.px500.clone())
                } else if !t.large.is_empty() {
                    Some(t.large.clone())
                } else {
                    None
                }
            })
            .unwrap_or_else(|| full_url.clone());
        out.push(CoverCandidate {
            id: candidate_id("caa", &full_url),
            source: CoverSource::CoverArtArchive,
            preview_url,
            full_url,
            width,
            height,
            album_title: query_album.to_string(),
            artist_name: query_artist.to_string(),
            score: 100,
            year: None,
            release_type: None,
            is_compilation: false,
            is_topic: false,
            needs_square_crop: false,
        });
        break;
    }
    Ok(out)
}

fn extract_yt_initial_data_json(html: &str) -> Option<&str> {
    let marker_idx = html
        .find("var ytInitialData = ")
        .map(|i| i + "var ytInitialData = ".len())
        .or_else(|| {
            html.find("window[\"ytInitialData\"] = ")
                .map(|i| i + "window[\"ytInitialData\"] = ".len())
        })?;
    let rest = html[marker_idx..].trim_start();
    if !rest.starts_with('{') {
        return None;
    }
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for (idx, ch) in rest.char_indices() {
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' => depth += 1,
            '}' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some(&rest[..=idx]);
                }
            }
            _ => {}
        }
    }
    None
}

fn collect_video_renderers<'a>(val: &'a serde_json::Value, out: &mut Vec<&'a serde_json::Value>) {
    match val {
        serde_json::Value::Object(map) => {
            if let Some(vr) = map.get("videoRenderer") {
                out.push(vr);
            }
            for v in map.values() {
                collect_video_renderers(v, out);
            }
        }
        serde_json::Value::Array(arr) => {
            for v in arr {
                collect_video_renderers(v, out);
            }
        }
        _ => {}
    }
}

fn extract_runs_text(val: Option<&serde_json::Value>) -> String {
    let Some(v) = val else {
        return String::new();
    };
    if let Some(s) = v.get("simpleText").and_then(serde_json::Value::as_str) {
        return s.to_string();
    }
    if let Some(runs) = v.get("runs").and_then(serde_json::Value::as_array) {
        return runs
            .iter()
            .filter_map(|r| r.get("text").and_then(serde_json::Value::as_str))
            .collect::<Vec<_>>()
            .join("");
    }
    String::new()
}

/// Parse YouTube search HTML (`ytInitialData`) for Topic/Tema cover candidates.
/// YouTube Topic thumbnails are 16:9 with the square album art centered, so candidates are
/// marked with `is_topic: true` and `needs_square_crop: true`.
pub fn parse_youtube_topic_search_html(
    html: &str,
    query_artist: &str,
    query_album: &str,
) -> CoreResult<Vec<CoverCandidate>> {
    let Some(json_str) = extract_yt_initial_data_json(html) else {
        return Ok(Vec::new());
    };
    let root: serde_json::Value = serde_json::from_str(json_str)
        .map_err(|e| CoreError::Download(format!("Invalid YouTube initial data JSON: {e}")))?;
    let mut renderers = Vec::new();
    collect_video_renderers(&root, &mut renderers);

    let mut out = Vec::new();
    for vr in renderers {
        let Some(video_id) = vr.get("videoId").and_then(serde_json::Value::as_str) else {
            continue;
        };
        if video_id.trim().is_empty() {
            continue;
        }
        let title = extract_runs_text(vr.get("title"));
        let channel = extract_runs_text(
            vr.get("ownerText")
                .or_else(|| vr.get("longBylineText"))
                .or_else(|| vr.get("shortBylineText")),
        );
        let snippet = vr
            .pointer("/detailedMetadataSnippets/0/snippetText")
            .map(|v| extract_runs_text(Some(v)))
            .unwrap_or_default();
        let desc_opt = (!snippet.is_empty()).then_some(snippet.as_str());

        if !is_topic_track(&channel, desc_opt) {
            continue;
        }

        let artist_name = strip_channel_suffixes(&channel);
        let album_title = if title.trim().is_empty() {
            query_album.to_string()
        } else {
            title
        };
        let preview_url = format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg");
        let full_url = format!("https://i.ytimg.com/vi/{video_id}/maxresdefault.jpg");
        let score = score_cover_match(query_artist, query_album, &artist_name, &album_title);

        out.push(CoverCandidate {
            id: candidate_id("youtube_topic", &full_url),
            source: CoverSource::YoutubeTopic,
            preview_url,
            full_url,
            width: 1280,
            height: 720,
            album_title,
            artist_name,
            score,
            year: None,
            release_type: Some("single".to_string()),
            is_compilation: false,
            is_topic: true,
            needs_square_crop: true,
        });
        if out.len() >= 6 {
            break;
        }
    }
    Ok(out)
}

pub struct CoverSearchClient {
    http: Client,
    user_agent: String,
}

impl CoverSearchClient {
    pub fn new(user_agent: &str) -> CoreResult<Self> {
        let http = Client::builder()
            .user_agent(user_agent)
            .timeout(Duration::from_secs(12))
            .build()
            .map_err(|e| CoreError::Download(format!("Failed to build HTTP client: {e}")))?;
        Ok(Self {
            http,
            user_agent: user_agent.to_string(),
        })
    }

    pub async fn search_candidates(
        &self,
        artist: &str,
        album: &str,
        mbid: Option<&str>,
        sources: Option<&[CoverSource]>,
    ) -> CoreResult<Vec<CoverCandidate>> {
        self.search_candidates_with_track(artist, album, None, mbid, sources, None)
            .await
    }

    pub async fn search_candidates_with_track(
        &self,
        artist: &str,
        album: &str,
        track: Option<&str>,
        mbid: Option<&str>,
        sources: Option<&[CoverSource]>,
        musicbrainz: Option<(&crate::albums::MusicBrainzClient, Option<&crate::db::Database>)>,
    ) -> CoreResult<Vec<CoverCandidate>> {
        let use_source = |s: CoverSource| -> bool {
            match sources {
                Some(list) if !list.is_empty() => list.contains(&s),
                _ => true,
            }
        };

        let clean_album = normalize_cover_query(album);
        let clean_artist = normalize_cover_query(artist);
        let clean_track = normalize_cover_query(track.unwrap_or(""));

        let album_query_term = if clean_artist.is_empty() {
            clean_album.clone()
        } else if clean_album.is_empty() {
            clean_artist.clone()
        } else {
            format!("{clean_artist} {clean_album}")
        };

        let track_query_term = if clean_artist.is_empty() {
            clean_track.clone()
        } else if clean_track.is_empty() {
            String::new()
        } else {
            format!("{clean_artist} {clean_track}")
        };

        let caa_fut = async {
            let mut out = Vec::new();
            if !use_source(CoverSource::CoverArtArchive) {
                return out;
            }
            if let Some(id) = mbid.map(str::trim).filter(|s| !s.is_empty()) {
                for url in [
                    format!("https://coverartarchive.org/release/{id}"),
                    format!("https://coverartarchive.org/release-group/{id}"),
                ] {
                    if let Ok(resp) = self.http.get(&url).send().await {
                        if resp.status().is_success() {
                            if let Ok(body) = resp.text().await {
                                if let Ok(mut cands) = parse_caa_release_json(&body, artist, album) {
                                    if !cands.is_empty() {
                                        out.append(&mut cands);
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
                return out;
            }

            if let Some((mb_client, db)) = musicbrainz {
                let mb_res = tokio::time::timeout(
                    Duration::from_secs(8),
                    mb_client.search_releases_for_cover(
                        db,
                        &clean_artist,
                        &clean_album,
                        (!clean_track.is_empty()).then_some(clean_track.as_str()),
                    ),
                )
                .await;
                if let Ok(Ok(releases)) = mb_res {
                    let mut caa_set = tokio::task::JoinSet::new();
                    for (idx, (rid, rg_id, rel_title, rel_artist, year, rel_type, is_comp)) in
                        releases.into_iter().take(5).enumerate()
                    {
                        let http = self.http.clone();
                        caa_set.spawn(async move {
                            let urls = match rg_id.as_deref() {
                                Some(rg) if rg != rid => vec![
                                    format!("https://coverartarchive.org/release/{rid}"),
                                    format!("https://coverartarchive.org/release-group/{rg}"),
                                ],
                                _ => vec![format!("https://coverartarchive.org/release-group/{rid}")],
                            };
                            for url in urls {
                                if let Ok(Ok(resp)) = tokio::time::timeout(
                                    Duration::from_secs(4),
                                    http.get(&url).send(),
                                )
                                .await
                                {
                                    if resp.status().is_success() {
                                        if let Ok(body) = resp.text().await {
                                            if let Ok(mut cands) =
                                                parse_caa_release_json(&body, &rel_artist, &rel_title)
                                            {
                                                for c in &mut cands {
                                                    c.year = year;
                                                    c.release_type = rel_type.clone();
                                                    c.is_compilation = is_comp;
                                                    c.score = (96usize.saturating_sub(idx * 4)) as u8;
                                                }
                                                if !cands.is_empty() {
                                                    return cands;
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            Vec::new()
                        });
                    }
                    while let Some(joined) = caa_set.join_next().await {
                        if let Ok(mut cands) = joined {
                            out.append(&mut cands);
                        }
                    }
                }
            }
            out
        };

        let itunes_fut = async {
            let mut out = Vec::new();
            if !use_source(CoverSource::Itunes) {
                return out;
            }
            if !track_query_term.is_empty() {
                if let Ok(resp) = self
                    .http
                    .get("https://itunes.apple.com/search")
                    .query(&[
                        ("term", track_query_term.as_str()),
                        ("entity", "song"),
                        ("country", "BR"),
                        ("limit", "8"),
                    ])
                    .send()
                    .await
                {
                    if resp.status().is_success() {
                        if let Ok(body) = resp.text().await {
                            if let Ok(mut cands) =
                                parse_itunes_search_json(&body, &clean_artist, &clean_album)
                            {
                                out.append(&mut cands);
                            }
                        }
                    }
                }
            }
            if !album_query_term.is_empty() && (!clean_album.is_empty() || track_query_term.is_empty()) {
                if let Ok(resp) = self
                    .http
                    .get("https://itunes.apple.com/search")
                    .query(&[
                        ("term", album_query_term.as_str()),
                        ("entity", "album"),
                        ("country", "BR"),
                        ("limit", "6"),
                    ])
                    .send()
                    .await
                {
                    if resp.status().is_success() {
                        if let Ok(body) = resp.text().await {
                            if let Ok(mut cands) =
                                parse_itunes_search_json(&body, &clean_artist, &clean_album)
                            {
                                out.append(&mut cands);
                            }
                        }
                    }
                }
            }
            out
        };

        let deezer_fut = async {
            let mut out = Vec::new();
            if !use_source(CoverSource::Deezer) {
                return out;
            }
            if !track_query_term.is_empty() {
                if let Ok(resp) = self
                    .http
                    .get("https://api.deezer.com/search/track")
                    .query(&[("q", track_query_term.as_str()), ("limit", "8")])
                    .send()
                    .await
                {
                    if resp.status().is_success() {
                        if let Ok(body) = resp.text().await {
                            if let Ok(items) =
                                parse_deezer_track_search_json(&body, &clean_artist, &clean_album)
                            {
                                let mut detail_set = tokio::task::JoinSet::new();
                                for (idx, (alb_id, mut cand)) in items.into_iter().enumerate() {
                                    let http = self.http.clone();
                                    detail_set.spawn(async move {
                                        if idx < 5 {
                                            if let Some(id) = alb_id {
                                                let url = format!("https://api.deezer.com/album/{id}");
                                                if let Ok(Ok(r)) = tokio::time::timeout(
                                                    Duration::from_secs(4),
                                                    http.get(&url).send(),
                                                )
                                                .await
                                                {
                                                    if r.status().is_success() {
                                                        if let Ok(d_body) = r.text().await {
                                                            if let Some((rtype, year, artist_opt, is_comp)) =
                                                                parse_deezer_album_detail_json(&d_body)
                                                            {
                                                                cand.release_type = rtype;
                                                                cand.year = year;
                                                                cand.is_compilation = is_comp;
                                                                if let Some(a) = artist_opt {
                                                                    cand.artist_name = a;
                                                                }
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        cand
                                    });
                                }
                                while let Some(joined) = detail_set.join_next().await {
                                    if let Ok(c) = joined {
                                        out.push(c);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if !album_query_term.is_empty() && (!clean_album.is_empty() || track_query_term.is_empty()) {
                if let Ok(resp) = self
                    .http
                    .get("https://api.deezer.com/search/album")
                    .query(&[("q", album_query_term.as_str()), ("limit", "6")])
                    .send()
                    .await
                {
                    if resp.status().is_success() {
                        if let Ok(body) = resp.text().await {
                            if let Ok(mut cands) =
                                parse_deezer_search_json(&body, &clean_artist, &clean_album)
                            {
                                out.append(&mut cands);
                            }
                        }
                    }
                }
            }
            out
        };

        let yt_topic_fut = async {
            let mut out = Vec::new();
            if !use_source(CoverSource::YoutubeTopic) {
                return out;
            }
            let base = if !track_query_term.is_empty() {
                track_query_term.as_str()
            } else {
                album_query_term.as_str()
            };
            if base.is_empty() {
                return out;
            }
            let q = format!("{base} Topic");
            if let Ok(Ok(resp)) = tokio::time::timeout(
                Duration::from_secs(6),
                self.http
                    .get("https://www.youtube.com/results")
                    .query(&[("search_query", q.as_str())])
                    .send(),
            )
            .await
            {
                if resp.status().is_success() {
                    if let Ok(body) = resp.text().await {
                        if let Ok(mut cands) =
                            parse_youtube_topic_search_html(&body, &clean_artist, &clean_album)
                        {
                            out.append(&mut cands);
                        }
                    }
                }
            }
            out
        };

        let (caa_res, itunes_res, deezer_res, yt_topic_res) =
            tokio::join!(caa_fut, itunes_fut, deezer_fut, yt_topic_fut);
        let mut results = Vec::with_capacity(
            caa_res.len() + itunes_res.len() + deezer_res.len() + yt_topic_res.len(),
        );
        results.extend(caa_res);
        results.extend(itunes_res);
        results.extend(deezer_res);
        results.extend(yt_topic_res);

        let mut seen = HashSet::<(String, String)>::new();
        results.retain(|c| seen.insert((c.id.clone(), c.full_url.clone())));
        results.sort_by(|a, b| {
            a.is_compilation
                .cmp(&b.is_compilation)
                .then_with(|| b.score.cmp(&a.score))
        });
        Ok(results)
    }

    pub async fn download_cover_bytes(&self, url: &str) -> CoreResult<(Vec<u8>, String)> {
        let mut current_url = url.to_string();
        let resp = {
            let mut hops = 0usize;
            loop {
                let (parsed, pinned_dns) = validate_cover_download_url(&current_url).await?;
                let mut builder = Client::builder()
                    .user_agent(&self.user_agent)
                    .timeout(Duration::from_secs(12))
                    .redirect(Policy::none());
                if let Some((domain, addrs)) = pinned_dns {
                    builder = builder.resolve_to_addrs(&domain, &addrs);
                }
                let hop_client = builder.build().map_err(|e| {
                    CoreError::Download(format!("Failed to build cover HTTP client: {e}"))
                })?;
                let r = hop_client
                    .get(parsed.clone())
                    .send()
                    .await
                    .map_err(|e| CoreError::Download(format!("Cover download failed: {e}")))?;
                if r.status().is_redirection() {
                    if hops >= MAX_COVER_REDIRECTS {
                        return Err(CoreError::Validation(
                            "Too many redirects while downloading cover".into(),
                        ));
                    }
                    let loc = r
                        .headers()
                        .get(reqwest::header::LOCATION)
                        .and_then(|v| v.to_str().ok())
                        .ok_or_else(|| {
                            CoreError::Download("Redirect response missing Location header".into())
                        })?;
                    let next = parsed.join(loc).map_err(|e| {
                        CoreError::Validation(format!("Invalid redirect URL: {e}"))
                    })?;
                    current_url = next.to_string();
                    hops += 1;
                    continue;
                }
                break r;
            }
        };
        if !resp.status().is_success() {
            return Err(CoreError::Download(format!(
                "Cover download HTTP {}",
                resp.status()
            )));
        }
        let mime = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_lowercase();
        if !matches!(
            mime.as_str(),
            "image/jpeg" | "image/jpg" | "image/png" | "image/webp"
        ) {
            return Err(CoreError::Validation(format!(
                "Unsupported cover Content-Type: {mime}"
            )));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| CoreError::Download(format!("Failed reading cover body: {e}")))?;
        if bytes.is_empty() || bytes.len() > MAX_COVER_BYTES {
            return Err(CoreError::Validation(
                "Cover payload empty or exceeds 5 MB limit".into(),
            ));
        }
        Ok((bytes.to_vec(), mime))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn spawn_local_image_server() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf).await;
                let body: &[u8] = &[0xff, 0xd8, 0xff, 0xe0];
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes()).await;
                let _ = stream.write_all(body).await;
                let _ = stream.shutdown().await;
            }
        });
        format!("http://127.0.0.1:{port}/cover.jpg")
    }

    #[tokio::test]
    async fn download_cover_rejects_loopback_metadata_and_file_urls() {
        let client = CoverSearchClient::new("udeck-test/1.0").expect("client");
        let loopback_url = spawn_local_image_server().await;

        for url in [
            loopback_url.as_str(),
            "http://169.254.169.254/latest/meta-data/",
            "file:///etc/passwd",
            "ftp://example.com/cover.jpg",
            "http://localhost/cover.jpg",
            "http://sub.localhost/cover.jpg",
            "http://10.0.0.1/cover.jpg",
            "http://172.16.0.1/cover.jpg",
            "http://192.168.1.1/cover.jpg",
            "http://100.64.0.1/cover.jpg",
            "http://0.0.0.0/cover.jpg",
            "http://[::1]/cover.jpg",
            "http://[fc00::1]/cover.jpg",
            "http://[fe80::1]/cover.jpg",
            "http://[::]/cover.jpg",
            "http://[::ffff:127.0.0.1]/cover.jpg",
        ] {
            let err = client
                .download_cover_bytes(url)
                .await
                .expect_err(&format!("expected SSRF rejection for {url}"));
            assert!(
                matches!(err, CoreError::Validation(_)),
                "expected CoreError::Validation for {url}, got: {err:?}"
            );
        }
    }

    #[test]
    fn is_blocked_ip_classifies_private_and_public_ranges() {
        let blocked = [
            "0.0.0.0",
            "0.1.2.3",
            "10.0.0.1",
            "10.255.255.254",
            "100.64.0.1",
            "100.127.255.254",
            "127.0.0.1",
            "127.0.0.2",
            "169.254.169.254",
            "172.16.0.1",
            "172.31.255.254",
            "192.168.0.1",
            "192.168.255.254",
            "::",
            "::1",
            "fc00::1",
            "fd12:3456::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "::ffff:169.254.169.254",
        ];
        for raw in blocked {
            let ip: IpAddr = raw.parse().expect("valid ip");
            assert!(is_blocked_ip(ip), "expected blocked IP: {raw}");
        }

        let allowed = [
            "1.1.1.1",
            "8.8.8.8",
            "93.184.216.34",
            "100.63.255.255",
            "100.128.0.1",
            "172.15.255.255",
            "172.32.0.1",
            "2606:2800:220:1:248:1893:25c8:1946",
        ];
        for raw in allowed {
            let ip: IpAddr = raw.parse().expect("valid ip");
            assert!(!is_blocked_ip(ip), "expected allowed IP: {raw}");
        }
    }

    #[test]
    fn parse_caa_release_json_prefers_1200_for_full_and_500_for_preview() {
        let json = r#"{
            "images": [{
                "front": true,
                "image": "https://coverartarchive.org/release/r1/front.jpg",
                "thumbnails": {
                    "500": "https://coverartarchive.org/release/r1/front-500.jpg",
                    "1200": "https://coverartarchive.org/release/r1/front-1200.jpg",
                    "large": "https://coverartarchive.org/release/r1/front-large.jpg"
                }
            }]
        }"#;
        let cands = parse_caa_release_json(json, "Artist", "Album").expect("parse CAA");
        assert_eq!(cands.len(), 1);
        assert_eq!(
            cands[0].full_url,
            "https://coverartarchive.org/release/r1/front-1200.jpg"
        );
        assert_eq!(
            cands[0].preview_url,
            "https://coverartarchive.org/release/r1/front-500.jpg"
        );
        assert_eq!((cands[0].width, cands[0].height), (1200, 1200));

        let json_no_1200 = r#"{
            "images": [{
                "front": true,
                "image": "https://coverartarchive.org/release/r2/front.jpg",
                "thumbnails": {
                    "500": "https://coverartarchive.org/release/r2/front-500.jpg"
                }
            }]
        }"#;
        let cands2 = parse_caa_release_json(json_no_1200, "Artist", "Album").expect("parse CAA 500");
        assert_eq!(cands2[0].full_url, "https://coverartarchive.org/release/r2/front-500.jpg");
        assert_eq!((cands2[0].width, cands2[0].height), (500, 500));
    }
}
