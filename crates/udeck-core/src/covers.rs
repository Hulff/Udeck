use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView};
use lofty::file::TaggedFileExt;
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::probe::Probe;
use lofty::tag::Tag;
use regex::Regex;
use sha2::{Digest, Sha256};

use crate::error::{CoreError, CoreResult};
use crate::rules::normalize_text;
use crate::tags::save_tag_atomically;

pub const MAX_COVER_BYTES: usize = 5 * 1024 * 1024;
pub const THUMB_MAX_DIM: u32 = 256;
pub const FULL_MAX_DIM: u32 = 1000;
const JPEG_QUALITY: u8 = 86;

#[derive(Debug, Clone)]
pub struct CoverTiers {
    pub thumb_jpeg: Vec<u8>,
    pub full_jpeg: Vec<u8>,
}

fn strip_topic_suffix_for_hash(artist: &str) -> String {
    let mut trimmed = artist.trim().to_string();
    let lower = trimmed.to_lowercase();
    if lower.ends_with(" - topic") && trimmed.len() >= 8 {
        trimmed = trimmed[..trimmed.len() - 8].trim().to_string();
    }
    let lower2 = trimmed.to_lowercase();
    if lower2.ends_with("vevo") && trimmed.len() > 4 {
        let prefix = trimmed[..trimmed.len() - 4]
            .trim_end_matches(|c: char| c.is_whitespace() || c == '.' || c == '_' || c == '-');
        if !prefix.is_empty() {
            trimmed = prefix.trim().to_string();
        }
    }
    trimmed
}

/// Deterministic 24-hex-char cache key shared by all tracks of an album (or per-track for singles).
pub fn album_cover_hash(artist: &str, album: &str, track_id: &str) -> String {
    let norm_album = normalize_text(album);
    let key_input = if !norm_album.is_empty() {
        let norm_artist = normalize_text(&strip_topic_suffix_for_hash(artist));
        format!("album::{norm_artist}::{norm_album}")
    } else {
        format!("track::{track_id}")
    };
    let mut hasher = Sha256::new();
    hasher.update(key_input.as_bytes());
    let digest = format!("{:x}", hasher.finalize());
    digest.chars().take(24).collect()
}

fn row_is_solid_bar(rgb: &image::RgbImage, y: u32, white: bool) -> bool {
    let w = rgb.width();
    let step = (w / 32).max(1);
    let mut total = 0u32;
    let mut matched = 0u32;
    let mut x = 0;
    while x < w {
        let [r, g, b] = rgb.get_pixel(x, y).0;
        let ok = if white {
            r >= 240 && g >= 240 && b >= 240
        } else {
            r <= 18 && g <= 18 && b <= 18
        };
        if ok {
            matched += 1;
        }
        total += 1;
        x += step;
    }
    total > 0 && matched * 100 >= total * 95
}

fn col_is_solid_bar(rgb: &image::RgbImage, x: u32, y_start: u32, y_end: u32, white: bool) -> bool {
    let span = y_end.saturating_sub(y_start);
    if span == 0 {
        return false;
    }
    let step = (span / 32).max(1);
    let mut total = 0u32;
    let mut matched = 0u32;
    let mut y = y_start;
    while y < y_end {
        let [r, g, b] = rgb.get_pixel(x, y).0;
        let ok = if white {
            r >= 240 && g >= 240 && b >= 240
        } else {
            r <= 18 && g <= 18 && b <= 18
        };
        if ok {
            matched += 1;
        }
        total += 1;
        y += step;
    }
    total > 0 && matched * 100 >= total * 95
}

