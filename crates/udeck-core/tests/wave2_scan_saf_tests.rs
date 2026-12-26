use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::Mutex;

use async_trait::async_trait;
use udeck_core::db::{ActivityLogRecord, Database, TrackRecord};
use udeck_core::error::{CoreError, CoreResult};
use udeck_core::ports::{Storage, StorageEntry};
use udeck_core::scanner::reconcile_library;
use udeck_core::tags::{read_audio_metadata, write_audio_tags, AudioTagPatch};
use udeck_core::trash::{move_tracks_to_trash, purge_expired_trash, undo_activity};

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
fn f10_f20_reconcile_skips_corrupt_and_unreadable_and_ignores_symlinks() {
    let temp = tempfile::tempdir().expect("tempdir");
    let music_dir = temp.path().join("Music");
    let trash_dir = music_dir.join(".trash");
    let outside_dir = temp.path().join("Outside");
    fs::create_dir_all(&trash_dir).expect("create trash");
    fs::create_dir_all(&outside_dir).expect("create outside");

    let good_file = music_dir.join("good.m4a");
    generate_audio(&good_file, "aac");

    let corrupt_file = music_dir.join("corrupt.m4a");
    fs::write(&corrupt_file, b"not-a-valid-m4a-file-at-all").expect("write corrupt");

    #[cfg(unix)]
    let unreadable_file = {
        use std::os::unix::fs::PermissionsExt;
        let p = music_dir.join("unreadable.m4a");
        generate_audio(&p, "aac");
        fs::set_permissions(&p, fs::Permissions::from_mode(0o000)).expect("chmod 000");
        p
    };

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let outside_audio = outside_dir.join("secret.m4a");
        generate_audio(&outside_audio, "aac");
        symlink(&outside_dir, music_dir.join("linked_outside")).expect("create symlink");
    }

    let db = Database::open_in_memory().expect("in-memory db");
    let result = reconcile_library(&db, &music_dir, &trash_dir);

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&unreadable_file, fs::Permissions::from_mode(0o644));
    }

    let stats = result.expect("reconcile_library must not abort on corrupt or unreadable files");
    let tracks = db.list_tracks("", true).expect("list tracks");
    assert_eq!(tracks.len(), 1, "only good.m4a should be indexed; got: {:?}", tracks);
    assert!(tracks[0].path.ends_with("good.m4a"));
    assert!(
        stats.scanned >= 1,
        "expected at least good.m4a to be scanned"
    );
    assert_eq!(stats.added, 1);
}

#[derive(Default)]
struct MockSafTrashStorage {
    last_restore_parent: Mutex<Option<String>>,
    deleted_uris: Mutex<Vec<String>>,
    fail_delete: bool,
}

#[async_trait]
impl Storage for MockSafTrashStorage {
    async fn list_audio_files(&self, _root: &str) -> CoreResult<Vec<StorageEntry>> {
        Ok(Vec::new())
    }
    async fn read_bytes(&self, _path: &str) -> CoreResult<Vec<u8>> {
        Ok(Vec::new())
    }
    async fn write_bytes(&self, _path: &str, _data: &[u8]) -> CoreResult<()> {
        Ok(())
    }
    async fn move_to_trash(&self, _path: &str, _trash_dir: &str) -> CoreResult<String> {
        Ok("content://tree/doc/.trash/song.m4a".to_string())
    }
    async fn move_to_trash_with_parent(
        &self,
        _path: &str,
        _trash_dir: &str,
    ) -> CoreResult<(String, Option<String>)> {
        Ok((
            "content://tree/doc/.trash/song.m4a".to_string(),
            Some("content://tree/doc/Artist/Album".to_string()),
        ))
    }
    async fn restore_from_trash(&self, _trashed_path: &str, _original_path: &str) -> CoreResult<()> {
        Ok(())
    }
    async fn restore_from_trash_to_parent(
        &self,
        _trashed_path: &str,
        _original_path: &str,
        parent_uri: Option<&str>,
    ) -> CoreResult<String> {
        *self.last_restore_parent.lock().unwrap() = parent_uri.map(str::to_string);
        Ok("content://tree/doc/Artist/Album/song_restored_new.m4a".to_string())
    }
    async fn delete_file(&self, path: &str) -> CoreResult<()> {
        if self.fail_delete {
            return Err(CoreError::Storage("simulated SAF delete failure".into()));
        }
        self.deleted_uris.lock().unwrap().push(path.to_string());
        Ok(())
    }
    async fn ensure_mpdignore(&self, _trash_dir: &str) -> CoreResult<()> {
        Ok(())
    }
}

fn sample_saf_track(id: &str, uri: &str) -> TrackRecord {
    TrackRecord {
        id: id.into(),
        path: uri.into(),
        title: "SAF Song".into(),
        artist: "Artist".into(),
        album: "Album".into(),
        album_artist: "".into(),
        track_number: Some(1),
        disc_number: None,
        year: Some(2024),
        genre: "".into(),
        labels: vec![],
        duration_sec: 120,
        bitrate_kbps: 192,
        codec: "m4a".into(),
        file_size_bytes: 100,
        has_cover: false,
        fingerprint: None,
        is_live: false,
        status: "present".into(),
        created_at: 1000,
    }
}

