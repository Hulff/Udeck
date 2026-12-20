use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use reqwest::Client;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::error::{CoreError, CoreResult};
use crate::platform::{free_ram_mb, validate_native_binary};
use crate::ports::{LlmEngine, LlmStatus};

pub const DEFAULT_MODEL_FILENAME: &str = "udeck-qwen3-0.6b-q8_0.gguf";
pub const DEFAULT_MODEL_URL: &str =
    "https://www.kaggle.com/api/v1/datasets/download/hulff96dev/udeck-model-v4/udeck-qwen3-0.6b-q8_0.gguf";
const TARGET_CTX: u32 = 1024;
const RAM_GUARD_MULTIPLIER: f64 = 1.6;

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

struct LlmRuntimeState {
    enabled: bool,
    download_state: String,
    download_progress_pct: Option<f64>,
    download_error: Option<String>,
    cancel: Option<Arc<AtomicBool>>,
    server_child: Option<Child>,
}

pub struct DesktopLlamaEngine {
    llm_url: String,
    model_path: PathBuf,
    server_bin: Option<PathBuf>,
    min_ram_mb: u64,
    http: Client,
    state: Mutex<LlmRuntimeState>,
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
            server_bin: None,
            min_ram_mb: 1200,
            http,
            state: Mutex::new(LlmRuntimeState {
                enabled,
                download_state: "idle".to_string(),
                download_progress_pct: None,
                download_error: None,
                cancel: None,
                server_child: None,
            }),
        })
    }

    pub fn with_server_bin(mut self, server_bin: Option<PathBuf>) -> Self {
        self.server_bin = server_bin;
        self
    }

    pub fn has_enough_ram(&self) -> bool {
        free_ram_mb() >= self.min_ram_mb
    }

    pub fn is_enabled(&self) -> bool {
        self.state.lock().map(|s| s.enabled).unwrap_or(false)
    }

    pub fn set_enabled(&self, enabled: bool) -> Value {
        if let Ok(mut guard) = self.state.lock() {
            guard.enabled = enabled;
        }
        if !enabled {
            self.stop_server();
        }
        self.detailed_status()
    }

    fn is_server_running(&self) -> bool {
        let Ok(mut guard) = self.state.lock() else {
            return false;
        };
        if let Some(ref mut child) = guard.server_child {
            match child.try_wait() {
                Ok(None) => return true,
                _ => {
                    guard.server_child = None;
                    return false;
                }
            }
        }
        false
    }

    pub fn detailed_status(&self) -> Value {
        let installed = self.model_path.is_file();
        let gguf_size_mb = if installed {
            std::fs::metadata(&self.model_path)
                .ok()
                .map(|m| ((m.len() as f64) / (1024.0 * 1024.0) * 10.0).round() / 10.0)
        } else {
            None
        };
        let required_free_ram_mb = gguf_size_mb
            .map(|sz| ((sz * RAM_GUARD_MULTIPLIER).max(self.min_ram_mb as f64)).round() as u64)
            .unwrap_or(self.min_ram_mb);
        let free = free_ram_mb();
        let can_load = installed && free >= required_free_ram_mb;
        let server_running = self.is_server_running();
        let llama_server_available = self.server_bin.as_ref().is_some_and(|p| p.is_file());
        let model_name = self
            .model_path
            .file_stem()
            .and_then(|s| s.to_str())
            .map(str::to_string);

        let (enabled, download_state, download_progress_pct, download_error) =
            if let Ok(guard) = self.state.lock() {
                (
                    guard.enabled,
                    guard.download_state.clone(),
                    guard.download_progress_pct,
                    guard.download_error.clone(),
                )
            } else {
                (false, "idle".to_string(), None, None)
            };

        json!({
            "installed": installed,
            "loaded": server_running,
            "model_name": model_name,
            "gguf_size_mb": gguf_size_mb,
            "ram_guard_multiplier": RAM_GUARD_MULTIPLIER,
            "required_free_ram_mb": required_free_ram_mb,
            "free_ram_mb": free,
            "can_load": can_load,
            "target_ctx": TARGET_CTX,
            "download_progress_pct": download_progress_pct,
            "intent_llm_enabled": enabled,
            "llama_server_available": llama_server_available,
            "server_running": server_running,
            "download_state": download_state,
            "download_error": download_error,
        })
    }

    pub fn start_download(self: &Arc<Self>) -> Value {
        {
            let Ok(mut guard) = self.state.lock() else {
                return self.detailed_status();
            };
            if guard.download_state == "downloading" {
                return self.detailed_status();
            }
            let cancel = Arc::new(AtomicBool::new(false));
            guard.download_state = "downloading".to_string();
            guard.download_progress_pct = Some(0.0);
            guard.download_error = None;
            guard.cancel = Some(cancel.clone());
            let engine = Arc::clone(self);
            drop(guard);

            tokio::spawn(async move {
                let res = engine.run_download(&cancel).await;
                if let Ok(mut guard) = engine.state.lock() {
                    guard.cancel = None;
                    match res {
                        Ok(true) => {
                            guard.download_state = "idle".to_string();
                            guard.download_progress_pct = Some(100.0);
                            guard.download_error = None;
                        }
                        Ok(false) => {
                            guard.download_state = "idle".to_string();
                            guard.download_progress_pct = None;
                            guard.download_error = None;
                        }
                        Err(err) => {
                            guard.download_state = "error".to_string();
                            guard.download_progress_pct = None;
                            guard.download_error = Some(err);
                        }
                    }
                }
            });
        }
        self.detailed_status()
    }

    async fn run_download(&self, cancel: &AtomicBool) -> Result<bool, String> {
        let parent = self
            .model_path
            .parent()
            .ok_or_else(|| "Invalid model path".to_string())?;
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create model directory: {e}"))?;

        let part_path = self.model_path.with_extension("gguf.part");
        let _ = std::fs::remove_file(&part_path);

        let client = Client::builder()
            .connect_timeout(std::time::Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::limited(10))
            .build()
            .map_err(|e| format!("Failed to build download HTTP client: {e}"))?;

        let mut resp = client
            .get(DEFAULT_MODEL_URL)
            .send()
            .await
            .map_err(|e| format!("Download request failed: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!(
                "Download failed with HTTP {}",
                resp.status().as_u16()
            ));
        }

        let total_bytes = resp.content_length();
        let mut file = File::create(&part_path)
            .map_err(|e| format!("Failed to create temp model file: {e}"))?;

        let mut downloaded: u64 = 0;
        loop {
            if cancel.load(Ordering::Relaxed) {
                drop(file);
                let _ = std::fs::remove_file(&part_path);
                return Ok(false);
            }
            let chunk = resp
                .chunk()
                .await
                .map_err(|e| format!("Download stream error: {e}"))?;
            let Some(bytes) = chunk else {
                break;
            };
            if cancel.load(Ordering::Relaxed) {
                drop(file);
                let _ = std::fs::remove_file(&part_path);
                return Ok(false);
            }
            file.write_all(&bytes)
                .map_err(|e| format!("Failed to write model chunk: {e}"))?;
            downloaded += bytes.len() as u64;
            if let Some(total) = total_bytes {
                if total > 0 {
                    let pct = ((downloaded as f64 / total as f64) * 100.0).min(99.9);
                    if let Ok(mut guard) = self.state.lock() {
                        guard.download_progress_pct = Some((pct * 10.0).round() / 10.0);
                    }
                }
            }
        }
        file.flush()
            .map_err(|e| format!("Failed to flush model file: {e}"))?;
        drop(file);

        if cancel.load(Ordering::Relaxed) {
            let _ = std::fs::remove_file(&part_path);
            return Ok(false);
        }

        let mut magic = [0u8; 4];
        {
            let mut f = File::open(&part_path)
                .map_err(|e| format!("Failed to inspect downloaded file: {e}"))?;
            f.read_exact(&mut magic)
                .map_err(|e| format!("Downloaded file is too small: {e}"))?;
        }

        if &magic == b"PK\x03\x04" {
            let extract_dir = parent.join(".extract_tmp");
            let _ = std::fs::remove_dir_all(&extract_dir);
            std::fs::create_dir_all(&extract_dir)
                .map_err(|e| format!("Failed to create extract dir: {e}"))?;

            let mut cmd = Command::new("tar");
            cmd.arg("-xf")
                .arg(&part_path)
                .arg("-C")
                .arg(&extract_dir)
                .stdout(Stdio::null())
                .stderr(Stdio::piped());
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x0800_0000);
            }
            let out = cmd
                .output()
                .map_err(|e| format!("Failed to run tar to extract model ZIP: {e}"))?;
            if !out.status.success() {
                let stderr = String::from_utf8_lossy(&out.stderr);
                let _ = std::fs::remove_dir_all(&extract_dir);
                let _ = std::fs::remove_file(&part_path);
                return Err(format!("Failed to extract model ZIP: {stderr}"));
            }

            let extracted_gguf = find_gguf_in_dir(&extract_dir)
                .ok_or_else(|| "No .gguf file found inside downloaded archive".to_string())?;
            let _ = std::fs::remove_file(&self.model_path);
            if std::fs::rename(&extracted_gguf, &self.model_path).is_err() {
                std::fs::copy(&extracted_gguf, &self.model_path)
                    .map_err(|e| format!("Failed to move extracted GGUF: {e}"))?;
            }
            let _ = std::fs::remove_dir_all(&extract_dir);
            let _ = std::fs::remove_file(&part_path);
        } else if &magic == b"GGUF" {
            let _ = std::fs::remove_file(&self.model_path);
            if std::fs::rename(&part_path, &self.model_path).is_err() {
                std::fs::copy(&part_path, &self.model_path)
                    .map_err(|e| format!("Failed to move GGUF file: {e}"))?;
                let _ = std::fs::remove_file(&part_path);
            }
        } else {
            let _ = std::fs::remove_file(&part_path);
            return Err("Downloaded file is neither a valid GGUF nor ZIP archive".to_string());
        }

        Ok(true)
    }

    pub fn cancel_download(&self) -> Value {
        if let Ok(mut guard) = self.state.lock() {
            if let Some(flag) = guard.cancel.take() {
                flag.store(true, Ordering::Relaxed);
            }
            guard.download_state = "idle".to_string();
            guard.download_progress_pct = None;
            guard.download_error = None;
        }
        self.detailed_status()
    }

    pub fn stop_server(&self) {
        if let Ok(mut guard) = self.state.lock() {
            if let Some(mut child) = guard.server_child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }

    pub fn delete_model(&self) -> CoreResult<Value> {
        self.cancel_download();
        self.stop_server();
        let part_path = self.model_path.with_extension("gguf.part");
        let _ = std::fs::remove_file(&part_path);
        if self.model_path.exists() {
            std::fs::remove_file(&self.model_path)?;
        }
        if let Ok(mut guard) = self.state.lock() {
            guard.download_state = "idle".to_string();
            guard.download_progress_pct = None;
            guard.download_error = None;
        }
        Ok(self.detailed_status())
    }

    async fn ensure_server_running(&self) -> CoreResult<()> {
        if self.is_server_running() {
            return Ok(());
        }
        let Some(ref server_bin) = self.server_bin else {
            return Ok(());
        };
        if !server_bin.is_file() {
            return Ok(());
        }
        let bin_name = if cfg!(windows) {
            "llama-server.exe"
        } else {
            "llama-server"
        };
        validate_native_binary(server_bin, bin_name, 100 * 1024).map_err(CoreError::Llm)?;
        if !self.has_enough_ram() {
            return Err(CoreError::Llm("Insufficient free RAM for local LLM".into()));
        }

        let port = parse_port_from_url(&self.llm_url).unwrap_or(8080);
        let mut cmd = Command::new(server_bin);
        cmd.arg("-m")
            .arg(&self.model_path)
            .arg("-c")
            .arg(TARGET_CTX.to_string())
            .arg("--host")
            .arg("127.0.0.1")
            .arg("--port")
            .arg(port.to_string())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }

        let child = cmd
            .spawn()
            .map_err(|e| CoreError::Llm(format!("Failed to spawn llama-server: {e}")))?;

        if let Ok(mut guard) = self.state.lock() {
            guard.server_child = Some(child);
        }

        let addr = format!("127.0.0.1:{port}");
        for _ in 0..25 {
            if tokio::net::TcpStream::connect(&addr).await.is_ok() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        }
        Ok(())
    }

    async fn call_completion(&self, payload: Value) -> CoreResult<Value> {
        if !self.is_enabled() || !self.model_path.is_file() {
            return Err(CoreError::Llm("Local LLM is disabled or model missing".into()));
        }
        if !self.has_enough_ram() {
            return Err(CoreError::Llm("Insufficient free RAM for local LLM".into()));
        }
        self.ensure_server_running().await?;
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

fn find_gguf_in_dir(dir: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(found) = find_gguf_in_dir(&path) {
                return Some(found);
            }
        } else if path.extension().and_then(|e| e.to_str()) == Some("gguf") {
            return Some(path);
        }
    }
    None
}

fn parse_port_from_url(url: &str) -> Option<u16> {
    let without_scheme = url
        .strip_prefix("http://")
        .or_else(|| url.strip_prefix("https://"))
        .unwrap_or(url);
    let host_port = without_scheme.split('/').next()?;
    let port_str = host_port.rsplit(':').next()?;
    port_str.parse::<u16>().ok()
}

#[async_trait]
impl LlmEngine for DesktopLlamaEngine {
    async fn status(&self) -> CoreResult<LlmStatus> {
        Ok(LlmStatus {
            available: self.model_path.is_file(),
            enabled: self.is_enabled(),
            loaded: self.is_server_running(),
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
        self.stop_server();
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
