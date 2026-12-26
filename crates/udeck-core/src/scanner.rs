use std::collections::HashSet;
use std::fs;
use std::path::Path;

use std::time::UNIX_EPOCH;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use walkdir::WalkDir;

use crate::adapters::fs_storage::is_audio_extension;
use crate::db::{Database, TrackRecord};
use crate::error::CoreResult;
use crate::tags::read_audio_metadata;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReconcileStats {
    pub scanned: usize,
    pub added: usize,
    pub restored: usize,
    pub missing: usize,
    #[serde(default)]
    pub errors: Vec<String>,
}

pub fn detect_is_live_basic(title: &str) -> bool {
    let lower = title.to_ascii_lowercase();
    lower.contains("live") || lower.contains("ao vivo")
}

pub fn deterministic_track_id(path_str: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(path_str.as_bytes());
    let digest = hasher.finalize();
    digest.iter().take(6).map(|b| format!("{b:02x}")).collect()
}

pub fn reconcile_library(
    db: &Database,
    music_dir: &Path,
    trash_dir: &Path,
) -> CoreResult<ReconcileStats> {
    fs::create_dir_all(music_dir)?;
    let mut seen_paths = HashSet::new();
    let mut scanned = 0usize;
    let mut added = 0usize;
    let mut restored = 0usize;
    let mut errors = Vec::new();
    let mut pending_upserts: Vec<(TrackRecord, Option<i64>)> = Vec::new();
    let mut pending_status_updates: Vec<(String, String)> = Vec::new();

    for entry_res in WalkDir::new(music_dir)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            let p = e.path();
            p != trash_dir && e.file_name().to_string_lossy() != ".trash"
        })
    {
        let entry = match entry_res {
            Ok(e) => e,
            Err(err) => {
                errors.push(format!(
                    "{}: {err}",
                    err.path().unwrap_or(music_dir).display()
                ));
                continue;
            }
        };
        let path = entry.path();
        if !path.is_file() || !is_audio_extension(path) {
            continue;
        }
        scanned += 1;
        let path_str = path.to_string_lossy().into_owned();
        seen_paths.insert(path_str.clone());

        let fs_meta = match fs::metadata(path) {
            Ok(m) => m,
            Err(err) => {
                errors.push(format!("{path_str}: {err}"));
                continue;
            }
        };
        let file_size = fs_meta.len() as i64;
        let modified_ms = fs_meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .and_then(|d| i64::try_from(d.as_millis()).ok());

        let existing = match db.get_track_by_path(&path_str) {
            Ok(ex) => ex,
            Err(err) => {
                errors.push(format!("{path_str}: {err}"));
                continue;
            }
        };
        if let Some(ref ex) = existing {
            let stored_mtime = db.get_track_mtime_ms(&path_str).ok().flatten();
            let unchanged = ex.file_size_bytes == file_size
                && modified_ms.is_some()
                && stored_mtime == modified_ms;
            if unchanged {
                if ex.status != "present" {
                    pending_status_updates.push((ex.id.clone(), "present".to_string()));
                    restored += 1;
                }
                continue;
            }
        }

        let meta = match read_audio_metadata(path) {
            Ok(m) => m,
            Err(err) => {
                errors.push(format!("{path_str}: {err}"));
                continue;
            }
        };
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Unknown")
            .to_string();
        let title = if meta.title.trim().is_empty() {
            stem
        } else {
            meta.title
        };

        let track_id = existing
            .as_ref()
            .map(|e| e.id.clone())
            .unwrap_or_else(|| deterministic_track_id(&path_str));
        let created_at = existing
            .as_ref()
            .map(|e| e.created_at)
            .unwrap_or_else(|| Utc::now().timestamp());

        let record = TrackRecord {
            id: track_id,
            path: path_str,
            title: title.clone(),
            artist: meta.artist,
            album: meta.album,
            album_artist: if !meta.album_artist.is_empty() {
                meta.album_artist
            } else {
                existing.as_ref().map(|e| e.album_artist.clone()).unwrap_or_default()
            },
            track_number: meta
                .track_number
                .or_else(|| existing.as_ref().and_then(|e| e.track_number)),
            disc_number: meta
                .disc_number
                .or_else(|| existing.as_ref().and_then(|e| e.disc_number)),
            year: meta
                .year
                .or_else(|| existing.as_ref().and_then(|e| e.year)),
            genre: if !meta.genre.is_empty() {
                meta.genre
            } else {
                existing.as_ref().map(|e| e.genre.clone()).unwrap_or_default()
            },
            labels: existing.as_ref().map(|e| e.labels.clone()).unwrap_or_default(),
            duration_sec: meta.duration_sec,
            bitrate_kbps: meta.bitrate_kbps,
            codec: meta.codec,
            file_size_bytes: if meta.file_size_bytes > 0 {
                meta.file_size_bytes
            } else {
                file_size
            },
            has_cover: meta.has_cover,
            fingerprint: existing.as_ref().and_then(|e| e.fingerprint.clone()),
            is_live: detect_is_live_basic(&title),
            status: "present".to_string(),
            created_at,
        };

        if existing.is_none() {
            added += 1;
        } else if existing.as_ref().map(|e| e.status.as_str()) != Some("present") {
            restored += 1;
        }
        pending_upserts.push((record, modified_ms));
    }

    if !pending_upserts.is_empty() {
        db.upsert_tracks_batch(&pending_upserts)?;
    }

    let mut missing = 0usize;
    for track in db.list_tracks("", true)? {
        if !seen_paths.contains(&track.path) && !Path::new(&track.path).is_file() {
            if track.status != "missing" {
                pending_status_updates.push((track.id.clone(), "missing".to_string()));
            }
            missing += 1;
        }
    }

    if !pending_status_updates.is_empty() {
        db.mark_tracks_status_batch(&pending_status_updates)?;
    }

    Ok(ReconcileStats {
        scanned,
        added,
        restored,
        missing,
        errors,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tags::write_audio_tags;
    use crate::tags::AudioTagPatch;
    use std::process::Command;

    fn generate_audio(path: &Path, codec: &str) {
        let status = Command::new("ffmpeg")
            .args([
                "-y",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1",
                "-c:a",
                codec,
                path.to_str().expect("utf8 path"),
            ])
            .status()
            .expect("ffmpeg available");
        assert!(status.success(), "ffmpeg failed generating {:?}", path);
    }

    #[test]
    fn scans_edits_tags_and_marks_missing_without_deleting_row() {
        let root = std::env::temp_dir().join("udeck_scanner_test");
        let _ = fs::remove_dir_all(&root);
        let music_dir = root.join("Música");
        let trash_dir = music_dir.join(".trash");
        fs::create_dir_all(&trash_dir).expect("create dirs");

        let m4a_path = music_dir.join("Björk - Jóga.m4a");
        let opus_path = music_dir.join("Polyphia - ABC.opus");
        let trashed_path = trash_dir.join("ignored.opus");

        generate_audio(&m4a_path, "aac");
        generate_audio(&opus_path, "libopus");
        generate_audio(&trashed_path, "libopus");

        write_audio_tags(
            &m4a_path,
            &AudioTagPatch {
                title: Some("Jóga".to_string()),
                artist: Some("Björk".to_string()),
                album: Some("Homogenic".to_string()),
                year: Some(Some(1997)),
                ..Default::default()
            },
        )
        .expect("write m4a tags");

        write_audio_tags(
            &opus_path,
            &AudioTagPatch {
                title: Some("ABC".to_string()),
                artist: Some("Polyphia".to_string()),
                album: Some("Remember That You Will Die".to_string()),
                ..Default::default()
            },
        )
        .expect("write opus tags");

        let db = Database::open_in_memory().expect("in-memory db");
        let stats = reconcile_library(&db, &music_dir, &trash_dir).expect("reconcile");
        assert_eq!(stats.scanned, 2);
        assert_eq!(stats.added, 2);
        assert_eq!(stats.missing, 0);

        let tracks = db.list_tracks("joga", false).expect("query joga");
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].artist, "Björk");
        assert_eq!(tracks[0].year, Some(1997));

        // Delete one file on disk -> marked missing, NOT deleted from SQLite
        fs::remove_file(&opus_path).expect("remove opus");
        let stats2 = reconcile_library(&db, &music_dir, &trash_dir).expect("reconcile 2");
        assert_eq!(stats2.scanned, 1);
        assert_eq!(stats2.missing, 1);
        assert_eq!(db.list_tracks("", true).expect("all tracks").len(), 2);

        let _ = fs::remove_dir_all(&root);
    }
}