#[tokio::test]
async fn f12_saf_trash_preserves_parent_updates_restored_uri_and_purges_via_storage() {
    let db = Database::open_in_memory().expect("db");
    let orig_uri = "content://tree/doc/Artist/Album/song.m4a";
    db.upsert_track(&sample_saf_track("saf-t1", orig_uri)).expect("insert");

    let storage = MockSafTrashStorage::default();
    let act = move_tracks_to_trash(
        &db,
        &storage,
        &["saf-t1".into()],
        Path::new("content://tree/.trash"),
        5,
        Some(1000),
    )
    .await
    .expect("move saf to trash");
    assert!(
        act.before_state_json.contains("content://tree/doc/Artist/Album"),
        "parent_uri must be persisted in activity before_state_json"
    );

    // Undo restores with saved parent_uri and updates track.path to the new URI
    undo_activity(&db, &storage, Some(&act.id))
        .await
        .expect("undo saf trash");
    assert_eq!(
        storage.last_restore_parent.lock().unwrap().as_deref(),
        Some("content://tree/doc/Artist/Album")
    );
    let restored = db.get_track("saf-t1").unwrap().expect("restored track");
    assert_eq!(restored.path, "content://tree/doc/Artist/Album/song_restored_new.m4a");

    // Move again and test purge failure keeps activity row
    let act2 = move_tracks_to_trash(
        &db,
        &storage,
        &["saf-t1".into()],
        Path::new("content://tree/.trash"),
        5,
        Some(2000),
    )
    .await
    .expect("move saf to trash 2");

    let failing_storage = MockSafTrashStorage {
        fail_delete: true,
        ..Default::default()
    };
    let purged_fail = purge_expired_trash(&db, &failing_storage, Some(2000 + 6 * 86_400))
        .await
        .expect("purge fail should not crash");
    assert_eq!(purged_fail, 0);
    assert!(
        db.get_activity(Some(&act2.id)).unwrap().is_some(),
        "activity row must remain when SAF delete_file fails"
    );

    // Now purge succeeds and calls storage.delete_file before removing activity
    let purged_ok = purge_expired_trash(&db, &storage, Some(2000 + 6 * 86_400))
        .await
        .expect("purge ok");
    assert_eq!(purged_ok, 1);
    assert_eq!(
        storage.deleted_uris.lock().unwrap().as_slice(),
        &["content://tree/doc/.trash/song.m4a".to_string()]
    );
    assert!(db.get_activity(Some(&act2.id)).unwrap().is_none());
}

#[tokio::test]
async fn f19_undo_write_tags_restores_real_snapshot_or_rejects_missing_snapshot() {
    let temp = tempfile::tempdir().expect("tempdir");
    let audio = temp.path().join("song.m4a");
    generate_audio(&audio, "aac");

    let initial_patch = AudioTagPatch {
        title: Some("Original Title".into()),
        artist: Some("Original Artist".into()),
        album: Some("Original Album".into()),
        year: Some(Some(2020)),
        ..Default::default()
    };
    write_audio_tags(&audio, &initial_patch).expect("write initial tags");

    let db = Database::open_in_memory().expect("db");
    let before_track = TrackRecord {
        id: "t-tag".into(),
        path: audio.to_string_lossy().into_owned(),
        title: "Original Title".into(),
        artist: "Original Artist".into(),
        album: "Original Album".into(),
        album_artist: "".into(),
        track_number: Some(1),
        disc_number: None,
        year: Some(2020),
        genre: "Rock".into(),
        labels: vec!["Fav".into()],
        duration_sec: 1,
        bitrate_kbps: 77,
        codec: "m4a".into(),
        file_size_bytes: fs::metadata(&audio).unwrap().len() as i64,
        has_cover: false,
        fingerprint: None,
        is_live: false,
        status: "present".into(),
        created_at: 1000,
    };
    let mut after_track = before_track.clone();
    after_track.title = "Edited Title".into();
    after_track.artist = "Edited Artist".into();
    write_audio_tags(
        &audio,
        &AudioTagPatch {
            title: Some("Edited Title".into()),
            artist: Some("Edited Artist".into()),
            ..Default::default()
        },
    )
    .expect("write edited tags");
    db.upsert_track(&after_track).expect("upsert after");

    let storage = udeck_core::adapters::FsStorage;

    // 1. Missing/empty snapshot MUST fail honestly instead of pretending to undo
    let bad_entry = ActivityLogRecord {
        id: "act-bad".into(),
        action: "write_tags".into(),
        targets_json: "[\"t-tag\"]".into(),
        before_state_json: "{}".into(),
        created_at: 1000,
        expires_at: 1000 + 86_400,
        undone: false,
    };
    db.insert_activity(&bad_entry).expect("insert bad");
    let bad_res = undo_activity(&db, &storage, Some("act-bad")).await;
    assert!(
        bad_res.is_err(),
        "undo_activity must reject write_tags without valid snapshot"
    );
    assert!(!db.get_activity(Some("act-bad")).unwrap().unwrap().undone);

    // 2. Valid snapshot MUST restore tags on disk AND in SQLite
    let good_entry = ActivityLogRecord {
        id: "act-good".into(),
        action: "write_tags".into(),
        targets_json: "[\"t-tag\"]".into(),
        before_state_json: serde_json::to_string(&before_track).expect("serialize before"),
        created_at: 1001,
        expires_at: 1001 + 86_400,
        undone: false,
    };
    db.insert_activity(&good_entry).expect("insert good");
    let undone = undo_activity(&db, &storage, Some("act-good"))
        .await
        .expect("undo write_tags with snapshot");
    assert!(undone.undone);

    let db_after = db.get_track("t-tag").unwrap().expect("track in db");
    assert_eq!(db_after.title, "Original Title");
    assert_eq!(db_after.artist, "Original Artist");

    let file_meta = read_audio_metadata(&audio).expect("read restored metadata");
    assert_eq!(file_meta.title, "Original Title");
    assert_eq!(file_meta.artist, "Original Artist");
    assert_eq!(file_meta.album, "Original Album");
}
