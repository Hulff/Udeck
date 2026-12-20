use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use async_trait::async_trait;
use serde_json::Value;
use tokio::process::Command;
use uuid::Uuid;

use crate::error::{CoreError, CoreResult};
use crate::platform::validate_native_binary;
use crate::ports::{DownloadFormat, DownloadProgress, DownloadRequest, Downloader, SearchCandidate};

const MIN_NATIVE_BINARY_BYTES: u64 = 100 * 1024;

pub struct DesktopYtdlpDownloader {
    ytdlp_dir: PathBuf,
    bundled_ytdlp: Option<PathBuf>,
    bundled_ffmpeg: Option<PathBuf>,
    js_runtime_arg: Option<String>,
    /// Ephemeral in-memory map: candidate_id -> source_url (NEVER persisted to DB/events/logs).
    ephemeral_urls: Mutex<HashMap<String, String>>,
}

impl DesktopYtdlpDownloader {
    pub fn new(
        ytdlp_dir: PathBuf,
        bundled_ytdlp: Option<PathBuf>,
        js_runtime_arg: Option<String>,
    ) -> Self {
        Self {
            ytdlp_dir,
            bundled_ytdlp,
            bundled_ffmpeg: None,
            js_runtime_arg,
            ephemeral_urls: Mutex::new(HashMap::new()),
        }
    }

    pub fn with_ffmpeg(mut self, bundled_ffmpeg: Option<PathBuf>) -> Self {
        self.bundled_ffmpeg = bundled_ffmpeg;
        self
    }

    pub fn resolve_ytdlp_bin(&self) -> PathBuf {
        let exe_name = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
        let writable = self.ytdlp_dir.join(exe_name);
        if writable.is_file() {
            return writable;
        }
        if let Some(ref bundled) = self.bundled_ytdlp {
            if bundled.is_file() {
                return bundled.clone();
            }
        }
        PathBuf::from(exe_name)
    }

    fn apply_no_window(cmd: &mut Command) {
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        #[cfg(not(windows))]
        let _ = cmd;
    }

    fn base_command(&self) -> Command {
        let mut cmd = Command::new(self.resolve_ytdlp_bin());
        Self::apply_no_window(&mut cmd);
        cmd.arg("--no-warnings");
        if let Some(ref rt) = self.js_runtime_arg {
            if !rt.trim().is_empty() {
                cmd.args(["--js-runtimes", rt]);
            }
        }
        if let Some(ref ff) = self.bundled_ffmpeg {
            if ff.is_file() {
                if let Some(parent) = ff.parent() {
                    cmd.args(["--ffmpeg-location", &parent.to_string_lossy()]);
                }
            }
        }
        cmd
    }

    fn validate_runtime_binaries(&self) -> CoreResult<()> {
        let ytdlp_bin = self.resolve_ytdlp_bin();
        if ytdlp_bin.is_file() || ytdlp_bin.is_absolute() {
            let name = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
            validate_native_binary(&ytdlp_bin, name, MIN_NATIVE_BINARY_BYTES)
                .map_err(CoreError::Download)?;
        }
        if let Some(ref rt) = self.js_runtime_arg {
            if let Some(qjs_path) = rt.trim().strip_prefix("quickjs:") {
                let qjs = Path::new(qjs_path);
                let name = if cfg!(windows) { "qjs.exe" } else { "qjs" };
                validate_native_binary(qjs, name, MIN_NATIVE_BINARY_BYTES)
                    .map_err(CoreError::Download)?;
            }
        }
        Ok(())
    }

    pub fn register_ephemeral_candidate(&self, source_url: String) -> String {
        let id = Uuid::new_v4().simple().to_string();
        if let Ok(mut map) = self.ephemeral_urls.lock() {
            map.insert(id.clone(), source_url);
        }
        id
    }

    pub fn resolve_ephemeral_url(&self, candidate_id: &str) -> CoreResult<String> {
        let guard = self
            .ephemeral_urls
            .lock()
            .map_err(|_| CoreError::Download("Candidate cache poisoned".into()))?;
        guard
            .get(candidate_id)
            .cloned()
            .ok_or_else(|| CoreError::Download("Candidato expirado ou inválido.".into()))
    }
}

