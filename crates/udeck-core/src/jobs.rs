use std::sync::Arc;

use chrono::Utc;
use tokio::sync::broadcast;
use uuid::Uuid;

use crate::db::{Database, DownloadJobRecord};
use crate::error::{CoreError, CoreResult};

pub const MUSICBRAINZ_DURATION_TOLERANCE_SEC: i64 = 15;
pub const MAX_CONCURRENT_DOWNLOADS: usize = 3;

pub fn resolve_download_concurrency_from(raw: Option<&str>) -> usize {
    raw.and_then(|s| s.trim().parse::<usize>().ok())
        .map(|n| n.clamp(1, MAX_CONCURRENT_DOWNLOADS))
        .unwrap_or(MAX_CONCURRENT_DOWNLOADS)
}

pub fn resolve_download_concurrency() -> usize {
    let raw = std::env::var("UDECK_DOWNLOAD_CONCURRENCY").ok();
    resolve_download_concurrency_from(raw.as_deref())
}

pub fn is_transient_network_error(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    const PATTERNS: &[&str] = &[
        "[errno 7]",
        "no address associated with hostname",
        "temporary failure in name resolution",
        "getaddrinfo",
        "timed out",
        "timeout",
        "connection reset",
        "network is unreachable",
        "eai_again",
        "enotfound",
        "http error 429",
        "http error 503",
        "ssl",
        "eof",
    ];
    PATTERNS.iter().any(|p| lower.contains(p))
}

pub fn network_retry_backoff_ms(attempt_index: usize) -> u64 {
    match attempt_index {
        0 => 1000,
        1 => 2000,
        _ => 4000,
    }
}

pub fn build_topic_fallback_query(artist: &str, title: &str) -> String {
    let a = artist.trim();
    let t = title.trim();
    if a.is_empty() {
        format!("{t} Tema").trim().to_string()
    } else if t.is_empty() {
        format!("{a} - Topic").trim().to_string()
    } else {
        format!("{a} - Topic {t}")
    }
}

/// Compares a MusicBrainz catalog duration (in milliseconds) with an actual/candidate
/// duration (in seconds), rounding the catalog value to the nearest second.
/// Returns `None` when either duration is missing or non-positive.
pub fn evaluate_musicbrainz_duration_match(
    catalog_ms: Option<i64>,
    actual_sec: Option<i64>,
) -> Option<bool> {
    let ms = catalog_ms.filter(|&v| v > 0)?;
    let actual = actual_sec.filter(|&v| v > 0)?;
    let catalog_sec = (ms + 500) / 1000;
    Some((actual - catalog_sec).abs() <= MUSICBRAINZ_DURATION_TOLERANCE_SEC)
}

pub struct JobManager {
    db: Arc<Database>,
    events_tx: broadcast::Sender<DownloadJobRecord>,
}

impl JobManager {
    pub fn new(db: Arc<Database>) -> Self {
        let (events_tx, _) = broadcast::channel(256);
        Self { db, events_tx }
    }

    pub fn create_job_record(&self, job: DownloadJobRecord) -> CoreResult<DownloadJobRecord> {
        self.db.save_job(&job)?;
        let _ = self.events_tx.send(job.clone());
        Ok(job)
    }

    pub fn save_and_emit(&self, job: &DownloadJobRecord) -> CoreResult<()> {
        self.db.save_job(job)?;
        let _ = self.events_tx.send(job.clone());
        Ok(())
    }

    pub fn subscribe(&self) -> broadcast::Receiver<DownloadJobRecord> {
        self.events_tx.subscribe()
    }

    pub fn create_job(
        &self,
        query: &str,
        format: &str,
        chat_id: Option<&str>,
    ) -> CoreResult<DownloadJobRecord> {
        self.create_job_with_id(Uuid::new_v4().simple().to_string(), query, format, chat_id)
    }

    pub fn create_job_with_id(
        &self,
        job_id: String,
        query: &str,
        format: &str,
        chat_id: Option<&str>,
    ) -> CoreResult<DownloadJobRecord> {
        self.create_job_with_id_and_source(job_id, query, format, chat_id, None)
    }

    pub fn create_job_with_source(
        &self,
        query: &str,
        format: &str,
        chat_id: Option<&str>,
        source_url: Option<&str>,
    ) -> CoreResult<DownloadJobRecord> {
        self.create_job_with_id_and_source(
            Uuid::new_v4().simple().to_string(),
            query,
            format,
            chat_id,
            source_url,
        )
    }

