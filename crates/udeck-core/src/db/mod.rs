pub mod migrations;
pub mod models;

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use chrono::Utc;
use rusqlite::{functions::FunctionFlags, params, Connection, OptionalExtension, Row};

use crate::error::{CoreError, CoreResult};
use crate::rules::duplicate_group_key;
use crate::security::fold_text;
pub use models::{
    ActivityLogRecord, ChatEventRecord, ChatMessageRecord, ChatSessionRecord, ChatStateSnapshot,
    ChatThreadRecord, DownloadJobRecord, IntentDiagnosticRecord, PlanConfirmationRecord,
    TrackMetadataPatch, TrackRecord,
};

pub fn compute_duplicate_track_ids(tracks: &[TrackRecord]) -> std::collections::HashSet<String> {
    let mut groups: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    for track in tracks {
        if track.status == "missing" {
            continue;
        }
        if let Some(key) = duplicate_group_key(&track.artist, &track.title) {
            groups.entry(key).or_default().push(track.id.clone());
        }
    }
    groups
        .into_values()
        .filter(|ids| ids.len() >= 2)
        .flatten()
        .collect()
}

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
        conn.create_scalar_function(
            "fold_text",
            1,
            FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
            |ctx| {
                let value: Option<String> = ctx.get(0)?;
                Ok(value.map(|v| fold_text(&v)))
            },
        )
        .map_err(|e| CoreError::Database(e.to_string()))?;
        conn.execute_batch("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")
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

    pub fn duplicate_track_ids(&self) -> CoreResult<std::collections::HashSet<String>> {
        let tracks = self.list_tracks("", false)?;
        Ok(compute_duplicate_track_ids(&tracks))
    }

    pub fn get_track_mtime_ms(&self, path: &str) -> CoreResult<Option<i64>> {
        let conn = self.lock_conn()?;
        let val: Option<Option<i64>> = conn
            .query_row(
                "SELECT mtime_ms FROM tracks WHERE path = ?1",
                params![path],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(val.flatten())
    }

    pub fn upsert_tracks_batch(&self, items: &[(TrackRecord, Option<i64>)]) -> CoreResult<()> {
        if items.is_empty() {
            return Ok(());
        }
        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction()
            .map_err(|e| CoreError::Database(e.to_string()))?;
        {
            let mut stmt = tx
                .prepare(
                    r#"
                    INSERT INTO tracks (
                        id, path, title, artist, album, album_artist, track_number, disc_number, year,
                        genre, labels_json, duration_sec, bitrate_kbps, codec, file_size_bytes,
                        has_cover, fingerprint, is_live, status, created_at, mtime_ms
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)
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
                        status=excluded.status,
                        mtime_ms=excluded.mtime_ms
                    "#,
                )
                .map_err(|e| CoreError::Database(e.to_string()))?;
            for (track, mtime_ms) in items {
                let clean_labels: Vec<String> = track
                    .labels
                    .iter()
                    .map(|l| l.trim().to_string())
                    .filter(|l| !l.is_empty())
                    .collect();
                let labels_json = serde_json::to_string(&clean_labels)
                    .map_err(|e| CoreError::Database(e.to_string()))?;
                stmt.execute(params![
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
                    mtime_ms,
                ])
                .map_err(|e| CoreError::Database(e.to_string()))?;
            }
        }
        tx.commit()
            .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(())
    }

    pub fn mark_tracks_status_batch(&self, updates: &[(String, String)]) -> CoreResult<()> {
        if updates.is_empty() {
            return Ok(());
        }
        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction()
            .map_err(|e| CoreError::Database(e.to_string()))?;
        {
            let mut stmt = tx
                .prepare("UPDATE tracks SET status = ?1 WHERE id = ?2")
                .map_err(|e| CoreError::Database(e.to_string()))?;
            for (track_id, status) in updates {
                stmt.execute(params![status, track_id])
                    .map_err(|e| CoreError::Database(e.to_string()))?;
            }
        }
        tx.commit()
            .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(())
    }

    pub fn list_tracks(&self, query: &str, include_missing: bool) -> CoreResult<Vec<TrackRecord>> {
        let conn = self.lock_conn()?;
        let q = query.trim();
        let mut sql = String::from("SELECT * FROM tracks");
        let mut conditions = Vec::new();
        if !include_missing {
            conditions.push("status != 'missing'");
        }
        if !q.is_empty() {
            conditions.push(
                "instr(fold_text(COALESCE(title, '') || ' ' || COALESCE(artist, '') || ' ' || COALESCE(album, '')), ?1) > 0",
            );
        }
        if !conditions.is_empty() {
            sql.push_str(" WHERE ");
            sql.push_str(&conditions.join(" AND "));
        }
        sql.push_str(" ORDER BY created_at DESC");

        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| CoreError::Database(e.to_string()))?;
        let mut out = Vec::new();
        if q.is_empty() {
            let rows = stmt
                .query_map([], Self::row_to_track)
                .map_err(|e| CoreError::Database(e.to_string()))?;
            for row in rows {
                out.push(row.map_err(|e| CoreError::Database(e.to_string()))?);
            }
        } else {
            let folded_q = fold_text(q);
            let rows = stmt
                .query_map(params![folded_q], Self::row_to_track)
                .map_err(|e| CoreError::Database(e.to_string()))?;
            for row in rows {
                out.push(row.map_err(|e| CoreError::Database(e.to_string()))?);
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

    pub fn replace_track_in_place(&self, old_id: &str, updated: &TrackRecord) -> CoreResult<()> {
        let clean_labels: Vec<String> = updated
            .labels
            .iter()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        let labels_json =
            serde_json::to_string(&clean_labels).map_err(|e| CoreError::Database(e.to_string()))?;
        let conn = self.lock_conn()?;
        conn.execute(
            "DELETE FROM tracks WHERE path=?1 AND id!=?2",
            params![updated.path, old_id],
        )
        .map_err(|e| CoreError::Database(e.to_string()))?;
        conn.execute(
            r#"
            UPDATE tracks
            SET path=?2, title=?3, artist=?4, album=?5, album_artist=?6,
                track_number=?7, disc_number=?8, year=?9, genre=?10,
                labels_json=?11, duration_sec=?12, bitrate_kbps=?13,
                codec=?14, file_size_bytes=?15, has_cover=?16, status='present'
            WHERE id=?1
            "#,
            params![
                old_id,
                updated.path,
                updated.title,
                updated.artist,
                updated.album,
                updated.album_artist,
                updated.track_number,
                updated.disc_number,
                updated.year,
                updated.genre,
                labels_json,
                updated.duration_sec,
                updated.bitrate_kbps,
                updated.codec,
                updated.file_size_bytes,
                i32::from(updated.has_cover),
            ],
        )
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

    // --- Jobs ---

    pub fn save_job(&self, job: &DownloadJobRecord) -> CoreResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            r#"
            INSERT INTO download_jobs (
                job_id, query, source_url, format, status, progress_pct, output_path, error_message, created_at,
                album_batch_id, album_title, album_artist, track_number, disc_number, year,
                needs_review_candidates_json, review_reason, review_message, existing_track_id,
                track_id, replace_track_id, chat_id, attempt,
                musicbrainz_release_group_id, musicbrainz_release_id, musicbrainz_recording_id,
                musicbrainz_duration_ms, musicbrainz_duration_sec, musicbrainz_duration_match
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9,
                ?10, ?11, ?12, ?13, ?14, ?15,
                ?16, ?17, ?18, ?19,
                ?20, ?21, ?22, ?23,
                ?24, ?25, ?26, ?27, ?28, ?29
            )
            ON CONFLICT(job_id) DO UPDATE SET
                status=excluded.status,
                progress_pct=excluded.progress_pct,
                output_path=excluded.output_path,
                error_message=excluded.error_message,
                album_batch_id=excluded.album_batch_id,
                album_title=excluded.album_title,
                album_artist=excluded.album_artist,
                track_number=excluded.track_number,
                disc_number=excluded.disc_number,
                year=excluded.year,
                needs_review_candidates_json=excluded.needs_review_candidates_json,
                review_reason=excluded.review_reason,
                review_message=excluded.review_message,
                track_id=excluded.track_id,
                attempt=excluded.attempt,
                musicbrainz_release_group_id=excluded.musicbrainz_release_group_id,
                musicbrainz_release_id=excluded.musicbrainz_release_id,
                musicbrainz_recording_id=excluded.musicbrainz_recording_id,
                musicbrainz_duration_ms=excluded.musicbrainz_duration_ms,
                musicbrainz_duration_sec=excluded.musicbrainz_duration_sec,
                musicbrainz_duration_match=excluded.musicbrainz_duration_match
            "#,
            params![
                job.job_id,
                job.query,
                job.source_url,
                job.format,
                job.status,
                job.progress_pct,
                job.output_path,
                job.error_message,
                job.created_at,
                job.album_batch_id,
                job.album_title,
                job.album_artist,
                job.track_number,
                job.disc_number,
                job.year,
                job.needs_review_candidates_json,
                job.review_reason,
                job.review_message,
                job.existing_track_id,
                job.track_id,
                job.replace_track_id,
                job.chat_id,
                job.attempt,
                job.musicbrainz_release_group_id,
                job.musicbrainz_release_id,
                job.musicbrainz_recording_id,
                job.musicbrainz_duration_ms,
                job.musicbrainz_duration_sec,
                job.musicbrainz_duration_match.map(i32::from),
            ],
        )
        .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(())
    }

    fn row_to_job(r: &Row<'_>) -> rusqlite::Result<DownloadJobRecord> {
        Ok(DownloadJobRecord {
            job_id: r.get("job_id")?,
            query: r.get("query")?,
            source_url: r.get("source_url")?,
            format: r.get("format")?,
            status: r.get("status")?,
            progress_pct: r.get("progress_pct")?,
            output_path: r.get("output_path")?,
            error_message: r.get("error_message")?,
            created_at: r.get("created_at")?,
            album_batch_id: r.get("album_batch_id")?,
            album_title: r.get("album_title")?,
            album_artist: r.get("album_artist")?,
            track_number: r.get("track_number")?,
            disc_number: r.get("disc_number")?,
            year: r.get("year")?,
            needs_review_candidates_json: r.get("needs_review_candidates_json")?,
            review_reason: r.get("review_reason")?,
            review_message: r.get("review_message")?,
            existing_track_id: r.get("existing_track_id")?,
            track_id: r.get("track_id")?,
            replace_track_id: r.get("replace_track_id")?,
            chat_id: r.get("chat_id")?,
            attempt: r.get("attempt")?,
            musicbrainz_release_group_id: r.get("musicbrainz_release_group_id")?,
            musicbrainz_release_id: r.get("musicbrainz_release_id")?,
            musicbrainz_recording_id: r.get("musicbrainz_recording_id")?,
            musicbrainz_duration_ms: r.get("musicbrainz_duration_ms")?,
            musicbrainz_duration_sec: r.get("musicbrainz_duration_sec")?,
            musicbrainz_duration_match: r
                .get::<_, Option<i64>>("musicbrainz_duration_match")?
                .map(|v| v != 0),
        })
    }

    pub fn get_job(&self, job_id: &str) -> CoreResult<Option<DownloadJobRecord>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT * FROM download_jobs WHERE job_id = ?1",
            params![job_id],
            Self::row_to_job,
        )
        .optional()
        .map_err(|e| CoreError::Database(e.to_string()))
    }

    pub fn list_jobs(&self) -> CoreResult<Vec<DownloadJobRecord>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare("SELECT * FROM download_jobs ORDER BY created_at DESC")
            .map_err(|e| CoreError::Database(e.to_string()))?;
        let rows = stmt
            .query_map([], Self::row_to_job)
            .map_err(|e| CoreError::Database(e.to_string()))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| CoreError::Database(e.to_string()))?);
        }
        Ok(out)
    }

    pub fn delete_job(&self, job_id: &str) -> CoreResult<bool> {
        let conn = self.lock_conn()?;
        let count = conn
            .execute(
                "DELETE FROM download_jobs WHERE job_id = ?1",
                params![job_id],
            )
            .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(count > 0)
    }

    pub fn delete_terminal_jobs(&self) -> CoreResult<usize> {
        let conn = self.lock_conn()?;
        let count = conn
            .execute(
                "DELETE FROM download_jobs WHERE status IN ('done', 'completed', 'failed', 'error', 'cancelled', 'canceled', 'skipped', 'interrupted', 'needs_review')",
                [],
            )
            .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(count)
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

    pub fn delete_expired_plans(&self, now: i64) -> CoreResult<usize> {
        let conn = self.lock_conn()?;
        conn.execute("DELETE FROM plan_confirmations WHERE expires_at < ?1 OR consumed = 1", params![now])
            .map_err(|e| CoreError::Database(e.to_string()))
    }

    pub fn get_plan(&self, plan_id: &str, kind: &str) -> CoreResult<Option<PlanConfirmationRecord>> {
        let conn = self.lock_conn()?;
        conn.query_row("SELECT plan_id, kind, payload_json, created_at, expires_at, consumed FROM plan_confirmations WHERE plan_id = ?1 AND kind = ?2", params![plan_id, kind], |r| Ok(PlanConfirmationRecord {
            plan_id: r.get(0)?, kind: r.get(1)?, payload_json: r.get(2)?, created_at: r.get(3)?, expires_at: r.get(4)?, consumed: r.get::<_, i64>(5)? != 0,
        })).optional().map_err(|e| CoreError::Database(e.to_string()))
    }

    pub fn update_plan_payload(&self, plan_id: &str, payload_json: &str) -> CoreResult<()> {
        let conn = self.lock_conn()?;
        conn.execute("UPDATE plan_confirmations SET payload_json = ?2 WHERE plan_id = ?1 AND kind = 'album'", params![plan_id, payload_json])
            .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(())
    }

    pub fn consume_plan(
        &self,
        plan_id: &str,
        expected_kind: &str,
        now: i64,
    ) -> CoreResult<Option<PlanConfirmationRecord>> {
        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| CoreError::Database(e.to_string()))?;
        let row = tx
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
                let updated = tx.execute(
                    "UPDATE plan_confirmations SET consumed = 1 WHERE plan_id = ?1 AND consumed = 0 AND expires_at >= ?2",
                    params![plan_id, now],
                )
                .map_err(|e| CoreError::Database(e.to_string()))?;
                tx.commit()
                    .map_err(|e| CoreError::Database(e.to_string()))?;
                Ok((updated == 1).then_some(p))
            }
            _ => {
                tx.commit()
                    .map_err(|e| CoreError::Database(e.to_string()))?;
                Ok(None)
            }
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

    pub fn get_activity(&self, activity_id: Option<&str>) -> CoreResult<Option<ActivityLogRecord>> {
        let conn = self.lock_conn()?;
        let row_mapper = |r: &Row<'_>| {
            Ok(ActivityLogRecord {
                id: r.get(0)?,
                action: r.get(1)?,
                targets_json: r.get(2)?,
                before_state_json: r.get(3)?,
                created_at: r.get(4)?,
                expires_at: r.get(5)?,
                undone: r.get::<_, i64>(6)? != 0,
            })
        };
        if let Some(id) = activity_id {
            conn.query_row(
                "SELECT id, action, targets_json, before_state_json, created_at, expires_at, undone FROM activity_log WHERE id = ?1",
                params![id],
                row_mapper,
            )
            .optional()
            .map_err(|e| CoreError::Database(e.to_string()))
        } else {
            conn.query_row(
                "SELECT id, action, targets_json, before_state_json, created_at, expires_at, undone FROM activity_log WHERE undone = 0 ORDER BY created_at DESC LIMIT 1",
                [],
                row_mapper,
            )
            .optional()
            .map_err(|e| CoreError::Database(e.to_string()))
        }
    }

    pub fn mark_activity_undone(&self, activity_id: &str) -> CoreResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "UPDATE activity_log SET undone = 1 WHERE id = ?1",
            params![activity_id],
        )
        .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(())
    }

    pub fn list_expired_trash_entries(&self, now: i64) -> CoreResult<Vec<ActivityLogRecord>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare("SELECT id, action, targets_json, before_state_json, created_at, expires_at, undone FROM activity_log WHERE undone = 0 AND expires_at <= ?1")
            .map_err(|e| CoreError::Database(e.to_string()))?;
        let rows = stmt
            .query_map(params![now], |r| {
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

    pub fn delete_activity(&self, activity_id: &str) -> CoreResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "DELETE FROM activity_log WHERE id = ?1",
            params![activity_id],
        )
        .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(())
    }

    pub fn clear_activity(&self) -> CoreResult<usize> {
        let conn = self.lock_conn()?;
        let deleted = conn
            .execute("DELETE FROM activity_log", [])
            .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(deleted)
    }

    // --- Chat Threads & Events ---

    fn row_to_thread(r: &Row<'_>) -> rusqlite::Result<ChatThreadRecord> {
        Ok(ChatThreadRecord {
            id: r.get("id")?,
            title: r.get("title")?,
            messages_json: r.get("messages_json")?,
            archived: r.get::<_, i64>("archived")? != 0,
            created_at: r.get("created_at")?,
            updated_at: r.get("updated_at")?,
        })
    }

    pub fn get_active_thread(&self) -> CoreResult<Option<ChatThreadRecord>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT * FROM chat_threads WHERE archived = 0 ORDER BY updated_at DESC LIMIT 1",
            [],
            Self::row_to_thread,
        )
        .optional()
        .map_err(|e| CoreError::Database(e.to_string()))
    }

    pub fn list_archived_threads(&self, limit: usize) -> CoreResult<Vec<ChatThreadRecord>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT * FROM chat_threads WHERE archived = 1 ORDER BY updated_at DESC LIMIT ?1",
            )
            .map_err(|e| CoreError::Database(e.to_string()))?;
        let rows = stmt
            .query_map(params![limit as i64], Self::row_to_thread)
            .map_err(|e| CoreError::Database(e.to_string()))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| CoreError::Database(e.to_string()))?);
        }
        Ok(out)
    }

    pub fn save_active_thread(
        &self,
        id: &str,
        title: &str,
        messages_json: &str,
        now: i64,
    ) -> CoreResult<ChatThreadRecord> {
        let existing_created: Option<i64> = {
            let conn = self.lock_conn()?;
            conn.query_row(
                "SELECT created_at FROM chat_threads WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| CoreError::Database(e.to_string()))?
        };
        let created_at = existing_created.unwrap_or(now);
        {
            let conn = self.lock_conn()?;
            conn.execute(
                r#"
                INSERT INTO chat_threads (id, title, messages_json, archived, created_at, updated_at)
                VALUES (?1, ?2, ?3, 0, ?4, ?5)
                ON CONFLICT(id) DO UPDATE SET
                    title=excluded.title,
                    messages_json=excluded.messages_json,
                    archived=0,
                    updated_at=excluded.updated_at
                "#,
                params![id, title, messages_json, created_at, now],
            )
            .map_err(|e| CoreError::Database(e.to_string()))?;
        }
        Ok(ChatThreadRecord {
            id: id.to_string(),
            title: title.to_string(),
            messages_json: messages_json.to_string(),
            archived: false,
            created_at,
            updated_at: now,
        })
    }

    pub fn archive_active_thread(&self, now: i64) -> CoreResult<Option<ChatThreadRecord>> {
        let active = self.get_active_thread()?;
        if let Some(ref t) = active {
            let conn = self.lock_conn()?;
            conn.execute(
                "UPDATE chat_threads SET archived = 1, updated_at = ?1 WHERE id = ?2",
                params![now, t.id],
            )
            .map_err(|e| CoreError::Database(e.to_string()))?;
        }
        Ok(active)
    }

    pub fn clear_active_thread(&self) -> CoreResult<()> {
        let conn = self.lock_conn()?;
        conn.execute("DELETE FROM chat_threads WHERE archived = 0", [])
            .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(())
    }

    pub fn insert_chat_event(&self, ev: &ChatEventRecord) -> CoreResult<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            r#"
            INSERT INTO chat_events (id, chat_id, ts, type, actor, payload_json, ref_message_id, ref_job_id, created_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
            "#,
            params![
                ev.id,
                ev.chat_id,
                ev.ts,
                ev.event_type,
                ev.actor,
                ev.payload_json,
                ev.ref_message_id,
                ev.ref_job_id,
                ev.created_at,
            ],
        )
        .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(())
    }

    pub fn list_chat_events(
        &self,
        chat_id: &str,
        limit: usize,
    ) -> CoreResult<Vec<ChatEventRecord>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare("SELECT id, chat_id, ts, type, actor, payload_json, ref_message_id, ref_job_id, created_at FROM chat_events WHERE chat_id = ?1 ORDER BY created_at ASC LIMIT ?2")
            .map_err(|e| CoreError::Database(e.to_string()))?;
        let rows = stmt
            .query_map(params![chat_id, limit as i64], |r| {
                Ok(ChatEventRecord {
                    id: r.get(0)?,
                    chat_id: r.get(1)?,
                    ts: r.get(2)?,
                    event_type: r.get(3)?,
                    actor: r.get(4)?,
                    payload_json: r.get(5)?,
                    ref_message_id: r.get(6)?,
                    ref_job_id: r.get(7)?,
                    created_at: r.get(8)?,
                })
            })
            .map_err(|e| CoreError::Database(e.to_string()))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| CoreError::Database(e.to_string()))?);
        }
        Ok(out)
    }

    // --- Chat Sessions & Messages ---

    pub fn save_chat_state(&self, snapshot: &ChatStateSnapshot) -> CoreResult<usize> {
        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction()
            .map_err(|e| CoreError::Database(e.to_string()))?;

        let now = Utc::now().timestamp();
        let active_id = snapshot.active_session_id.as_deref().unwrap_or("");
        tx.execute(
            r#"
            INSERT INTO app_settings (key, value, updated_at)
            VALUES ('chat_active_session_id', ?1, ?2)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at
            "#,
            params![active_id, now],
        )
        .map_err(|e| CoreError::Database(e.to_string()))?;

        let mut msg_count = 0usize;
        for session in &snapshot.sessions {
            tx.execute(
                r#"
                INSERT INTO chat_sessions (id, title, archived, created_at, updated_at)
                VALUES (?1, ?2, ?3, ?4, ?5)
                ON CONFLICT(id) DO UPDATE SET
                    title=excluded.title,
                    archived=excluded.archived,
                    updated_at=excluded.updated_at
                "#,
                params![
                    session.id,
                    session.title,
                    i32::from(session.archived),
                    session.created_at,
                    session.updated_at,
                ],
            )
            .map_err(|e| CoreError::Database(e.to_string()))?;

            tx.execute(
                "DELETE FROM chat_messages WHERE session_id = ?1",
                params![session.id],
            )
            .map_err(|e| CoreError::Database(e.to_string()))?;

            for (idx, msg) in session.messages.iter().enumerate() {
                let seq = if msg.seq > 0 { msg.seq } else { idx as i64 + 1 };
                tx.execute(
                    r#"
                    INSERT INTO chat_messages (id, session_id, role, text, payload_json, seq, created_at)
                    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                    "#,
                    params![
                        msg.id,
                        session.id,
                        msg.role,
                        msg.text,
                        msg.payload_json,
                        seq,
                        msg.created_at,
                    ],
                )
                .map_err(|e| CoreError::Database(e.to_string()))?;
                msg_count += 1;
            }
        }

        tx.commit()
            .map_err(|e| CoreError::Database(e.to_string()))?;
        Ok(msg_count)
    }

    pub fn load_chat_state(&self) -> CoreResult<ChatStateSnapshot> {
        let conn = self.lock_conn()?;
        let active_session_id: Option<String> = conn
            .query_row(
                "SELECT value FROM app_settings WHERE key = 'chat_active_session_id'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| CoreError::Database(e.to_string()))?
            .filter(|s| !s.trim().is_empty());

        let mut sess_stmt = conn
            .prepare(
                "SELECT id, title, archived, created_at, updated_at FROM chat_sessions ORDER BY updated_at DESC",
            )
            .map_err(|e| CoreError::Database(e.to_string()))?;
        let sess_rows = sess_stmt
            .query_map([], |r| {
                Ok(ChatSessionRecord {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    archived: r.get::<_, i64>(2)? != 0,
                    created_at: r.get(3)?,
                    updated_at: r.get(4)?,
                    messages: Vec::new(),
                })
            })
            .map_err(|e| CoreError::Database(e.to_string()))?;

        let mut sessions = Vec::new();
        for row in sess_rows {
            sessions.push(row.map_err(|e| CoreError::Database(e.to_string()))?);
        }

        let mut msg_stmt = conn
            .prepare(
                "SELECT id, session_id, role, text, payload_json, seq, created_at FROM chat_messages WHERE session_id = ?1 ORDER BY seq ASC, created_at ASC",
            )
            .map_err(|e| CoreError::Database(e.to_string()))?;

        for session in &mut sessions {
            let rows = msg_stmt
                .query_map(params![session.id], |r| {
                    Ok(ChatMessageRecord {
                        id: r.get(0)?,
                        session_id: r.get(1)?,
                        role: r.get(2)?,
                        text: r.get(3)?,
                        payload_json: r.get(4)?,
                        seq: r.get(5)?,
                        created_at: r.get(6)?,
                    })
                })
                .map_err(|e| CoreError::Database(e.to_string()))?;
            for r in rows {
                session
                    .messages
                    .push(r.map_err(|e| CoreError::Database(e.to_string()))?);
            }
        }

        Ok(ChatStateSnapshot {
            active_session_id,
            sessions,
        })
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
            db.get_setting("cover_square_crop")
                .expect("get setting")
                .as_deref(),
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

    fn make_test_track(id: &str, artist: &str, title: &str, album: &str, status: &str) -> TrackRecord {
        TrackRecord {
            id: id.to_string(),
            path: format!("/music/{id}.m4a"),
            title: title.to_string(),
            artist: artist.to_string(),
            album: album.to_string(),
            album_artist: artist.to_string(),
            track_number: None,
            disc_number: None,
            year: None,
            genre: String::new(),
            labels: Vec::new(),
            duration_sec: 180,
            bitrate_kbps: 256,
            codec: "m4a".to_string(),
            file_size_bytes: 1024,
            has_cover: false,
            fingerprint: None,
            is_live: false,
            status: status.to_string(),
            created_at: 1760000000,
        }
    }

    #[test]
    fn duplicate_track_ids_returns_only_live_normalized_duplicates() {
        let db = Database::open_in_memory().expect("open in-memory db");
        let tracks = [
            make_test_track("dup1", "Björk", "Jóga", "Homogenic", "present"),
            make_test_track("dup2", "bjork", "Joga!", "Homogenic", "present"),
            make_test_track("uniq1", "Radiohead", "Reckoner", "In Rainbows", "present"),
            make_test_track("miss1", "Radiohead", "Reckoner", "In Rainbows", "missing"),
            make_test_track("blank1", "", "Untitled", "", "present"),
            make_test_track("blank2", "", "Untitled", "", "present"),
        ];
        for track in &tracks {
            db.upsert_track(track).expect("upsert track");
        }

        let duplicates = db.duplicate_track_ids().expect("duplicate_track_ids");
        let expected: std::collections::HashSet<String> =
            ["dup1".to_string(), "dup2".to_string()].into_iter().collect();
        assert_eq!(duplicates, expected);
    }

    #[test]
    fn sqlite_fold_text_handles_accents_and_null_and_filters_list_tracks() {
        let db = Database::open_in_memory().expect("open in-memory db");
        {
            let conn = db.lock_conn().expect("lock conn");
            let folded: Option<String> = conn
                .query_row("SELECT fold_text('Björk - Jóga')", [], |r| r.get(0))
                .expect("fold_text query");
            assert_eq!(folded, Some(fold_text("Björk - Jóga")));

            let null_folded: Option<String> = conn
                .query_row("SELECT fold_text(NULL)", [], |r| r.get(0))
                .expect("fold_text NULL query");
            assert_eq!(null_folded, None);
        }

        db.upsert_track(&make_test_track("live1", "Björk", "Jóga", "Homogenic", "present"))
            .expect("upsert live");
        db.upsert_track(&make_test_track("miss1", "Björk", "Jóga Live", "Homogenic", "missing"))
            .expect("upsert missing");

        let live_matches = db.list_tracks("joga", false).expect("list live");
        assert_eq!(live_matches.len(), 1);
        assert_eq!(live_matches[0].title, "Jóga");

        let all_matches = db.list_tracks("joga", true).expect("list all");
        assert_eq!(all_matches.len(), 2);

        let none_matches = db.list_tracks("nonexistent", true).expect("list none");
        assert_eq!(none_matches.len(), 0);
    }
}
