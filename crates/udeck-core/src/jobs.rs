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
        let (events_tx, _) = broadcast::channel(128);
        Self { db, events_tx }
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
}
