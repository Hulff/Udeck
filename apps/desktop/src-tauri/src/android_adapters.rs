#![cfg(target_os = "android")]

use std::sync::Arc;

use async_trait::async_trait;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use tauri::{AppHandle, Wry};
use tauri_plugin_udeck_android::models::*;
use tauri_plugin_udeck_android::UdeckAndroidExt;
use udeck_core::db::Database;
use udeck_core::error::{CoreError, CoreResult};
use udeck_core::ports::{
    DownloadProgress, DownloadRequest, Downloader, Player, PlayerOptions, PlayerState, QueueItem,
    SearchCandidate, Storage, StorageEntry,
};

pub struct AndroidSafStorage {
    app: AppHandle<Wry>,
}

impl AndroidSafStorage {
    pub fn new(app: AppHandle<Wry>) -> Self {
        Self { app }
    }
}

#[async_trait]
impl Storage for AndroidSafStorage {
    async fn list_audio_files(&self, root: &str) -> CoreResult<Vec<StorageEntry>> {
        let res = self
            .app
            .udeck_android()
            .saf_list_audio_files(SafListRequest {
                root_tree_uri: root.to_string(),
            })
            .await
            .map_err(CoreError::Storage)?;
        Ok(res
            .entries
            .into_iter()
            .map(|e| StorageEntry {
                path: e.path,
                name: e.name,
                size_bytes: e.size_bytes,
                modified_ms: e.modified_ms,
            })
            .collect())
    }

    async fn read_bytes(&self, path: &str) -> CoreResult<Vec<u8>> {
        let res = self
            .app
            .udeck_android()
            .saf_read_bytes(SafReadRequest {
                file_uri: path.to_string(),
            })
            .await
            .map_err(CoreError::Storage)?;
        STANDARD
            .decode(res.base64.as_bytes())
            .map_err(|e| CoreError::Storage(e.to_string()))
    }

    async fn write_bytes(&self, path: &str, data: &[u8]) -> CoreResult<()> {
        self.app
            .udeck_android()
            .saf_write_bytes(SafWriteRequest {
                file_uri: path.to_string(),
                base64: STANDARD.encode(data),
            })
            .await
            .map_err(CoreError::Storage)
    }

    async fn copy_to_local_file(&self, path: &str, dest_path: &std::path::Path) -> CoreResult<()> {
        self.app
            .udeck_android()
            .saf_copy_to_file(SafCopyToFileRequest {
                file_uri: path.to_string(),
                dest_path: dest_path.to_string_lossy().into_owned(),
            })
            .await
            .map_err(CoreError::Storage)
    }

    async fn write_from_local_file(&self, path: &str, src_path: &std::path::Path) -> CoreResult<()> {
        self.app
            .udeck_android()
            .saf_write_from_file(SafWriteFromFileRequest {
                file_uri: path.to_string(),
                src_path: src_path.to_string_lossy().into_owned(),
            })
            .await
            .map_err(CoreError::Storage)
    }

    async fn move_to_trash(&self, path: &str, trash_dir: &str) -> CoreResult<String> {
        Ok(self.move_to_trash_with_parent(path, trash_dir).await?.0)
    }

    async fn move_to_trash_with_parent(
        &self,
        path: &str,
        trash_dir: &str,
    ) -> CoreResult<(String, Option<String>)> {
        let root_tree_uri = trash_dir.trim_end_matches("/.trash").to_string();
        let res = self
            .app
            .udeck_android()
            .saf_move_to_trash(SafMoveRequest {
                root_tree_uri,
                file_uri: path.to_string(),
                trash_dir: trash_dir.to_string(),
            })
            .await
            .map_err(CoreError::Storage)?;
        Ok((res.trashed_uri, res.parent_uri))
    }

    async fn restore_from_trash(&self, trashed_path: &str, original_path: &str) -> CoreResult<()> {
        self.restore_from_trash_to_parent(trashed_path, original_path, None)
            .await?;
        Ok(())
    }

    async fn restore_from_trash_to_parent(
        &self,
        trashed_path: &str,
        original_path: &str,
        parent_uri: Option<&str>,
    ) -> CoreResult<String> {
        let res = self
            .app
            .udeck_android()
            .saf_restore_from_trash(SafRestoreRequest {
                root_tree_uri: original_path.to_string(),
                trashed_uri: trashed_path.to_string(),
                original_uri: original_path.to_string(),
                parent_uri: parent_uri.map(str::to_string),
            })
            .await
            .map_err(CoreError::Storage)?;
        Ok(res.restored_uri)
    }

