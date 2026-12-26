use std::fs;
use std::path::Path;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::db::{ActivityLogRecord, Database, TrackRecord};
use crate::error::{CoreError, CoreResult};
use crate::ports::Storage;
use crate::tags::{write_audio_tags, AudioTagPatch};

#[derive(Debug, Clone, Serialize, Deserialize)]
struct TrashedItemState {
    track: TrackRecord,
    original_path: String,
    trashed_path: String,
    #[serde(default)]
    parent_uri: Option<String>,
}

fn build_trash_activity_entry(
    targets: &[String],
    moved_states: &[TrashedItemState],
    retention_days: u32,
    now_opt: Option<i64>,
) -> CoreResult<ActivityLogRecord> {
    let now = now_opt.unwrap_or_else(|| Utc::now().timestamp());
    let expires_at = now + i64::from(retention_days) * 86_400;
    Ok(ActivityLogRecord {
        id: Uuid::new_v4().to_string(),
        action: "move_to_trash".to_string(),
        targets_json: serde_json::to_string(targets)
            .map_err(|e| CoreError::Database(e.to_string()))?,
        before_state_json: serde_json::to_string(moved_states)
            .map_err(|e| CoreError::Database(e.to_string()))?,
        created_at: now,
        expires_at,
        undone: false,
    })
}

fn persist_partial_trash_activity(
    db: &Database,
    targets: &[String],
    moved_states: &[TrashedItemState],
    retention_days: u32,
    now_opt: Option<i64>,
) {
    if moved_states.is_empty() {
        return;
    }
    if let Ok(entry) = build_trash_activity_entry(targets, moved_states, retention_days, now_opt) {
        let _ = db.insert_activity(&entry);
    }
}

pub async fn move_tracks_to_trash(
    db: &Database,
    storage: &dyn Storage,
    track_ids: &[String],
    trash_dir: &Path,
    retention_days: u32,
    now_opt: Option<i64>,
) -> CoreResult<ActivityLogRecord> {
    let trash_str = trash_dir.to_string_lossy().into_owned();
    storage.ensure_mpdignore(&trash_str).await?;

    let mut moved_states = Vec::new();
    let mut targets = Vec::new();

    for tid in track_ids {
        let track = match db.get_track(tid) {
            Ok(Some(t)) => t,
            Ok(None) => continue,
            Err(err) => {
                persist_partial_trash_activity(db, &targets, &moved_states, retention_days, now_opt);
                return Err(err);
            }
        };
        let (trashed_path, parent_uri) =
            if track.path.starts_with("content://") || Path::new(&track.path).exists() {
                match storage
                    .move_to_trash_with_parent(&track.path, &trash_str)
                    .await
                {
                    Ok(res) => res,
                    Err(err) => {
                        persist_partial_trash_activity(
                            db,
                            &targets,
                            &moved_states,
                            retention_days,
                            now_opt,
                        );
                        return Err(err);
                    }
                }
            } else {
                (track.path.clone(), None)
            };
        targets.push(track.id.clone());
        moved_states.push(TrashedItemState {
            original_path: track.path.clone(),
            trashed_path,
            parent_uri,
            track: track.clone(),
        });
        if let Err(err) = db.delete_track(&track.id) {
            persist_partial_trash_activity(db, &targets, &moved_states, retention_days, now_opt);
            return Err(err);
        }
    }

    let entry = build_trash_activity_entry(&targets, &moved_states, retention_days, now_opt)?;
    db.insert_activity(&entry)?;
    Ok(entry)
}

