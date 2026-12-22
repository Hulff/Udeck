use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use chrono::Utc;
use rusqlite::Connection;

use crate::error::{CoreError, CoreResult};

pub const CURRENT_SCHEMA_VERSION: i32 = 1;

const BASE_SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS tracks (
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
    status TEXT NOT NULL DEFAULT 'present',
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS download_jobs (
    job_id TEXT PRIMARY KEY,
    query TEXT NOT NULL,
    source_url TEXT NOT NULL,
    format TEXT NOT NULL,
    status TEXT NOT NULL,
    progress_pct REAL NOT NULL DEFAULT 0,
    output_path TEXT NOT NULL DEFAULT '',
    error_message TEXT,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS activity_log (
    id TEXT PRIMARY KEY,
    action TEXT NOT NULL,
    targets_json TEXT NOT NULL,
    before_state_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    undone INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS plan_confirmations (
    plan_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    consumed INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS album_batch_confirmations (
    idempotency_key TEXT PRIMARY KEY,
    outcome_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS album_cache (
    cache_key TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    fetched_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS intent_diagnostics (
    id TEXT PRIMARY KEY,
    raw_text TEXT NOT NULL,
    mode TEXT,
    parsed_intent TEXT NOT NULL,
    source TEXT NOT NULL,
    corrected_slots_json TEXT,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_threads (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    messages_json TEXT NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_events (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    ts TEXT NOT NULL,
    type TEXT NOT NULL,
    actor TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    ref_message_id TEXT,
    ref_job_id TEXT,
    created_at INTEGER NOT NULL
);
"#;

const TRACK_EXTRA_COLS: &[(&str, &str)] = &[
    ("status", "TEXT NOT NULL DEFAULT 'present'"),
    ("album_artist", "TEXT NOT NULL DEFAULT ''"),
    ("track_number", "INTEGER"),
    ("disc_number", "INTEGER"),
    ("year", "INTEGER"),
    ("genre", "TEXT NOT NULL DEFAULT ''"),
    ("labels_json", "TEXT NOT NULL DEFAULT '[]'"),
];

const JOB_EXTRA_COLS: &[(&str, &str)] = &[
    ("album_batch_id", "TEXT"),
    ("album_title", "TEXT"),
    ("album_artist", "TEXT"),
    ("track_number", "INTEGER"),
    ("disc_number", "INTEGER"),
    ("year", "INTEGER"),
    ("needs_review_candidates_json", "TEXT"),
    ("review_reason", "TEXT"),
    ("review_message", "TEXT"),
    ("existing_track_id", "TEXT"),
    ("track_id", "TEXT"),
    ("replace_track_id", "TEXT"),
    ("chat_id", "TEXT"),
    ("attempt", "INTEGER NOT NULL DEFAULT 1"),
    ("musicbrainz_release_group_id", "TEXT"),
    ("musicbrainz_release_id", "TEXT"),
    ("musicbrainz_recording_id", "TEXT"),
    ("musicbrainz_duration_ms", "INTEGER"),
    ("musicbrainz_duration_sec", "INTEGER"),
    ("musicbrainz_duration_match", "INTEGER"),
];

fn table_columns(conn: &Connection, table: &str) -> CoreResult<HashSet<String>> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|e| CoreError::Database(e.to_string()))?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| CoreError::Database(e.to_string()))?;
    let mut cols = HashSet::new();
    for col in rows {
        cols.insert(col.map_err(|e| CoreError::Database(e.to_string()))?);
    }
    Ok(cols)
}

pub fn backup_before_migration(db_path: &Path) -> CoreResult<Option<PathBuf>> {
    if !db_path.is_file() {
        return Ok(None);
    }
    let meta = fs::metadata(db_path)?;
    if meta.len() == 0 {
        return Ok(None);
    }
    let ts = Utc::now().timestamp();
    let file_name = db_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("udeck.db");
    let backup_path = db_path.with_file_name(format!("{file_name}.bak.{ts}"));
    fs::copy(db_path, &backup_path)?;
    Ok(Some(backup_path))
}

pub fn init_schema(conn: &Connection, db_path: Option<&Path>) -> CoreResult<Option<PathBuf>> {
    let user_version: i32 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|e| CoreError::Database(e.to_string()))?;

    let mut created_backup = None;
    if user_version < CURRENT_SCHEMA_VERSION {
        if let Some(path) = db_path {
            created_backup = backup_before_migration(path)?;
        }
    }

    conn.execute_batch(BASE_SCHEMA_SQL)
        .map_err(|e| CoreError::Database(e.to_string()))?;

    let track_cols = table_columns(conn, "tracks")?;
    for (col_name, col_def) in TRACK_EXTRA_COLS {
        if !track_cols.contains(*col_name) {
            conn.execute(
                &format!("ALTER TABLE tracks ADD COLUMN {col_name} {col_def}"),
                [],
            )
            .map_err(|e| CoreError::Database(e.to_string()))?;
        }
    }

    let job_cols = table_columns(conn, "download_jobs")?;
    for (col_name, col_def) in JOB_EXTRA_COLS {
        if !job_cols.contains(*col_name) {
            conn.execute(
                &format!("ALTER TABLE download_jobs ADD COLUMN {col_name} {col_def}"),
                [],
            )
            .map_err(|e| CoreError::Database(e.to_string()))?;
        }
    }

    if user_version < CURRENT_SCHEMA_VERSION {
        conn.pragma_update(None, "user_version", CURRENT_SCHEMA_VERSION)
            .map_err(|e| CoreError::Database(e.to_string()))?;
    }

    Ok(created_backup)
}
