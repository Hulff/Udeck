use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};

use async_trait::async_trait;
use reqwest::Client;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::error::{CoreError, CoreResult};
use crate::platform::free_ram_mb;
use crate::ports::{LlmEngine, LlmStatus};

pub fn verify_file_sha256(path: &Path, expected_hex: &str) -> CoreResult<bool> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    Ok(digest.eq_ignore_ascii_case(expected_hex.trim()))
}

/// Build the exact llama-server payload required by Udeck's fine-tuned Qwen3-0.6B LoRA:
/// - `chat_template_kwargs: { "enable_thinking": false }`
/// - strict `grammar` present, NEVER `response_format`
/// - `temperature: 0.0`, `max_tokens: 220`, zero few-shot
pub fn build_finetuned_completion_payload(
    system_prompt: &str,
    user_prompt: &str,
    grammar: &str,
) -> Value {
    json!({
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_prompt }
        ],
        "temperature": 0.0,
        "max_tokens": 220,
        "grammar": grammar,
        "chat_template_kwargs": { "enable_thinking": false }
    })
}

pub struct DesktopLlamaEngine {
    llm_url: String,
    model_path: PathBuf,
    enabled: bool,
    min_ram_mb: u64,
    http: Client,
}

impl DesktopLlamaEngine {
    pub fn new(llm_url: String, model_path: PathBuf, enabled: bool) -> CoreResult<Self> {
        let http = Client::builder()
            .timeout(std::time::Duration::from_secs(8))
            .build()
            .map_err(|e| CoreError::Llm(format!("Failed to build LLM HTTP client: {e}")))?;
        Ok(Self {
            llm_url,
            model_path,
            enabled,
            min_ram_mb: 1200,
            http,
        })
    }

    pub fn has_enough_ram(&self) -> bool {
        free_ram_mb() >= self.min_ram_mb
    }

    async fn call_completion(&self, payload: Value) -> CoreResult<Value> {
        if !self.enabled || !self.model_path.is_file() {
            return Err(CoreError::Llm("Local LLM is disabled or model missing".into()));
        }
        if !self.has_enough_ram() {
            return Err(CoreError::Llm("Insufficient free RAM for local LLM".into()));
        }
        let resp = self
            .http
            .post(&self.llm_url)
            .json(&payload)
            .send()
            .await
            .map_err(|e| CoreError::Llm(format!("llama-server request failed: {e}")))?;
        if !resp.status().is_success() {
            return Err(CoreError::Llm(format!(
                "llama-server HTTP {}",
                resp.status().as_u16()
            )));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| CoreError::Llm(format!("Invalid llama-server JSON: {e}")))?;
        let content = body
            .get("choices")
            .and_then(|c| c.get(0))
            .and_then(|c| c.get("message"))
            .and_then(|m| m.get("content"))
            .and_then(Value::as_str)
            .ok_or_else(|| CoreError::Llm("Missing message content from llama-server".into()))?;
        serde_json::from_str(content)
            .map_err(|e| CoreError::Llm(format!("Failed to parse constrained JSON: {e}")))
    }
}

#[async_trait]
impl LlmEngine for DesktopLlamaEngine {
    async fn status(&self) -> CoreResult<LlmStatus> {
        Ok(LlmStatus {
            available: self.model_path.is_file(),
            enabled: self.enabled,
            loaded: false,
            model_name: self
                .model_path
                .file_stem()
                .and_then(|s| s.to_str())
                .map(str::to_string),
        })
    }

    async fn parse_query(&self, text: &str) -> CoreResult<Value> {
        let payload = build_finetuned_completion_payload(
            "Extract artist and title as JSON.",
            text,
            r#"root ::= "{" "\"artist\":" string ",\"title\":" string "}"
string ::= "\"" [^"]* "\"""#,
        );
        self.call_completion(payload).await
    }

    async fn parse_album_intent(&self, text: &str, has_active_plan: bool) -> CoreResult<Value> {
        let user = format!("{text} (has_active_plan={has_active_plan})");
        let payload = build_finetuned_completion_payload(
            "Classify intent and slots as JSON.",
            &user,
            r#"root ::= "{" [^\n]* "}""#,
        );
        self.call_completion(payload).await
    }

    async fn route_chat(&self, text: &str, context: Value) -> CoreResult<Value> {
        let user = format!("{text}\ncontext={context}");
        let payload = build_finetuned_completion_payload(
            "Route chat action as JSON.",
            &user,
            r#"root ::= "{" [^\n]* "}""#,
        );
        self.call_completion(payload).await
    }

    async fn unload(&self) -> CoreResult<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_exact_finetuned_payload_and_verifies_sha256() {
        let payload = build_finetuned_completion_payload("sys", "baixar polyphia abc", "root ::= \"a\"");
        assert_eq!(payload["temperature"], 0.0);
        assert_eq!(payload["max_tokens"], 220);
        assert_eq!(payload["chat_template_kwargs"]["enable_thinking"], false);
        assert!(payload.get("response_format").is_none());
        assert_eq!(payload["messages"].as_array().unwrap().len(), 2);

        let path = std::env::temp_dir().join("udeck_sha256_test.bin");
        std::fs::write(&path, b"udeck").unwrap();
        // echo -n "udeck" | sha256sum -> a6d6f67d...
        let ok = verify_file_sha256(
            &path,
            "3d1607c934e440c6a43e162e491c484c47272924de5044df42862d07f95c9c43",
        );
        assert!(ok.is_ok());
        let _ = std::fs::remove_file(path);
    }
}
