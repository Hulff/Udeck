use std::collections::HashSet;
use std::sync::OnceLock;
use std::time::Duration;

use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::covers::MAX_COVER_BYTES;
use crate::error::{CoreError, CoreResult};
use crate::rules::normalize_text;

pub const BATCH_AUTO_APPLY_THRESHOLD: u8 = 65;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CoverSource {
    #[serde(rename = "coverartarchive")]
    CoverArtArchive,
    Itunes,
    Deezer,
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
}

pub fn parse_itunes_search_json(
    raw: &str,
    query_artist: &str,
    query_album: &str,
) -> CoreResult<Vec<CoverCandidate>> {
    let parsed: ItunesResponse = serde_json::from_str(raw)
        .map_err(|e| CoreError::Download(format!("Invalid iTunes JSON: {e}")))?;
    let mut out = Vec::new();
    for item in parsed.results {
        if item.artwork_url_100.trim().is_empty() {
            continue;
        }
        let hi_res = item
            .artwork_url_100
            .replace("100x100bb", "600x600bb")
            .replace("100x100", "600x600");
        let score = score_cover_match(
            query_artist,
            query_album,
            &item.artist_name,
            &item.collection_name,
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
    title: String,
    #[serde(default)]
    cover_medium: String,
    #[serde(default)]
    cover_big: String,
    #[serde(default)]
    cover_xl: String,
    artist: Option<DeezerArtist>,
}

#[derive(Deserialize)]
struct DeezerArtist {
    #[serde(default)]
    name: String,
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
        let thumb_500 = img
            .thumbnails
            .as_ref()
            .and_then(|t| {
                if !t.px500.is_empty() {
                    Some(t.px500.clone())
                } else if !t.large.is_empty() {
                    Some(t.large.clone())
                } else {
                    None
                }
            })
            .unwrap_or_else(|| img.image.clone());
        if thumb_500.is_empty() {
            continue;
        }
        out.push(CoverCandidate {
            id: candidate_id("caa", &thumb_500),
            source: CoverSource::CoverArtArchive,
            preview_url: thumb_500.clone(),
            full_url: thumb_500,
            width: 500,
            height: 500,
            album_title: query_album.to_string(),
            artist_name: query_artist.to_string(),
            score: 100,
        });
        break;
    }
    Ok(out)
}

pub struct CoverSearchClient {
    http: Client,
}

impl CoverSearchClient {
    pub fn new(user_agent: &str) -> CoreResult<Self> {
        let http = Client::builder()
            .user_agent(user_agent)
            .timeout(Duration::from_secs(12))
            .build()
            .map_err(|e| CoreError::Download(format!("Failed to build HTTP client: {e}")))?;
        Ok(Self { http })
    }

    pub async fn search_candidates(
        &self,
        artist: &str,
        album: &str,
        mbid: Option<&str>,
        sources: Option<&[CoverSource]>,
    ) -> CoreResult<Vec<CoverCandidate>> {
        let use_source = |s: CoverSource| -> bool {
            match sources {
                Some(list) if !list.is_empty() => list.contains(&s),
                _ => true,
            }
        };

        let clean_album = normalize_cover_query(album);
        let clean_artist = normalize_cover_query(artist);
        let mut results = Vec::new();

        if use_source(CoverSource::CoverArtArchive) {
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
                                        results.append(&mut cands);
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        let query_term = if clean_artist.is_empty() {
            clean_album.clone()
        } else if clean_album.is_empty() {
            clean_artist.clone()
        } else {
            format!("{clean_artist} {clean_album}")
        };

        if !query_term.is_empty() && use_source(CoverSource::Itunes) {
            if let Ok(resp) = self
                .http
                .get("https://itunes.apple.com/search")
                .query(&[
                    ("term", query_term.as_str()),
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
                            results.append(&mut cands);
                        }
                    }
                }
            }
        }

        if !query_term.is_empty() && use_source(CoverSource::Deezer) {
            if let Ok(resp) = self
                .http
                .get("https://api.deezer.com/search/album")
                .query(&[("q", query_term.as_str()), ("limit", "6")])
                .send()
                .await
            {
                if resp.status().is_success() {
                    if let Ok(body) = resp.text().await {
                        if let Ok(mut cands) =
                            parse_deezer_search_json(&body, &clean_artist, &clean_album)
                        {
                            results.append(&mut cands);
                        }
                    }
                }
            }
        }

        results.sort_by(|a, b| b.score.cmp(&a.score));
        Ok(results)
    }

    pub async fn download_cover_bytes(&self, url: &str) -> CoreResult<(Vec<u8>, String)> {
        let resp = self
            .http
            .get(url)
            .send()
            .await
            .map_err(|e| CoreError::Download(format!("Cover download failed: {e}")))?;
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
