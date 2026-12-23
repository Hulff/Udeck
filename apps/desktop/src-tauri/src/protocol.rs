use std::path::Path;

use http::{header, Request, Response, StatusCode};
use udeck_core::covers::{
    album_cover_hash, find_folder_sidecar_cover, read_embedded_cover, resize_cover_tiers,
};
#[cfg(target_os = "android")]
use udeck_core::covers::read_embedded_cover_from_bytes;

use crate::state::CoreState;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoverTier {
    Thumb,
    Full,
}

impl CoverTier {
    fn filename(self, album_hash: &str) -> String {
        match self {
            CoverTier::Thumb => format!("{album_hash}_128.jpg"),
            CoverTier::Full => format!("{album_hash}_600.jpg"),
        }
    }
}

pub fn parse_cover_size(uri: &http::Uri) -> CoverTier {
    if let Some(query) = uri.query() {
        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if k == "size" && v.eq_ignore_ascii_case("thumb") {
                    return CoverTier::Thumb;
                }
            }
        }
    }
    CoverTier::Full
}

/// Parse an HTTP `Range: bytes=start-end` header against `total_len`.
pub fn parse_byte_range(range_header: &str, total_len: usize) -> Option<(usize, usize)> {
    if total_len == 0 {
        return None;
    }
    let spec = range_header.trim().strip_prefix("bytes=")?;
    let (start_str, end_str) = spec.split_once('-')?;
    let start: usize = start_str.trim().parse().ok()?;
    if start >= total_len {
        return None;
    }
    let end: usize = if end_str.trim().is_empty() {
        total_len - 1
    } else {
        end_str.trim().parse::<usize>().ok()?.min(total_len - 1)
    };
    if start > end {
        return None;
    }
    Some((start, end))
}

fn respond_bytes_with_range(
    bytes: &[u8],
    mime: &str,
    range_header: Option<&str>,
) -> Response<Vec<u8>> {
    if let Some(hdr) = range_header {
        if let Some((start, end)) = parse_byte_range(hdr, bytes.len()) {
            let slice = bytes[start..=end].to_vec();
            return Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_TYPE, mime)
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .header(header::CACHE_CONTROL, "public, max-age=86400")
                .header(header::ACCEPT_RANGES, "bytes")
                .header(
                    header::CONTENT_RANGE,
                    format!("bytes {start}-{end}/{}", bytes.len()),
                )
                .header(header::CONTENT_LENGTH, slice.len())
                .body(slice)
                .unwrap_or_else(|_| Response::new(Vec::new()));
        }
    }

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, bytes.len())
        .body(bytes.to_vec())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

pub fn normalize_udeck_route(uri: &http::Uri) -> String {
    let path = uri.path().trim_start_matches('/');
    if let Some(host) = uri.host() {
        if !host.is_empty() && host != "udeck.localhost" && host != "localhost" {
            return if path.is_empty() {
                host.to_string()
            } else {
                format!("{host}/{path}")
            };
        }
    }
    path.to_string()
}

