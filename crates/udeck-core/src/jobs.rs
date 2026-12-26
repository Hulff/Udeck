use std::sync::Arc;

use chrono::Utc;
use tokio::sync::broadcast;
use uuid::Uuid;

use crate::db::{Database, DownloadJobRecord};
use crate::error::{CoreError, CoreResult};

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
        let job = DownloadJobRecord {
            job_id,
            query: query.to_string(),
            // Never persist YouTube URLs in DB
            source_url: String::new(),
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
}
