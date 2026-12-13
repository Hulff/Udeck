use async_trait::async_trait;
use serde::{Deserialize, Serialize};

use crate::error::CoreResult;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageEntry {
    pub path: String,
    pub name: String,
    pub size_bytes: u64,
    pub modified_ms: Option<i64>,
}

#[async_trait]
pub trait Storage: Send + Sync {
    async fn list_audio_files(&self, root: &str) -> CoreResult<Vec<StorageEntry>>;
    async fn read_bytes(&self, path: &str) -> CoreResult<Vec<u8>>;
    async fn write_bytes(&self, path: &str, data: &[u8]) -> CoreResult<()>;
    async fn move_to_trash(&self, path: &str, trash_dir: &str) -> CoreResult<String>;
    async fn restore_from_trash(&self, trashed_path: &str, original_path: &str) -> CoreResult<()>;
    async fn ensure_mpdignore(&self, trash_dir: &str) -> CoreResult<()>;
}
