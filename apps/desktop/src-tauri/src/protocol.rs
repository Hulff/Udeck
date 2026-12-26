use std::path::Path;

use http::{header, Request, Response, StatusCode};
use udeck_core::covers::{
    album_cover_hash, find_folder_sidecar_cover, read_embedded_cover, resize_cover_tiers,
};

use crate::state::CoreState;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoverTier {
    Thumb,
    Full,
}

impl CoverTier {
    fn filename(self, album_hash: &str) -> String {
        match self {
            CoverTier::Thumb => format!("{album_hash}_256.jpg"),
            CoverTier::Full => format!("{album_hash}_1000.jpg"),
        }
    }

    fn track_filename(self, track_id: &str) -> String {
        match self {
            CoverTier::Thumb => format!("track_{track_id}_256.jpg"),
            CoverTier::Full => format!("track_{track_id}_1000.jpg"),
        }
    }
}

/// Resolve a track's cover bytes using per-track cache first, falling back to album cache only when no per-track cover exists.
#[cfg(test)]
fn resolve_track_cover_with_cache<F>(
    covers_dir: &Path,
    artist: &str,
    album: &str,
    track_id: &str,
    tier: CoverTier,
    extract_raw: F,
) -> Option<(Vec<u8>, String)>
where
    F: FnOnce() -> Option<(Vec<u8>, String)>,
{
    let track_tier_path = covers_dir.join(tier.track_filename(track_id));

    if let Ok(cached) = std::fs::read(&track_tier_path) {
        if !cached.is_empty() {
            let mime = detect_image_mime(&cached).to_string();
            return Some((cached, mime));
        }
    }

    if let Some((raw_bytes, raw_mime)) = extract_raw() {
        if let Ok(tiers) = resize_cover_tiers(&raw_bytes) {
            let _ = std::fs::create_dir_all(covers_dir);
            let _ = std::fs::remove_file(covers_dir.join(format!("{track_id}.bin")));
            let _ = std::fs::write(covers_dir.join(CoverTier::Thumb.track_filename(track_id)), &tiers.thumb_jpeg);
            let _ = std::fs::write(covers_dir.join(CoverTier::Full.track_filename(track_id)), &tiers.full_jpeg);
            let chosen = match tier {
                CoverTier::Thumb => tiers.thumb_jpeg,
                CoverTier::Full => tiers.full_jpeg,
            };
            return Some((chosen, "image/jpeg".to_string()));
        }
        return Some((raw_bytes, raw_mime));
    }

    let album_hash = album_cover_hash(artist, album, track_id);
    let album_tier_path = covers_dir.join(tier.filename(&album_hash));
    if let Ok(cached) = std::fs::read(&album_tier_path) {
        if !cached.is_empty() {
            let mime = detect_image_mime(&cached).to_string();
            return Some((cached, mime));
        }
    }

    None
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

pub fn has_version_query(uri: &http::Uri) -> bool {
    uri.query().is_some_and(|query| {
        query.split('&').any(|pair| {
            pair.split_once('=')
                .is_some_and(|(k, v)| k == "v" && !v.is_empty())
        })
    })
}

pub fn cache_control_for_uri(uri: &http::Uri) -> &'static str {
    if has_version_query(uri) {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache, must-revalidate"
    }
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

pub fn allowed_cors_origin(origin: Option<&str>) -> Option<&str> {
    let origin = origin?.trim();
    if matches!(
        origin,
        "tauri://localhost" | "https://tauri.localhost" | "http://tauri.localhost"
    ) {
        return Some(origin);
    }
    if let Some(rest) = origin
        .strip_prefix("http://localhost")
        .or_else(|| origin.strip_prefix("http://127.0.0.1"))
        .or_else(|| origin.strip_prefix("https://localhost"))
        .or_else(|| origin.strip_prefix("https://127.0.0.1"))
    {
        if rest.is_empty()
            || rest
                .strip_prefix(':')
                .is_some_and(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
        {
            return Some(origin);
        }
    }
    None
}

pub fn is_safe_segment(seg: &str) -> bool {
    !seg.is_empty() && !seg.contains("..") && !seg.contains('/') && !seg.contains('\\')
}

fn respond_bytes_with_range(
    bytes: &[u8],
    mime: &str,
    range_header: Option<&str>,
    cache_control: &str,
    cors_origin: Option<&str>,
) -> Response<Vec<u8>> {
    if let Some(hdr) = range_header {
        if let Some((start, end)) = parse_byte_range(hdr, bytes.len()) {
            let slice = bytes[start..=end].to_vec();
            let mut builder = Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_TYPE, mime)
                .header(header::CACHE_CONTROL, cache_control)
                .header(header::ACCEPT_RANGES, "bytes")
                .header(
                    header::CONTENT_RANGE,
                    format!("bytes {start}-{end}/{}", bytes.len()),
                )
                .header(header::CONTENT_LENGTH, slice.len());
            if let Some(origin) = cors_origin {
                builder = builder
                    .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin)
                    .header(header::VARY, "Origin");
            }
            return builder
                .body(slice)
                .unwrap_or_else(|_| Response::new(Vec::new()));
        }
    }

    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, cache_control)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, bytes.len());
    if let Some(origin) = cors_origin {
        builder = builder
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin)
            .header(header::VARY, "Origin");
    }
    builder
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