    pub fn create_job_with_id_and_source(
        &self,
        job_id: String,
        query: &str,
        format: &str,
        chat_id: Option<&str>,
        source_url: Option<&str>,
    ) -> CoreResult<DownloadJobRecord> {
        let retry_source = source_url
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("")
            .to_string();
        let job = DownloadJobRecord {
            job_id,
            query: query.to_string(),
            // Persist retryable source_url / candidate_id when explicitly supplied
            source_url: retry_source,
            format: format.to_string(),
            status: "queued".to_string(),
            progress_pct: 0.0,
            output_path: String::new(),
            error_message: None,
            created_at: Utc::now().timestamp(),
            album_batch_id: None,
            album_title: None,
            album_artist: None,
            track_number: None,
            disc_number: None,
            year: None,
            needs_review_candidates_json: None,
            review_reason: None,
            review_message: None,
            existing_track_id: None,
            track_id: None,
            replace_track_id: None,
            chat_id: chat_id.map(str::to_string),
            attempt: 1,
            musicbrainz_release_group_id: None,
            musicbrainz_release_id: None,
            musicbrainz_recording_id: None,
            musicbrainz_duration_ms: None,
            musicbrainz_duration_sec: None,
            musicbrainz_duration_match: None,
        };
        self.db.save_job(&job)?;
        let _ = self.events_tx.send(job.clone());
        Ok(job)
    }

    pub fn recover_orphaned_jobs(&self) -> CoreResult<usize> {
        let mut recovered = 0usize;
        for mut job in self.db.list_jobs()? {
            if matches!(
                job.status.as_str(),
                "queued" | "resolving" | "downloading" | "converting" | "tagging" | "indexing"
            ) {
                job.status = "interrupted".to_string();
                job.progress_pct = 0.0;
                job.error_message = Some(
                    "Download interrompido ao fechar o app. Retome quando quiser.".to_string(),
                );
                self.db.save_job(&job)?;
                let _ = self.events_tx.send(job);
                recovered += 1;
            }
        }
        Ok(recovered)
    }

    pub fn update_status(
        &self,
        job_id: &str,
        status: &str,
        progress_pct: f64,
        output_path: Option<&str>,
        error_message: Option<&str>,
    ) -> CoreResult<DownloadJobRecord> {
        let mut job = self
            .db
            .get_job(job_id)?
            .ok_or_else(|| CoreError::Download(format!("Job não encontrado: {job_id}")))?;
        job.status = status.to_string();
        job.progress_pct = progress_pct;
        if let Some(p) = output_path {
            job.output_path = p.to_string();
        }
        job.error_message = error_message.map(str::to_string);
        self.db.save_job(&job)?;
        let _ = self.events_tx.send(job.clone());
        Ok(job)
    }

    pub fn cancel_job(&self, job_id: &str) -> CoreResult<DownloadJobRecord> {
        self.update_status(job_id, "cancelled", 0.0, None, None)
    }

    pub fn retry_job(&self, job_id: &str) -> CoreResult<DownloadJobRecord> {
        let mut job = self
            .db
            .get_job(job_id)?
            .ok_or_else(|| CoreError::Download(format!("Job não encontrado: {job_id}")))?;
        job.attempt += 1;
        job.status = "queued".to_string();
        job.progress_pct = 0.0;
        job.error_message = None;
        self.db.save_job(&job)?;
        let _ = self.events_tx.send(job.clone());
        Ok(job)
    }