fn empty_cors_response(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(Vec::new())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

fn detect_image_mime(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        "image/png"
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else {
        "image/jpeg"
    }
}

pub async fn handle_udeck_protocol(
    app: &tauri::AppHandle,
    state: &CoreState,
    req: &Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    #[cfg(not(target_os = "android"))]
    let _ = app;
    let route = normalize_udeck_route(req.uri());
    let path = route.as_str();
    let range_hdr = req
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok());

    // udeck://cover/candidate/{candidate_id}
    if let Some(candidate_id) = path.strip_prefix("cover/candidate/") {
        if candidate_id.contains("..") || candidate_id.contains('/') {
            return empty_cors_response(StatusCode::BAD_REQUEST);
        }
        let target_url = {
            let guard = state.cover_candidates_cache.read().await;
            guard.get(candidate_id).cloned()
        };
        if let Some(url) = target_url {
            if let Ok((bytes, mime)) = state.cover_search.download_cover_bytes(&url).await {
                return respond_bytes_with_range(&bytes, &mime, range_hdr);
            }
        }
        return empty_cors_response(StatusCode::NOT_FOUND);
    }

    // udeck://cover/album/{album_hash}/{thumb|full}
    if let Some(rest) = path.strip_prefix("cover/album/") {
        if rest.contains("..") {
            return empty_cors_response(StatusCode::BAD_REQUEST);
        }
        let (album_hash, tier) = match rest.split_once('/') {
            Some((h, "thumb")) if !h.is_empty() && !h.contains('/') => (h, CoverTier::Thumb),
            Some((h, "full")) if !h.is_empty() && !h.contains('/') => (h, CoverTier::Full),
            _ => return empty_cors_response(StatusCode::BAD_REQUEST),
        };
        let covers_dir = state
            .config
            .db_path()
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join("covers");
        let cached_path = covers_dir.join(tier.filename(album_hash));
        if let Ok(cached) = std::fs::read(&cached_path) {
            if !cached.is_empty() {
                return respond_bytes_with_range(&cached, detect_image_mime(&cached), range_hdr);
            }
        }
        return empty_cors_response(StatusCode::NOT_FOUND);
    }

    // udeck://cover/track/{track_id}?size=thumb|full or http://udeck.localhost/cover/track/{track_id}
    if let Some(track_id) = path.strip_prefix("cover/track/") {
        if track_id.contains("..") || track_id.contains('/') {
            return empty_cors_response(StatusCode::BAD_REQUEST);
        }
        let tier = parse_cover_size(req.uri());
        let covers_dir = state
            .config
            .db_path()
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join("covers");
        let legacy_cache_path = covers_dir.join(format!("{track_id}.bin"));
        let track_opt = state.db.get_track(track_id).ok().flatten();
        if let Some(ref track) = track_opt {
            let album_hash = album_cover_hash(&track.artist, &track.album, &track.id);
            let tier_path = covers_dir.join(tier.filename(&album_hash));

            // 1. Fast disk cache hit (Desktop + Android)
            if let Ok(cached) = std::fs::read(&tier_path) {
                if !cached.is_empty() {
                    return respond_bytes_with_range(&cached, detect_image_mime(&cached), range_hdr);
                }
            }

            // 2. Cap concurrent cold extractions
            let _permit = match state.cover_extract_semaphore.acquire().await {
                Ok(permit) => permit,
                Err(_) => return empty_cors_response(StatusCode::SERVICE_UNAVAILABLE),
            };

            // Re-check disk cache after acquiring permit (another track in the same album may have populated it)
            if let Ok(cached) = std::fs::read(&tier_path) {
                if !cached.is_empty() {
                    return respond_bytes_with_range(&cached, detect_image_mime(&cached), range_hdr);
                }
            }

            let mut raw_extracted: Option<(Vec<u8>, String)> = None;
            if track.path.starts_with("content://") {
                if let Ok(legacy) = std::fs::read(&legacy_cache_path) {
                    if !legacy.is_empty() {
                        let mime = detect_image_mime(&legacy).to_string();
                        raw_extracted = Some((legacy, mime));
                    }
                }
                #[cfg(target_os = "android")]
                if raw_extracted.is_none() {
                    use base64::Engine;
                    use tauri_plugin_udeck_android::UdeckAndroidExt;
                    if let Ok(res) = app.udeck_android().saf_extract_cover(track.path.clone()).await {
                        if let Some(b64) = res.base64 {
                            if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64) {
                                let mime = detect_image_mime(&bytes).to_string();
                                raw_extracted = Some((bytes, mime));
                            }
                        }
                    }
                    if raw_extracted.is_none() {
                        if let Ok(audio_bytes) = state.storage.read_bytes(&track.path).await {
                            if let Ok(Some((bytes, mime))) = read_embedded_cover_from_bytes(&audio_bytes) {
                                raw_extracted = Some((bytes, mime));
                            }
                        }
                    }
                }
            } else if let Ok(Some((bytes, mime))) = read_embedded_cover(Path::new(&track.path)) {
                raw_extracted = Some((bytes, mime));
            } else if let Some(sidecar) = find_folder_sidecar_cover(Path::new(&track.path)) {
                if let Ok(bytes) = std::fs::read(&sidecar) {
                    if !bytes.is_empty() {
                        let mime = detect_image_mime(&bytes).to_string();
                        raw_extracted = Some((bytes, mime));
                    }
                }
            }

            if let Some((raw_bytes, raw_mime)) = raw_extracted {
                if let Ok(tiers) = resize_cover_tiers(&raw_bytes) {
                    let _ = std::fs::create_dir_all(&covers_dir);
                    let _ = std::fs::write(covers_dir.join(CoverTier::Thumb.filename(&album_hash)), &tiers.thumb_jpeg);
                    let _ = std::fs::write(covers_dir.join(CoverTier::Full.filename(&album_hash)), &tiers.full_jpeg);
                    let chosen = match tier {
                        CoverTier::Thumb => tiers.thumb_jpeg,
                        CoverTier::Full => tiers.full_jpeg,
                    };
                    return respond_bytes_with_range(&chosen, "image/jpeg", range_hdr);
                }
                return respond_bytes_with_range(&raw_bytes, &raw_mime, range_hdr);
            }
        }
        let db_found = track_opt.is_some();
        let db_has_cover = track_opt.as_ref().map(|t| t.has_cover).unwrap_or(false);
        let cache_exists = legacy_cache_path.is_file();
        crate::debug_log::log_debug(format!(
            "cover.miss track_id={track_id} db_found={db_found} db_has_cover={db_has_cover} cache_path={} cache_exists={cache_exists}",
            legacy_cache_path.display()
        ));
        eprintln!("[udeck-cover] miss track_id={track_id}");
        return empty_cors_response(StatusCode::NOT_FOUND);
    }

    // udeck://preview/{candidate_id}
    if let Some(candidate_id) = path.strip_prefix("preview/") {
        if candidate_id.contains("..") || candidate_id.contains('/') {
            return empty_cors_response(StatusCode::BAD_REQUEST);
        }
        let cid = candidate_id.to_string();
        if let Ok(bytes) = state.downloader.preview_audio(&cid).await {
            return respond_bytes_with_range(&bytes, "audio/mp4", range_hdr);
        }
        return empty_cors_response(StatusCode::NOT_FOUND);
    }

    empty_cors_response(StatusCode::NOT_FOUND)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_http_byte_ranges_for_audio_previews() {
        assert_eq!(parse_byte_range("bytes=0-1023", 4096), Some((0, 1023)));
        assert_eq!(parse_byte_range("bytes=1024-", 4096), Some((1024, 4095)));
        assert_eq!(parse_byte_range("bytes=0-99999", 4096), Some((0, 4095)));
        assert_eq!(parse_byte_range("bytes=5000-6000", 4096), None);
        assert_eq!(parse_byte_range("bytes=100-50", 4096), None);
    }

    #[test]
    fn normalizes_udeck_scheme_and_localhost_urls() {
        let webkit_uri: http::Uri = "udeck://cover/track/abc123".parse().unwrap();
        assert_eq!(normalize_udeck_route(&webkit_uri), "cover/track/abc123");

        let localhost_uri: http::Uri = "http://udeck.localhost/cover/track/abc123".parse().unwrap();
        assert_eq!(normalize_udeck_route(&localhost_uri), "cover/track/abc123");

        let android_reverted_uri: http::Uri = "udeck://localhost/cover/track/abc123".parse().unwrap();
        assert_eq!(normalize_udeck_route(&android_reverted_uri), "cover/track/abc123");

        let preview_uri: http::Uri = "udeck://preview/vid_1".parse().unwrap();
        assert_eq!(normalize_udeck_route(&preview_uri), "preview/vid_1");
    }

    #[test]
    fn parses_cover_size_query_param() {
        let thumb_uri: http::Uri = "udeck://cover/track/t-1?size=thumb".parse().unwrap();
        assert_eq!(parse_cover_size(&thumb_uri), CoverTier::Thumb);

        let full_uri: http::Uri = "udeck://cover/track/t-1?size=full".parse().unwrap();
        assert_eq!(parse_cover_size(&full_uri), CoverTier::Full);

        let default_uri: http::Uri = "udeck://cover/track/t-1".parse().unwrap();
        assert_eq!(parse_cover_size(&default_uri), CoverTier::Full);
    }
}
