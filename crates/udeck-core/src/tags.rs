use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};

use lofty::config::WriteOptions;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey, Tag, TagExt};
use uuid::Uuid;

use crate::error::{CoreError, CoreResult};

struct TempFileGuard {
    path: PathBuf,
    armed: bool,
}

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

/// Verify that `path` can be re-opened, its audio format detected, and its tags read cleanly.
pub(crate) fn verify_audio_file_readable(path: &Path, error_context: &str) -> CoreResult<()> {
    Probe::open(path)
        .map_err(|e| CoreError::Storage(format!("{error_context} (verify open): {e}")))?
        .guess_file_type()
        .map_err(|e| CoreError::Storage(format!("{error_context} (verify type): {e}")))?
        .read()
        .map_err(|e| CoreError::Storage(format!("{error_context} (verify read): {e}")))?;
    Ok(())
}

/// Atomically persist a `lofty` tag to `path`:
/// 1. Copy `path` to a unique temporary file in the same directory (preserving extension & permissions).
/// 2. Apply `tag.save_to_path` to the temporary copy.
/// 3. `sync_all()` (`fsync`) the temporary file.
/// 4. Re-open and verify the temporary file via `Probe::open(&tmp_path)?.guess_file_type()?.read()`.
/// 5. Atomically `rename` the temporary file over `path` (and best-effort sync parent directory on Unix).
///
/// If any step fails, the temporary file is removed and `path` remains untouched.
pub(crate) fn save_tag_atomically(path: &Path, tag: &Tag, error_context: &str) -> CoreResult<()> {
    save_tag_atomically_with_verify(path, tag, error_context, |tmp_path| {
        verify_audio_file_readable(tmp_path, error_context)
    })
}

pub(crate) fn save_tag_atomically_with_verify<F>(
    path: &Path,
    tag: &Tag,
    error_context: &str,
    verify: F,
) -> CoreResult<()>
where
    F: FnOnce(&Path) -> CoreResult<()>,
{
    let parent = match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let orig_meta = fs::metadata(path)?;
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .filter(|s| !s.is_empty());
    let tmp_name = match ext {
        Some(ext) => format!(".udeck-tmp-{}.{ext}", Uuid::new_v4()),
        None => format!(".udeck-tmp-{}", Uuid::new_v4()),
    };
    let tmp_path = parent.join(tmp_name);

    let mut guard = TempFileGuard::new(tmp_path.clone());
    {
        let mut src = File::open(path)?;
        let mut dst = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        io::copy(&mut src, &mut dst)?;
        drop(dst);
    }

    fs::set_permissions(&tmp_path, orig_meta.permissions())?;

    tag.save_to_path(&tmp_path, WriteOptions::default())
        .map_err(|e| CoreError::Storage(format!("{error_context}: {e}")))?;

    {
        let tmp_file = OpenOptions::new().read(true).write(true).open(&tmp_path)?;
        tmp_file.sync_all()?;
    }

    verify(&tmp_path)?;

    fs::rename(&tmp_path, path)?;
    guard.disarm();

    #[cfg(unix)]
    if let Ok(dir) = File::open(parent) {
        let _ = dir.sync_all();
    }

    Ok(())
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AudioMetadata {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: String,
    pub track_number: Option<i64>,
    pub disc_number: Option<i64>,
    pub year: Option<i64>,
    pub genre: String,
    pub duration_sec: i64,
    pub bitrate_kbps: i64,
    pub codec: String,
    pub file_size_bytes: i64,
    pub has_cover: bool,
}

#[derive(Debug, Clone, Default)]
pub struct AudioTagPatch {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub track_number: Option<Option<u32>>,
    pub disc_number: Option<Option<u32>>,
    pub year: Option<Option<u32>>,
    pub genre: Option<String>,
}

fn codec_from_path_or_type(path: &Path, file_type: lofty::file::FileType) -> String {
    match path.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase()).as_deref() {
        Some("opus") => "opus".to_string(),
        Some("m4a") | Some("mp4") => "m4a".to_string(),
        Some("mp3") => "mp3".to_string(),
        Some("flac") => "flac".to_string(),
        Some("ogg") => "ogg".to_string(),
        Some("wav") => "wav".to_string(),
        _ => format!("{file_type:?}").to_ascii_lowercase(),
    }
}

