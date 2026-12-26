use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::error::CoreResult;

pub const DEFAULT_LLM_IDLE_UNLOAD_SEC: u64 = 300;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub data_dir: PathBuf,
    pub music_dir: PathBuf,
    pub retention_days: u32,
    pub batch_concurrency: usize,
    pub album_fuzzy_threshold: f64,
    pub name_suggestion_threshold: f64,
    pub search_relevance_threshold: f64,
    pub chat_max_messages: usize,
    pub chat_retention_days: u32,
    pub musicbrainz_cache_ttl_sec: i64,
    pub musicbrainz_user_agent: String,
    pub llm_intent_enabled: bool,
    pub llm_intent_timeout_sec: f64,
    pub llm_intent_max_tokens: u32,
    pub llm_idle_unload_sec: u64,
}

impl AppConfig {
    pub fn new(data_dir: PathBuf, music_dir: PathBuf) -> Self {
        Self {
            data_dir,
            music_dir,
            retention_days: 30,
            batch_concurrency: 2,
            album_fuzzy_threshold: 70.0,
            name_suggestion_threshold: 90.0,
            search_relevance_threshold: 55.0,
            chat_max_messages: 200,
            chat_retention_days: 30,
            musicbrainz_cache_ttl_sec: 7 * 24 * 60 * 60,
            musicbrainz_user_agent: format!(
                "Udeck/{} (https://github.com/udeck-app/udeck)",
                env!("CARGO_PKG_VERSION")
            ),
            llm_intent_enabled: false,
            llm_intent_timeout_sec: 8.0,
            llm_intent_max_tokens: 220,
            llm_idle_unload_sec: DEFAULT_LLM_IDLE_UNLOAD_SEC,
        }
    }

    pub fn db_path(&self) -> PathBuf {
        self.data_dir.join("udeck.db")
    }

    pub fn trash_dir(&self) -> PathBuf {
        self.music_dir.join(".trash")
    }

    pub fn ytdlp_dir(&self) -> PathBuf {
        self.data_dir.join("yt-dlp")
    }

    pub fn ytdlp_cookies_path(&self) -> PathBuf {
        self.ytdlp_dir().join("cookies.txt")
    }

    pub fn model_dir(&self) -> PathBuf {
        self.data_dir.join("models")
    }

    pub fn ensure_dirs(&self) -> CoreResult<()> {
        fs::create_dir_all(&self.data_dir)?;
        fs::create_dir_all(&self.music_dir)?;
        fs::create_dir_all(self.trash_dir())?;
        fs::create_dir_all(self.ytdlp_dir())?;
        fs::create_dir_all(self.model_dir())?;
        Ok(())
    }
}
