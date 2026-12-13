use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{CoreError, CoreResult};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmStatus {
    pub available: bool,
    pub enabled: bool,
    pub loaded: bool,
    pub model_name: Option<String>,
}

#[async_trait]
pub trait LlmEngine: Send + Sync {
    async fn status(&self) -> CoreResult<LlmStatus>;
    async fn parse_query(&self, text: &str) -> CoreResult<Value>;
    async fn parse_album_intent(&self, text: &str, has_active_plan: bool) -> CoreResult<Value>;
    async fn route_chat(&self, text: &str, context: Value) -> CoreResult<Value>;
    async fn unload(&self) -> CoreResult<()>;
}

#[derive(Debug, Default)]
pub struct NoopLlmEngine;

#[async_trait]
impl LlmEngine for NoopLlmEngine {
    async fn status(&self) -> CoreResult<LlmStatus> {
        Ok(LlmStatus {
            available: false,
            enabled: false,
            loaded: false,
            model_name: None,
        })
    }

    async fn parse_query(&self, _text: &str) -> CoreResult<Value> {
        Err(CoreError::Unsupported(
            "Local LLM is disabled on this runtime".to_string(),
        ))
    }

    async fn parse_album_intent(&self, _text: &str, _has_active_plan: bool) -> CoreResult<Value> {
        Err(CoreError::Unsupported(
            "Local LLM is disabled on this runtime".to_string(),
        ))
    }

    async fn route_chat(&self, _text: &str, _context: Value) -> CoreResult<Value> {
        Err(CoreError::Unsupported(
            "Local LLM is disabled on this runtime".to_string(),
        ))
    }

    async fn unload(&self) -> CoreResult<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn noop_llm_reports_unavailable() {
        let engine = NoopLlmEngine;
        let status = engine.status().await.expect("status");
        assert!(!status.available);
        assert!(!status.enabled);
        assert!(engine.parse_query("polyphia abc").await.is_err());
    }
}