    async fn delete_file(&self, path: &str) -> CoreResult<()> {
        self.app
            .udeck_android()
            .saf_delete_file(SafDeleteRequest {
                file_uri: path.to_string(),
            })
            .await
            .map_err(CoreError::Storage)
    }

    async fn ensure_mpdignore(&self, _trash_dir: &str) -> CoreResult<()> {
        Ok(())
    }
}

pub struct AndroidYtdlpDownloader {
    app: AppHandle<Wry>,
}

impl AndroidYtdlpDownloader {
    pub fn new(app: AppHandle<Wry>) -> Self {
        Self { app }
    }
}

#[async_trait]
impl Downloader for AndroidYtdlpDownloader {
    async fn search(&self, query: &str, limit: usize) -> CoreResult<Vec<SearchCandidate>> {
        let res = self
            .app
            .udeck_android()
            .ytdlp_search(YtdlpSearchRequest {
                query: query.to_string(),
                limit,
            })
            .await
            .map_err(CoreError::Download)?;
        Ok(res
            .candidates
            .into_iter()
            .map(|c| {
                let is_topic = c.is_topic || udeck_core::ports::is_topic_channel(&c.artist);
                SearchCandidate {
                    candidate_id: c.candidate_id,
                    title: c.title,
                    artist: c.artist,
                    duration_sec: c.duration_sec,
                    is_topic,
                }
            })
            .collect())
    }

    async fn download(&self, request: DownloadRequest) -> CoreResult<DownloadProgress> {
        let format = match request.format {
            udeck_core::ports::DownloadFormat::M4a => "m4a",
            udeck_core::ports::DownloadFormat::Opus => "opus",
            udeck_core::ports::DownloadFormat::Mp3 => "mp3",
        };
        let res = self
            .app
            .udeck_android()
            .ytdlp_download(YtdlpDownloadRequest {
                job_id: request.job_id,
                query: request.query,
                candidate_id: request.candidate_id,
                format: format.to_string(),
                output_tree_uri: request.output_dir,
                title: request.title,
                artist: request.artist,
            })
            .await
            .map_err(CoreError::Download)?;
        Ok(DownloadProgress {
            job_id: res.job_id,
            stage: res.stage,
            percent: res.percent,
            output_path: res.output_path,
        })
    }

    async fn preview_audio(&self, candidate_id: &str) -> CoreResult<Vec<u8>> {
        let res = self
            .app
            .udeck_android()
            .ytdlp_preview(YtdlpPreviewRequest {
                candidate_id: candidate_id.to_string(),
            })
            .await
            .map_err(CoreError::Download)?;
        STANDARD
            .decode(res.base64.as_bytes())
            .map_err(|e| CoreError::Download(e.to_string()))
    }

    async fn cancel(&self, job_id: &str) -> CoreResult<bool> {
        self.app
            .udeck_android()
            .ytdlp_cancel(job_id.to_string())
            .await
            .map_err(CoreError::Download)
    }

    async fn update_runtime(&self) -> CoreResult<String> {
        let res = self
            .app
            .udeck_android()
            .ytdlp_update()
            .await
            .map_err(CoreError::Download)?;
        Ok(res.status)
    }
}

pub struct AndroidMedia3Player {
    app: AppHandle<Wry>,
    db: Arc<Database>,
}

impl AndroidMedia3Player {
    pub fn new(app: AppHandle<Wry>, db: Arc<Database>) -> Self {
        Self { app, db }
    }

    fn resolve_items(&self, track_ids: &[String]) -> CoreResult<Vec<Media3QueueItem>> {
        let mut items = Vec::with_capacity(track_ids.len());
        for id in track_ids {
            if let Some(track) = self.db.get_track(id)? {
                items.push(Media3QueueItem {
                    track_id: track.id,
                    path: track.path,
                    title: if track.title.is_empty() {
                        "Sem título".to_string()
                    } else {
                        track.title
                    },
                    artist: if track.artist.is_empty() {
                        "Desconhecido".to_string()
                    } else {
                        track.artist
                    },
                    album: track.album,
                    duration_sec: (track.duration_sec > 0).then_some(track.duration_sec as u32),
                });
            }
        }
        Ok(items)
    }