fn trim_letterbox_bars(img: &DynamicImage) -> DynamicImage {
    let rgb = img.to_rgb8();
    let (w, h) = rgb.dimensions();
    if w < 32 || h < 32 {
        return img.clone();
    }

    let max_y_trim = (h * 35) / 100;
    let mut top = 0u32;
    while top < max_y_trim && (row_is_solid_bar(&rgb, top, true) || row_is_solid_bar(&rgb, top, false)) {
        top += 1;
    }
    let mut bottom = 0u32;
    while bottom < max_y_trim
        && h - 1 - bottom > top
        && (row_is_solid_bar(&rgb, h - 1 - bottom, true) || row_is_solid_bar(&rgb, h - 1 - bottom, false))
    {
        bottom += 1;
    }

    let (y_start, y_end) = if h.saturating_sub(top + bottom) >= (h / 4).max(16) {
        (top, h - bottom)
    } else {
        (0, h)
    };

    let max_x_trim = (w * 35) / 100;
    let mut left = 0u32;
    while left < max_x_trim
        && (col_is_solid_bar(&rgb, left, y_start, y_end, true)
            || col_is_solid_bar(&rgb, left, y_start, y_end, false))
    {
        left += 1;
    }
    let mut right = 0u32;
    while right < max_x_trim
        && w - 1 - right > left
        && (col_is_solid_bar(&rgb, w - 1 - right, y_start, y_end, true)
            || col_is_solid_bar(&rgb, w - 1 - right, y_start, y_end, false))
    {
        right += 1;
    }

    let (x_start, x_end) = if w.saturating_sub(left + right) >= (w / 4).max(16) {
        (left, w - right)
    } else {
        (0, w)
    };

    if x_start == 0 && y_start == 0 && x_end == w && y_end == h {
        return img.clone();
    }
    img.crop_imm(x_start, y_start, x_end - x_start, y_end - y_start)
}

fn center_square_crop(img: &DynamicImage) -> DynamicImage {
    let (w, h) = img.dimensions();
    if w == h {
        return img.clone();
    }
    let side = w.min(h);
    let x = (w - side) / 2;
    let y = (h - side) / 2;
    img.crop_imm(x, y, side, side)
}

fn encode_resized_jpeg(img: &DynamicImage, max_dim: u32, filter: FilterType) -> CoreResult<Vec<u8>> {
    let (w, h) = img.dimensions();
    let resized = if w > max_dim || h > max_dim {
        img.resize_exact(max_dim, max_dim, filter)
    } else {
        img.clone()
    };
    let rgb = resized.to_rgb8();
    let mut out = Vec::new();
    let encoder = JpegEncoder::new_with_quality(&mut out, JPEG_QUALITY);
    rgb.write_with_encoder(encoder)
        .map_err(|e| CoreError::Storage(format!("Failed to encode cover JPEG: {e}")))?;
    Ok(out)
}

/// Decode JPEG/PNG/WebP cover bytes, center square-crop non-square art, and produce 256px and 1000px JPEG tiers.
pub fn resize_cover_tiers(raw_bytes: &[u8]) -> CoreResult<CoverTiers> {
    if raw_bytes.is_empty() {
        return Err(CoreError::Validation("Empty cover image bytes".into()));
    }
    if raw_bytes.len() > MAX_COVER_BYTES {
        return Err(CoreError::Validation(format!(
            "Cover image exceeds {} byte limit",
            MAX_COVER_BYTES
        )));
    }
    let decoded = image::load_from_memory(raw_bytes)
        .map_err(|e| CoreError::Validation(format!("Unsupported or corrupt cover image: {e}")))?;
    let trimmed = trim_letterbox_bars(&decoded);
    let square = center_square_crop(&trimmed);
    let thumb_jpeg = encode_resized_jpeg(&square, THUMB_MAX_DIM, FilterType::Lanczos3)?;
    let full_jpeg = encode_resized_jpeg(&square, FULL_MAX_DIM, FilterType::Lanczos3)?;
    Ok(CoverTiers {
        thumb_jpeg,
        full_jpeg,
    })
}

