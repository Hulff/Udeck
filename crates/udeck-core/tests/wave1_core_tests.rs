use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};

use async_trait::async_trait;
use udeck_core::adapters::FsStorage;
use udeck_core::db::{Database, TrackRecord};
use udeck_core::ports::{Storage, StorageEntry};
use udeck_core::trash::move_tracks_to_trash;
use udeck_core::{CoreError, CoreResult};

fn sample_track(id: &str, path: &std::path::Path) -> TrackRecord {
    TrackRecord {
        id: id.into(),
        path: path.to_string_lossy().into_owned(),
        title: format!("Title {id}"),
        artist: "Artist".into(),
        album: "Album".into(),
        album_artist: "".into(),
        track_number: None,
        disc_number: None,
        year: None,
        genre: "".into(),
        labels: vec![],
        duration_sec: 120,
        bitrate_kbps: 192,
        codec: "m4a".into(),
        file_size_bytes: 16,
        has_cover: false,
        fingerprint: None,
        is_live: false,
        status: "present".into(),
        created_at: 1000,
    }
}

struct FailOnSecondTrashStorage {
    inner: FsStorage,
    trash_calls: AtomicUsize,
}

#[async_trait]
impl Storage for FailOnSecondTrashStorage {
    async fn list_audio_files(&self, root: &str) -> CoreResult<Vec<StorageEntry>> {
        self.inner.list_audio_files(root).await
    }

    async fn read_bytes(&self, path: &str) -> CoreResult<Vec<u8>> {
        self.inner.read_bytes(path).await
    }

    async fn write_bytes(&self, path: &str, data: &[u8]) -> CoreResult<()> {
        self.inner.write_bytes(path, data).await
    }

    async fn move_to_trash(&self, path: &str, trash_dir: &str) -> CoreResult<String> {
        let call = self.trash_calls.fetch_add(1, Ordering::SeqCst);
        if call == 1 {
            return Err(CoreError::Storage("simulated partial trash failure".into()));
        }
        self.inner.move_to_trash(path, trash_dir).await
    }

    async fn restore_from_trash(&self, trashed_path: &str, original_path: &str) -> CoreResult<()> {
        self.inner
            .restore_from_trash(trashed_path, original_path)
            .await
    }

    async fn ensure_mpdignore(&self, trash_dir: &str) -> CoreResult<()> {
        self.inner.ensure_mpdignore(trash_dir).await
    }
}

#[tokio::test]
async fn restore_from_trash_refuses_to_overwrite_existing_file() {
    let temp = tempfile::tempdir().expect("tempdir");
    let trash_dir = temp.path().join(".trash");
    let music_dir = temp.path().join("Music");
    fs::create_dir_all(&trash_dir).expect("create trash dir");
    fs::create_dir_all(&music_dir).expect("create music dir");

    let trashed = trash_dir.join("song.m4a");
    let original = music_dir.join("song.m4a");
    fs::write(&trashed, b"old-trashed-audio").expect("write trashed");
    fs::write(&original, b"new-important-audio").expect("write existing original");

    let res = FsStorage
        .restore_from_trash(
            trashed.to_str().expect("utf8"),
            original.to_str().expect("utf8"),
        )
        .await;

    assert!(
        res.is_err(),
        "restore_from_trash must fail instead of overwriting existing file"
    );
    assert_eq!(
        fs::read(&original).expect("read original"),
        b"new-important-audio"
    );
    assert_eq!(
        fs::read(&trashed).expect("read trashed"),
        b"old-trashed-audio"
    );
}

#[tokio::test]
async fn move_tracks_to_trash_preserves_activity_log_on_partial_batch_failure() {
    let temp = tempfile::tempdir().expect("tempdir");
    let music_dir = temp.path().join("Music");
    let trash_dir = music_dir.join(".trash");
    fs::create_dir_all(&music_dir).expect("create music dir");

    let f1 = music_dir.join("song1.m4a");
    let f2 = music_dir.join("song2.m4a");
    fs::write(&f1, b"audio1").expect("write f1");
    fs::write(&f2, b"audio2").expect("write f2");

    let db = Database::open_in_memory().expect("db");
    db.upsert_track(&sample_track("t1", &f1)).expect("insert t1");
    db.upsert_track(&sample_track("t2", &f2)).expect("insert t2");

    let storage = FailOnSecondTrashStorage {
        inner: FsStorage,
        trash_calls: AtomicUsize::new(0),
    };

    let err = move_tracks_to_trash(
        &db,
        &storage,
        &["t1".to_string(), "t2".to_string()],
        &trash_dir,
        30,
        Some(1000),
    )
    .await;

    assert!(err.is_err(), "expected partial batch failure");
    assert!(!f1.exists(), "first file should have been moved to trash");
    assert!(f2.exists(), "second file should remain untouched");
    assert!(db.get_track("t1").expect("db").is_none());
    assert!(db.get_track("t2").expect("db").is_some());

    let activities = db.list_activity(10).expect("list_activity");
    assert_eq!(
        activities.len(),
        1,
        "activity_log must record already-moved item on partial failure"
    );
    let targets: Vec<String> =
        serde_json::from_str(&activities[0].targets_json).expect("parse targets_json");
    assert_eq!(targets, vec!["t1".to_string()]);
}
