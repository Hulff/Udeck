use serde::de::DeserializeOwned;
use tauri::{
    ipc::{Channel, InvokeResponseBody},
    plugin::{PluginApi, PluginHandle},
    AppHandle, Emitter, Runtime,
};

use crate::models::*;

pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> Result<UdeckAndroid<R>, Box<dyn std::error::Error>> {
    let handle = api.register_android_plugin("app.udeck.android.plugin", "UdeckAndroidPlugin")?;
    Ok(UdeckAndroid(handle))
}

pub struct UdeckAndroid<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> UdeckAndroid<R> {
    pub async fn saf_pick_folder(&self) -> Result<SafPickFolderResponse, String> {
        self.0
            .run_mobile_plugin_async("safPickFolder", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn saf_verify_folder(&self, req: SafVerifyFolderRequest) -> Result<SafVerifyFolderResponse, String> {
        self.0
            .run_mobile_plugin_async("safVerifyFolder", req)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn saf_list_audio_files(&self, req: SafListRequest) -> Result<SafListResponse, String> {
        self.0
            .run_mobile_plugin_async("safListAudioFiles", req)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn saf_read_bytes(&self, req: SafReadRequest) -> Result<SafReadResponse, String> {
        self.0
            .run_mobile_plugin_async("safReadBytes", req)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn saf_write_bytes(&self, req: SafWriteRequest) -> Result<(), String> {
        let _: serde_json::Value = self
            .0
            .run_mobile_plugin_async("safWriteBytes", req)
            .await
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub async fn saf_copy_to_file(&self, req: SafCopyToFileRequest) -> Result<(), String> {
        let _: serde_json::Value = self
            .0
            .run_mobile_plugin_async("safCopyToFile", req)
            .await
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub async fn saf_write_from_file(&self, req: SafWriteFromFileRequest) -> Result<(), String> {
        let _: serde_json::Value = self
            .0
            .run_mobile_plugin_async("safWriteFromFile", req)
            .await
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub async fn saf_move_to_trash(&self, req: SafMoveRequest) -> Result<SafMoveResponse, String> {
        self.0
            .run_mobile_plugin_async("safMoveToTrash", req)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn saf_restore_from_trash(
        &self,
        req: SafRestoreRequest,
    ) -> Result<SafRestoreResponse, String> {
        self.0
            .run_mobile_plugin_async("safRestoreFromTrash", req)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn saf_delete_file(&self, req: SafDeleteRequest) -> Result<(), String> {
        let _: serde_json::Value = self
            .0
            .run_mobile_plugin_async("safDeleteFile", req)
            .await
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub async fn saf_read_metadata(
        &self,
        file_uri: String,
        cover_cache_path: Option<String>,
    ) -> Result<SafTrackMetadataResponse, String> {
        self.0
            .run_mobile_plugin_async(
                "safReadMetadata",
                serde_json::json!({
                    "fileUri": file_uri,
                    "coverCachePath": cover_cache_path,
                }),
            )
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn saf_extract_cover(&self, file_uri: String) -> Result<SafExtractCoverResponse, String> {
        self.0
            .run_mobile_plugin_async("safExtractCover", serde_json::json!({ "fileUri": file_uri }))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn ytdlp_search(&self, req: YtdlpSearchRequest) -> Result<YtdlpSearchResponse, String> {
        self.0
            .run_mobile_plugin_async("ytdlpSearch", req)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn ytdlp_download(&self, req: YtdlpDownloadRequest) -> Result<YtdlpDownloadResponse, String> {
        self.0
            .run_mobile_plugin_async("ytdlpDownload", req)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn ytdlp_cancel(&self, job_id: String) -> Result<bool, String> {
        let res: serde_json::Value = self
            .0
            .run_mobile_plugin_async("ytdlpCancel", serde_json::json!({ "jobId": job_id }))
            .await
            .map_err(|e| e.to_string())?;
        Ok(res.get("cancelled").and_then(|v| v.as_bool()).unwrap_or(false))
    }

    pub async fn ytdlp_preview(&self, req: YtdlpPreviewRequest) -> Result<YtdlpPreviewResponse, String> {
        self.0
            .run_mobile_plugin_async("ytdlpPreview", req)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn ytdlp_update(&self) -> Result<YtdlpUpdateResponse, String> {
        self.0
            .run_mobile_plugin_async("ytdlpUpdate", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn ytdlp_version(&self) -> Result<YtdlpVersionResponse, String> {
        self.0
            .run_mobile_plugin_async("ytdlpVersion", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn ytdlp_cookies_status(&self) -> Result<YtdlpCookiesStatusResponse, String> {
        self.0
            .run_mobile_plugin_async("ytdlpCookiesStatus", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn ytdlp_cookies_save(
        &self,
        req: YtdlpCookiesSaveRequest,
    ) -> Result<YtdlpCookiesStatusResponse, String> {
        self.0
            .run_mobile_plugin_async("ytdlpCookiesSave", req)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn ytdlp_cookies_clear(&self) -> Result<YtdlpCookiesStatusResponse, String> {
        self.0
            .run_mobile_plugin_async("ytdlpCookiesClear", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn ytdlp_cookies_pick_file(&self) -> Result<YtdlpCookiesStatusResponse, String> {
        self.0
            .run_mobile_plugin_async("ytdlpCookiesPickFile", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn ytdlp_cookies_login(&self) -> Result<YtdlpCookiesStatusResponse, String> {
        self.0
            .run_mobile_plugin_async("ytdlpCookiesLogin", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn ytdlp_cookies_test(&self) -> Result<YtdlpCookiesStatusResponse, String> {
        self.0
            .run_mobile_plugin_async("ytdlpCookiesTest", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn media3_state(&self) -> Result<Media3StateResponse, String> {
        self.0
            .run_mobile_plugin_async("media3State", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn media3_queue(&self) -> Result<Media3QueueResponse, String> {
        self.0
            .run_mobile_plugin_async("media3Queue", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn media3_play(&self, req: Media3PlayRequest) -> Result<Media3StateResponse, String> {
        self.0
            .run_mobile_plugin_async("media3Play", req)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn media3_enqueue(&self, req: Media3EnqueueRequest) -> Result<Media3StateResponse, String> {
        self.0
            .run_mobile_plugin_async("media3Enqueue", req)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn media3_pause(&self) -> Result<Media3StateResponse, String> {
        self.0
            .run_mobile_plugin_async("media3Pause", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn media3_resume(&self) -> Result<Media3StateResponse, String> {
        self.0
            .run_mobile_plugin_async("media3Resume", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn media3_next(&self) -> Result<Media3StateResponse, String> {
        self.0
            .run_mobile_plugin_async("media3Next", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn media3_prev(&self) -> Result<Media3StateResponse, String> {
        self.0
            .run_mobile_plugin_async("media3Prev", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn media3_seek(&self, req: Media3SeekRequest) -> Result<Media3StateResponse, String> {
        self.0
            .run_mobile_plugin_async("media3Seek", req)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn media3_set_volume(&self, req: Media3VolumeRequest) -> Result<Media3StateResponse, String> {
        self.0
            .run_mobile_plugin_async("media3SetVolume", req)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn media3_set_options(&self, req: Media3OptionsRequest) -> Result<Media3StateResponse, String> {
        self.0
            .run_mobile_plugin_async("media3SetOptions", req)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn media3_remove_track(&self, req: Media3RemoveTrackRequest) -> Result<Media3StateResponse, String> {
        self.0
            .run_mobile_plugin_async("media3RemoveTrack", req)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn media3_move_queue_item(
        &self,
        req: Media3MoveQueueItemRequest,
    ) -> Result<Media3QueueResponse, String> {
        self.0
            .run_mobile_plugin_async("media3MoveQueueItem", req)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn media3_remove_queue_item(
        &self,
        req: Media3RemoveQueueItemRequest,
    ) -> Result<Media3QueueResponse, String> {
        self.0
            .run_mobile_plugin_async("media3RemoveQueueItem", req)
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn media3_refresh_metadata(&self, tracks_json: String) -> Result<Media3StateResponse, String> {
        self.0
            .run_mobile_plugin_async(
                "media3RefreshMetadata",
                serde_json::json!({ "tracksJson": tracks_json }),
            )
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn media3_clear_queue(&self) -> Result<Media3StateResponse, String> {
        self.0
            .run_mobile_plugin_async("media3ClearQueue", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())
    }

    pub async fn battery_optimization_status(&self) -> Result<bool, String> {
        let res: BatteryOptimizationStatusResponse = self
            .0
            .run_mobile_plugin_async("batteryOptimizationStatus", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())?;
        Ok(res.ignoring)
    }

    pub async fn open_battery_settings(&self) -> Result<bool, String> {
        let res: OpenBatterySettingsResponse = self
            .0
            .run_mobile_plugin_async("openBatterySettings", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())?;
        Ok(res.opened)
    }

    pub async fn install_apk_update(
        &self,
        url: String,
        sha256: String,
        version: String,
    ) -> Result<String, String> {
        let res: InstallApkUpdateResponse = self
            .0
            .run_mobile_plugin_async(
                "installApkUpdate",
                InstallApkUpdateRequest {
                    url,
                    sha256,
                    version,
                },
            )
            .await
            .map_err(|e| e.to_string())?;
        Ok(res.status)
    }

    pub async fn cancel_apk_update(&self) -> Result<bool, String> {
        let res: CancelApkUpdateResponse = self
            .0
            .run_mobile_plugin_async("cancelApkUpdate", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())?;
        Ok(res.cancelled)
    }

    pub async fn bridge_event(&self, app: AppHandle<R>, event_name: &'static str) {
        let channel: Channel<InvokeResponseBody> = Channel::new(move |body| {
            if let InvokeResponseBody::Json(json) = body {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&json) {
                    let _ = app.emit(event_name, val);
                }
            }
            Ok(())
        });
        let _: Result<serde_json::Value, _> = self
            .0
            .run_mobile_plugin_async(
                "registerListener",
                serde_json::json!({
                    "event": event_name,
                    "handler": channel,
                }),
            )
            .await;
    }
}
