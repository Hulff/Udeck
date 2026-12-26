use std::fs::File;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use reqwest::Client;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::config::DEFAULT_LLM_IDLE_UNLOAD_SEC;
use crate::error::{CoreError, CoreResult};
use crate::platform::{free_ram_mb, validate_native_binary};
use crate::ports::{LlmEngine, LlmStatus};

pub const DEFAULT_MODEL_FILENAME: &str = "udeck-qwen3-0.6b-q8_0.gguf";
pub const DEFAULT_MODEL_URL: &str =
    "https://www.kaggle.com/api/v1/datasets/download/hulff96dev/udeck-model-v4/udeck-qwen3-0.6b-q8_0.gguf";
/// Pinned SHA-256 of `udeck-qwen3-0.6b-q8_0.gguf` (639,446,880 bytes; MD5 `60689ed15d94ffc43329f6c040c8efa7`
/// matching the Kaggle dataset `etag` / `x-goog-hash: md5=YGie0V2U/8QzKfbAQMjvpw==` header).
pub const DEFAULT_MODEL_SHA256: &str =
    "cc1bc5791c35b6744fad6939f043be25dc80925ee630e356e93d8adbf5c2af95";
const TARGET_CTX: u32 = 1024;
const RAM_GUARD_MULTIPLIER: f64 = 1.6;

pub fn verify_file_sha256(path: &Path, expected_hex: &str) -> CoreResult<bool> {
    let expected = expected_hex.trim();
    if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(CoreError::Llm(format!(
            "Invalid expected SHA-256 hex digest: {expected}"
        )));
    }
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
    Ok(digest.eq_ignore_ascii_case(expected))
}

/// Verify a downloaded file against `expected_hex`; deletes the file and returns `Err` on mismatch or error.
pub fn verify_downloaded_file_sha256(path: &Path, expected_hex: &str) -> Result<(), String> {
    match verify_file_sha256(path, expected_hex) {
        Ok(true) => Ok(()),
        Ok(false) => {
            let _ = std::fs::remove_file(path);
            Err(format!(
                "SHA-256 mismatch for downloaded file {}",
                path.display()
            ))
        }
        Err(err) => {
            let _ = std::fs::remove_file(path);
            Err(format!(
                "SHA-256 verification failed for {}: {err}",
                path.display()
            ))
        }
    }
}

pub fn is_unsafe_archive_entry(entry: &str) -> bool {
    if entry.is_empty() || entry.contains('\0') {
        return true;
    }
    let normalized = entry.replace('\\', "/");
    if normalized.starts_with('/') {
        return true;
    }
    let bytes = normalized.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return true;
    }
    Path::new(&normalized).components().any(|c| {
        matches!(
            c,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        )
    })
}

fn configure_hidden_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

fn is_safe_relative_symlink(entry: &str, target: &str) -> bool {
    if target.is_empty() || target.contains('\0') {
        return false;
    }
    let norm_target = target.replace('\\', "/");
    if norm_target.starts_with('/') {
        return false;
    }
    let bytes = norm_target.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return false;
    }

    let norm_entry = entry.replace('\\', "/");
    let mut stack: Vec<&str> = Vec::new();
    let entry_segments: Vec<&str> = norm_entry
        .split('/')
        .filter(|s| !s.is_empty() && *s != ".")
        .collect();
    // Resolve relative to the symlink's parent directory.
    if entry_segments.len() > 1 {
        for seg in &entry_segments[..entry_segments.len() - 1] {
            if *seg == ".." {
                if stack.pop().is_none() {
                    return false;
                }
            } else {
                stack.push(seg);
            }
        }
    }
    for seg in norm_target.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            if stack.pop().is_none() {
                return false;
            }
        } else {
            stack.push(seg);
        }
    }
    !stack.is_empty()
}

