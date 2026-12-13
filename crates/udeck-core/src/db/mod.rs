pub mod migrations;
pub mod models;

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::error::{CoreError, CoreResult};
use crate::security::fold_text;
pub use models::{
    ActivityLogRecord, ChatEventRecord, ChatThreadRecord, DownloadJobRecord,
    IntentDiagnosticRecord, PlanConfirmationRecord, TrackMetadataPatch, TrackRecord,
};

pub struct Database {
    db_path: Option<PathBuf>,
    conn: Mutex<Connection>,
}

impl Database {
    pub fn open(db_path: &Path) -> CoreResult<Self> {
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(db_path).map_err(|e| CoreError::Database(e.to_string()))?;
        Self::configure_and_init(conn, Some(db_path))
    }

    pub fn open_in_memory() -> CoreResult<Self> {
        let conn = Connection::open_in_memory().map_err(|e| CoreError::Database(e.to_string()))?;
        Self::configure_and_init(conn, None)
    }

    fn configure_and_init(conn: Connection, db_path: Option<&Path>) -> CoreResult<Self> {
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")
            .map_err(|e| CoreError::Database(e.to_string()))?;
        migrations::init_schema(&conn, db_path)?;
        Ok(Self {
            db_path: db_path.map(Path::to_path_buf),
            conn: Mutex::new(conn),
        })
    }

    pub fn db_path(&self) -> Option<&Path> {
        self.db_path.as_deref()
    }

