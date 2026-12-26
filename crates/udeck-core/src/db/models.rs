use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrackRecord {
    pub id: String,
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: String,
    pub track_number: Option<i64>,
    pub disc_number: Option<i64>,
    pub year: Option<i64>,
    pub genre: String,
    pub labels: Vec<String>,
    pub duration_sec: i64,
    pub bitrate_kbps: i64,
    pub codec: String,
    pub file_size_bytes: i64,
    pub has_cover: bool,
    pub fingerprint: Option<String>,
    pub is_live: bool,
    pub status: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Default)]
pub struct TrackMetadataPatch {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub track_number: Option<Option<i64>>,
    pub disc_number: Option<Option<i64>>,
    pub year: Option<Option<i64>>,
    pub genre: Option<String>,
    pub labels: Option<Vec<String>>,
    pub has_cover: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DownloadJobRecord {
    pub job_id: String,
    pub query: String,
    pub source_url: String,
    pub format: String,
    pub status: String,
    pub progress_pct: f64,
    pub output_path: String,
    pub error_message: Option<String>,
    pub created_at: i64,
    pub album_batch_id: Option<String>,
    pub album_title: Option<String>,
    pub album_artist: Option<String>,
    pub track_number: Option<i64>,
    pub disc_number: Option<i64>,
    pub year: Option<i64>,
    pub needs_review_candidates_json: Option<String>,
    pub review_reason: Option<String>,
    pub review_message: Option<String>,
    pub existing_track_id: Option<String>,
    pub track_id: Option<String>,
    pub replace_track_id: Option<String>,
    pub chat_id: Option<String>,
    pub attempt: i64,
    pub musicbrainz_release_group_id: Option<String>,
    pub musicbrainz_release_id: Option<String>,
    pub musicbrainz_recording_id: Option<String>,
    pub musicbrainz_duration_ms: Option<i64>,
    pub musicbrainz_duration_sec: Option<i64>,
    pub musicbrainz_duration_match: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActivityLogRecord {
    pub id: String,
    pub action: String,
    pub targets_json: String,
    pub before_state_json: String,
    pub created_at: i64,
    pub expires_at: i64,
    pub undone: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlanConfirmationRecord {
    pub plan_id: String,
    pub kind: String,
    pub payload_json: String,
    pub created_at: i64,
    pub expires_at: i64,
    pub consumed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IntentDiagnosticRecord {
    pub id: String,
    pub raw_text: String,
    pub mode: Option<String>,
    pub parsed_intent: String,
    pub source: String,
    pub corrected_slots_json: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatThreadRecord {
    pub id: String,
    pub title: String,
    pub messages_json: String,
    pub archived: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatEventRecord {
    pub id: String,
    pub chat_id: String,
    pub ts: String,
    #[serde(rename = "type")]
    pub event_type: String,
    pub actor: String,
    pub payload_json: String,
    pub ref_message_id: Option<String>,
    pub ref_job_id: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessageRecord {
    pub id: String,
    pub session_id: String,
    pub role: String,
    pub text: String,
    #[serde(default)]
    pub payload_json: Option<String>,
    pub seq: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatSessionRecord {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub archived: bool,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub messages: Vec<ChatMessageRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatStateSnapshot {
    pub active_session_id: Option<String>,
    pub sessions: Vec<ChatSessionRecord>,
}