pub async fn undo_activity(
    db: &Database,
    storage: &dyn Storage,
    activity_id: Option<&str>,
) -> CoreResult<ActivityLogRecord> {
    let Some(entry) = db.get_activity(activity_id)? else {
        return Err(CoreError::Validation(
            "Nenhuma ação reversível encontrada.".into(),
        ));
    };
    if entry.undone {
        return Err(CoreError::Validation("Ação já foi desfeita.".into()));
    }

    if entry.action == "move_to_trash" {
        let items: Vec<TrashedItemState> = serde_json::from_str(&entry.before_state_json)
            .map_err(|e| CoreError::Database(e.to_string()))?;
        for mut item in items {
            if item.trashed_path.starts_with("content://") || Path::new(&item.trashed_path).exists() {
                let restored_path = storage
                    .restore_from_trash_to_parent(
                        &item.trashed_path,
                        &item.original_path,
                        item.parent_uri.as_deref(),
                    )
                    .await?;
                if !restored_path.trim().is_empty() {
                    item.track.path = restored_path;
                }
            }
            db.upsert_track(&item.track)?;
        }
    } else if entry.action == "write_tags" {
        let mut before: TrackRecord = serde_json::from_str(&entry.before_state_json).map_err(|_| {
            CoreError::Validation(
                "Snapshot de tags anteriores ausente ou inválido; não é possível desfazer.".into(),
            )
        })?;
        if before.id.trim().is_empty() || before.path.trim().is_empty() {
            return Err(CoreError::Validation(
                "Snapshot de tags anteriores incompleto; não é possível desfazer.".into(),
            ));
        }
        let patch = AudioTagPatch {
            title: Some(before.title.clone()),
            artist: Some(before.artist.clone()),
            album: Some(before.album.clone()),
            album_artist: Some(before.album_artist.clone()),
            track_number: Some(before.track_number.and_then(|v| u32::try_from(v).ok())),
            disc_number: Some(before.disc_number.and_then(|v| u32::try_from(v).ok())),
            year: Some(before.year.and_then(|v| u32::try_from(v).ok())),
            genre: Some(before.genre.clone()),
        };
        if before.path.starts_with("content://") {
            let codec_lower = before.codec.trim().to_ascii_lowercase();
            let ext = match codec_lower.as_str() {
                "" | "aac" | "mp4" => "m4a",
                "mpeg" => "mp3",
                other => other,
            };
            let temp_path = std::env::temp_dir().join(format!(
                "udeck_undo_tags_{}.{}",
                Uuid::new_v4(),
                ext
            ));
            let res: CoreResult<i64> = async {
                storage.copy_to_local_file(&before.path, &temp_path).await?;
                let meta = write_audio_tags(&temp_path, &patch)?;
                storage.write_from_local_file(&before.path, &temp_path).await?;
                Ok(meta.file_size_bytes)
            }
            .await;
            let _ = fs::remove_file(&temp_path);
            let new_size = res?;
            if new_size > 0 {
                before.file_size_bytes = new_size;
            }
        } else {
            let target = Path::new(&before.path);
            if !target.is_file() {
                return Err(CoreError::Validation(format!(
                    "Arquivo original não encontrado para desfazer tags: {}",
                    before.path
                )));
            }
            let meta = write_audio_tags(target, &patch)?;
            if meta.file_size_bytes > 0 {
                before.file_size_bytes = meta.file_size_bytes;
            }
        }
        db.upsert_track(&before)?;
    } else {
        return Err(CoreError::Validation(format!(
            "Ação '{}' não suporta desfazer.",
            entry.action
        )));
    }

    db.mark_activity_undone(&entry.id)?;
    let mut updated = entry;
    updated.undone = true;
    Ok(updated)
}

