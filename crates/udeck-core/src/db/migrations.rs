use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use chrono::Utc;
use rusqlite::{params, Connection};
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

use crate::error::{CoreError, CoreResult};

pub const CURRENT_SCHEMA_VERSION: i32 = 5;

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

CREATE TABLE IF NOT EXISTS chat_sessions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    role TEXT NOT NULL,
    text TEXT NOT NULL,
    payload_json TEXT,
    seq INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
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
    ("mtime_ms", "INTEGER"),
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
            // Flush WAL into the main DB file before copying the pre-migration backup.
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
            created_backup = backup_before_migration(path)?;
        }
    }

    let tx = conn
        .unchecked_transaction()
        .map_err(|e| CoreError::Database(e.to_string()))?;

    tx.execute_batch(BASE_SCHEMA_SQL)
        .map_err(|e| CoreError::Database(e.to_string()))?;

    let track_cols = table_columns(&tx, "tracks")?;
    for (col_name, col_def) in TRACK_EXTRA_COLS {
        if !track_cols.contains(*col_name) {
            tx.execute(
                &format!("ALTER TABLE tracks ADD COLUMN {col_name} {col_def}"),
                [],
            )
            .map_err(|e| CoreError::Database(e.to_string()))?;
        }
    }

    let job_cols = table_columns(&tx, "download_jobs")?;
    for (col_name, col_def) in JOB_EXTRA_COLS {
        if !job_cols.contains(*col_name) {
            tx.execute(
                &format!("ALTER TABLE download_jobs ADD COLUMN {col_name} {col_def}"),
                [],
            )
            .map_err(|e| CoreError::Database(e.to_string()))?;
        }
    }

    if user_version < 2 {
        migrate_v2_unify_album_artists(&tx)?;
    }

    if user_version < 3 {
        migrate_v3_strip_vevo_and_unify_artists(&tx)?;
    }

    if user_version < 4 {
        migrate_v4_indexes_and_mtime(&tx)?;
    } else {
        ensure_secondary_indexes(&tx)?;
    }

    if user_version < 5 {
        migrate_v5_chat_sessions(&tx)?;
    }

    if user_version < CURRENT_SCHEMA_VERSION {
        tx.pragma_update(None, "user_version", CURRENT_SCHEMA_VERSION)
            .map_err(|e| CoreError::Database(e.to_string()))?;
    }

    tx.commit()
        .map_err(|e| CoreError::Database(e.to_string()))?;

    Ok(created_backup)
}

pub fn strip_artist_channel_suffix(raw: &str) -> String {
    let mut trimmed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let lower = trimmed.to_lowercase();
    if lower.ends_with(" - topic") && trimmed.len() > 8 {
        trimmed = trimmed[..trimmed.len() - 8].trim().to_string();
    }
    let lower2 = trimmed.to_lowercase();
    if lower2.ends_with("vevo") && trimmed.len() > 4 {
        let prefix = trimmed[..trimmed.len() - 4]
            .trim_end_matches(|c: char| c.is_whitespace() || c == '.' || c == '_' || c == '-');
        if !prefix.is_empty() {
            trimmed = prefix.trim().to_string();
        }
    }
    trimmed
}

fn has_diacritics(name: &str) -> bool {
    name.nfd().any(is_combining_mark)
}

pub fn normalize_artist_key(raw: &str) -> String {
    strip_artist_channel_suffix(raw)
        .nfd()
        .filter(|c| !is_combining_mark(*c))
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn is_mixed_case_name(name: &str) -> bool {
    let letters: String = name.chars().filter(|c| c.is_alphabetic()).collect();
    if letters.chars().count() < 2 {
        return false;
    }
    letters != letters.to_lowercase() && letters != letters.to_uppercase()
}

pub fn pick_canonical_artist_name(variants: &[String]) -> String {
    let mut counts: HashMap<String, usize> = HashMap::new();
    for raw in variants {
        let cleaned = strip_artist_channel_suffix(raw);
        if cleaned.is_empty() {
            continue;
        }
        *counts.entry(cleaned).or_insert(0) += 1;
    }
    let mut best = String::new();
    let mut best_count = 0usize;
    for (name, count) in counts {
        if count > best_count {
            best = name;
            best_count = count;
        } else if count == best_count {
            let name_acc = has_diacritics(&name);
            let best_acc = has_diacritics(&best);
            if name_acc && !best_acc {
                best = name;
                continue;
            }
            if name_acc != best_acc {
                continue;
            }
            let name_mixed = is_mixed_case_name(&name);
            let best_mixed = is_mixed_case_name(&best);
            if (name_mixed && !best_mixed) || (name_mixed == best_mixed && name < best) {
                best = name;
            }
        }
    }
    best
}

fn unify_artist_column(conn: &Connection, column: &str) -> CoreResult<()> {
    let sql = format!("SELECT id, {column} FROM tracks WHERE TRIM({column}) != ''");
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| CoreError::Database(e.to_string()))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| CoreError::Database(e.to_string()))?;

    let mut groups: HashMap<String, Vec<(String, String)>> = HashMap::new();
    for row in rows {
        let (id, val) = row.map_err(|e| CoreError::Database(e.to_string()))?;
        let key = normalize_artist_key(&val);
        if key.is_empty() {
            continue;
        }
        groups.entry(key).or_default().push((id, val));
    }

    let update_sql = format!("UPDATE tracks SET {column} = ?1 WHERE id = ?2");
    for (_key, entries) in groups {
        let variants: Vec<String> = entries.iter().map(|(_, v)| v.clone()).collect();
        let canonical = pick_canonical_artist_name(&variants);
        if canonical.is_empty() {
            continue;
        }
        for (id, current) in entries {
            if current != canonical {
                conn.execute(&update_sql, params![canonical, id])
                    .map_err(|e| CoreError::Database(e.to_string()))?;
            }
        }
    }
    Ok(())
}

