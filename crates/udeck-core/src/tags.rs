use std::fs;
use std::path::Path;

use lofty::config::WriteOptions;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey, Tag, TagExt};

use crate::error::{CoreError, CoreResult};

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
        tag.set_artist(artist.clone());
    }
    if let Some(album) = &patch.album {
        tag.set_album(album.clone());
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

    tag.save_to_path(path, WriteOptions::default())
        .map_err(|e| CoreError::Storage(format!("Failed to save audio tags: {e}")))?;

    read_audio_metadata(path)
}
