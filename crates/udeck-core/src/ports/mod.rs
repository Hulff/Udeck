pub mod downloader;
pub mod llm;
pub mod player;
pub mod storage;

pub use downloader::{
    is_topic_channel, is_topic_track, DownloadFormat, DownloadProgress, DownloadProgressEvent,
    DownloadRequest, Downloader, SearchCandidate,
};
pub use llm::{LlmEngine, LlmStatus, NoopLlmEngine};
pub use player::{Player, PlayerOptions, PlayerState, QueueItem};
pub use storage::{Storage, StorageEntry};

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;

    #[test]
    fn ports_are_object_safe() {
        fn _accept_storage(_: Arc<dyn Storage>) {}
        fn _accept_downloader(_: Arc<dyn Downloader>) {}
        fn _accept_player(_: Arc<dyn Player>) {}
        fn _accept_llm(_: Arc<dyn LlmEngine>) {}
    }
}
