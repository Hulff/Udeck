use serde::{Deserialize, Serialize};

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafPickFolderResponse {
    pub tree_uri: Option<String>,
    #[serde(default)]
    pub cancelled: bool,
    #[serde(default = "default_true")]
    pub writable: bool,
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafVerifyFolderRequest {
    pub tree_uri: String,
    pub test_write: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafVerifyFolderResponse {
    pub valid: bool,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub tree_uri: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafListRequest {
    pub root_tree_uri: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafEntry {
    pub path: String,
    pub name: String,
    pub size_bytes: u64,
    pub modified_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafListResponse {
    pub entries: Vec<SafEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafReadRequest {
    pub file_uri: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafReadResponse {
    pub base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafWriteRequest {
    pub file_uri: String,
    pub base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafCopyToFileRequest {
    pub file_uri: String,
    pub dest_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafWriteFromFileRequest {
    pub file_uri: String,
    pub src_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafMoveRequest {
    pub root_tree_uri: String,
    pub file_uri: String,
    pub trash_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafMoveResponse {
    pub trashed_uri: String,
    #[serde(default)]
    pub parent_uri: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafRestoreRequest {
    pub root_tree_uri: String,
    pub trashed_uri: String,
    pub original_uri: String,
    #[serde(default)]
    pub parent_uri: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafRestoreResponse {
    pub restored_uri: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafDeleteRequest {
    pub file_uri: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpSearchRequest {
    pub query: String,
    pub limit: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpSearchCandidate {
    pub candidate_id: String,
    pub title: String,
    pub artist: String,
    pub duration_sec: Option<u32>,
    #[serde(default)]
    pub is_topic: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpSearchResponse {
    pub candidates: Vec<YtdlpSearchCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpDownloadRequest {
    pub job_id: Option<String>,
    pub query: String,
    pub candidate_id: String,
    pub format: String,
    pub output_tree_uri: String,
    pub title: Option<String>,
    pub artist: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpDownloadResponse {
    pub job_id: String,
    pub stage: String,
    pub percent: Option<f32>,
    pub output_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpPreviewRequest {
    pub candidate_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpPreviewResponse {
    pub base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpUpdateResponse {
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpVersionResponse {
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpCookiesSaveRequest {
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct YtdlpCookiesStatusResponse {
    pub configured: bool,
    pub entry_count: usize,
    pub updated_at_ms: Option<i64>,
    #[serde(default)]
    pub cancelled: Option<bool>,
    #[serde(default)]
    pub has_auth_cookies: Option<bool>,
    #[serde(default)]
    pub session_check_status: Option<String>,
    #[serde(default)]
    pub session_check_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Media3QueueItem {
    pub track_id: String,
    pub path: String,
    pub title: String,
    pub artist: String,
    #[serde(default)]
    pub album: String,
    pub duration_sec: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Media3PlayRequest {
    pub items: Vec<Media3QueueItem>,
    pub start_index: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Media3EnqueueRequest {
    pub items: Vec<Media3QueueItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Media3SeekRequest {
    pub seconds: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Media3VolumeRequest {
    pub volume: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Media3OptionsRequest {
    pub random: bool,
    pub repeat: bool,
    pub single: bool,
    pub consume: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Media3RemoveTrackRequest {
    pub track_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Media3MoveQueueItemRequest {
    pub from: usize,
    pub to: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Media3RemoveQueueItemRequest {
    pub position: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Media3StateResponse {
    pub status: String,
    pub current_track_id: Option<String>,
    pub queue_position: Option<usize>,
    pub elapsed_sec: f64,
    pub duration_sec: Option<f64>,
    pub volume: u8,
    pub options: Media3OptionsRequest,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Media3QueueResponse {
    pub items: Vec<Media3QueueItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatteryOptimizationStatusResponse {
    pub ignoring: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenBatterySettingsResponse {
    pub opened: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafTrackMetadataResponse {
    pub title: Option<String>,
    pub artist: Option<String>,
    #[serde(default)]
    pub album_artist: Option<String>,
    pub album: Option<String>,
    pub year: Option<i64>,
    #[serde(default)]
    pub track_number: Option<i64>,
    pub duration_sec: i64,
    pub bitrate_kbps: i64,
    pub has_cover: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SafExtractCoverResponse {
    pub base64: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallApkUpdateRequest {
    pub url: String,
    pub sha256: String,
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallApkUpdateResponse {
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelApkUpdateResponse {
    pub cancelled: bool,
}