/// Validate archive entries before extraction: rejects `..`, absolute paths, Windows drive prefixes,
/// hardlinks, and symlinks that escape the extraction directory. Allows safe internal relative symlinks.
pub fn validate_archive_entries_safe(archive_path: &Path, extract_dir: &Path) -> Result<(), String> {
    let mut t_cmd = Command::new("tar");
    t_cmd
        .arg("-tf")
        .arg(archive_path)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    configure_hidden_window(&mut t_cmd);
    let t_out = t_cmd
        .output()
        .map_err(|e| format!("Failed to list archive paths with tar -tf: {e}"))?;
    if !t_out.status.success() {
        let stderr = String::from_utf8_lossy(&t_out.stderr);
        return Err(format!("Failed to list archive paths: {stderr}"));
    }
    let t_stdout = String::from_utf8_lossy(&t_out.stdout);
    let base = std::fs::canonicalize(extract_dir)
        .unwrap_or_else(|_| extract_dir.to_path_buf());
    let mut entries = Vec::new();
    for raw_line in t_stdout.lines() {
        let entry = raw_line.trim();
        if entry.is_empty() {
            continue;
        }
        if is_unsafe_archive_entry(entry) {
            return Err(format!(
                "Unsafe archive entry path rejected in {}: {entry}",
                archive_path.display()
            ));
        }
        let candidate = base.join(entry);
        if !candidate.starts_with(&base) {
            return Err(format!(
                "Archive entry escapes destination directory: {entry}"
            ));
        }
        entries.push(entry);
    }

    let mut tv_cmd = Command::new("tar");
    tv_cmd
        .arg("-tvf")
        .arg(archive_path)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    configure_hidden_window(&mut tv_cmd);
    let tv_out = tv_cmd
        .output()
        .map_err(|e| format!("Failed to inspect archive entries with tar -tvf: {e}"))?;
    if !tv_out.status.success() {
        let stderr = String::from_utf8_lossy(&tv_out.stderr);
        return Err(format!("Failed to list archive metadata: {stderr}"));
    }
    let tv_stdout = String::from_utf8_lossy(&tv_out.stdout);
    let verbose_lines: Vec<&str> = tv_stdout
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    for (i, line) in verbose_lines.iter().enumerate() {
        let first = line.as_bytes()[0];
        if first == b'h' {
            return Err(format!(
                "Unsafe link entry rejected in archive {}: {line}",
                archive_path.display()
            ));
        }
        if first == b'l' {
            let Some(entry) = (verbose_lines.len() == entries.len()).then_some(()).and_then(|()| entries.get(i)) else {
                return Err(format!(
                    "Unsafe link entry rejected in archive {}: {line}",
                    archive_path.display()
                ));
            };
            let needle = format!("{entry} -> ");
            let Some(idx) = line.find(&needle) else {
                return Err(format!(
                    "Unsafe link entry rejected in archive {}: {line}",
                    archive_path.display()
                ));
            };
            let target = &line[idx + needle.len()..];
            if !is_safe_relative_symlink(entry, target) {
                return Err(format!(
                    "Unsafe link entry rejected in archive {}: {line}",
                    archive_path.display()
                ));
            }
        }
    }
    Ok(())
}

fn assert_extracted_tree_within_dir(base: &Path, current: &Path) -> Result<(), String> {
    let entries = std::fs::read_dir(current)
        .map_err(|e| format!("Failed to inspect extracted directory {}: {e}", current.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("Failed to read extracted entry: {e}"))?;
        let path = entry.path();
        let meta = std::fs::symlink_metadata(&path)
            .map_err(|e| format!("Failed to stat extracted entry {}: {e}", path.display()))?;
        let resolved = std::fs::canonicalize(&path).map_err(|e| {
            format!(
                "Failed to canonicalize extracted entry {}: {e}",
                path.display()
            )
        })?;
        if !resolved.starts_with(base) {
            return Err(format!(
                "Extracted entry escapes destination directory: {} -> {}",
                path.display(),
                resolved.display()
            ));
        }
        if meta.file_type().is_dir() {
            assert_extracted_tree_within_dir(base, &path)?;
        }
    }
    Ok(())
}

