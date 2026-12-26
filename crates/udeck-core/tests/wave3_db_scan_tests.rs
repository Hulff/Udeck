use std::collections::HashSet;
use std::fs;
use std::process::Command;
use std::thread;
use std::time::Duration;

use rusqlite::Connection;
use udeck_core::db::{compute_duplicate_track_ids, Database};
use udeck_core::scanner::reconcile_library;
use udeck_core::tags::{read_audio_metadata, write_audio_tags, AudioTagPatch};

fn generate_audio(path: &std::path::Path, codec: &str) {
    let status = Command::new("ffmpeg")
        .args([
            "-y",
            "-loglevel",
            "error",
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
fn f27_schema_creates_secondary_indexes_and_mtime_column() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("udeck.db");
    let _db = Database::open(&db_path).expect("open db");

    let conn = Connection::open(&db_path).expect("inspect db");
    let indexes: HashSet<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE type='index'")
        .expect("prepare")
        .query_map([], |r| r.get(0))
        .expect("query")
        .map(|r| r.expect("row"))
        .collect();

    assert!(indexes.contains("idx_tracks_artist"), "missing idx_tracks_artist: {indexes:?}");
    assert!(indexes.contains("idx_tracks_album"), "missing idx_tracks_album: {indexes:?}");
    assert!(indexes.contains("idx_tracks_status"), "missing idx_tracks_status: {indexes:?}");
    assert!(
        indexes.contains("idx_download_jobs_album_batch_id"),
        "missing idx_download_jobs_album_batch_id: {indexes:?}"
    );

    let cols: HashSet<String> = conn
        .prepare("PRAGMA table_info(tracks)")
        .expect("table_info")
        .query_map([], |r| r.get(1))
        .expect("cols")
        .map(|r| r.expect("col"))
        .collect();
    assert!(cols.contains("mtime_ms"), "missing tracks.mtime_ms column: {cols:?}");
}

#[test]
fn f27_scanner_rescans_when_mtime_changes_even_with_same_file_size() {
    let dir = tempfile::tempdir().expect("tempdir");
    let music_dir = dir.path().join("Music");
    let trash_dir = music_dir.join(".trash");
    fs::create_dir_all(&music_dir).expect("create music_dir");

    let file = music_dir.join("song.mp3");
    generate_audio(&file, "libmp3lame");

    write_audio_tags(
        &file,
        &AudioTagPatch {
            title: Some("AAAA".to_string()),
            artist: Some("ArtistA".to_string()),
            album: Some("AlbumA".to_string()),
            ..Default::default()
        },
    )
    .expect("write initial tags");

    let size_before = fs::metadata(&file).expect("meta before").len();

    let db = Database::open_in_memory().expect("db");
    let stats1 = reconcile_library(&db, &music_dir, &trash_dir).expect("scan 1");
    assert_eq!(stats1.added, 1);
    assert_eq!(db.list_tracks("", false).unwrap()[0].title, "AAAA");

    // Ensure filesystem mtime advances reliably across coarse granularities
    thread::sleep(Duration::from_millis(1100));

    write_audio_tags(
        &file,
        &AudioTagPatch {
            title: Some("BBBB".to_string()),
            artist: Some("ArtistA".to_string()),
            album: Some("AlbumA".to_string()),
            ..Default::default()
        },
    )
    .expect("write updated same-size tags");

    let size_after = fs::metadata(&file).expect("meta after").len();
    assert_eq!(
        size_before, size_after,
        "test requires same file size after fixed-length title edit"
    );
    assert_eq!(read_audio_metadata(&file).unwrap().title, "BBBB");

    let stats2 = reconcile_library(&db, &music_dir, &trash_dir).expect("scan 2");
    assert_eq!(stats2.scanned, 1);
    let tracks_after = db.list_tracks("", false).unwrap();
    assert_eq!(
        tracks_after[0].title, "BBBB",
        "scanner must detect mtime change even when file_size_bytes is identical"
    );
}

#[test]
fn f27_compute_duplicate_track_ids_matches_db_duplicate_track_ids() {
    let db = Database::open_in_memory().expect("db");
    let mk = |id: &str, artist: &str, title: &str, status: &str| udeck_core::db::TrackRecord {
        id: id.into(),
        path: format!("/music/{id}.m4a"),
        title: title.into(),
        artist: artist.into(),
        album: "Alb".into(),
        album_artist: artist.into(),
        track_number: None,
        disc_number: None,
        year: None,
        genre: String::new(),
        labels: vec![],
        duration_sec: 120,
        bitrate_kbps: 256,
        codec: "m4a".into(),
        file_size_bytes: 100,
        has_cover: false,
        fingerprint: None,
        is_live: false,
        status: status.into(),
        created_at: 1000,
    };
    db.upsert_track(&mk("1", "Björk", "Jóga", "present")).unwrap();
    db.upsert_track(&mk("2", "bjork", "Joga!", "present")).unwrap();
    db.upsert_track(&mk("3", "Björk", "Jóga", "missing")).unwrap();

    let all = db.list_tracks("", true).unwrap();
    assert_eq!(compute_duplicate_track_ids(&all), db.duplicate_track_ids().unwrap());
}