#[async_trait]
impl Downloader for DesktopYtdlpDownloader {
    async fn search(&self, query: &str, limit: usize) -> CoreResult<Vec<SearchCandidate>> {
        self.validate_runtime_binaries()?;
        let bounded = limit.clamp(1, 10);
        let search_expr = format!("ytsearch{bounded}:{query}");
        let mut cmd = self.base_command();
        cmd.args(["--dump-single-json", "--skip-download", &search_expr]);
        let output = cmd
            .output()
            .await
            .map_err(|e| CoreError::Download(format!("yt-dlp search failed to start: {e}")))?;

        if !output.status.success() {
            let stderr_tail = String::from_utf8_lossy(&output.stderr)
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .map(str::trim)
                .unwrap_or("")
                .to_string();
            let detail = if stderr_tail.is_empty() {
                format!("yt-dlp search exited with {}", output.status)
            } else {
                format!("yt-dlp search exited with {}: {stderr_tail}", output.status)
            };
            return Err(CoreError::Download(detail));
        }

        let json: Value = serde_json::from_slice(&output.stdout)
            .map_err(|e| CoreError::Download(format!("Invalid yt-dlp JSON: {e}")))?;
        let entries = json
            .get("entries")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let mut candidates = Vec::with_capacity(entries.len());
        for entry in entries {
            let Some(webpage_url) = entry.get("webpage_url").and_then(Value::as_str) else {
                continue;
            };
            let title = entry
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("Unknown")
                .to_string();
            let artist = entry
                .get("artist")
                .or_else(|| entry.get("uploader"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let duration_sec = entry
                .get("duration")
                .and_then(Value::as_f64)
                .map(|d| d.round() as u32);
            let candidate_id = self.register_ephemeral_candidate(webpage_url.to_string());
            candidates.push(SearchCandidate {
                candidate_id,
                title,
                artist,
                duration_sec,
            });
        }
        Ok(candidates)
    }

    async fn download(&self, request: DownloadRequest) -> CoreResult<DownloadProgress> {
        self.validate_runtime_binaries()?;
        let source_url = self.resolve_ephemeral_url(&request.candidate_id)?;
        let out_dir = Path::new(&request.output_dir);
        std::fs::create_dir_all(out_dir)?;

        let fmt_str = match request.format {
            DownloadFormat::M4a => "m4a",
            DownloadFormat::Opus => "opus",
            DownloadFormat::Mp3 => "mp3",
        };
        let template = out_dir.join("%(title)s.%(ext)s");
        let mut cmd = self.base_command();
        cmd.args([
            "-x",
            "--audio-format",
            fmt_str,
            "--add-metadata",
            "--embed-thumbnail",
            "--no-playlist",
            "--print",
            "after_move:filepath",
            "-o",
            template.to_str().unwrap_or("%(title)s.%(ext)s"),
            &source_url,
        ]);

        let output = cmd
            .output()
            .await
            .map_err(|e| CoreError::Download(format!("yt-dlp download failed to start: {e}")))?;

        if !output.status.success() {
            return Err(CoreError::Download(format!(
                "yt-dlp download exited with {}",
                output.status
            )));
        }

        let printed_path = String::from_utf8_lossy(&output.stdout)
            .lines()
            .last()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        Ok(DownloadProgress {
            job_id: request.job_id.unwrap_or_else(|| Uuid::new_v4().simple().to_string()),
            stage: "completed".to_string(),
            percent: Some(100.0),
            output_path: printed_path,
        })
    }

    async fn preview_audio(&self, candidate_id: &str) -> CoreResult<Vec<u8>> {
        self.validate_runtime_binaries()?;
        let source_url = self.resolve_ephemeral_url(candidate_id)?;
        let mut cmd = self.base_command();
        cmd.args(["-f", "bestaudio", "-o", "-", &source_url]);
        let output = cmd
            .output()
            .await
            .map_err(|e| CoreError::Download(format!("yt-dlp preview failed: {e}")))?;
        if !output.status.success() {
            return Err(CoreError::Download("Failed to stream preview audio".into()));
        }
        Ok(output.stdout)
    }

    async fn update_runtime(&self) -> CoreResult<String> {
        let target = self.resolve_ytdlp_bin();
        if let Some(bundled) = &self.bundled_ytdlp {
            let exe_name = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
            let writable = self.ytdlp_dir.join(exe_name);
            if !writable.exists() && bundled.is_file() {
                std::fs::create_dir_all(&self.ytdlp_dir)?;
                std::fs::copy(bundled, &writable)?;
            }
        }
        let mut cmd = Command::new(&target);
        Self::apply_no_window(&mut cmd);
        cmd.arg("-U");
        let output = cmd
            .output()
            .await
            .map_err(|e| CoreError::Download(format!("yt-dlp update failed: {e}")))?;
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_writable_ytdlp_before_bundled_and_keeps_urls_ephemeral() {
        let dir = std::env::temp_dir().join("udeck_ytdlp_test");
        let _ = std::fs::remove_dir_all(&dir);
        let ytdlp_dir = dir.join("yt-dlp");
        std::fs::create_dir_all(&ytdlp_dir).unwrap();
        let bundled = dir.join("bundled-yt-dlp");
        std::fs::write(&bundled, b"bundled").unwrap();

        let dl = DesktopYtdlpDownloader::new(ytdlp_dir.clone(), Some(bundled.clone()), None);
        assert_eq!(dl.resolve_ytdlp_bin(), bundled);

        let exe_name = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
        let writable = ytdlp_dir.join(exe_name);
        std::fs::write(&writable, b"updated").unwrap();
        assert_eq!(dl.resolve_ytdlp_bin(), writable);

        let cid = dl.register_ephemeral_candidate("https://youtube.com/watch?v=Mtd24QIBJ5Y".into());
        assert_eq!(
            dl.resolve_ephemeral_url(&cid).unwrap(),
            "https://youtube.com/watch?v=Mtd24QIBJ5Y"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
