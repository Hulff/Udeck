use async_trait::async_trait;
use serde::{Deserialize, Serialize};

use crate::error::CoreResult;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueItem {
    pub track_id: String,
    pub path: String,
    pub title: String,
    pub artist: String,
    pub duration_sec: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerOptions {
    pub random: bool,
    pub repeat: bool,
    pub single: bool,
    pub consume: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerState {
    pub status: String,
    pub current_track_id: Option<String>,
    pub queue_position: Option<usize>,
    pub elapsed_sec: f64,
    pub duration_sec: Option<f64>,
    pub volume: u8,
    pub options: PlayerOptions,
    #[serde(default)]
    pub queue_version: u64,
    #[serde(default)]
    pub can_restore_order: bool,
}

#[async_trait]
pub trait Player: Send + Sync {
    async fn state(&self) -> CoreResult<PlayerState>;
    async fn queue(&self) -> CoreResult<Vec<QueueItem>>;
    async fn play(&self, track_ids: Vec<String>, start_index: usize) -> CoreResult<PlayerState>;
    async fn enqueue(&self, track_ids: Vec<String>) -> CoreResult<PlayerState>;
    async fn pause(&self) -> CoreResult<PlayerState>;
    async fn resume(&self) -> CoreResult<PlayerState>;
    async fn next(&self) -> CoreResult<PlayerState>;
    async fn prev(&self) -> CoreResult<PlayerState>;
    async fn seek(&self, seconds: f64) -> CoreResult<PlayerState>;
    async fn set_volume(&self, volume: u8) -> CoreResult<PlayerState>;
    async fn set_options(&self, options: PlayerOptions) -> CoreResult<PlayerState>;
    async fn restore_queue_order(&self) -> CoreResult<PlayerState> {
        self.state().await
    }
    async fn remove_track(&self, track_id: &str) -> CoreResult<PlayerState>;
    async fn clear_queue(&self) -> CoreResult<PlayerState>;
    async fn notify_library_updated(&self) -> CoreResult<()>;
}
