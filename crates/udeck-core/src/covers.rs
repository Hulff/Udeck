use std::io::Cursor;
use std::path::Path;
use std::sync::OnceLock;

use lofty::config::WriteOptions;
use lofty::file::TaggedFileExt;
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::probe::Probe;
use lofty::tag::{Tag, TagExt};
use regex::Regex;

use crate::error::{CoreError, CoreResult};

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

    tag.save_to_path(path, WriteOptions::default())
        .map_err(|e| CoreError::Storage(format!("Failed to save embedded cover: {e}")))?;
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
        tag.save_to_path(path, WriteOptions::default())
            .map_err(|e| CoreError::Storage(format!("Failed to remove embedded cover: {e}")))?;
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
}