fn empty_cors_response(status: StatusCode, cors_origin: Option<&str>) -> Response<Vec<u8>> {
    let mut builder = Response::builder().status(status);
    if let Some(origin) = cors_origin {
        builder = builder
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin)
            .header(header::VARY, "Origin");
    }
    builder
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
    let cors_origin = allowed_cors_origin(
        req.headers()
            .get(header::ORIGIN)
            .and_then(|v| v.to_str().ok()),
    );
    let cache_control = cache_control_for_uri(req.uri());

    // udeck://cover/candidate/{candidate_id}
    if let Some(candidate_id) = path.strip_prefix("cover/candidate/") {
        if !is_safe_segment(candidate_id) {
            return empty_cors_response(StatusCode::BAD_REQUEST, cors_origin);
        }
        let target_url = {
            let guard = state.cover_candidates_cache.read().await;
            guard.get(candidate_id).cloned()
        };
        if let Some(url) = target_url {
            if let Ok((bytes, mime)) = state.cover_search.download_cover_bytes(&url).await {
                return respond_bytes_with_range(&bytes, &mime, range_hdr, cache_control, cors_origin);
            }
        }
        return empty_cors_response(StatusCode::NOT_FOUND, cors_origin);
    }

    // udeck://cover/album/{album_hash}/{thumb|full}
    if let Some(rest) = path.strip_prefix("cover/album/") {
        if rest.contains("..") || rest.contains('\\') {
            return empty_cors_response(StatusCode::BAD_REQUEST, cors_origin);
        }
        let (album_hash, tier) = match rest.split_once('/') {
            Some((h, "thumb")) if is_safe_segment(h) => (h, CoverTier::Thumb),
            Some((h, "full")) if is_safe_segment(h) => (h, CoverTier::Full),
            _ => return empty_cors_response(StatusCode::BAD_REQUEST, cors_origin),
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
                return respond_bytes_with_range(&cached, detect_image_mime(&cached), range_hdr, cache_control, cors_origin);
            }
        }
        return empty_cors_response(StatusCode::NOT_FOUND, cors_origin);
    }

    // udeck://cover/track/{track_id}?size=thumb|full or http://udeck.localhost/cover/track/{track_id}
    if let Some(track_id) = path.strip_prefix("cover/track/") {
        if !is_safe_segment(track_id) {
            return empty_cors_response(StatusCode::BAD_REQUEST, cors_origin);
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
            let track_tier_path = covers_dir.join(tier.track_filename(&track.id));
            let album_hash = album_cover_hash(&track.artist, &track.album, &track.id);
            let album_tier_path = covers_dir.join(tier.filename(&album_hash));

            // 1. Fast per-track disk cache hit (Desktop + Android)
            if let Ok(cached) = std::fs::read(&track_tier_path) {
                if !cached.is_empty() {
                    return respond_bytes_with_range(&cached, detect_image_mime(&cached), range_hdr, cache_control, cors_origin);
                }
            }

            // 2. Cap concurrent cold extractions
            let _permit = match state.cover_extract_semaphore.acquire().await {
                Ok(permit) => permit,
                Err(_) => return empty_cors_response(StatusCode::SERVICE_UNAVAILABLE, cors_origin),
            };

            // Re-check per-track disk cache after acquiring permit
            if let Ok(cached) = std::fs::read(&track_tier_path) {
                if !cached.is_empty() {
                    return respond_bytes_with_range(&cached, detect_image_mime(&cached), range_hdr, cache_control, cors_origin);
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
                    let _ = std::fs::remove_file(covers_dir.join(format!("track_{}_128.jpg", track.id)));
                    let _ = std::fs::remove_file(covers_dir.join(format!("track_{}_600.jpg", track.id)));
                    let _ = std::fs::remove_file(&legacy_cache_path);
                    let _ = std::fs::write(covers_dir.join(CoverTier::Thumb.track_filename(&track.id)), &tiers.thumb_jpeg);
                    let _ = std::fs::write(covers_dir.join(CoverTier::Full.track_filename(&track.id)), &tiers.full_jpeg);
                    let chosen = match tier {
                        CoverTier::Thumb => tiers.thumb_jpeg,
                        CoverTier::Full => tiers.full_jpeg,
                    };
                    return respond_bytes_with_range(&chosen, "image/jpeg", range_hdr, cache_control, cors_origin);
                }
                return respond_bytes_with_range(&raw_bytes, &raw_mime, range_hdr, cache_control, cors_origin);
            }

            // 3. Fallback to album-level cache only when track has no embedded/sidecar cover
            if let Ok(cached) = std::fs::read(&album_tier_path) {
                if !cached.is_empty() {
                    return respond_bytes_with_range(&cached, detect_image_mime(&cached), range_hdr, cache_control, cors_origin);
                }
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
        return empty_cors_response(StatusCode::NOT_FOUND, cors_origin);
    }

    // udeck://preview/{candidate_id}
    if let Some(candidate_id) = path.strip_prefix("preview/") {
        if !is_safe_segment(candidate_id) {
            return empty_cors_response(StatusCode::BAD_REQUEST, cors_origin);
        }
        let cid = candidate_id.to_string();
        if let Ok(bytes) = state.downloader.preview_audio(&cid).await {
            return respond_bytes_with_range(&bytes, "audio/mp4", range_hdr, cache_control, cors_origin);
        }
        return empty_cors_response(StatusCode::NOT_FOUND, cors_origin);
    }

    empty_cors_response(StatusCode::NOT_FOUND, cors_origin)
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

    fn make_solid_png_1x1(r: u8, g: u8, b: u8) -> Vec<u8> {
        // Minimal valid 1x1 RGB PNG (no external crates needed)
        fn crc32(data: &[u8]) -> u32 {
            let mut crc: u32 = 0xFFFF_FFFF;
            for &byte in data {
                crc ^= u32::from(byte);
                for _ in 0..8 {
                    let mask = (crc & 1).wrapping_neg();
                    crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
                }
            }
            !crc
        }
        fn adler32(data: &[u8]) -> u32 {
            let mut s1: u32 = 1;
            let mut s2: u32 = 0;
            for &b in data {
                s1 = (s1 + u32::from(b)) % 65521;
                s2 = (s2 + s1) % 65521;
            }
            (s2 << 16) | s1
        }
        fn chunk(tag: &[u8; 4], payload: &[u8], out: &mut Vec<u8>) {
            out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
            out.extend_from_slice(tag);
            out.extend_from_slice(payload);
            let mut crc_buf = Vec::with_capacity(4 + payload.len());
            crc_buf.extend_from_slice(tag);
            crc_buf.extend_from_slice(payload);
            out.extend_from_slice(&crc32(&crc_buf).to_be_bytes());
        }

        let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        // IHDR: 1x1, 8-bit RGB (color type 2)
        chunk(b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0], &mut png);
        // Raw scanline: filter=0, R, G, B
        let raw = [0u8, r, g, b];
        let adler = adler32(&raw);
        let mut zlib = vec![0x78, 0x01, 0x01, 0x04, 0x00, 0xFB, 0xFF];
        zlib.extend_from_slice(&raw);
        zlib.extend_from_slice(&adler.to_be_bytes());
        chunk(b"IDAT", &zlib, &mut png);
        chunk(b"IEND", &[], &mut png);
        png
    }

    #[test]
    fn tracks_in_same_album_with_distinct_covers_do_not_collide() {
        let dir = std::env::temp_dir().join(format!("udeck_proto_cover_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();

        let red_png = make_solid_png_1x1(255, 0, 0);
        let blue_png = make_solid_png_1x1(0, 0, 255);

        let (bytes_1, _) = resolve_track_cover_with_cache(
            &dir,
            "Same Artist",
            "Same Album",
            "track-1",
            CoverTier::Thumb,
            || Some((red_png.clone(), "image/png".to_string())),
        )
        .expect("track-1 cover should resolve");

        let (bytes_2, _) = resolve_track_cover_with_cache(
            &dir,
            "Same Artist",
            "Same Album",
            "track-2",
            CoverTier::Thumb,
            || Some((blue_png.clone(), "image/png".to_string())),
        )
        .expect("track-2 cover should resolve");

        let _ = std::fs::remove_dir_all(&dir);
        assert_ne!(
            bytes_1, bytes_2,
            "Two tracks in the same album with distinct embedded covers must not share the same cached image"
        );
    }

    #[test]
    fn cache_control_uses_immutable_only_when_version_query_present() {
        let versioned: http::Uri = "udeck://cover/track/t-1?size=thumb&v=12345".parse().unwrap();
        assert_eq!(
            cache_control_for_uri(&versioned),
            "public, max-age=31536000, immutable"
        );
        let unversioned: http::Uri = "udeck://cover/track/t-1?size=thumb".parse().unwrap();
        assert_eq!(
            cache_control_for_uri(&unversioned),
            "no-cache, must-revalidate"
        );
        let empty_v: http::Uri = "udeck://cover/track/t-1?v=".parse().unwrap();
        assert_eq!(
            cache_control_for_uri(&empty_v),
            "no-cache, must-revalidate"
        );
    }

    #[test]
    fn resolve_track_cover_cleans_legacy_bin_after_generating_tiers() {
        let dir = std::env::temp_dir().join(format!("udeck_proto_bin_cleanup_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let bin_path = dir.join("track-bin.bin");
        let png = make_solid_png_1x1(10, 200, 30);
        std::fs::write(&bin_path, &png).unwrap();

        let _ = resolve_track_cover_with_cache(
            &dir,
            "Artist",
            "Album",
            "track-bin",
            CoverTier::Thumb,
            || Some((png.clone(), "image/png".to_string())),
        )
        .expect("should resolve");

        assert!(!bin_path.exists(), "legacy .bin file should be deleted after tier generation");
        assert!(dir.join("track_track-bin_256.jpg").exists());
        assert!(dir.join("track_track-bin_1000.jpg").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn allowed_cors_origin_restricts_to_tauri_and_localhost() {
        assert_eq!(allowed_cors_origin(Some("tauri://localhost")), Some("tauri://localhost"));
        assert_eq!(allowed_cors_origin(Some("https://tauri.localhost")), Some("https://tauri.localhost"));
        assert_eq!(allowed_cors_origin(Some("http://tauri.localhost")), Some("http://tauri.localhost"));
        assert_eq!(allowed_cors_origin(Some("http://localhost:1420")), Some("http://localhost:1420"));
        assert_eq!(allowed_cors_origin(Some("http://127.0.0.1:5173")), Some("http://127.0.0.1:5173"));
        assert_eq!(allowed_cors_origin(Some("https://localhost")), Some("https://localhost"));
        assert_eq!(allowed_cors_origin(Some("https://evil.example")), None);
        assert_eq!(allowed_cors_origin(Some("http://localhost.evil.example")), None);
        assert_eq!(allowed_cors_origin(None), None);
    }

    #[test]
    fn is_safe_segment_rejects_traversal_and_backslashes() {
        assert!(is_safe_segment("track-123"));
        assert!(!is_safe_segment(""));
        assert!(!is_safe_segment("../etc"));
        assert!(!is_safe_segment("a/b"));
        assert!(!is_safe_segment(r"a\b"));
    }
}