/// Write resized 256px/1000px cover tiers to disk cache.
/// When `single_track_only` is true, writes only per-track cache files without overwriting the shared album cache.
pub fn write_cover_cache_tiers(
    covers_dir: &Path,
    album_hash: &str,
    track_ids: &[String],
    tiers: &CoverTiers,
    single_track_only: bool,
) -> CoreResult<()> {
    std::fs::create_dir_all(covers_dir)
        .map_err(|e| CoreError::Storage(format!("Failed to create covers dir: {e}")))?;
    if !single_track_only {
        std::fs::write(covers_dir.join(format!("{album_hash}_256.jpg")), &tiers.thumb_jpeg)
            .map_err(|e| CoreError::Storage(format!("Failed to write album thumb cache: {e}")))?;
        std::fs::write(covers_dir.join(format!("{album_hash}_1000.jpg")), &tiers.full_jpeg)
            .map_err(|e| CoreError::Storage(format!("Failed to write album full cache: {e}")))?;
    }
    for id in track_ids {
        let _ = std::fs::remove_file(covers_dir.join(format!("{id}.bin")));
        let _ = std::fs::remove_file(covers_dir.join(format!("track_{id}_128.jpg")));
        let _ = std::fs::remove_file(covers_dir.join(format!("track_{id}_600.jpg")));
        let _ = std::fs::write(covers_dir.join(format!("track_{id}_256.jpg")), &tiers.thumb_jpeg);
        let _ = std::fs::write(covers_dir.join(format!("track_{id}_1000.jpg")), &tiers.full_jpeg);
    }
    Ok(())
}

/// Remove legacy 128px/600px cached cover files so higher-resolution tiers are regenerated on demand.
pub fn cleanup_legacy_cover_thumbnails(covers_dir: &Path) -> usize {
    let Ok(entries) = std::fs::read_dir(covers_dir) else {
        return 0;
    };
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if (name.ends_with("_128.jpg") || name.ends_with("_600.jpg"))
            && std::fs::remove_file(&path).is_ok()
        {
            removed += 1;
        }
    }
    removed
}

/// Discover a folder sidecar cover image (cover.jpg, folder.jpg, front.png, etc.) next to an audio file.
pub fn find_folder_sidecar_cover(audio_path: &Path) -> Option<PathBuf> {
    const SIDECAR_NAMES: &[&str] = &[
        "cover.jpg",
        "cover.jpeg",
        "cover.png",
        "cover.webp",
        "folder.jpg",
        "folder.jpeg",
        "folder.png",
        "front.jpg",
        "front.jpeg",
        "front.png",
        "album.jpg",
        "album.jpeg",
        "album.png",
    ];
    let dir = audio_path.parent()?;
    let entries = std::fs::read_dir(dir).ok()?;
    let mut files: Vec<PathBuf> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            files.push(path);
        }
    }
    for target in SIDECAR_NAMES {
        if let Some(found) = files.iter().find(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.eq_ignore_ascii_case(target))
                .unwrap_or(false)
        }) {
            return Some(found.clone());
        }
    }
    None
}

fn yt_url_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)https?://(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)/[^\s<>\]\)]+")
            .expect("valid yt url regex")
    })
}

fn yt_id_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[A-Za-z0-9_-]{11}$").expect("valid yt id regex"))
}

/// Transiently extract a YouTube video ID from text/URL without ever persisting it.
pub fn extract_youtube_video_id(text: &str) -> Option<String> {
    for mat in yt_url_re().find_iter(text) {
        let url = mat.as_str().trim_end_matches(['.', ',', ';', ':', '!', '?']);
        if let Some(idx) = url.find("youtu.be/") {
            let rest = &url[idx + "youtu.be/".len()..];
            let seg = rest.split(['/', '?', '&']).next().unwrap_or("");
            if yt_id_re().is_match(seg) {
                return Some(seg.to_string());
            }
        }
        if let Some(v_idx) = url.find("v=") {
            let rest = &url[v_idx + 2..];
            let seg = rest.split(['&', '#']).next().unwrap_or("");
            if yt_id_re().is_match(seg) {
                return Some(seg.to_string());
            }
        }
    }
    None
}