pub fn read_audio_metadata(path: &Path) -> CoreResult<AudioMetadata> {
    let file_size_bytes = fs::metadata(path)?.len() as i64;
    let tagged_file = Probe::open(path)
        .map_err(|e| CoreError::Storage(format!("Failed to open audio file: {e}")))?
        .read()
        .map_err(|e| CoreError::Storage(format!("Failed to read audio tags: {e}")))?;

    let props = tagged_file.properties();
    let duration_sec = props.duration().as_secs() as i64;
    let bitrate_kbps = props.audio_bitrate().unwrap_or(0) as i64;
    let codec = codec_from_path_or_type(path, tagged_file.file_type());

    let tag = tagged_file.primary_tag().or_else(|| tagged_file.first_tag());
    let mut meta = AudioMetadata {
        duration_sec,
        bitrate_kbps,
        codec,
        file_size_bytes,
        ..Default::default()
    };

    if let Some(t) = tag {
        meta.title = t.title().map(|s| s.to_string()).unwrap_or_default();
        meta.artist = t.artist().map(|s| s.to_string()).unwrap_or_default();
        meta.album = t.album().map(|s| s.to_string()).unwrap_or_default();
        meta.album_artist = t
            .get_string(&ItemKey::AlbumArtist)
            .map(str::to_string)
            .unwrap_or_default();
        meta.track_number = t.track().map(i64::from);
        meta.disc_number = t.disk().map(i64::from);
        meta.year = t.year().map(i64::from);
        meta.genre = t.genre().map(|s| s.to_string()).unwrap_or_default();
        meta.has_cover = !t.pictures().is_empty();
    }

    Ok(meta)
}

pub fn write_audio_tags(path: &Path, patch: &AudioTagPatch) -> CoreResult<AudioMetadata> {
    let mut tagged_file = Probe::open(path)
        .map_err(|e| CoreError::Storage(format!("Failed to open audio file for tagging: {e}")))?
        .guess_file_type()
        .map_err(|e| CoreError::Storage(format!("Failed to detect audio file type: {e}")))?
        .read()
        .map_err(|e| CoreError::Storage(format!("Failed to read audio tags: {e}")))?;

    let tag_type = tagged_file.primary_tag_type();
    if tagged_file.primary_tag().is_none() {
        tagged_file.insert_tag(Tag::new(tag_type));
    }
    let tag = tagged_file
        .primary_tag_mut()
        .ok_or_else(|| CoreError::Storage("Unable to initialize primary tag".to_string()))?;

    if let Some(title) = &patch.title {
        tag.set_title(title.clone());
    }
    if let Some(artist) = &patch.artist {
        if artist.trim().is_empty() {
            tag.remove_artist();
        } else {
            tag.set_artist(artist.clone());
        }
    }
    if let Some(album) = &patch.album {
        if album.trim().is_empty() {
            tag.remove_album();
        } else {
            tag.set_album(album.clone());
        }
    }
    if let Some(album_artist) = &patch.album_artist {
        if album_artist.trim().is_empty() {
            tag.remove_key(&ItemKey::AlbumArtist);
        } else {
            tag.insert_text(ItemKey::AlbumArtist, album_artist.clone());
        }
    }
    if let Some(track_num) = patch.track_number {
        match track_num {
            Some(n) => tag.set_track(n),
            None => tag.remove_track(),
        }
    }
    if let Some(disc_num) = patch.disc_number {
        match disc_num {
            Some(n) => tag.set_disk(n),
            None => tag.remove_disk(),
        }
    }
    if let Some(year) = patch.year {
        match year {
            Some(y) => tag.set_year(y),
            None => tag.remove_year(),
        }
    }
    if let Some(genre) = &patch.genre {
        if genre.trim().is_empty() {
            tag.remove_genre();
        } else {
            tag.set_genre(genre.clone());
        }
    }

    save_tag_atomically(path, tag, "Failed to save audio tags")?;

    read_audio_metadata(path)
}

