use std::path::Path;

use http::{header, Request, Response, StatusCode};
use udeck_core::covers::read_embedded_cover;

use crate::state::CoreState;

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
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, bytes.len())
        .body(bytes.to_vec())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

pub fn normalize_udeck_route(uri: &http::Uri) -> String {
    let path = uri.path().trim_start_matches('/');
    if let Some(host) = uri.host() {
        if !host.is_empty() && host != "udeck.localhost" {
            return if path.is_empty() {
                host.to_string()
            } else {
                format!("{host}/{path}")
            };
        }
    }
    path.to_string()
}

pub fn handle_udeck_protocol(state: &CoreState, req: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let route = normalize_udeck_route(req.uri());
    let path = route.as_str();
    let range_hdr = req
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok());

    // udeck://cover/track/{track_id} or http://udeck.localhost/cover/track/{track_id}
    if let Some(track_id) = path.strip_prefix("cover/track/") {
        if track_id.contains("..") || track_id.contains('/') {
            return Response::builder()
                .status(StatusCode::BAD_REQUEST)
                .body(Vec::new())
                .unwrap();
        }
        if let Ok(Some(track)) = state.db.get_track(track_id) {
            if let Ok(Some((bytes, mime))) = read_embedded_cover(Path::new(&track.path)) {
                return respond_bytes_with_range(&bytes, &mime, range_hdr);
            }
        }
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(Vec::new())
            .unwrap();
    }

    // udeck://preview/{candidate_id}
    if let Some(candidate_id) = path.strip_prefix("preview/") {
        if candidate_id.contains("..") || candidate_id.contains('/') {
            return Response::builder()
                .status(StatusCode::BAD_REQUEST)
                .body(Vec::new())
                .unwrap();
        }
        let dl = state.downloader.clone();
        let cid = candidate_id.to_string();
        let res = tauri::async_runtime::block_on(async move { dl.preview_audio(&cid).await });
        if let Ok(bytes) = res {
            return respond_bytes_with_range(&bytes, "audio/mp4", range_hdr);
        }
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(Vec::new())
            .unwrap();
    }

    Response::builder()
        .status(StatusCode::NOT_FOUND)
        .body(Vec::new())
        .unwrap()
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

        let preview_uri: http::Uri = "udeck://preview/vid_1".parse().unwrap();
        assert_eq!(normalize_udeck_route(&preview_uri), "preview/vid_1");
    }
}
