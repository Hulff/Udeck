use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};

use async_trait::async_trait;
use udeck_core::adapters::FsStorage;
use udeck_core::covers::{embed_cover_jpeg, has_embedded_cover, read_embedded_cover, remove_embedded_cover};
use udeck_core::db::{Database, TrackRecord};
use udeck_core::ports::{Storage, StorageEntry};
use udeck_core::tags::{read_audio_metadata, write_audio_tags, AudioTagPatch};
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

fn generate_synthetic_audio_and_cover(dir: &Path) -> (std::path::PathBuf, Vec<u8>) {
    let audio = dir.join("synthetic.m4a");
    let st = Command::new("ffmpeg")
        .args([
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=1",
            "-c:a",
            "aac",
            audio.to_str().expect("utf8 path"),
        ])
        .status()
        .expect("ffmpeg audio");
    assert!(st.success(), "ffmpeg audio generation failed");

    let img = dir.join("cover.jpg");
    let img_st = Command::new("ffmpeg")
        .args([
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=32x32",
            "-frames:v",
            "1",
            img.to_str().expect("utf8 path"),
        ])
        .status()
        .expect("ffmpeg jpeg");
    assert!(img_st.success(), "ffmpeg jpeg generation failed");
    let jpeg = fs::read(&img).expect("read jpeg");
    fs::remove_file(&img).expect("remove temp cover");
    (audio, jpeg)
}

#[cfg(unix)]
#[test]
fn write_audio_tags_and_covers_replace_file_atomically_without_residuals() {
    use std::os::unix::fs::MetadataExt;

    let temp = tempfile::tempdir().expect("tempdir");
    let (audio, jpeg) = generate_synthetic_audio_and_cover(temp.path());

    let ino_before_tags = fs::metadata(&audio).expect("meta").ino();
    let patch = AudioTagPatch {
        title: Some("Atomic Title".into()),
        artist: Some("Atomic Artist".into()),
        ..Default::default()
    };
    let meta = write_audio_tags(&audio, &patch).expect("write_audio_tags");
    assert_eq!(meta.title, "Atomic Title");
    assert_eq!(meta.artist, "Atomic Artist");
    let ino_after_tags = fs::metadata(&audio).expect("meta").ino();
    assert_ne!(
        ino_before_tags, ino_after_tags,
        "write_audio_tags must atomically rename a temp file instead of writing in-place"
    );

    embed_cover_jpeg(&audio, &jpeg).expect("embed_cover_jpeg");
    let ino_after_embed = fs::metadata(&audio).expect("meta").ino();
    assert_ne!(
        ino_after_tags, ino_after_embed,
        "embed_cover_jpeg must atomically rename a temp file instead of writing in-place"
    );
    assert!(has_embedded_cover(&audio));
    let (embedded, _) = read_embedded_cover(&audio)
        .expect("read_embedded_cover")
        .expect("cover present");
    assert_eq!(embedded, jpeg);

    remove_embedded_cover(&audio).expect("remove_embedded_cover");
    let ino_after_remove = fs::metadata(&audio).expect("meta").ino();
    assert_ne!(
        ino_after_embed, ino_after_remove,
        "remove_embedded_cover must atomically rename a temp file instead of writing in-place"
    );
    assert!(!has_embedded_cover(&audio));

    let files: Vec<String> = fs::read_dir(temp.path())
        .expect("read_dir")
        .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(
        files,
        vec!["synthetic.m4a".to_string()],
        "no residual temporary files should remain in directory"
    );

    // Tags must remain intact after cover operations
    let final_meta = read_audio_metadata(&audio).expect("final meta");
    assert_eq!(final_meta.title, "Atomic Title");
    assert_eq!(final_meta.artist, "Atomic Artist");
}

#[cfg(unix)]
#[test]
fn write_audio_tags_preserves_original_and_cleans_temp_on_readonly_failure() {
    use std::os::unix::fs::PermissionsExt;

    let temp = tempfile::tempdir().expect("tempdir");
    let (audio, _) = generate_synthetic_audio_and_cover(temp.path());
    let original_bytes = fs::read(&audio).expect("read original");

    fs::set_permissions(&audio, fs::Permissions::from_mode(0o444)).expect("chmod 444");
    let patch = AudioTagPatch {
        title: Some("Should Fail".into()),
        ..Default::default()
    };
    let res = write_audio_tags(&audio, &patch);
    fs::set_permissions(&audio, fs::Permissions::from_mode(0o644)).expect("chmod 644");

    assert!(res.is_err(), "expected failure on read-only target file");
    assert_eq!(fs::read(&audio).expect("read after fail"), original_bytes);

    let files: Vec<String> = fs::read_dir(temp.path())
        .expect("read_dir")
        .map(|e| e.expect("entry").file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(
        files,
        vec!["synthetic.m4a".to_string()],
        "no residual temporary files should remain after failed write"
    );
}