pub fn has_embedded_cover(path: &Path) -> bool {
    Probe::open(path)
        .ok()
        .and_then(|p| p.read().ok())
        .and_then(|f| {
            f.primary_tag()
                .or_else(|| f.first_tag())
                .map(|t| !t.pictures().is_empty())
        })
        .unwrap_or(false)
}

pub fn read_embedded_cover(path: &Path) -> CoreResult<Option<(Vec<u8>, String)>> {
    let tagged_file = Probe::open(path)
        .map_err(|e| CoreError::Storage(format!("Failed to open audio file for cover: {e}")))?
        .read()
        .map_err(|e| CoreError::Storage(format!("Failed to read audio file for cover: {e}")))?;

    Ok(extract_cover_from_tagged_file(&tagged_file))
}

pub fn read_embedded_cover_from_bytes(bytes: &[u8]) -> CoreResult<Option<(Vec<u8>, String)>> {
    let tagged_file = Probe::new(Cursor::new(bytes))
        .guess_file_type()
        .map_err(|e| CoreError::Storage(format!("Failed to probe audio bytes for cover: {e}")))?
        .read()
        .map_err(|e| CoreError::Storage(format!("Failed to read audio bytes for cover: {e}")))?;

    Ok(extract_cover_from_tagged_file(&tagged_file))
}

fn extract_cover_from_tagged_file(tagged_file: &lofty::file::TaggedFile) -> Option<(Vec<u8>, String)> {
    let tag = tagged_file.primary_tag().or_else(|| tagged_file.first_tag())?;
    let pic = tag
        .pictures()
        .iter()
        .find(|p| p.pic_type() == PictureType::CoverFront)
        .or_else(|| tag.pictures().first())?;
    let mime = pic
        .mime_type()
        .map(|m| m.as_str().to_string())
        .unwrap_or_else(|| "image/jpeg".to_string());
    Some((pic.data().to_vec(), mime))
}

pub fn embed_cover_jpeg(path: &Path, jpeg_bytes: &[u8]) -> CoreResult<()> {
    let mut tagged_file = Probe::open(path)
        .map_err(|e| CoreError::Storage(format!("Failed to open audio file for cover embed: {e}")))?
        .read()
        .map_err(|e| CoreError::Storage(format!("Failed to read audio file for cover embed: {e}")))?;

    let tag_type = tagged_file.primary_tag_type();
    if tagged_file.primary_tag().is_none() {
        tagged_file.insert_tag(Tag::new(tag_type));
    }
    let tag = tagged_file
        .primary_tag_mut()
        .ok_or_else(|| CoreError::Storage("Unable to initialize primary tag".into()))?;

    let mut cursor = Cursor::new(jpeg_bytes);
    let mut picture = Picture::from_reader(&mut cursor)
        .unwrap_or_else(|_| Picture::new_unchecked(PictureType::CoverFront, Some(MimeType::Jpeg), None, jpeg_bytes.to_vec()));
    picture.set_pic_type(PictureType::CoverFront);
    tag.remove_picture_type(PictureType::CoverFront);
    tag.push_picture(picture);

    save_tag_atomically(path, tag, "Failed to save embedded cover")?;
    Ok(())
}