    fn lock_conn(&self) -> CoreResult<std::sync::MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| CoreError::Database("Database mutex poisoned".to_string()))
    }

    // --- Tracks ---

    pub fn upsert_track(&self, track: &TrackRecord) -> CoreResult<String> {
        let clean_labels: Vec<String> = track
            .labels
            .iter()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        let labels_json =
            serde_json::to_string(&clean_labels).map_err(|e| CoreError::Database(e.to_string()))?;

        let conn = self.lock_conn()?;
        conn.execute(
            r#"
            INSERT INTO tracks (
                id, path, title, artist, album, album_artist, track_number, disc_number, year,
                genre, labels_json, duration_sec, bitrate_kbps, codec, file_size_bytes,
                has_cover, fingerprint, is_live, status, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)
            ON CONFLICT(path) DO UPDATE SET
                title=excluded.title,
                artist=excluded.artist,
                album=excluded.album,
                album_artist=excluded.album_artist,
                track_number=excluded.track_number,
                disc_number=excluded.disc_number,
                year=excluded.year,
                genre=excluded.genre,
                labels_json=excluded.labels_json,
                duration_sec=excluded.duration_sec,
                bitrate_kbps=excluded.bitrate_kbps,
                codec=excluded.codec,
                file_size_bytes=excluded.file_size_bytes,
                has_cover=excluded.has_cover,
                fingerprint=excluded.fingerprint,
                is_live=excluded.is_live,
                status=excluded.status
            "#,
            params![
                track.id,
                track.path,
                track.title,
                track.artist,
                track.album,
                track.album_artist,
                track.track_number,
                track.disc_number,
                track.year,
                track.genre,
                labels_json,
                track.duration_sec,
                track.bitrate_kbps,
                track.codec,
                track.file_size_bytes,
                i32::from(track.has_cover),
                track.fingerprint,
                i32::from(track.is_live),
                track.status,
                track.created_at,
            ],
        )
        .map_err(|e| CoreError::Database(e.to_string()))?;

        let actual_id: String = conn
            .query_row(
                "SELECT id FROM tracks WHERE path = ?1",
                params![track.path],
                |r| r.get(0),
            )
            .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(actual_id)
    }

    fn row_to_track(row: &Row<'_>) -> rusqlite::Result<TrackRecord> {
        let labels_raw: String = row.get("labels_json")?;
        let labels: Vec<String> = serde_json::from_str(&labels_raw).unwrap_or_default();
        Ok(TrackRecord {
            id: row.get("id")?,
            path: row.get("path")?,
            title: row.get("title")?,
            artist: row.get("artist")?,
            album: row.get("album")?,
            album_artist: row.get("album_artist")?,
            track_number: row.get("track_number")?,
            disc_number: row.get("disc_number")?,
            year: row.get("year")?,
            genre: row.get("genre")?,
            labels,
            duration_sec: row.get("duration_sec")?,
            bitrate_kbps: row.get("bitrate_kbps")?,
            codec: row.get("codec")?,
            file_size_bytes: row.get("file_size_bytes")?,
            has_cover: row.get::<_, i64>("has_cover")? != 0,
            fingerprint: row.get("fingerprint")?,
            is_live: row.get::<_, i64>("is_live")? != 0,
            status: row.get("status")?,
            created_at: row.get("created_at")?,
        })
    }

    pub fn list_tracks(&self, query: &str, include_missing: bool) -> CoreResult<Vec<TrackRecord>> {
        let conn = self.lock_conn()?;
        let mut sql = String::from("SELECT * FROM tracks");
        if !include_missing {
            sql.push_str(" WHERE status != 'missing'");
        }
        sql.push_str(" ORDER BY created_at DESC");

        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| CoreError::Database(e.to_string()))?;
        let rows = stmt
            .query_map([], Self::row_to_track)
            .map_err(|e| CoreError::Database(e.to_string()))?;

        let q = query.trim();
        let folded_q = fold_text(q);
        let mut out = Vec::new();
        for row in rows {
            let track = row.map_err(|e| CoreError::Database(e.to_string()))?;
            if q.is_empty()
                || fold_text(&format!("{} {} {}", track.title, track.artist, track.album))
                    .contains(&folded_q)
            {
                out.push(track);
            }
        }
        Ok(out)
    }

    pub fn mark_track_status(&self, track_id: &str, status: &str) -> CoreResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "UPDATE tracks SET status = ?1 WHERE id = ?2",
            params![status, track_id],
        )
        .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(())
    }

    pub fn get_track(&self, track_id: &str) -> CoreResult<Option<TrackRecord>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT * FROM tracks WHERE id = ?1",
            params![track_id],
            Self::row_to_track,
        )
        .optional()
        .map_err(|e| CoreError::Database(e.to_string()))
    }

    pub fn get_track_by_path(&self, path: &str) -> CoreResult<Option<TrackRecord>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT * FROM tracks WHERE path = ?1",
            params![path],
            Self::row_to_track,
        )
        .optional()
        .map_err(|e| CoreError::Database(e.to_string()))
    }

    pub fn delete_track(&self, track_id: &str) -> CoreResult<()> {
        let conn = self.lock_conn()?;
        conn.execute("DELETE FROM tracks WHERE id = ?1", params![track_id])
            .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(())
    }

    pub fn update_track_metadata(
        &self,
        track_id: &str,
        patch: &TrackMetadataPatch,
    ) -> CoreResult<Option<TrackRecord>> {
        let existing = match self.get_track(track_id)? {
            Some(t) => t,
            None => return Ok(None),
        };
        let mut updated = existing;
        if let Some(v) = &patch.title {
            updated.title = v.clone();
        }
        if let Some(v) = &patch.artist {
            updated.artist = v.clone();
        }
        if let Some(v) = &patch.album {
            updated.album = v.clone();
        }
        if let Some(v) = &patch.album_artist {
            updated.album_artist = v.clone();
        }
        if let Some(v) = patch.track_number {
            updated.track_number = v;
        }
        if let Some(v) = patch.disc_number {
            updated.disc_number = v;
        }
        if let Some(v) = patch.year {
            updated.year = v;
        }
        if let Some(v) = &patch.genre {
            updated.genre = v.clone();
        }
        if let Some(v) = &patch.labels {
            updated.labels = v.clone();
        }
        if let Some(v) = patch.has_cover {
            updated.has_cover = v;
        }
        let labels_json = serde_json::to_string(&updated.labels)
            .map_err(|e| CoreError::Database(e.to_string()))?;

        {
            let conn = self.lock_conn()?;
            conn.execute(
                r#"
                UPDATE tracks SET
                    title=?1, artist=?2, album=?3, album_artist=?4,
                    track_number=?5, disc_number=?6, year=?7, genre=?8,
                    labels_json=?9, has_cover=?10
                WHERE id=?11
                "#,
                params![
                    updated.title,
                    updated.artist,
                    updated.album,
                    updated.album_artist,
                    updated.track_number,
                    updated.disc_number,
                    updated.year,
                    updated.genre,
                    labels_json,
                    i32::from(updated.has_cover),
                    track_id,
                ],
            )
            .map_err(|e| CoreError::Database(e.to_string()))?;
        }
        self.get_track(track_id)
    }

    pub fn list_labels(&self) -> CoreResult<Vec<String>> {
        let tracks = self.list_tracks("", false)?;
        let mut set = BTreeSet::new();
        for t in tracks {
            for label in t.labels {
                let trimmed = label.trim();
                if !trimmed.is_empty() {
                    set.insert(trimmed.to_string());
                }
            }
        }
        Ok(set.into_iter().collect())
    }

    pub fn suggest_metadata(
        &self,
        field: &str,
        query: &str,
        limit: usize,
    ) -> CoreResult<Vec<String>> {
        let tracks = self.list_tracks("", false)?;
        let folded_q = fold_text(query);
        let mut set = BTreeSet::new();
        for t in tracks {
            let candidates: Vec<&str> = match field {
                "artist" => vec![t.artist.as_str(), t.album_artist.as_str()],
                "album" => vec![t.album.as_str()],
                "genre" => vec![t.genre.as_str()],
                "label" => t.labels.iter().map(String::as_str).collect(),
                _ => vec![],
            };
            for c in candidates {
                let trimmed = c.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if folded_q.is_empty() || fold_text(trimmed).contains(&folded_q) {
                    set.insert(trimmed.to_string());
                }
            }
        }
        Ok(set.into_iter().take(limit).collect())
    }

    // --- Settings ---

    pub fn get_setting(&self, key: &str) -> CoreResult<Option<String>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT value FROM app_settings WHERE key = ?1",
            params![key],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| CoreError::Database(e.to_string()))
    }

    pub fn set_setting(&self, key: &str, value: &str) -> CoreResult<()> {
        let now = Utc::now().timestamp();
        let conn = self.lock_conn()?;
        conn.execute(
            r#"
            INSERT INTO app_settings (key, value, updated_at)
            VALUES (?1, ?2, ?3)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at
            "#,
            params![key, value, now],
        )
        .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(())
    }

    // --- Plans ---

    pub fn insert_plan(&self, plan: &PlanConfirmationRecord) -> CoreResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            r#"
            INSERT INTO plan_confirmations (plan_id, kind, payload_json, created_at, expires_at, consumed)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6)
            "#,
            params![
                plan.plan_id,
                plan.kind,
                plan.payload_json,
                plan.created_at,
                plan.expires_at,
                i32::from(plan.consumed),
            ],
        )
        .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(())
    }

    pub fn consume_plan(
        &self,
        plan_id: &str,
        expected_kind: &str,
        now: i64,
    ) -> CoreResult<Option<PlanConfirmationRecord>> {
        let conn = self.lock_conn()?;
        let row = conn
            .query_row(
                "SELECT plan_id, kind, payload_json, created_at, expires_at, consumed FROM plan_confirmations WHERE plan_id = ?1 AND kind = ?2",
                params![plan_id, expected_kind],
                |r| {
                    Ok(PlanConfirmationRecord {
                        plan_id: r.get(0)?,
                        kind: r.get(1)?,
                        payload_json: r.get(2)?,
                        created_at: r.get(3)?,
                        expires_at: r.get(4)?,
                        consumed: r.get::<_, i64>(5)? != 0,
                    })
                },
            )
            .optional()
            .map_err(|e| CoreError::Database(e.to_string()))?;

        match row {
            Some(p) if !p.consumed && p.expires_at >= now => {
                conn.execute(
                    "UPDATE plan_confirmations SET consumed = 1 WHERE plan_id = ?1",
                    params![plan_id],
                )
                .map_err(|e| CoreError::Database(e.to_string()))?;
                Ok(Some(p))
            }
            _ => Ok(None),
        }
    }

    // --- Album Cache ---

    pub fn get_album_cache(&self, cache_key: &str, now: i64) -> CoreResult<Option<String>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT payload_json FROM album_cache WHERE cache_key = ?1 AND expires_at >= ?2",
            params![cache_key, now],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| CoreError::Database(e.to_string()))
    }

    pub fn set_album_cache(
        &self,
        cache_key: &str,
        payload_json: &str,
        fetched_at: i64,
        expires_at: i64,
    ) -> CoreResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            r#"
            INSERT INTO album_cache (cache_key, payload_json, fetched_at, expires_at)
            VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(cache_key) DO UPDATE SET
                payload_json=excluded.payload_json,
                fetched_at=excluded.fetched_at,
                expires_at=excluded.expires_at
            "#,
            params![cache_key, payload_json, fetched_at, expires_at],
        )
        .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(())
    }

    // --- Activity Log ---

    pub fn insert_activity(&self, entry: &ActivityLogRecord) -> CoreResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            r#"
            INSERT INTO activity_log (id, action, targets_json, before_state_json, created_at, expires_at, undone)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
            "#,
            params![
                entry.id,
                entry.action,
                entry.targets_json,
                entry.before_state_json,
                entry.created_at,
                entry.expires_at,
                i32::from(entry.undone),
            ],
        )
        .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(())
    }

    pub fn list_activity(&self, limit: usize) -> CoreResult<Vec<ActivityLogRecord>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare("SELECT id, action, targets_json, before_state_json, created_at, expires_at, undone FROM activity_log ORDER BY created_at DESC LIMIT ?1")
            .map_err(|e| CoreError::Database(e.to_string()))?;
        let rows = stmt
            .query_map(params![limit as i64], |r| {
                Ok(ActivityLogRecord {
                    id: r.get(0)?,
                    action: r.get(1)?,
                    targets_json: r.get(2)?,
                    before_state_json: r.get(3)?,
                    created_at: r.get(4)?,
                    expires_at: r.get(5)?,
                    undone: r.get::<_, i64>(6)? != 0,
                })
            })
            .map_err(|e| CoreError::Database(e.to_string()))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| CoreError::Database(e.to_string()))?);
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_legacy_python_db_with_backup_and_preserves_rows() {
        let dir = std::env::temp_dir().join("udeck_db_migration_test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        let db_path = dir.join("udeck.db");

        // Simulate an older Python-created SQLite DB (user_version = 0, missing extra columns)
        {
            let legacy = Connection::open(&db_path).expect("create legacy db");
            legacy
                .execute_batch(
                    r#"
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
                    INSERT INTO tracks (id, path, title, artist, album, duration_sec, bitrate_kbps, codec, file_size_bytes, has_cover, is_live, created_at)
                    VALUES ('abc123', '/music/Björk - Jóga.m4a', 'Jóga', 'Björk', 'Homogenic', 305, 256, 'm4a', 9800000, 1, 0, 1760000000);
                    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
                    INSERT INTO app_settings VALUES ('cover_square_crop', '1', 1760000000);
                    "#,
                )
                .expect("seed legacy db");
        }

        let db = Database::open(&db_path).expect("open & migrate legacy db");
        let tracks = db.list_tracks("joga", true).expect("list migrated tracks");
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].title, "Jóga");
        assert_eq!(tracks[0].status, "present");
        assert_eq!(
            db.get_setting("cover_square_crop").expect("get setting").as_deref(),
            Some("1")
        );

        let backups: Vec<_> = fs::read_dir(&dir)
            .expect("read dir")
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().starts_with("udeck.db.bak."))
            .collect();
        assert_eq!(backups.len(), 1, "expected 1 backup file before migration");

        let _ = fs::remove_dir_all(&dir);
    }
}