    fn map_state(s: Media3StateResponse) -> PlayerState {
        PlayerState {
            status: s.status,
            current_track_id: s.current_track_id,
            queue_position: s.queue_position,
            elapsed_sec: s.elapsed_sec,
            duration_sec: s.duration_sec,
            volume: s.volume,
            options: PlayerOptions {
                random: s.options.random,
                repeat: s.options.repeat,
                single: s.options.single,
                consume: s.options.consume,
            },
            queue_version: 0,
            can_restore_order: false,
        }
    }
}

#[async_trait]
impl Player for AndroidMedia3Player {
    async fn state(&self) -> CoreResult<PlayerState> {
        self.app
            .udeck_android()
            .media3_state()
            .await
            .map(Self::map_state)
            .map_err(CoreError::Playback)
    }

    async fn queue(&self) -> CoreResult<Vec<QueueItem>> {
        let res = self
            .app
            .udeck_android()
            .media3_queue()
            .await
            .map_err(CoreError::Playback)?;
        Ok(res
            .items
            .into_iter()
            .map(|i| QueueItem {
                track_id: i.track_id,
                path: i.path,
                title: i.title,
                artist: i.artist,
                duration_sec: i.duration_sec,
            })
            .collect())
    }

    async fn play(&self, track_ids: Vec<String>, start_index: usize) -> CoreResult<PlayerState> {
        let items = self.resolve_items(&track_ids)?;
        self.app
            .udeck_android()
            .media3_play(Media3PlayRequest { items, start_index })
            .await
            .map(Self::map_state)
            .map_err(CoreError::Playback)
    }

    async fn enqueue(&self, track_ids: Vec<String>) -> CoreResult<PlayerState> {
        let items = self.resolve_items(&track_ids)?;
        self.app
            .udeck_android()
            .media3_enqueue(Media3EnqueueRequest { items })
            .await
            .map(Self::map_state)
            .map_err(CoreError::Playback)
    }

    async fn pause(&self) -> CoreResult<PlayerState> {
        self.app
            .udeck_android()
            .media3_pause()
            .await
            .map(Self::map_state)
            .map_err(CoreError::Playback)
    }

    async fn resume(&self) -> CoreResult<PlayerState> {
        self.app
            .udeck_android()
            .media3_resume()
            .await
            .map(Self::map_state)
            .map_err(CoreError::Playback)
    }

    async fn next(&self) -> CoreResult<PlayerState> {
        self.app
            .udeck_android()
            .media3_next()
            .await
            .map(Self::map_state)
            .map_err(CoreError::Playback)
    }

    async fn prev(&self) -> CoreResult<PlayerState> {
        self.app
            .udeck_android()
            .media3_prev()
            .await
            .map(Self::map_state)
            .map_err(CoreError::Playback)
    }

    async fn seek(&self, seconds: f64) -> CoreResult<PlayerState> {
        self.app
            .udeck_android()
            .media3_seek(Media3SeekRequest { seconds })
            .await
            .map(Self::map_state)
            .map_err(CoreError::Playback)
    }

    async fn set_volume(&self, volume: u8) -> CoreResult<PlayerState> {
        self.app
            .udeck_android()
            .media3_set_volume(Media3VolumeRequest { volume })
            .await
            .map(Self::map_state)
            .map_err(CoreError::Playback)
    }

    async fn set_options(&self, options: PlayerOptions) -> CoreResult<PlayerState> {
        self.app
            .udeck_android()
            .media3_set_options(Media3OptionsRequest {
                random: options.random,
                repeat: options.repeat,
                single: options.single,
                consume: options.consume,
            })
            .await
            .map(Self::map_state)
            .map_err(CoreError::Playback)
    }

    async fn remove_track(&self, track_id: &str) -> CoreResult<PlayerState> {
        self.app
            .udeck_android()
            .media3_remove_track(Media3RemoveTrackRequest {
                track_id: track_id.to_string(),
            })
            .await
            .map(Self::map_state)
            .map_err(CoreError::Playback)
    }

    async fn clear_queue(&self) -> CoreResult<PlayerState> {
        self.app
            .udeck_android()
            .media3_clear_queue()
            .await
            .map(Self::map_state)
            .map_err(CoreError::Playback)
    }

    async fn notify_library_updated(&self) -> CoreResult<()> {
        let _ = self
            .app
            .udeck_android()
            .media3_refresh_metadata("[]".to_string())
            .await;
        Ok(())
    }
}