pub fn extract_archive_safely(archive_path: &Path, extract_dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(extract_dir)
        .map_err(|e| format!("Failed to create extract dir: {e}"))?;
    validate_archive_entries_safe(archive_path, extract_dir)?;

    let mut cmd = Command::new("tar");
    cmd.arg("-xf")
        .arg(archive_path)
        .arg("-C")
        .arg(extract_dir)
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    configure_hidden_window(&mut cmd);
    let out = cmd
        .output()
        .map_err(|e| format!("Failed to run tar to extract archive: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("Failed to extract archive: {stderr}"));
    }

    let base = std::fs::canonicalize(extract_dir)
        .map_err(|e| format!("Failed to canonicalize extract dir: {e}"))?;
    assert_extracted_tree_within_dir(&base, &base)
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
    last_used: Option<Instant>,
    active_port: Option<u16>,
}

pub struct DesktopLlamaEngine {
    llm_url: String,
    model_path: PathBuf,
    server_bin: Option<PathBuf>,
    expected_model_sha256: String,
    min_ram_mb: u64,
    idle_unload_sec: u64,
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
            expected_model_sha256: std::env::var("UDECK_MODEL_SHA256")
                .ok()
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| DEFAULT_MODEL_SHA256.to_string()),
            min_ram_mb: 1200,
            idle_unload_sec: DEFAULT_LLM_IDLE_UNLOAD_SEC,
            http,
            state: Mutex::new(LlmRuntimeState {
                enabled,
                download_state: "idle".to_string(),
                download_progress_pct: None,
                download_error: None,
                cancel: None,
                server_child: None,
                last_used: None,
                active_port: None,
            }),
        })
    }

    pub fn with_idle_unload_sec(mut self, secs: u64) -> Self {
        self.idle_unload_sec = secs;
        self
    }

    pub fn idle_unload_sec(&self) -> u64 {
        self.idle_unload_sec
    }

    pub fn active_port(&self) -> Option<u16> {
        self.state.lock().ok().and_then(|s| s.active_port)
    }

    pub fn with_server_bin(mut self, server_bin: Option<PathBuf>) -> Self {
        self.server_bin = server_bin;
        self
    }

    pub fn with_expected_model_sha256(mut self, sha256: Option<String>) -> Self {
        self.expected_model_sha256 = sha256
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| DEFAULT_MODEL_SHA256.to_string());
        self
    }

    pub fn expected_model_sha256(&self) -> &str {
        &self.expected_model_sha256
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

    pub fn is_server_running(&self) -> bool {
        let Ok(mut guard) = self.state.lock() else {
            return false;
        };
        if let Some(ref mut child) = guard.server_child {
            match child.try_wait() {
                Ok(None) => return true,
                _ => {
                    guard.server_child = None;
                    guard.active_port = None;
                    guard.last_used = None;
                    return false;
                }
            }
        }
        false
    }

    fn touch_last_used(&self) {
        if let Ok(mut guard) = self.state.lock() {
            guard.last_used = Some(Instant::now());
        }
    }

    /// Stops `llama-server` if it has been idle for at least `idle_unload_sec` seconds.
    /// Returns `true` if an idle server process was stopped.
    pub fn unload_if_idle(&self) -> bool {
        if self.idle_unload_sec == 0 {
            return false;
        }
        let should_stop = {
            let Ok(mut guard) = self.state.lock() else {
                return false;
            };
            let running = if let Some(ref mut child) = guard.server_child {
                match child.try_wait() {
                    Ok(None) => true,
                    _ => {
                        guard.server_child = None;
                        guard.active_port = None;
                        guard.last_used = None;
                        false
                    }
                }
            } else {
                false
            };
            running
                && guard
                    .last_used
                    .is_some_and(|t| t.elapsed() >= Duration::from_secs(self.idle_unload_sec))
        };
        if should_stop {
            self.stop_server();
            return true;
        }
        false
    }

    /// Calls the local llama-server to parse an intent only when the user explicitly
    /// enabled the LLM and the server process is currently running.
    /// Returns `Ok(None)` otherwise so callers (`intent_parse`) fall back cleanly to rules.
    pub async fn try_parse_intent(
        &self,
        text: &str,
        has_active_plan: bool,
    ) -> CoreResult<Option<Value>> {
        self.unload_if_idle();
        if !self.is_enabled() || !self.is_server_running() {
            return Ok(None);
        }
        self.parse_album_intent(text, has_active_plan)
            .await
            .map(Some)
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
            if let Err(err) = extract_archive_safely(&part_path, &extract_dir) {
                let _ = std::fs::remove_dir_all(&extract_dir);
                let _ = std::fs::remove_file(&part_path);
                return Err(err);
            }

            let extracted_gguf = match find_gguf_in_dir(&extract_dir) {
                Some(path) => path,
                None => {
                    let _ = std::fs::remove_dir_all(&extract_dir);
                    let _ = std::fs::remove_file(&part_path);
                    return Err("No .gguf file found inside downloaded archive".to_string());
                }
            };
            if let Err(err) =
                verify_downloaded_file_sha256(&extracted_gguf, &self.expected_model_sha256)
            {
                let _ = std::fs::remove_dir_all(&extract_dir);
                let _ = std::fs::remove_file(&part_path);
                return Err(err);
            }
            let _ = std::fs::remove_file(&self.model_path);
            if std::fs::rename(&extracted_gguf, &self.model_path).is_err() {
                std::fs::copy(&extracted_gguf, &self.model_path)
                    .map_err(|e| format!("Failed to move extracted GGUF: {e}"))?;
            }
            let _ = std::fs::remove_dir_all(&extract_dir);
            let _ = std::fs::remove_file(&part_path);
        } else if &magic == b"GGUF" {
            verify_downloaded_file_sha256(&part_path, &self.expected_model_sha256)?;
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
            guard.active_port = None;
            guard.last_used = None;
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

        let port = allocate_ephemeral_port()?;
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
            guard.active_port = Some(port);
            guard.last_used = Some(Instant::now());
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
        self.touch_last_used();
        let target_url = resolve_completion_url(&self.llm_url, self.active_port());
        let resp = self
            .http
            .post(&target_url)
            .json(&payload)
            .send()
            .await
            .map_err(|e| CoreError::Llm(format!("llama-server request failed: {e}")))?;
        self.touch_last_used();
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

fn allocate_ephemeral_port() -> CoreResult<u16> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| CoreError::Llm(format!("Failed to bind ephemeral port: {e}")))?;
    listener
        .local_addr()
        .map(|addr| addr.port())
        .map_err(|e| CoreError::Llm(format!("Failed to read ephemeral port: {e}")))
}