pub async fn purge_expired_trash(
    db: &Database,
    storage: &dyn Storage,
    now_opt: Option<i64>,
) -> CoreResult<usize> {
    let now = now_opt.unwrap_or_else(|| Utc::now().timestamp());
    let expired = db.list_expired_trash_entries(now)?;
    let mut purged = 0usize;

    for entry in expired {
        let mut entry_failed = false;
        if entry.action == "move_to_trash" {
            if let Ok(items) = serde_json::from_str::<Vec<TrashedItemState>>(&entry.before_state_json)
            {
                for item in items {
                    let is_saf = item.trashed_path.starts_with("content://");
                    if is_saf || Path::new(&item.trashed_path).is_file() {
                        match storage.delete_file(&item.trashed_path).await {
                            Ok(()) => purged += 1,
                            Err(err) => {
                                if is_saf {
                                    entry_failed = true;
                                    eprintln!(
                                        "[udeck-trash] failed to purge SAF URI {}: {err}",
                                        item.trashed_path
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
        if !entry_failed {
            db.delete_activity(&entry.id)?;
        }
    }

    Ok(purged)
}

pub fn paths_refer_to_same_file(a: &str, b: &str) -> bool {
    let ta = a.trim();
    let tb = b.trim();
    if ta == tb {
        return true;
    }
    if ta.starts_with("content://") || tb.starts_with("content://") {
        return false;
    }
    match (fs::canonicalize(ta), fs::canonicalize(tb)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => false,
    }
}

/// Safely replaces `old_track_id` with `new_track` after the new file has been downloaded and
/// validated:
/// 1. Validates the new file exists and is non-empty (for local paths).
/// 2. Preserves `old_track_id`, `labels`, and fallback album/year/track_number/genre metadata.
/// 3. Updates the existing DB row in place (preserving track ID for favorites and queue).
/// 4. Moves the previous file to `.trash` ONLY if `old.path != new.path`.
pub async fn replace_track_safely(
    db: &Database,
    storage: &dyn Storage,
    old_track_id: &str,
    mut new_track: TrackRecord,
    trash_dir: &Path,
) -> CoreResult<String> {
    if new_track.path.trim().is_empty() {
        return Err(CoreError::Storage("Novo arquivo sem caminho válido".into()));
    }
    if !new_track.path.starts_with("content://") {
        let p = Path::new(&new_track.path);
        let meta = fs::metadata(p).map_err(|e| {
            CoreError::Storage(format!("Novo arquivo não encontrado após download: {e}"))
        })?;
        if !meta.is_file() || meta.len() == 0 {
            return Err(CoreError::Storage("Novo arquivo baixado está vazio ou inválido".into()));
        }
    }

    let Some(old) = db.get_track(old_track_id)? else {
        db.upsert_track(&new_track)?;
        return Ok(new_track.id);
    };

    // Preserve labels and fallback metadata
    if !old.labels.is_empty() {
        let mut merged = old.labels.clone();
        for lbl in &new_track.labels {
            if !merged.iter().any(|x| x.eq_ignore_ascii_case(lbl)) {
                merged.push(lbl.clone());
            }
        }
        new_track.labels = merged;
    }
    if new_track.album.trim().is_empty() && !old.album.trim().is_empty() {
        new_track.album = old.album.clone();
    }
    if new_track.album_artist.trim().is_empty() && !old.album_artist.trim().is_empty() {
        new_track.album_artist = old.album_artist.clone();
    }
    if new_track.track_number.is_none() {
        new_track.track_number = old.track_number;
    }
    if new_track.disc_number.is_none() {
        new_track.disc_number = old.disc_number;
    }
    if new_track.year.is_none() {
        new_track.year = old.year;
    }
    if new_track.genre.trim().is_empty() && !old.genre.trim().is_empty() {
        new_track.genre = old.genre.clone();
    }
    new_track.id = old.id.clone();

    db.replace_track_in_place(&old.id, &new_track)?;

    let mut trashed_old_path: Option<String> = None;
    if !paths_refer_to_same_file(&old.path, &new_track.path) {
        let trash_str = trash_dir.to_string_lossy().into_owned();
        if old.path.starts_with("content://") || Path::new(&old.path).is_file() {
            let _ = storage.ensure_mpdignore(&trash_str).await;
            if let Ok(tp) = storage.move_to_trash(&old.path, &trash_str).await {
                trashed_old_path = Some(tp);
            }
        }
    }

    let now = Utc::now().timestamp();
    let _ = db.insert_activity(&ActivityLogRecord {
        id: Uuid::new_v4().to_string(),
        action: "replace_track".to_string(),
        targets_json: serde_json::to_string(&vec![old.id.clone()])
            .unwrap_or_else(|_| "[]".to_string()),
        before_state_json: serde_json::to_string(&serde_json::json!({
            "old_track": old,
            "new_path": new_track.path,
            "trashed_path": trashed_old_path,
        }))
        .unwrap_or_else(|_| "{}".to_string()),
        created_at: now,
        expires_at: now + 30 * 86_400,
        undone: false,
    });

    Ok(old.id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::FsStorage;

    fn sample_track(id: &str, path: &Path) -> TrackRecord {
        TrackRecord {
            id: id.into(),
            path: path.to_string_lossy().into_owned(),
            title: "Test".into(),
            artist: "Artist".into(),
            album: "Alb".into(),
            album_artist: "".into(),
            track_number: None,
            disc_number: None,
            year: None,
            genre: "".into(),
            labels: vec![],
            duration_sec: 120,
            bitrate_kbps: 192,
            codec: "m4a".into(),
            file_size_bytes: 10,
            has_cover: false,
            fingerprint: None,
            is_live: false,
            status: "present".into(),
            created_at: 1000,
        }
    }

    #[tokio::test]
    async fn moves_to_trash_creates_mpdignore_undoes_and_purges_after_retention() {
        let root = std::env::temp_dir().join("udeck_trash_test");
        let _ = fs::remove_dir_all(&root);
        let music_dir = root.join("Music");
        let trash_dir = music_dir.join(".trash");
        fs::create_dir_all(&music_dir).expect("create music dir");

        let file1 = music_dir.join("song1.m4a");
        let file2 = music_dir.join("song2.m4a");
        fs::write(&file1, b"audio1").expect("write 1");
        fs::write(&file2, b"audio2").expect("write 2");

        let db = Database::open_in_memory().expect("db");
        db.upsert_track(&sample_track("t1", &file1)).expect("t1");
        db.upsert_track(&sample_track("t2", &file2)).expect("t2");

        let storage = FsStorage;

        // 1. Move t1 to trash (retention 30 days)
        let act1 = move_tracks_to_trash(&db, &storage, &["t1".into()], &trash_dir, 30, Some(1000))
            .await
            .expect("trash t1");
        assert!(!file1.exists());
        assert!(trash_dir.join(".mpdignore").is_file());
        assert_eq!(fs::read_to_string(trash_dir.join(".mpdignore")).unwrap(), "*\n");
        assert!(db.get_track("t1").unwrap().is_none());

        // 2. Undo restores file1 and DB row
        undo_activity(&db, &storage, Some(&act1.id))
            .await
            .expect("undo");
        assert!(file1.is_file());
        assert!(db.get_track("t1").unwrap().is_some());

        // 3. Move t2 with retention 5 days, purge after 6 days
        move_tracks_to_trash(&db, &storage, &["t2".into()], &trash_dir, 5, Some(1000))
            .await
            .expect("trash t2");
        assert_eq!(purge_expired_trash(&db, &storage, Some(1000 + 4 * 86_400)).await.unwrap(), 0);
        assert_eq!(purge_expired_trash(&db, &storage, Some(1000 + 6 * 86_400)).await.unwrap(), 1);
        assert!(!trash_dir.join("song2.m4a").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn replace_track_safely_moves_old_to_trash_and_preserves_labels_and_id() {
        let root = std::env::temp_dir().join("udeck_replace_diff_test");
        let _ = fs::remove_dir_all(&root);
        let music_dir = root.join("Music");
        let trash_dir = music_dir.join(".trash");
        fs::create_dir_all(&music_dir).expect("create music dir");

        let old_file = music_dir.join("old.m4a");
        let new_file = music_dir.join("new.m4a");
        fs::write(&old_file, b"old-bytes").expect("write old");
        fs::write(&new_file, b"new-bytes-valid").expect("write new");

        let db = Database::open_in_memory().expect("db");
        let mut old_track = sample_track("t-orig", &old_file);
        old_track.labels = vec!["Favoritas".into(), "Rock".into()];
        db.upsert_track(&old_track).expect("insert old");

        let new_track = sample_track("t-new-temp", &new_file);
        let storage = FsStorage;
        let final_id = replace_track_safely(&db, &storage, "t-orig", new_track, &trash_dir)
            .await
            .expect("replace");

        assert_eq!(final_id, "t-orig");
        assert!(!old_file.exists());
        assert!(new_file.is_file());
        assert!(trash_dir.join("old.m4a").is_file());

        let stored = db.get_track("t-orig").unwrap().expect("stored");
        assert_eq!(stored.path, new_file.to_string_lossy());
        assert_eq!(stored.labels, vec!["Favoritas".to_string(), "Rock".to_string()]);
        assert!(db.get_track("t-new-temp").unwrap().is_none());

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn replace_track_safely_does_not_delete_new_file_when_path_is_identical() {
        let root = std::env::temp_dir().join("udeck_replace_same_test");
        let _ = fs::remove_dir_all(&root);
        let music_dir = root.join("Music");
        let trash_dir = music_dir.join(".trash");
        fs::create_dir_all(&music_dir).expect("create music dir");

        let same_file = music_dir.join("song.m4a");
        fs::write(&same_file, b"new-overwritten-bytes").expect("write same");

        let db = Database::open_in_memory().expect("db");
        let mut old_track = sample_track("t-same", &same_file);
        old_track.labels = vec!["Treino".into()];
        db.upsert_track(&old_track).expect("insert");

        let new_track = sample_track("t-ignored", &same_file);
        let storage = FsStorage;
        let final_id = replace_track_safely(&db, &storage, "t-same", new_track, &trash_dir)
            .await
            .expect("replace same path");

        assert_eq!(final_id, "t-same");
        assert!(same_file.is_file(), "new file at same path must NOT be deleted");
        assert!(!trash_dir.join("song.m4a").exists());
        let stored = db.get_track("t-same").unwrap().expect("stored");
        assert_eq!(stored.labels, vec!["Treino".to_string()]);

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn replace_track_safely_keeps_original_intact_if_new_file_is_invalid() {
        let root = std::env::temp_dir().join("udeck_replace_fail_test");
        let _ = fs::remove_dir_all(&root);
        let music_dir = root.join("Music");
        let trash_dir = music_dir.join(".trash");
        fs::create_dir_all(&music_dir).expect("create music dir");

        let old_file = music_dir.join("orig.m4a");
        let missing_new = music_dir.join("missing_new.m4a");
        fs::write(&old_file, b"orig-bytes").expect("write orig");

        let db = Database::open_in_memory().expect("db");
        db.upsert_track(&sample_track("t-keep", &old_file)).expect("insert");

        let invalid_new = sample_track("t-fail", &missing_new);
        let storage = FsStorage;
        let err = replace_track_safely(&db, &storage, "t-keep", invalid_new, &trash_dir)
            .await
            .expect_err("should fail validation");
        assert!(err.to_string().contains("Novo arquivo"));
        assert!(old_file.is_file());
        assert_eq!(db.get_track("t-keep").unwrap().unwrap().path, old_file.to_string_lossy());

        let _ = fs::remove_dir_all(&root);
    }
}