pub fn migrate_v2_unify_album_artists(conn: &Connection) -> CoreResult<()> {
    unify_artist_column(conn, "album_artist")?;
    unify_artist_column(conn, "artist")?;
    Ok(())
}

pub fn migrate_v3_strip_vevo_and_unify_artists(conn: &Connection) -> CoreResult<()> {
    unify_artist_column(conn, "album_artist")?;
    unify_artist_column(conn, "artist")?;
    Ok(())
}

pub fn ensure_secondary_indexes(conn: &Connection) -> CoreResult<()> {
    conn.execute_batch(
        r#"
        CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist);
        CREATE INDEX IF NOT EXISTS idx_tracks_album ON tracks(album);
        CREATE INDEX IF NOT EXISTS idx_tracks_status ON tracks(status);
        CREATE INDEX IF NOT EXISTS idx_download_jobs_album_batch_id ON download_jobs(album_batch_id);
        "#,
    )
    .map_err(|e| CoreError::Database(e.to_string()))?;
    Ok(())
}

pub fn migrate_v4_indexes_and_mtime(conn: &Connection) -> CoreResult<()> {
    let track_cols = table_columns(conn, "tracks")?;
    if !track_cols.contains("mtime_ms") {
        conn.execute("ALTER TABLE tracks ADD COLUMN mtime_ms INTEGER", [])
            .map_err(|e| CoreError::Database(e.to_string()))?;
    }
    ensure_secondary_indexes(conn)?;
    Ok(())
}

pub fn migrate_v5_chat_sessions(conn: &Connection) -> CoreResult<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS chat_sessions (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            archived INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS chat_messages (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL,
            text TEXT NOT NULL,
            payload_json TEXT,
            seq INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_chat_messages_session_seq
            ON chat_messages(session_id, seq);
        "#,
    )
    .map_err(|e| CoreError::Database(e.to_string()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v2_migration_unifies_album_artists_by_normalized_key_and_most_frequent_spelling() {
        let conn = Connection::open_in_memory().expect("open memory db");
        init_schema(&conn, None).expect("init schema");
        conn.pragma_update(None, "user_version", 1).expect("reset version");

        for (id, path, aa) in [
            ("1", "a.m4a", "ABA"),
            ("2", "b.m4a", "Aba"),
            ("3", "c.m4a", "Aba"),
            ("4", "d.m4a", "  aba  "),
        ] {
            conn.execute(
                "INSERT INTO tracks (id, path, title, artist, album, album_artist, created_at)
                 VALUES (?1, ?2, 'Song', ?3, 'Album', ?3, 1)",
                params![id, path, aa],
            )
            .expect("insert track");
        }

        init_schema(&conn, None).expect("run v2 migration");
        let mut stmt = conn
            .prepare("SELECT album_artist, artist FROM tracks ORDER BY id")
            .expect("query");
        let rows: Vec<(String, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .expect("rows")
            .map(|r| r.expect("row"))
            .collect();
        assert_eq!(
            rows,
            vec![
                ("Aba".to_string(), "Aba".to_string()),
                ("Aba".to_string(), "Aba".to_string()),
                ("Aba".to_string(), "Aba".to_string()),
                ("Aba".to_string(), "Aba".to_string()),
            ]
        );

        // Idempotent on second run
        init_schema(&conn, None).expect("re-run schema");
    }

    #[test]
    fn v3_migration_strips_vevo_and_unifies_with_accented_artist() {
        let conn = Connection::open_in_memory().expect("open memory db");
        init_schema(&conn, None).expect("init schema");
        conn.pragma_update(None, "user_version", 2).expect("set version 2");

        for (id, path, artist) in [
            ("1", "a.m4a", "AnavitoriaVEVO"),
            ("2", "b.m4a", "Anavitória"),
            ("3", "c.m4a", "VEVO"),
        ] {
            conn.execute(
                "INSERT INTO tracks (id, path, title, artist, album, album_artist, created_at)
                 VALUES (?1, ?2, 'Song', ?3, 'Album', ?3, 1)",
                params![id, path, artist],
            )
            .expect("insert track");
        }

        init_schema(&conn, None).expect("run v3 migration");
        let mut stmt = conn
            .prepare("SELECT id, artist, album_artist FROM tracks ORDER BY id")
            .expect("query");
        let rows: Vec<(String, String, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .expect("rows")
            .map(|r| r.expect("row"))
            .collect();
        assert_eq!(
            rows,
            vec![
                ("1".into(), "Anavitória".into(), "Anavitória".into()),
                ("2".into(), "Anavitória".into(), "Anavitória".into()),
                ("3".into(), "VEVO".into(), "VEVO".into()),
            ]
        );
    }
}
