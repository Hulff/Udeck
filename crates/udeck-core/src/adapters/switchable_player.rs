use std::sync::Arc;

use async_trait::async_trait;
use tokio::sync::RwLock;

use crate::error::CoreResult;
use crate::ports::{Player, PlayerOptions, PlayerState, QueueItem};

/// Runtime-switchable Player delegating to either `DesktopAudioPlayer` (default)
/// or `LinuxMpdPlayer` (optional on Linux).
pub struct SwitchablePlayer {
    active: RwLock<Arc<dyn Player>>,
}

impl SwitchablePlayer {
    pub fn new(initial: Arc<dyn Player>) -> Self {
        Self {
            active: RwLock::new(initial),
        }
    }

    pub async fn switch_backend(&self, next: Arc<dyn Player>) {
        let mut guard = self.active.write().await;
        *guard = next;
    }

    async fn current(&self) -> Arc<dyn Player> {
        self.active.read().await.clone()
    }
}

#[async_trait]
impl Player for SwitchablePlayer {
    async fn state(&self) -> CoreResult<PlayerState> {
        self.current().await.state().await
    }

    async fn queue(&self) -> CoreResult<Vec<QueueItem>> {
        self.current().await.queue().await
    }

    async fn play(&self, track_ids: Vec<String>, start_index: usize) -> CoreResult<PlayerState> {
        self.current().await.play(track_ids, start_index).await
    }

    async fn enqueue(&self, track_ids: Vec<String>) -> CoreResult<PlayerState> {
        self.current().await.enqueue(track_ids).await
    }

    async fn pause(&self) -> CoreResult<PlayerState> {
        self.current().await.pause().await
    }

    async fn resume(&self) -> CoreResult<PlayerState> {
        self.current().await.resume().await
    }

    async fn next(&self) -> CoreResult<PlayerState> {
        self.current().await.next().await
    }

    async fn prev(&self) -> CoreResult<PlayerState> {
        self.current().await.prev().await
    }

    async fn seek(&self, seconds: f64) -> CoreResult<PlayerState> {
        self.current().await.seek(seconds).await
    }

    async fn set_volume(&self, volume: u8) -> CoreResult<PlayerState> {
        self.current().await.set_volume(volume).await
    }

    async fn set_options(&self, options: PlayerOptions) -> CoreResult<PlayerState> {
        self.current().await.set_options(options).await
    }

    async fn restore_queue_order(&self) -> CoreResult<PlayerState> {
        self.current().await.restore_queue_order().await
    }

    async fn remove_track(&self, track_id: &str) -> CoreResult<PlayerState> {
        self.current().await.remove_track(track_id).await
    }

    async fn clear_queue(&self) -> CoreResult<PlayerState> {
        self.current().await.clear_queue().await
    }

    async fn notify_library_updated(&self) -> CoreResult<()> {
        self.current().await.notify_library_updated().await
    }
}