/// Strips a duplicated artist segment from the start or end of a track title
/// when separated by `-`, `–`, `—`, `|`, `:`, or `//` and matching `artist`
/// (case-, accent-, space-, and punctuation-insensitive, ignoring a trailing `" - Topic"`
/// suffix on `artist`, and allowing Damerau-Levenshtein distance <= 1 when the normalized
/// artist key has length >= 5). Returns the trimmed title unchanged if no match is found
/// or if stripping would leave it empty.
pub fn strip_duplicated_artist_prefix(title: &str, artist: &str) -> String {
    const SEPARATORS: &[&str] = &["//", "—", "–", "-", "|", ":"];

    fn normalize_artist_key(text: &str) -> String {
        crate::rules::normalize_text(text)
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect()
    }

    fn segment_matches_artist(segment: &str, artist_keys: &[String]) -> bool {
        let seg_key = normalize_artist_key(segment);
        if seg_key.is_empty() {
            return false;
        }
        artist_keys.iter().any(|artist_key| {
            let artist_len = artist_key.chars().count();
            if artist_len == 0 {
                return false;
            }
            seg_key == *artist_key
                || (artist_len >= 5 && strsim::damerau_levenshtein(&seg_key, artist_key) <= 1)
        })
    }

    let trimmed_title = title.trim();
    if trimmed_title.is_empty() {
        return String::new();
    }
    let trimmed_artist = artist.trim();
    let base_artist = trimmed_artist
        .strip_suffix(" - Topic")
        .or_else(|| trimmed_artist.strip_suffix(" - topic"))
        .unwrap_or(trimmed_artist)
        .trim();
    if base_artist.is_empty() {
        return trimmed_title.to_string();
    }

    let mut artist_keys = vec![normalize_artist_key(base_artist)];
    let full_artist_key = normalize_artist_key(trimmed_artist);
    if !full_artist_key.is_empty() && !artist_keys.contains(&full_artist_key) {
        artist_keys.push(full_artist_key);
    }

    for (idx, _) in trimmed_title.char_indices() {
        for sep in SEPARATORS {
            if trimmed_title[idx..].starts_with(sep) {
                let prefix = trimmed_title[..idx].trim();
                let rest = trimmed_title[idx + sep.len()..].trim();
                if !rest.is_empty() && segment_matches_artist(prefix, &artist_keys) {
                    return rest.to_string();
                }
            }
        }
    }

    for (idx, _) in trimmed_title.char_indices().rev() {
        for sep in SEPARATORS {
            if trimmed_title[idx..].starts_with(sep) {
                let prefix = trimmed_title[..idx].trim();
                let suffix = trimmed_title[idx + sep.len()..].trim();
                if !prefix.is_empty() && segment_matches_artist(suffix, &artist_keys) {
                    return prefix.to_string();
                }
            }
        }
    }

    trimmed_title.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_duplicated_artist_prefix_cleans_yt_style_titles_without_hurting_valid_titles() {
        assert_eq!(
            strip_duplicated_artist_prefix("Arctic Monkeys - Do I Wanna Know?", "Arctic Monkeys"),
            "Do I Wanna Know?"
        );
        assert_eq!(
            strip_duplicated_artist_prefix("Arctic Monkeys – R U Mine?", "Arctic Monkeys - Topic"),
            "R U Mine?"
        );
        assert_eq!(
            strip_duplicated_artist_prefix("arctic monkeys — I Wanna Be Yours", "Arctic Monkeys"),
            "I Wanna Be Yours"
        );
        // Must not strip a different artist/prefix or leave empty
        assert_eq!(
            strip_duplicated_artist_prefix("Other - Song Title", "Arctic Monkeys"),
            "Other - Song Title"
        );
        assert_eq!(
            strip_duplicated_artist_prefix("Arctic Monkeys - ", "Arctic Monkeys"),
            "Arctic Monkeys -"
        );
        assert_eq!(
            strip_duplicated_artist_prefix("Do I Wanna Know?", "Arctic Monkeys"),
            "Do I Wanna Know?"
        );
    }

    #[test]
    fn strip_duplicated_artist_prefix_supports_fuzzy_and_separator_variants() {
        // Case, accent, space, and punctuation-insensitive comparison
        assert_eq!(
            strip_duplicated_artist_prefix("Árctic-Mönkeys! - Do I Wanna Know?", "Arctic Monkeys"),
            "Do I Wanna Know?"
        );
        assert_eq!(
            strip_duplicated_artist_prefix("ArcticMonkeys - Do I Wanna Know?", "Arctic Monkeys"),
            "Do I Wanna Know?"
        );

        // Separators: -, –, —, |, :, // at start or end of title
        assert_eq!(
            strip_duplicated_artist_prefix("Arctic Monkeys | R U Mine?", "Arctic Monkeys"),
            "R U Mine?"
        );
        assert_eq!(
            strip_duplicated_artist_prefix("Arctic Monkeys: Arabella", "Arctic Monkeys"),
            "Arabella"
        );
        assert_eq!(
            strip_duplicated_artist_prefix("Arctic Monkeys // Snap Out of It", "Arctic Monkeys"),
            "Snap Out of It"
        );
        assert_eq!(
            strip_duplicated_artist_prefix("Do I Wanna Know? - Arctic Monkeys", "Arctic Monkeys"),
            "Do I Wanna Know?"
        );
        assert_eq!(
            strip_duplicated_artist_prefix("R U Mine? | Arctic Monkeys", "Arctic Monkeys"),
            "R U Mine?"
        );
        assert_eq!(
            strip_duplicated_artist_prefix("Arabella // Arctic Monkeys", "Arctic Monkeys"),
            "Arabella"
        );

        // Damerau-Levenshtein distance <= 1 when normalized artist length >= 5
        assert_eq!(
            strip_duplicated_artist_prefix("Shaman - Mudar (Demon Slayer)", "oShaman"),
            "Mudar (Demon Slayer)"
        );
        assert_eq!(
            strip_duplicated_artist_prefix("Mudar (Demon Slayer) - Sahman", "Shaman"),
            "Mudar (Demon Slayer)"
        );

        // Exact match required when normalized artist length < 5
        assert_eq!(
            strip_duplicated_artist_prefix("Aba - Dancing Queen", "Abba"),
            "Aba - Dancing Queen"
        );
        assert_eq!(
            strip_duplicated_artist_prefix("ABBA - Dancing Queen", "Abba"),
            "Dancing Queen"
        );

        // Preserves parentheticals, never returns empty, leaves titles without artist unchanged
        assert_eq!(
            strip_duplicated_artist_prefix("Bem ou Mal", "Shaman"),
            "Bem ou Mal"
        );
        assert_eq!(
            strip_duplicated_artist_prefix(" - Shaman", "Shaman"),
            "- Shaman"
        );
    }

    #[test]
    fn write_audio_tags_clears_artist_and_album_when_empty_while_preserving_other_fields() {
        let dir = tempfile::tempdir().expect("tempdir");
        let audio_path = dir.path().join("sample.m4a");
        let status = std::process::Command::new("ffmpeg")
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1",
                "-c:a",
                "aac",
                audio_path.to_str().unwrap(),
            ])
            .output()
            .expect("run ffmpeg");
        assert!(status.status.success(), "ffmpeg failed");

        write_audio_tags(
            &audio_path,
            &AudioTagPatch {
                title: Some("Track One".into()),
                artist: Some("Artist One".into()),
                album: Some("Album One".into()),
                album_artist: Some("Album Artist One".into()),
                year: Some(Some(2022)),
                genre: Some("Rock".into()),
                ..Default::default()
            },
        )
        .expect("seed tags");

        let cleared = write_audio_tags(
            &audio_path,
            &AudioTagPatch {
                artist: Some(String::new()),
                album: Some("   ".into()),
                ..Default::default()
            },
        )
        .expect("clear artist and album");

        assert_eq!(cleared.artist, "");
        assert_eq!(cleared.album, "");
        assert_eq!(cleared.title, "Track One");
        assert_eq!(cleared.album_artist, "Album Artist One");
        assert_eq!(cleared.year, Some(2022));
        assert_eq!(cleared.genre, "Rock");
    }

    #[test]
    fn save_tag_atomically_verifies_temp_file_before_rename_and_deletes_temp_on_verify_failure() {
        let dir = tempfile::tempdir().expect("tempdir");
        let audio_path = dir.path().join("verify_fail.m4a");
        let status = std::process::Command::new("ffmpeg")
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1",
                "-c:a",
                "aac",
                audio_path.to_str().unwrap(),
            ])
            .output()
            .expect("run ffmpeg");
        assert!(status.status.success(), "ffmpeg failed");

        let original_bytes = fs::read(&audio_path).expect("read original");
        let mut tagged_file = Probe::open(&audio_path)
            .expect("open")
            .guess_file_type()
            .expect("guess")
            .read()
            .expect("read");
        let tag_type = tagged_file.primary_tag_type();
        if tagged_file.primary_tag().is_none() {
            tagged_file.insert_tag(Tag::new(tag_type));
        }
        let tag = tagged_file.primary_tag_mut().expect("tag");
        tag.set_title("Should Not Overwrite".to_string());

        let err = save_tag_atomically_with_verify(
            &audio_path,
            tag,
            "Failed to save audio tags",
            |tmp_path| {
                assert!(tmp_path.exists(), "temp file must exist during verification");
                Err(CoreError::Storage("simulated verification failure".into()))
            },
        )
        .expect_err("verification failure must abort atomic replace");
        assert!(err.to_string().contains("simulated verification failure"));

        // Temp file must be deleted
        let remaining_tmps: Vec<_> = fs::read_dir(dir.path())
            .expect("read_dir")
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with(".udeck-tmp-"))
            .collect();
        assert!(remaining_tmps.is_empty(), "temp files must be cleaned up");

        // Original file must remain intact byte-for-byte
        assert_eq!(fs::read(&audio_path).expect("read after"), original_bytes);
    }

    #[test]
    fn verify_audio_file_readable_accepts_valid_and_rejects_corrupt_file() {
        let dir = tempfile::tempdir().expect("tempdir");
        let valid_path = dir.path().join("valid.m4a");
        let status = std::process::Command::new("ffmpeg")
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1",
                "-c:a",
                "aac",
                valid_path.to_str().unwrap(),
            ])
            .output()
            .expect("run ffmpeg");
        assert!(status.status.success(), "ffmpeg failed");

        verify_audio_file_readable(&valid_path, "verify").expect("valid file should pass");

        let corrupt_path = dir.path().join("corrupt.m4a");
        fs::write(&corrupt_path, b"not a valid audio file").expect("write corrupt");
        verify_audio_file_readable(&corrupt_path, "verify")
            .expect_err("corrupt file must fail verification");
    }

    #[test]
    fn write_audio_tags_persists_title_artist_album_and_track_number_on_reopen() {
        let dir = tempfile::tempdir().expect("tempdir");
        let audio_path = dir.path().join("persist.m4a");
        let status = std::process::Command::new("ffmpeg")
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1",
                "-c:a",
                "aac",
                audio_path.to_str().unwrap(),
            ])
            .output()
            .expect("run ffmpeg");
        assert!(status.status.success(), "ffmpeg failed");

        write_audio_tags(
            &audio_path,
            &AudioTagPatch {
                title: Some("Persisted Title".into()),
                artist: Some("Persisted Artist".into()),
                album: Some("Persisted Album".into()),
                track_number: Some(Some(7)),
                ..Default::default()
            },
        )
        .expect("write_audio_tags");

        let reopened = Probe::open(&audio_path)
            .expect("reopen")
            .guess_file_type()
            .expect("guess")
            .read()
            .expect("read");
        let tag = reopened.primary_tag().expect("primary tag");
        assert_eq!(tag.title().as_deref(), Some("Persisted Title"));
        assert_eq!(tag.artist().as_deref(), Some("Persisted Artist"));
        assert_eq!(tag.album().as_deref(), Some("Persisted Album"));
        assert_eq!(tag.track(), Some(7));
    }
}