    pub fn skip_job(&self, job_id: &str) -> CoreResult<DownloadJobRecord> {
        self.update_status(job_id, "skipped", 100.0, None, None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_updates_cancels_and_retries_without_persisting_urls() {
        let db = Arc::new(Database::open_in_memory().expect("db"));
        let mgr = JobManager::new(db.clone());
        let job = mgr.create_job("Polyphia ABC", "m4a", Some("c1")).expect("create");
        assert!(job.source_url.is_empty());

        let cancelled = mgr.cancel_job(&job.job_id).expect("cancel");
        assert_eq!(cancelled.status, "cancelled");

        let retried = mgr.retry_job(&job.job_id).expect("retry");
        assert_eq!(retried.attempt, 2);
        assert_eq!(retried.status, "queued");
    }

    #[test]
    fn preserves_full_13_track_album_batch_and_emits_metadata_and_progress_events() {
        let db = Arc::new(Database::open_in_memory().expect("db"));
        let mgr = JobManager::new(db.clone());
        let mut rx = mgr.subscribe();
        let batch_id = "album-plan13";

        for pos in 1..=13 {
            let job_id = format!("plan13-{pos}");
            let mut job = DownloadJobRecord {
                job_id: job_id.clone(),
                query: format!("Artist - Track {pos}"),
                source_url: String::new(),
                format: "m4a".to_string(),
                status: "queued".to_string(),
                progress_pct: 0.0,
                output_path: String::new(),
                error_message: None,
                created_at: Utc::now().timestamp(),
                album_batch_id: Some(batch_id.to_string()),
                album_title: Some("Full Album".to_string()),
                album_artist: Some("Artist".to_string()),
                track_number: Some(pos),
                disc_number: Some(1),
                year: Some(2013),
                needs_review_candidates_json: None,
                review_reason: None,
                review_message: None,
                existing_track_id: None,
                track_id: None,
                replace_track_id: None,
                chat_id: None,
                attempt: 1,
                musicbrainz_release_group_id: Some("rg-1".to_string()),
                musicbrainz_release_id: Some("rel-1".to_string()),
                musicbrainz_recording_id: Some(format!("rec-{pos}")),
                musicbrainz_duration_ms: Some(200_000),
                musicbrainz_duration_sec: Some(200),
                musicbrainz_duration_match: Some(true),
            };
            if pos > 5 {
                // Simulate missing candidate_id tracks still retained in batch
                job.status = "failed".to_string();
                job.error_message = Some("Fonte de áudio não encontrada para esta faixa".to_string());
            }
            mgr.create_job_record(job).expect("create_job_record");
        }

        let listed = db.list_jobs().expect("list_jobs");
        assert_eq!(listed.len(), 13, "all 13 batch jobs must be preserved in list_jobs");
        assert_eq!(
            listed.iter().filter(|j| j.album_batch_id.as_deref() == Some(batch_id)).count(),
            13
        );

        let mut emitted_with_batch = 0usize;
        while let Ok(ev) = rx.try_recv() {
            if ev.album_batch_id.as_deref() == Some(batch_id) {
                emitted_with_batch += 1;
            }
        }
        assert_eq!(emitted_with_batch, 13, "every job must emit an event carrying album_batch_id");

        // Progress transitions
        mgr.update_status("plan13-1", "downloading", 10.0, None, None).unwrap();
        mgr.update_status("plan13-1", "downloading", 70.0, Some("/tmp/t1.m4a"), None).unwrap();
        let done = mgr.update_status("plan13-1", "done", 100.0, Some("/tmp/t1.m4a"), None).unwrap();
        assert_eq!(done.progress_pct, 100.0);
        let pcts: Vec<f64> = std::iter::from_fn(|| rx.try_recv().ok())
            .map(|e| e.progress_pct)
            .collect();
        assert_eq!(pcts, vec![10.0, 70.0, 100.0]);
    }

    #[test]
    fn persists_retryable_source_url_when_provided() {
        let db = Arc::new(Database::open_in_memory().expect("db"));
        let mgr = JobManager::new(db.clone());
        let job = mgr
            .create_job_with_source(
                "Polyphia Playing God",
                "m4a",
                Some("c1"),
                Some("  https://www.youtube.com/watch?v=Z5NoQg8LdDk  "),
            )
            .expect("create_job_with_source");
        assert_eq!(job.source_url, "https://www.youtube.com/watch?v=Z5NoQg8LdDk");

        let loaded = db.get_job(&job.job_id).expect("get_job").expect("exists");
        assert_eq!(loaded.source_url, "https://www.youtube.com/watch?v=Z5NoQg8LdDk");

        let blank = mgr
            .create_job_with_source("No source", "opus", None, Some("   "))
            .expect("create blank source");
        assert!(blank.source_url.is_empty());
    }

    #[test]
    fn recovers_orphaned_queued_and_downloading_jobs_on_startup() {
        let db = Arc::new(Database::open_in_memory().expect("db"));
        let mgr = JobManager::new(db.clone());
        let mut rx = mgr.subscribe();

        let queued = mgr.create_job("Track Q", "m4a", None).expect("queued");
        let downloading = mgr.create_job("Track D", "m4a", None).expect("downloading");
        mgr.update_status(&downloading.job_id, "downloading", 42.0, None, None)
            .expect("set downloading");
        let done = mgr.create_job("Track Done", "m4a", None).expect("done");
        mgr.update_status(&done.job_id, "done", 100.0, Some("/music/done.m4a"), None)
            .expect("set done");
        let cancelled = mgr.create_job("Track Cancel", "m4a", None).expect("cancelled");
        mgr.cancel_job(&cancelled.job_id).expect("set cancelled");

        // Drain previous events
        while rx.try_recv().is_ok() {}

        let recovered = mgr.recover_orphaned_jobs().expect("recover");
        assert_eq!(recovered, 2);

        let q_after = db.get_job(&queued.job_id).unwrap().unwrap();
        assert_eq!(q_after.status, "interrupted");
        assert_eq!(q_after.progress_pct, 0.0);
        assert!(q_after.error_message.as_deref().unwrap_or("").contains("interrompido"));

        let d_after = db.get_job(&downloading.job_id).unwrap().unwrap();
        assert_eq!(d_after.status, "interrupted");
        assert_eq!(d_after.progress_pct, 0.0);
        assert!(d_after.error_message.is_some());

        let done_after = db.get_job(&done.job_id).unwrap().unwrap();
        assert_eq!(done_after.status, "done");
        assert_eq!(done_after.progress_pct, 100.0);

        let c_after = db.get_job(&cancelled.job_id).unwrap().unwrap();
        assert_eq!(c_after.status, "cancelled");

        let mut emitted = 0usize;
        while rx.try_recv().is_ok() {
            emitted += 1;
        }
        assert_eq!(emitted, 2);
    }

    #[test]
    fn delete_terminal_jobs_clears_only_terminal_rows_and_preserves_files() {
        let dir = std::env::temp_dir().join(format!("udeck_clear_jobs_{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("create dir");
        let audio_file = dir.join("song.m4a");
        std::fs::write(&audio_file, b"audio-bytes").expect("write audio file");

        let db = Arc::new(Database::open_in_memory().expect("db"));
        let mgr = JobManager::new(db.clone());

        let done = mgr.create_job("Track Done", "m4a", None).unwrap();
        mgr.update_status(&done.job_id, "done", 100.0, audio_file.to_str(), None).unwrap();
        let failed = mgr.create_job("Track Failed", "m4a", None).unwrap();
        mgr.update_status(&failed.job_id, "failed", 0.0, None, Some("err")).unwrap();
        let interrupted = mgr.create_job("Track Interrupted", "m4a", None).unwrap();
        mgr.update_status(&interrupted.job_id, "interrupted", 0.0, None, Some("interrupted")).unwrap();
        let queued = mgr.create_job("Track Active", "m4a", None).unwrap();

        let deleted = db.delete_terminal_jobs().expect("delete terminal");
        assert_eq!(deleted, 3);
        let remaining = db.list_jobs().expect("list");
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].job_id, queued.job_id);
        assert!(audio_file.exists(), "clearing download logs must never delete audio files");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn evaluates_musicbrainz_duration_match_with_rounding_and_tolerance() {
        // 259_499 ms rounds to 259 s; 259_500 ms rounds to 260 s (4:20)
        assert_eq!(evaluate_musicbrainz_duration_match(Some(259_499), Some(244)), Some(true));
        assert_eq!(evaluate_musicbrainz_duration_match(Some(259_500), Some(260)), Some(true));
        assert_eq!(evaluate_musicbrainz_duration_match(Some(260_000), Some(260)), Some(true));

        // Tolerance boundary: 15s passes, 16s fails
        assert_eq!(evaluate_musicbrainz_duration_match(Some(260_000), Some(275)), Some(true));
        assert_eq!(evaluate_musicbrainz_duration_match(Some(260_000), Some(245)), Some(true));
        assert_eq!(evaluate_musicbrainz_duration_match(Some(260_000), Some(276)), Some(false));
        assert_eq!(evaluate_musicbrainz_duration_match(Some(260_000), Some(244)), Some(false));

        // Missing or non-positive durations yield None
        assert_eq!(evaluate_musicbrainz_duration_match(None, Some(260)), None);
        assert_eq!(evaluate_musicbrainz_duration_match(Some(260_000), None), None);
        assert_eq!(evaluate_musicbrainz_duration_match(Some(0), Some(260)), None);
        assert_eq!(evaluate_musicbrainz_duration_match(Some(260_000), Some(0)), None);
        assert_eq!(evaluate_musicbrainz_duration_match(Some(-1000), Some(260)), None);
    }

    #[test]
    fn phase1_network_error_backoff_concurrency_and_topic_helpers() {
        assert!(is_transient_network_error(
            "ERROR: [youtube] 9IK9C_LhzSY: Unable to download API page: <urlopen error [Errno 7] No address associated with hostname>"
        ));
        assert!(is_transient_network_error("HTTP Error 429: Too Many Requests"));
        assert!(is_transient_network_error("Temporary failure in name resolution"));
        assert!(!is_transient_network_error("Nenhum resultado encontrado na busca"));
        assert!(!is_transient_network_error("YOUTUBE_AUTH_REQUIRED"));

        assert_eq!(network_retry_backoff_ms(0), 1000);
        assert_eq!(network_retry_backoff_ms(1), 2000);
        assert_eq!(network_retry_backoff_ms(2), 4000);
        assert_eq!(network_retry_backoff_ms(5), 4000);

        assert_eq!(resolve_download_concurrency_from(None), 3);
        assert_eq!(resolve_download_concurrency_from(Some("1")), 1);
        assert_eq!(resolve_download_concurrency_from(Some("0")), 1);
        assert_eq!(resolve_download_concurrency_from(Some("12")), 3);
        assert_eq!(resolve_download_concurrency_from(Some("invalid")), 3);

        assert_eq!(
            build_topic_fallback_query("Radiohead", "Jigsaw Falling Into Place"),
            "Radiohead - Topic Jigsaw Falling Into Place"
        );
        assert_eq!(build_topic_fallback_query("", "Solo Track"), "Solo Track Tema");
    }
}
