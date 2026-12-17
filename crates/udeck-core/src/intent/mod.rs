pub mod clarification;
pub mod parser;

use serde::{Deserialize, Serialize};

pub use clarification::{enforce_clarification_guard, resolve_latest_kind_clarification};
pub use parser::parse_intent;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IntentKind {
    SearchTrack,
    SearchTracks,
    DownloadAlbum,
    DownloadLatest,
    EditSelection,
    CleanupLibrary,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrackSlot {
    pub artist: Option<String>,
    pub title: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct IntentSlots {
    pub track: Option<String>,
    pub album: Option<String>,
    pub artist: Option<String>,
    pub count: Option<u32>,
    pub kind: Option<String>,
    pub include: Option<Vec<usize>>,
    pub exclude: Option<Vec<usize>>,
    pub range: Option<(usize, usize)>,
    pub tracks: Option<Vec<TrackSlot>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClarificationOption {
    pub id: String,
    pub label: String,
    pub intent: IntentKind,
    pub slots: IntentSlots,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IntentProposal {
    pub intent: IntentKind,
    pub slots: IntentSlots,
    pub clarification: String,
    #[serde(default)]
    pub clarification_options: Vec<ClarificationOption>,
    pub source: String,
}