fn resolve_completion_url(base_url: &str, active_port: Option<u16>) -> String {
    let Some(port) = active_port else {
        return base_url.to_string();
    };
    let path = base_url
        .strip_prefix("http://")
        .or_else(|| base_url.strip_prefix("https://"))
        .and_then(|rest| rest.find('/').map(|idx| &rest[idx..]))
        .unwrap_or("/v1/chat/completions");
    format!("http://127.0.0.1:{port}{path}")
}

impl Drop for DesktopLlamaEngine {
    fn drop(&mut self) {
        self.stop_server();
    }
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

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("udeck_sha256_test.bin");
        std::fs::write(&path, b"udeck").unwrap();
        let expected_udeck_sha256 =
            "f3d91165be6cf89722e16bf16bffe69d1ee80db75bfcd4bd7a357f6467b7496a";
        let actual_match = verify_file_sha256(&path, expected_udeck_sha256);
        assert!(actual_match.unwrap());
        let mismatch = verify_file_sha256(&path, &"0".repeat(64));
        assert!(!mismatch.unwrap());
    }

    #[test]
    fn default_model_sha256_is_always_enforced() {
        let dir = tempfile::tempdir().unwrap();
        let engine = DesktopLlamaEngine::new(
            "http://127.0.0.1:8080".to_string(),
            dir.path().join("model.gguf"),
            false,
        )
        .unwrap()
        .with_expected_model_sha256(None);
        assert_eq!(engine.expected_model_sha256(), DEFAULT_MODEL_SHA256);

        let fake = dir.path().join("model.gguf.part");
        std::fs::write(&fake, b"GGUFcorrupted").unwrap();
        let err = verify_downloaded_file_sha256(&fake, engine.expected_model_sha256());
        assert!(err.is_err());
        assert!(!fake.exists());
    }

    #[test]
    fn verify_downloaded_file_sha256_removes_file_on_mismatch() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("model.gguf.part");
        std::fs::write(&path, b"corrupted-model").unwrap();

        let err = verify_downloaded_file_sha256(&path, &"f".repeat(64)).unwrap_err();
        assert!(err.contains("mismatch"), "unexpected error: {err}");
        assert!(!path.exists(), "corrupted file must be deleted on mismatch");
    }

    #[test]
    fn is_unsafe_archive_entry_rejects_traversal_and_absolute_paths() {
        assert!(is_unsafe_archive_entry("../escape.gguf"));
        assert!(is_unsafe_archive_entry("sub/../../escape.gguf"));
        assert!(is_unsafe_archive_entry("/etc/passwd"));
        assert!(is_unsafe_archive_entry("C:\\Windows\\System32\\cmd.exe"));
        assert!(is_unsafe_archive_entry("bad\0name.gguf"));
        assert!(!is_unsafe_archive_entry("models/udeck.gguf"));
    }

    #[test]
    fn extract_archive_safely_rejects_tar_slip_and_symlinks() {
        let dir = tempfile::tempdir().unwrap();
        let extract_dir = dir.path().join("extract");
        std::fs::create_dir_all(&extract_dir).unwrap();

        // Tar with '../escape.txt'
        let evil_tar = dir.path().join("evil.tar");
        let status = Command::new("python3")
            .args([
                "-c",
                "import io, tarfile, sys\nwith tarfile.open(sys.argv[1], 'w') as tf:\n  d=b'pwn'\n  i=tarfile.TarInfo('../escape.txt')\n  i.size=len(d)\n  tf.addfile(i, io.BytesIO(d))\n",
                evil_tar.to_str().unwrap(),
            ])
            .status()
            .unwrap();
        assert!(status.success());
        let err = extract_archive_safely(&evil_tar, &extract_dir).unwrap_err();
        assert!(err.to_lowercase().contains("unsafe"), "unexpected err: {err}");
        assert!(!dir.path().join("escape.txt").exists());

        // Tar with symlink escaping extract_dir
        let link_tar = dir.path().join("link.tar");
        let status = Command::new("python3")
            .args([
                "-c",
                "import tarfile, sys\nwith tarfile.open(sys.argv[1], 'w') as tf:\n  i=tarfile.TarInfo('badlink')\n  i.type=tarfile.SYMTYPE\n  i.linkname='../../etc/passwd'\n  tf.addfile(i)\n",
                link_tar.to_str().unwrap(),
            ])
            .status()
            .unwrap();
        assert!(status.success());
        let err = extract_archive_safely(&link_tar, &extract_dir).unwrap_err();
        assert!(err.to_lowercase().contains("link"), "unexpected err: {err}");

        // Tar with absolute symlink
        let abs_link_tar = dir.path().join("abs-link.tar");
        let status = Command::new("python3")
            .args([
                "-c",
                "import tarfile, sys\nwith tarfile.open(sys.argv[1], 'w') as tf:\n  i=tarfile.TarInfo('abslink')\n  i.type=tarfile.SYMTYPE\n  i.linkname='/etc/passwd'\n  tf.addfile(i)\n",
                abs_link_tar.to_str().unwrap(),
            ])
            .status()
            .unwrap();
        assert!(status.success());
        let err = extract_archive_safely(&abs_link_tar, &extract_dir).unwrap_err();
        assert!(err.to_lowercase().contains("link"), "unexpected err: {err}");

        // Tar with safe internal relative symlink (e.g. llama-server libggml.so -> libggml.so.1)
        let rel_link_tar = dir.path().join("rel-link.tar");
        let status = Command::new("python3")
            .args([
                "-c",
                "import io, tarfile, sys\nwith tarfile.open(sys.argv[1], 'w') as tf:\n  d=b'ggml-soname'\n  f=tarfile.TarInfo('llama-b13526/libggml.so.1')\n  f.size=len(d)\n  tf.addfile(f, io.BytesIO(d))\n  l=tarfile.TarInfo('llama-b13526/libggml.so')\n  l.type=tarfile.SYMTYPE\n  l.linkname='libggml.so.1'\n  tf.addfile(l)\n",
                rel_link_tar.to_str().unwrap(),
            ])
            .status()
            .unwrap();
        assert!(status.success());
        extract_archive_safely(&rel_link_tar, &extract_dir).unwrap();
        assert_eq!(
            std::fs::read_to_string(extract_dir.join("llama-b13526/libggml.so")).unwrap(),
            "ggml-soname"
        );

        // Benign tar extracts cleanly
        let good_tar = dir.path().join("good.tar");
        let status = Command::new("python3")
            .args([
                "-c",
                "import io, tarfile, sys\nwith tarfile.open(sys.argv[1], 'w') as tf:\n  d=b'ok'\n  i=tarfile.TarInfo('sub/model.gguf')\n  i.size=len(d)\n  tf.addfile(i, io.BytesIO(d))\n",
                good_tar.to_str().unwrap(),
            ])
            .status()
            .unwrap();
        assert!(status.success());
        extract_archive_safely(&good_tar, &extract_dir).unwrap();
        assert_eq!(
            std::fs::read_to_string(extract_dir.join("sub/model.gguf")).unwrap(),
            "ok"
        );
    }

    #[test]
    fn allocates_ephemeral_port_and_resolves_completion_url() {
        let port = allocate_ephemeral_port().unwrap();
        assert!(port > 0, "ephemeral port must be non-zero");

        let resolved = resolve_completion_url("http://127.0.0.1:8080/v1/chat/completions", Some(port));
        assert_eq!(resolved, format!("http://127.0.0.1:{port}/v1/chat/completions"));

        let fallback = resolve_completion_url("http://127.0.0.1:8080/v1/chat/completions", None);
        assert_eq!(fallback, "http://127.0.0.1:8080/v1/chat/completions");
    }

    #[test]
    fn unload_if_idle_stops_expired_server_and_keeps_recent_one() {
        let dir = tempfile::tempdir().unwrap();
        let engine = DesktopLlamaEngine::new(
            "http://127.0.0.1:8080/v1/chat/completions".to_string(),
            dir.path().join("model.gguf"),
            true,
        )
        .unwrap()
        .with_idle_unload_sec(60);

        let child = Command::new("sleep").arg("60").spawn().unwrap();
        {
            let mut guard = engine.state.lock().unwrap();
            guard.server_child = Some(child);
            guard.active_port = Some(12345);
            guard.last_used = Some(Instant::now());
        }
        assert!(engine.is_server_running());
        assert!(!engine.unload_if_idle(), "recently used server must stay running");
        assert!(engine.is_server_running());

        {
            let mut guard = engine.state.lock().unwrap();
            guard.last_used = Some(Instant::now() - Duration::from_secs(61));
        }
        assert!(engine.unload_if_idle(), "idle server must be stopped");
        assert!(!engine.is_server_running());
        assert_eq!(engine.active_port(), None);
    }

    #[test]
    fn drop_terminates_running_server_child() {
        let dir = tempfile::tempdir().unwrap();
        let child = Command::new("sleep").arg("60").spawn().unwrap();
        let pid = child.id();

        {
            let engine = DesktopLlamaEngine::new(
                "http://127.0.0.1:8080/v1/chat/completions".to_string(),
                dir.path().join("model.gguf"),
                true,
            )
            .unwrap();
            let mut guard = engine.state.lock().unwrap();
            guard.server_child = Some(child);
            guard.active_port = Some(12346);
            guard.last_used = Some(Instant::now());
        }

        // Verify the child process is gone after Drop runs
        #[cfg(unix)]
        {
            let status = Command::new("kill")
                .args(["-0", &pid.to_string()])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .unwrap();
            assert!(!status.success(), "child process {pid} should be terminated on Drop");
        }
    }
}
