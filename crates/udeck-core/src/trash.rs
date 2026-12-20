use std::fs;
use std::path::Path;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::db::{ActivityLogRecord, Database, TrackRecord};
use crate::error::{CoreError, CoreResult};
use crate::ports::Storage;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct TrashedItemState {
    track: TrackRecord,
    original_path: String,
    trashed_path: String,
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
        let Some(track) = db.get_track(tid)? else {
            continue;
        };
        let trashed_path = if track.path.starts_with("content://") || Path::new(&track.path).exists() {
            storage.move_to_trash(&track.path, &trash_str).await?
        } else {
            track.path.clone()
        };
        db.delete_track(&track.id)?;
        targets.push(track.id.clone());
        moved_states.push(TrashedItemState {
            original_path: track.path.clone(),
            trashed_path,
            track,
        });
    }

    let now = now_opt.unwrap_or_else(|| Utc::now().timestamp());
    let expires_at = now + i64::from(retention_days) * 86_400;
    let entry = ActivityLogRecord {
        id: Uuid::new_v4().to_string(),
        action: "move_to_trash".to_string(),
        targets_json: serde_json::to_string(&targets)
            .map_err(|e| CoreError::Database(e.to_string()))?,
        before_state_json: serde_json::to_string(&moved_states)
            .map_err(|e| CoreError::Database(e.to_string()))?,
        created_at: now,
        expires_at,
        undone: false,
    };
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
        for item in items {
            if item.trashed_path.starts_with("content://") || Path::new(&item.trashed_path).exists() {
                storage
                    .restore_from_trash(&item.trashed_path, &item.original_path)
                    .await?;
            }
            db.upsert_track(&item.track)?;
        }
    }

    db.mark_activity_undone(&entry.id)?;
    let mut updated = entry;
    updated.undone = true;
    Ok(updated)
}

pub fn purge_expired_trash(db: &Database, now_opt: Option<i64>) -> CoreResult<usize> {
    let now = now_opt.unwrap_or_else(|| Utc::now().timestamp());
    let expired = db.list_expired_trash_entries(now)?;
    let mut purged = 0usize;

    for entry in expired {
        if entry.action == "move_to_trash" {
            if let Ok(items) = serde_json::from_str::<Vec<TrashedItemState>>(&entry.before_state_json)
            {
                for item in items {
                    let p = Path::new(&item.trashed_path);
                    if p.is_file() {
                        let _ = fs::remove_file(p);
                        purged += 1;
                    }
                }
            }
        }
        db.delete_activity(&entry.id)?;
    }

    Ok(purged)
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
        assert_eq!(purge_expired_trash(&db, Some(1000 + 4 * 86_400)).unwrap(), 0);
        assert_eq!(purge_expired_trash(&db, Some(1000 + 6 * 86_400)).unwrap(), 1);
        assert!(!trash_dir.join("song2.m4a").exists());

        let _ = fs::remove_dir_all(&root);
    }
}
