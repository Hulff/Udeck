use async_trait::async_trait;
use serde::{Deserialize, Serialize};

use crate::error::CoreResult;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DownloadFormat {
    M4a,
    Opus,
    Mp3,
}

/// Returns `true` if a YouTube channel name represents an auto-generated Topic/Tema channel
/// (ending in `"- Topic"` or `"- Tema"`, case-insensitive).
pub fn is_topic_channel(channel: &str) -> bool {
    let lower = channel.trim().to_ascii_lowercase();
    lower.ends_with("- topic") || lower.ends_with("- tema")
}

/// Returns `true` if a track is a YouTube Topic/Tema auto-generated track based on its
/// channel name or description (`"Provided to YouTube by"`, case-insensitive).
pub fn is_topic_track(channel: &str, description: Option<&str>) -> bool {
    if is_topic_channel(channel) {
        return true;
    }
    description.is_some_and(|desc| desc.to_ascii_lowercase().contains("provided to youtube by"))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchCandidate {
    pub candidate_id: String,
    pub title: String,
    pub artist: String,
    pub duration_sec: Option<u32>,
    #[serde(default)]
    pub is_topic: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRequest {
    pub job_id: Option<String>,
    pub query: String,
    pub candidate_id: String,
    pub format: DownloadFormat,
    pub output_dir: String,
    pub title: Option<String>,
    pub artist: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub job_id: String,
    pub stage: String,
    pub percent: Option<f32>,
    pub output_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgressEvent {
    pub job_id: String,
    pub status: String,
    pub stage: String,
    pub stage_detail: Option<String>,
    pub percent: Option<f32>,
    pub speed_bytes_per_sec: Option<u64>,
    pub eta_sec: Option<u64>,
}

#[async_trait]
pub trait Downloader: Send + Sync {
    async fn search(&self, query: &str, limit: usize) -> CoreResult<Vec<SearchCandidate>>;
    async fn download(&self, request: DownloadRequest) -> CoreResult<DownloadProgress>;
    async fn download_with_progress(
        &self,
        request: DownloadRequest,
        _on_progress: std::sync::Arc<dyn Fn(DownloadProgressEvent) + Send + Sync>,
    ) -> CoreResult<DownloadProgress> {
        self.download(request).await
    }
    async fn preview_audio(&self, candidate_id: &str) -> CoreResult<Vec<u8>>;
    async fn update_runtime(&self) -> CoreResult<String>;
    async fn cancel(&self, _job_id: &str) -> CoreResult<bool> {
        Ok(false)
    }
}
