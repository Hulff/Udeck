use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use async_trait::async_trait;
use walkdir::WalkDir;

use crate::error::{CoreError, CoreResult};
use crate::ports::{Storage, StorageEntry};

const AUDIO_EXTS: &[&str] = &["mp3", "m4a", "opus", "ogg", "flac", "wav", "alac", "aac"];

pub fn is_audio_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| AUDIO_EXTS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

#[derive(Debug, Default)]
pub struct FsStorage;

impl FsStorage {
    fn move_with_fallback(src: &Path, dst: &Path) -> CoreResult<()> {
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        match fs::rename(src, dst) {
            Ok(()) => Ok(()),
            Err(_) => {
                fs::copy(src, dst)?;
                fs::remove_file(src)?;
                Ok(())
            }
        }
    }
}

#[async_trait]
impl Storage for FsStorage {
    async fn list_audio_files(&self, root: &str) -> CoreResult<Vec<StorageEntry>> {
        let root_path = PathBuf::from(root);
        if !root_path.exists() {
            return Ok(Vec::new());
        }
        let mut entries = Vec::new();
        for entry in WalkDir::new(&root_path)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| e.file_name().to_string_lossy() != ".trash")
        {
            let entry = entry.map_err(|err| {
                CoreError::Storage(format!("Failed to traverse {}: {err}", err.path().unwrap_or(&root_path).display()))
            })?;
            let path = entry.path();
            if !path.is_file() || !is_audio_extension(path) {
                continue;
            }
            let meta = fs::metadata(path)?;
            let modified_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64);
            entries.push(StorageEntry {
                path: path.to_string_lossy().into_owned(),
                name: path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or_default()
                    .to_string(),
                size_bytes: meta.len(),
                modified_ms,
            });
        }
        Ok(entries)
    }

    async fn read_bytes(&self, path: &str) -> CoreResult<Vec<u8>> {
        fs::read(path).map_err(CoreError::Io)
    }

    async fn write_bytes(&self, path: &str, data: &[u8]) -> CoreResult<()> {
        let p = Path::new(path);
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(p, data).map_err(CoreError::Io)
    }

    async fn move_to_trash(&self, path: &str, trash_dir: &str) -> CoreResult<String> {
        let src = Path::new(path);
        let name = src
            .file_name()
            .ok_or_else(|| CoreError::Storage(format!("Invalid source path: {path}")))?;
        let mut dst = PathBuf::from(trash_dir).join(name);
        if dst.exists() {
            let stem = src
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("track");
            let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("");
            let ts = chrono::Utc::now().timestamp_millis();
            let unique_name = if ext.is_empty() {
                format!("{stem}_{ts}")
            } else {
                format!("{stem}_{ts}.{ext}")
            };
            dst = PathBuf::from(trash_dir).join(unique_name);
        }
        Self::move_with_fallback(src, &dst)?;
        Ok(dst.to_string_lossy().into_owned())
    }

    async fn restore_from_trash(&self, trashed_path: &str, original_path: &str) -> CoreResult<()> {
        let dst = Path::new(original_path);
        if dst.symlink_metadata().is_ok() {
            return Err(CoreError::Storage(format!(
                "Cannot restore from trash: destination already exists at {}",
                dst.display()
            )));
        }
        Self::move_with_fallback(Path::new(trashed_path), dst)
    }

    async fn delete_file(&self, path: &str) -> CoreResult<()> {
        let p = Path::new(path);
        if p.is_file() {
            fs::remove_file(p)?;
        }
        Ok(())
    }

    async fn ensure_mpdignore(&self, trash_dir: &str) -> CoreResult<()> {
        let dir = Path::new(trash_dir);
        fs::create_dir_all(dir)?;
        let ignore_file = dir.join(".mpdignore");
        if !ignore_file.exists() {
            fs::write(ignore_file, "*\n")?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[tokio::test]
    async fn list_audio_files_does_not_follow_symlinks_outside_root() {
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("music");
        let outside = temp.path().join("outside");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("hidden.mp3"), b"audio").unwrap();
        symlink(&outside, root.join("linked")).unwrap();

        let entries = FsStorage.list_audio_files(root.to_str().unwrap()).await.unwrap();
        assert!(entries.is_empty());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn list_audio_files_surfaces_traversal_errors() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("music");
        fs::create_dir_all(&root).unwrap();
        let unreadable = root.join("unreadable");
        fs::create_dir(&unreadable).unwrap();
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&unreadable, fs::Permissions::from_mode(0o000)).unwrap();

        let result = FsStorage.list_audio_files(root.to_str().unwrap()).await;
        fs::set_permissions(&unreadable, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(result.is_err());
    }
}
