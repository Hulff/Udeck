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

#[tokio::test]
async fn f30_replace_track_safely_records_activity_log_entry() {
    let dir = tempfile::tempdir().expect("tempdir");
    let music_dir = dir.path().join("Music");
    let trash_dir = music_dir.join(".trash");
    fs::create_dir_all(&music_dir).expect("create music_dir");

    let old_file = music_dir.join("old.m4a");
    let new_file = music_dir.join("new.m4a");
    fs::write(&old_file, b"old-bytes").unwrap();
    fs::write(&new_file, b"new-bytes").unwrap();

    let db = Database::open_in_memory().expect("db");
    let mk = |id: &str, p: &std::path::Path| udeck_core::db::TrackRecord {
        id: id.into(),
        path: p.to_string_lossy().into_owned(),
        title: "Song".into(),
        artist: "Artist".into(),
        album: "Alb".into(),
        album_artist: "Artist".into(),
        track_number: None,
        disc_number: None,
        year: None,
        genre: String::new(),
        labels: vec![],
        duration_sec: 120,
        bitrate_kbps: 256,
        codec: "m4a".into(),
        file_size_bytes: 9,
        has_cover: false,
        fingerprint: None,
        is_live: false,
        status: "present".into(),
        created_at: 1000,
    };
    db.upsert_track(&mk("t-old", &old_file)).unwrap();

    udeck_core::trash::replace_track_safely(
        &db,
        &udeck_core::adapters::FsStorage,
        "t-old",
        mk("t-new", &new_file),
        &trash_dir,
    )
    .await
    .expect("replace ok");

    let acts = db.list_activity(10).expect("list_activity");
    assert_eq!(acts.len(), 1);
    assert_eq!(acts[0].action, "replace_track");
    assert!(acts[0].targets_json.contains("t-old"));
    assert!(acts[0].before_state_json.contains("old.m4a"));
    assert!(acts[0].before_state_json.contains("new.m4a"));
}

#[test]
fn f30_move_staged_file_to_dir_moves_downloaded_file_cleanly() {
    let dir = tempfile::tempdir().expect("tempdir");
    let staging = dir.path().join("staging");
    let music_dir = dir.path().join("music");
    fs::create_dir_all(&staging).unwrap();
    let staged_file = staging.join("track.m4a");
    fs::write(&staged_file, b"audio-data").unwrap();

    let dest = udeck_core::adapters::desktop_ytdlp::move_staged_file_to_dir(&staged_file, &music_dir)
        .expect("move ok");
    assert_eq!(dest, music_dir.join("track.m4a"));
    assert!(dest.is_file());
    assert!(!staged_file.exists());
    assert_eq!(fs::read(&dest).unwrap(), b"audio-data");
}

#[test]
fn f31_migration_checkpoints_wal_and_creates_consistent_backup() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("udeck.db");

    // Seed an older WAL-mode DB (user_version = 1) with an uncheckpointed row
    {
        let conn = Connection::open(&db_path).expect("open seed");
        conn.execute_batch(
            r#"
            PRAGMA journal_mode=WAL;
            CREATE TABLE tracks (
                id TEXT PRIMARY KEY,
                path TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL,
                artist TEXT NOT NULL,
                album TEXT NOT NULL DEFAULT '',
                duration_sec INTEGER NOT NULL DEFAULT 0,
                bitrate_kbps INTEGER NOT NULL DEFAULT 0,
                codec TEXT NOT NULL DEFAULT '',
                file_size_bytes INTEGER NOT NULL DEFAULT 0,
                has_cover INTEGER NOT NULL DEFAULT 0,
                fingerprint TEXT,
                is_live INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            );
            INSERT INTO tracks (id, path, title, artist, album, created_at)
            VALUES ('wal1', '/music/wal.m4a', 'WAL Track', 'WAL Artist', 'WAL Album', 1000);
            PRAGMA user_version = 1;
            "#,
        )
        .expect("seed wal db");
    }

    let db = Database::open(&db_path).expect("open & migrate");
    assert_eq!(db.list_tracks("", true).unwrap().len(), 1);

    let backup = fs::read_dir(dir.path())
        .unwrap()
        .filter_map(Result::ok)
        .find(|e| e.file_name().to_string_lossy().starts_with("udeck.db.bak."))
        .expect("backup must exist");
    let bak_conn = Connection::open(backup.path()).expect("open backup");
    let count: i64 = bak_conn
        .query_row("SELECT COUNT(*) FROM tracks WHERE id = 'wal1'", [], |r| r.get(0))
        .expect("query backup");
    assert_eq!(count, 1, "backup must contain WAL-flushed row before migration");
}

#[test]
fn f33_chat_state_persists_sessions_and_messages_in_sqlite() {
    use udeck_core::db::{ChatMessageRecord, ChatSessionRecord, ChatStateSnapshot};

    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("chat.db");

    {
        let db = Database::open(&db_path).expect("open db");
        let snapshot = ChatStateSnapshot {
            active_session_id: Some("sess-1".into()),
            sessions: vec![ChatSessionRecord {
                id: "sess-1".into(),
                title: "Polyphia".into(),
                archived: false,
                created_at: 1000,
                updated_at: 1010,
                messages: vec![
                    ChatMessageRecord {
                        id: "m1".into(),
                        session_id: "sess-1".into(),
                        role: "user".into(),
                        text: "baixa ABC".into(),
                        payload_json: None,
                        seq: 1,
                        created_at: 1001,
                    },
                    ChatMessageRecord {
                        id: "m2".into(),
                        session_id: "sess-1".into(),
                        role: "assistant".into(),
                        text: "Encontrei 1 resultado".into(),
                        payload_json: Some(r#"{"kind":"search"}"#.into()),
                        seq: 2,
                        created_at: 1002,
                    },
                ],
            }],
        };
        let saved = udeck_core::chat::save_chat_state(&db, &snapshot).expect("save chat state");
        assert_eq!(saved, 2);
    }

    // Reopen from disk to prove persistence across restarts
    let db2 = Database::open(&db_path).expect("reopen db");
    let loaded = udeck_core::chat::get_chat_state(&db2).expect("load chat state");
    assert_eq!(loaded.active_session_id.as_deref(), Some("sess-1"));
    assert_eq!(loaded.sessions.len(), 1);
    assert_eq!(loaded.sessions[0].title, "Polyphia");
    assert_eq!(loaded.sessions[0].messages.len(), 2);
    assert_eq!(loaded.sessions[0].messages[0].text, "baixa ABC");
    assert_eq!(
        loaded.sessions[0].messages[1].payload_json.as_deref(),
        Some(r#"{"kind":"search"}"#)
    );
}