pub fn remove_embedded_cover(path: &Path) -> CoreResult<()> {
    let mut tagged_file = Probe::open(path)
        .map_err(|e| CoreError::Storage(format!("Failed to open audio file: {e}")))?
        .read()
        .map_err(|e| CoreError::Storage(format!("Failed to read audio file: {e}")))?;

    if let Some(tag) = tagged_file.primary_tag_mut() {
        while !tag.pictures().is_empty() {
            tag.remove_picture(0);
        }
        save_tag_atomically(path, tag, "Failed to remove embedded cover")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::process::Command;

    #[test]
    fn embeds_reads_and_removes_cover_on_m4a_and_opus() {
        let root = std::env::temp_dir().join("udeck_covers_test");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create temp dir");

        // Minimal 1x1 JPEG bytes
        let img_path = root.join("cover.jpg");
        let jpg_status = Command::new("ffmpeg")
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                "color=c=red:s=64x64",
                "-frames:v",
                "1",
                img_path.to_str().expect("utf8 path"),
            ])
            .status()
            .expect("ffmpeg jpeg");
        assert!(jpg_status.success());
        let jpeg_bytes = fs::read(&img_path).expect("read jpeg");

        for (name, codec) in [("test.m4a", "aac"), ("test.opus", "libopus")] {
            let audio_path = root.join(name);
            let st = Command::new("ffmpeg")
                .args([
                    "-y",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=440:duration=1",
                    "-c:a",
                    codec,
                    audio_path.to_str().expect("utf8 path"),
                ])
                .status()
                .expect("ffmpeg audio");
            assert!(st.success());

            assert!(!has_embedded_cover(&audio_path));
            embed_cover_jpeg(&audio_path, &jpeg_bytes).expect("embed cover");
            assert!(has_embedded_cover(&audio_path));

            let (read_bytes, _mime) = read_embedded_cover(&audio_path)
                .expect("read cover")
                .expect("cover present");
            assert_eq!(read_bytes, jpeg_bytes);

            remove_embedded_cover(&audio_path).expect("remove cover");
            assert!(!has_embedded_cover(&audio_path));
        }

        assert_eq!(
            extract_youtube_video_id("https://www.youtube.com/watch?v=Mtd24QIBJ5Y"),
            Some("Mtd24QIBJ5Y".to_string())
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn album_cover_hash_is_deterministic_and_normalizes_case_accents_and_topic() {
        let h1 = album_cover_hash("Caetano Veloso - Topic", "Transa", "t-1");
        let h2 = album_cover_hash("CAETANO VELOSO", "tránsà", "t-2");
        assert_eq!(h1, h2);
        assert_eq!(h1.len(), 24);

        let s1 = album_cover_hash("Artist", "", "t-1");
        let s2 = album_cover_hash("Artist", "", "t-2");
        assert_ne!(s1, s2);
    }

    #[test]
    fn resize_cover_tiers_produces_128_and_600_jpegs_and_rejects_oversized_or_invalid() {
        let root = std::env::temp_dir().join("udeck_cover_tiers_test");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create temp dir");
        let img_path = root.join("big.png");
        let status = Command::new("ffmpeg")
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=800x800",
                "-frames:v",
                "1",
                img_path.to_str().expect("utf8 path"),
            ])
            .status()
            .expect("ffmpeg png");
        assert!(status.success());
        let raw_png = fs::read(&img_path).expect("read png");

        let tiers = resize_cover_tiers(&raw_png).expect("resize tiers");
        assert!(tiers.thumb_jpeg.starts_with(&[0xFF, 0xD8]));
        assert!(tiers.full_jpeg.starts_with(&[0xFF, 0xD8]));
        assert!(tiers.thumb_jpeg.len() < tiers.full_jpeg.len() + 1024);

        assert!(resize_cover_tiers(&[]).is_err());
        assert!(resize_cover_tiers(b"not an image").is_err());
        let oversized = vec![0u8; MAX_COVER_BYTES + 1];
        assert!(resize_cover_tiers(&oversized).is_err());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn find_folder_sidecar_cover_discovers_cover_jpg_in_track_dir() {
        let root = std::env::temp_dir().join("udeck_sidecar_test");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create temp dir");
        let audio = root.join("01 - Track.mp3");
        let sidecar = root.join("Cover.JPG");
        fs::write(&audio, b"fake").expect("write audio");
        fs::write(&sidecar, b"fakejpg").expect("write sidecar");

        let found = find_folder_sidecar_cover(&audio).expect("sidecar found");
        assert_eq!(found, sidecar);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resize_cover_tiers_uses_256_and_1000_max_dims_and_cleans_legacy_thumbs() {
        let root = std::env::temp_dir().join("udeck_cover_hires_test");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create temp dir");

        let img_path = root.join("large.png");
        let status = Command::new("ffmpeg")
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                "color=c=green:s=1400x1400",
                "-frames:v",
                "1",
                img_path.to_str().expect("utf8 path"),
            ])
            .status()
            .expect("ffmpeg png");
        assert!(status.success());
        let raw_png = fs::read(&img_path).expect("read png");

        let tiers = resize_cover_tiers(&raw_png).expect("resize tiers");
        let thumb_img = image::load_from_memory(&tiers.thumb_jpeg).expect("decode thumb");
        let full_img = image::load_from_memory(&tiers.full_jpeg).expect("decode full");
        assert_eq!(thumb_img.dimensions(), (256, 256));
        assert_eq!(full_img.dimensions(), (1000, 1000));

        fs::write(root.join("track_t1_128.jpg"), b"old128").unwrap();
        fs::write(root.join("track_t1_600.jpg"), b"old600").unwrap();
        fs::write(root.join("track_t1_256.jpg"), b"new256").unwrap();
        let removed = cleanup_legacy_cover_thumbnails(&root);
        assert_eq!(removed, 2);
        assert!(!root.join("track_t1_128.jpg").exists());
        assert!(!root.join("track_t1_600.jpg").exists());
        assert!(root.join("track_t1_256.jpg").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn single_track_cover_write_does_not_overwrite_shared_album_cache() {
        let root = std::env::temp_dir().join("udeck_single_track_cover_test");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).expect("create temp dir");

        let tiers = CoverTiers {
            thumb_jpeg: vec![0xFF, 0xD8, 1, 2],
            full_jpeg: vec![0xFF, 0xD8, 3, 4],
        };
        let album_hash = album_cover_hash("Artist", "Album", "t1");
        fs::write(root.join(format!("{album_hash}_256.jpg")), b"existing_album_thumb").unwrap();
        fs::write(root.join("track_t2_256.jpg"), b"other_track_thumb").unwrap();

        write_cover_cache_tiers(&root, &album_hash, &["t1".to_string()], &tiers, true)
            .expect("write single track cover");

        assert_eq!(
            fs::read(root.join(format!("{album_hash}_256.jpg"))).unwrap(),
            b"existing_album_thumb"
        );
        assert_eq!(
            fs::read(root.join("track_t2_256.jpg")).unwrap(),
            b"other_track_thumb"
        );
        assert_eq!(
            fs::read(root.join("track_t1_256.jpg")).unwrap(),
            tiers.thumb_jpeg
        );
        assert_eq!(
            fs::read(root.join("track_t1_1000.jpg")).unwrap(),
            tiers.full_jpeg
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resize_cover_tiers_center_crops_nonsquare_16_9_to_square() {
        let mut buf = image::RgbImage::new(1280, 720);
        // Paint left/right sidebars red and center 720x720 square green to verify center crop.
        for (x, _y, px) in buf.enumerate_pixels_mut() {
            if (280..1000).contains(&x) {
                *px = image::Rgb([0, 200, 0]);
            } else {
                *px = image::Rgb([220, 0, 0]);
            }
        }
        let mut raw_png = Vec::new();
        DynamicImage::ImageRgb8(buf)
            .write_to(&mut Cursor::new(&mut raw_png), image::ImageFormat::Png)
            .expect("encode 16:9 png");

        let tiers = resize_cover_tiers(&raw_png).expect("resize 16:9 tiers");
        let thumb_img = image::load_from_memory(&tiers.thumb_jpeg).expect("decode thumb");
        let full_img = image::load_from_memory(&tiers.full_jpeg).expect("decode full");

        assert_eq!(thumb_img.dimensions(), (256, 256));
        assert_eq!(full_img.dimensions(), (720, 720));

        // Edge pixel of cropped image must come from the green center, not red sidebars.
        let sample = full_img.to_rgb8().get_pixel(10, 360).0;
        assert!(sample[1] > sample[0], "expected green center after crop, got {sample:?}");
    }

    #[test]
    fn resize_cover_tiers_trims_white_letterbox_bars_from_square_cover() {
        let mut buf = image::RgbImage::new(600, 600);
        for (_x, y, px) in buf.enumerate_pixels_mut() {
            if (120..480).contains(&y) {
                *px = image::Rgb([0, 180, 0]);
            } else {
                *px = image::Rgb([255, 255, 255]);
            }
        }
        let mut raw_png = Vec::new();
        DynamicImage::ImageRgb8(buf)
            .write_to(&mut Cursor::new(&mut raw_png), image::ImageFormat::Png)
            .expect("encode square png with white bars");

        let tiers = resize_cover_tiers(&raw_png).expect("resize square with white bars");
        let thumb_img = image::load_from_memory(&tiers.thumb_jpeg).expect("decode thumb");
        let full_img = image::load_from_memory(&tiers.full_jpeg).expect("decode full");

        assert_eq!(thumb_img.dimensions(), (256, 256));
        assert_eq!(full_img.dimensions(), (360, 360));

        let full_rgb = full_img.to_rgb8();
        let top_px = full_rgb.get_pixel(180, 5).0;
        let bottom_px = full_rgb.get_pixel(180, 354).0;
        assert!(
            top_px[1] > top_px[0] + 50 && top_px[1] > top_px[2] + 50,
            "expected green at top edge after trimming white bar, got {top_px:?}"
        );
        assert!(
            bottom_px[1] > bottom_px[0] + 50 && bottom_px[1] > bottom_px[2] + 50,
            "expected green at bottom edge after trimming white bar, got {bottom_px:?}"
        );
    }

    #[test]
    fn resize_cover_tiers_trims_white_and_black_bars_from_16_9_thumbnail() {
        let mut buf = image::RgbImage::new(1280, 720);
        for (_x, y, px) in buf.enumerate_pixels_mut() {
            if (90..630).contains(&y) {
                *px = image::Rgb([0, 100, 220]);
            } else {
                *px = image::Rgb([252, 252, 252]);
            }
        }
        let mut raw_png = Vec::new();
        DynamicImage::ImageRgb8(buf)
            .write_to(&mut Cursor::new(&mut raw_png), image::ImageFormat::Png)
            .expect("encode 16:9 png with white bars");

        let tiers = resize_cover_tiers(&raw_png).expect("resize 16:9 with white bars");
        let full_img = image::load_from_memory(&tiers.full_jpeg).expect("decode full");
        assert_eq!(full_img.dimensions(), (540, 540));

        let full_rgb = full_img.to_rgb8();
        let top_px = full_rgb.get_pixel(270, 8).0;
        assert!(
            top_px[2] > top_px[0] + 50 && top_px[2] > top_px[1] + 50,
            "expected blue at top edge after trimming 16:9 white bars, got {top_px:?}"
        );

        // Also verify solid black top/bottom bars are trimmed from 1:1 cover
        let mut black_buf = image::RgbImage::new(400, 400);
        for (_x, y, px) in black_buf.enumerate_pixels_mut() {
            if (80..320).contains(&y) {
                *px = image::Rgb([220, 20, 20]);
            } else {
                *px = image::Rgb([4, 4, 4]);
            }
        }
        let mut black_png = Vec::new();
        DynamicImage::ImageRgb8(black_buf)
            .write_to(&mut Cursor::new(&mut black_png), image::ImageFormat::Png)
            .expect("encode square png with black bars");

        let black_tiers = resize_cover_tiers(&black_png).expect("resize square with black bars");
        let black_full = image::load_from_memory(&black_tiers.full_jpeg).expect("decode black full");
        assert_eq!(black_full.dimensions(), (240, 240));
        let black_top = black_full.to_rgb8().get_pixel(120, 5).0;
        assert!(
            black_top[0] > black_top[1] + 50 && black_top[0] > black_top[2] + 50,
            "expected red at top edge after trimming black bar, got {black_top:?}"
        );
    }
}
