use std::path::Path;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};

use crate::error::{CoreError, CoreResult};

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

    async fn copy_to_local_file(&self, path: &str, dest_path: &Path) -> CoreResult<()> {
        let bytes = self.read_bytes(path).await?;
        if let Some(parent) = dest_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| CoreError::Storage(e.to_string()))?;
        }
        std::fs::write(dest_path, &bytes).map_err(|e| CoreError::Storage(e.to_string()))
    }

    async fn write_from_local_file(&self, path: &str, src_path: &Path) -> CoreResult<()> {
        let meta = std::fs::metadata(src_path).map_err(|e| CoreError::Storage(e.to_string()))?;
        if meta.len() == 0 {
            return Err(CoreError::Storage(format!(
                "Refusing to write empty file to {path}"
            )));
        }
        let bytes = std::fs::read(src_path).map_err(|e| CoreError::Storage(e.to_string()))?;
        self.write_bytes(path, &bytes).await
    }

    async fn move_to_trash(&self, path: &str, trash_dir: &str) -> CoreResult<String>;
    async fn move_to_trash_with_parent(
        &self,
        path: &str,
        trash_dir: &str,
    ) -> CoreResult<(String, Option<String>)> {
        Ok((self.move_to_trash(path, trash_dir).await?, None))
    }
    async fn restore_from_trash(&self, trashed_path: &str, original_path: &str) -> CoreResult<()>;
    async fn restore_from_trash_to_parent(
        &self,
        trashed_path: &str,
        original_path: &str,
        _parent_uri: Option<&str>,
    ) -> CoreResult<String> {
        self.restore_from_trash(trashed_path, original_path).await?;
        Ok(original_path.to_string())
    }
    async fn delete_file(&self, path: &str) -> CoreResult<()> {
        if path.starts_with("content://") {
            return Err(CoreError::Storage(format!(
                "delete_file not implemented for SAF URI: {path}"
            )));
        }
        let p = Path::new(path);
        if p.is_file() {
            std::fs::remove_file(p)?;
        }
        Ok(())
    }
    async fn ensure_mpdignore(&self, trash_dir: &str) -> CoreResult<()>;
}
