use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, OnceLock};

use async_trait::async_trait;
use regex::Regex;
use serde_json::Value;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

use crate::cookies::{
    classify_session_test_result, import_and_save_cookies, normalize_cookie_browser,
    read_cookies_status, CookiesSessionCheckStatus, YtdlpCookiesStatus, COOKIE_TEST_TIMEOUT_SECS,
    COOKIE_TEST_VIDEO_URL,
};
use crate::error::{CoreError, CoreResult};
use crate::platform::validate_native_binary;
use crate::albums::{strip_channel_suffixes, strip_video_suffixes, title_similarity};
use crate::ports::{
    is_topic_channel, is_topic_track, DownloadFormat, DownloadProgress, DownloadProgressEvent,
    DownloadRequest, Downloader, SearchCandidate,
};
use crate::rules::normalize_text;

const MIN_NATIVE_BINARY_BYTES: u64 = 100 * 1024;
pub const COOKIE_EXTRACT_TIMEOUT_SECS: u64 = 25;

struct TempFileGuard(PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

struct TempDirGuard(PathBuf);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn create_private_temp_file(path: &Path) -> CoreResult<TempFileGuard> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let _ = std::fs::remove_file(path);
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let file = opts.open(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = file.set_permissions(std::fs::Permissions::from_mode(0o600));
    }
    drop(file);
    Ok(TempFileGuard(path.to_path_buf()))
}

pub fn build_test_cookies_args(staged_cookies: &Path) -> Vec<String> {
    vec![
        "--skip-download".to_string(),
        "--no-playlist".to_string(),
        "--cookies".to_string(),
        staged_cookies.to_string_lossy().into_owned(),
        COOKIE_TEST_VIDEO_URL.to_string(),
    ]
}

pub fn build_extract_browser_cookies_args(
    browser: &str,
    out_path: &Path,
) -> CoreResult<Vec<String>> {
    let canonical = normalize_cookie_browser(browser).map_err(CoreError::Download)?;
    Ok(vec![
        "--cookies-from-browser".to_string(),
        canonical.to_string(),
        "--cookies".to_string(),
        out_path.to_string_lossy().into_owned(),
        "--skip-download".to_string(),
        "https://www.youtube.com/robots.txt".to_string(),
    ])
}

pub fn move_staged_file_to_dir(staged: &Path, out_dir: &Path) -> CoreResult<PathBuf> {
    if !staged.is_file() {
        return Err(CoreError::Download(format!(
            "Arquivo temporário baixado não encontrado: {}",
            staged.display()
        )));
    }
    let file_name = staged
        .file_name()
        .ok_or_else(|| CoreError::Download("Nome de arquivo inválido após download".into()))?;
    std::fs::create_dir_all(out_dir)?;
    let dest = out_dir.join(file_name);
    if std::fs::rename(staged, &dest).is_ok() {
        return Ok(dest);
    }
    // Cross-device fallback: copy into temp file inside out_dir, then atomic rename.
    let tmp_dest = out_dir.join(format!(".udeck_tmp_{}", Uuid::new_v4().simple()));
    if let Err(err) = std::fs::copy(staged, &tmp_dest) {
        let _ = std::fs::remove_file(&tmp_dest);
        return Err(CoreError::Io(err));
    }
    if let Err(err) = std::fs::rename(&tmp_dest, &dest) {
        let _ = std::fs::remove_file(&tmp_dest);
        return Err(CoreError::Io(err));
    }
    let _ = std::fs::remove_file(staged);
    Ok(dest)
}

pub const YTDLP_OUTPUT_PREFIX: &str = "UDECK_OUTPUT_PATH:";

pub fn build_download_args(fmt_str: &str, template: &Path, source_url: &str) -> Vec<String> {
    let mut args = vec![
        "--newline".to_string(),
        "--progress".to_string(),
        "--no-quiet".to_string(),
    ];
    if fmt_str.eq_ignore_ascii_case("m4a") {
        args.push("-f".to_string());
        args.push("ba[ext=m4a]/ba".to_string());
    }
    args.extend([
        "-x".to_string(),
        "--audio-format".to_string(),
        fmt_str.to_string(),
        "--add-metadata".to_string(),
        "--embed-thumbnail".to_string(),
        "--no-playlist".to_string(),
        "--windows-filenames".to_string(),
        "--print".to_string(),
        format!("after_move:{YTDLP_OUTPUT_PREFIX}%(filepath)s"),
        "-o".to_string(),
        template.to_str().unwrap_or("%(title)s.%(ext)s").to_string(),
        source_url.to_string(),
    ]);
    args
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum YtdlpProgressStage {
    Extracting,
    SolvingChallenge,
    Downloading,
    Converting,
    EmbeddingCover,
    Saving,
}

impl YtdlpProgressStage {
    pub fn wire_stage(self) -> &'static str {
        match self {
            Self::Extracting => "extracting",
            Self::SolvingChallenge => "solving_challenge",
            Self::Downloading => "downloading",
            Self::Converting => "converting",
            Self::EmbeddingCover => "embedding_cover",
            Self::Saving => "saving",
        }
    }

    pub fn job_status(self) -> &'static str {
        match self {
            Self::Extracting | Self::SolvingChallenge => "resolving",
            Self::Downloading => "downloading",
            Self::Converting => "converting",
            Self::EmbeddingCover => "tagging",
            Self::Saving => "indexing",
        }
    }

    fn rank(self) -> u8 {
        match self {
            Self::Extracting => 1,
            Self::SolvingChallenge => 2,
            Self::Downloading => 3,
            Self::Converting => 4,
            Self::EmbeddingCover => 5,
            Self::Saving => 6,
        }
    }
}

pub struct YtdlpProgressTracker {
    job_id: String,
    current_stage: YtdlpProgressStage,
    last_download_percent: Option<f32>,
    last_speed_bytes_per_sec: Option<u64>,
    last_eta_sec: Option<u64>,
    frag_detail: Option<String>,
    challenge_count: usize,
}

impl YtdlpProgressTracker {
    pub fn new(job_id: impl Into<String>) -> Self {
        Self {
            job_id: job_id.into(),
            current_stage: YtdlpProgressStage::Extracting,
            last_download_percent: None,
            last_speed_bytes_per_sec: None,
            last_eta_sec: None,
            frag_detail: None,
            challenge_count: 0,
        }
    }

    pub fn current_snapshot(&self) -> DownloadProgressEvent {
        self.build_snapshot(None)
    }

    pub fn enter_stage(
        &mut self,
        stage: YtdlpProgressStage,
        detail: Option<String>,
    ) -> DownloadProgressEvent {
        if stage.rank() > self.current_stage.rank() {
            self.current_stage = stage;
            if stage != YtdlpProgressStage::Downloading {
                self.last_speed_bytes_per_sec = None;
                self.last_eta_sec = None;
            }
        }
        self.build_snapshot(detail)
    }

    pub fn on_line(&mut self, line: &str) -> DownloadProgressEvent {
        let trimmed = line.trim();
        let lower = trimmed.to_ascii_lowercase();
        if let Some(detected) = Self::detect_stage(&lower) {
            if detected.rank() > self.current_stage.rank() {
                self.current_stage = detected;
                if self.current_stage != YtdlpProgressStage::Downloading {
                    self.last_speed_bytes_per_sec = None;
                    self.last_eta_sec = None;
                }
            }
        }

        if self.current_stage == YtdlpProgressStage::SolvingChallenge
            && lower.contains("solving js challenge")
        {
            self.challenge_count += 1;
        }

        if self.current_stage == YtdlpProgressStage::Downloading {
            let frag = Self::parse_fragment(trimmed);
            if let Some((cur, total)) = frag {
                self.frag_detail = Some(format!("Parte {cur}/{total}"));
            }

            let regex_pct = if lower.contains("[download]") {
                Self::parse_percent(trimmed)
            } else {
                None
            };
            let parsed_pct = regex_pct.or_else(|| {
                frag.map(|(cur, total)| ((cur as f32 / total as f32) * 100.0).clamp(0.0, 100.0))
            });
            if let Some(pct) = parsed_pct {
                self.last_download_percent = Some(
                    self.last_download_percent
                        .map_or(pct, |prev| prev.max(pct)),
                );
            }

            if let Some(speed) = Self::parse_speed_bytes_per_sec(trimmed) {
                self.last_speed_bytes_per_sec = Some(speed);
            }
            if let Some(eta) = Self::parse_eta_seconds(trimmed) {
                self.last_eta_sec = Some(eta);
            }
        }

        self.build_snapshot(None)
    }

    fn detect_stage(lower: &str) -> Option<YtdlpProgressStage> {
        if lower.is_empty() {
            return None;
        }
        if lower.contains("[embedthumbnail]")
            || lower.contains("[thumbnailsconvertor]")
            || lower.contains("[metadata]")
            || lower.contains("embedding thumbnail")
            || lower.contains("adding thumbnail")
        {
            Some(YtdlpProgressStage::EmbeddingCover)
        } else if lower.contains("[extractaudio]")
            || lower.contains("[ffmpeg]")
            || lower.contains("[fixup")
            || lower.contains("[videoremuxer]")
        {
            Some(YtdlpProgressStage::Converting)
        } else if lower.contains("[download]") || lower.contains("[hlsnative]") {
            Some(YtdlpProgressStage::Downloading)
        } else if lower.contains("[jsc:")
            || lower.contains("solving js challenge")
            || lower.contains("challenge solver")
            || lower.contains("n challenge")
        {
            Some(YtdlpProgressStage::SolvingChallenge)
        } else if lower.contains("[youtube]")
            || lower.contains("extracting url")
            || lower.contains("downloading webpage")
            || lower.contains("downloading tv")
            || lower.contains("downloading player")
        {
            Some(YtdlpProgressStage::Extracting)
        } else {
            None
        }
    }

    fn parse_percent(line: &str) -> Option<f32> {
        static PCT_RE: OnceLock<Regex> = OnceLock::new();
        let re = PCT_RE.get_or_init(|| Regex::new(r"(\d+(?:\.\d+)?)%").unwrap());
        let cap = re.captures(line)?;
        let val = cap.get(1)?.as_str().parse::<f32>().ok()?;
        Some(val.clamp(0.0, 100.0))
    }

    fn parse_fragment(line: &str) -> Option<(u32, u32)> {
        static FRAG_RE: OnceLock<Regex> = OnceLock::new();
        let re = FRAG_RE.get_or_init(|| Regex::new(r"(?i)\(frag\s+(\d+)/(\d+)\)").unwrap());
        let cap = re.captures(line)?;
        let cur = cap.get(1)?.as_str().parse::<u32>().ok()?;
        let total = cap.get(2)?.as_str().parse::<u32>().ok()?;
        if total == 0 {
            return None;
        }
        Some((cur.min(total), total))
    }

    fn parse_speed_bytes_per_sec(line: &str) -> Option<u64> {
        static SPEED_RE: OnceLock<Regex> = OnceLock::new();
        let re = SPEED_RE
            .get_or_init(|| Regex::new(r"(?i)at\s+~?([\d.]+)\s*(B|KiB|MiB|GiB|KB|MB|GB)/s").unwrap());
        let cap = re.captures(line)?;
        let val = cap.get(1)?.as_str().parse::<f64>().ok()?;
        let unit = cap.get(2)?.as_str().to_ascii_lowercase();
        let mult = match unit.as_str() {
            "b" => 1.0,
            "kib" => 1024.0,
            "mib" => 1024.0 * 1024.0,
            "gib" => 1024.0 * 1024.0 * 1024.0,
            "kb" => 1000.0,
            "mb" => 1000.0 * 1000.0,
            "gb" => 1000.0 * 1000.0 * 1000.0,
            _ => return None,
        };
        let bytes = (val * mult) as u64;
        (bytes > 0).then_some(bytes)
    }

    fn parse_eta_seconds(line: &str) -> Option<u64> {
        static ETA_RE: OnceLock<Regex> = OnceLock::new();
        let re = ETA_RE
            .get_or_init(|| Regex::new(r"(?i)ETA\s+(?:(\d+):)?(\d{1,2}):(\d{2})").unwrap());
        let cap = re.captures(line)?;
        let hours = cap
            .get(1)
            .and_then(|m| m.as_str().parse::<u64>().ok())
            .unwrap_or(0);
        let mins = cap.get(2)?.as_str().parse::<u64>().ok()?;
        let secs = cap.get(3)?.as_str().parse::<u64>().ok()?;
        Some(hours * 3600 + mins * 60 + secs)
    }

    fn build_snapshot(&self, detail_override: Option<String>) -> DownloadProgressEvent {
        match self.current_stage {
            YtdlpProgressStage::Downloading => DownloadProgressEvent {
                job_id: self.job_id.clone(),
                status: self.current_stage.job_status().to_string(),
                stage: self.current_stage.wire_stage().to_string(),
                stage_detail: detail_override.or_else(|| self.frag_detail.clone()),
                percent: self.last_download_percent,
                speed_bytes_per_sec: self.last_speed_bytes_per_sec,
                eta_sec: self.last_eta_sec,
            },
            YtdlpProgressStage::SolvingChallenge => DownloadProgressEvent {
                job_id: self.job_id.clone(),
                status: self.current_stage.job_status().to_string(),
                stage: self.current_stage.wire_stage().to_string(),
                stage_detail: detail_override.or_else(|| {
                    (self.challenge_count > 1).then(|| format!("Desafio {}", self.challenge_count))
                }),
                percent: None,
                speed_bytes_per_sec: None,
                eta_sec: None,
            },
            _ => DownloadProgressEvent {
                job_id: self.job_id.clone(),
                status: self.current_stage.job_status().to_string(),
                stage: self.current_stage.wire_stage().to_string(),
                stage_detail: detail_override,
                percent: None,
                speed_bytes_per_sec: None,
                eta_sec: None,
            },
        }
    }
}

pub fn extract_output_path(stdout: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(stdout);
    let prefixed = text
        .lines()
        .filter_map(|line| line.trim().strip_prefix(YTDLP_OUTPUT_PREFIX))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .last()
        .map(str::to_string);
    if prefixed.is_some() {
        return prefixed;
    }
    text.lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .last()
        .map(str::to_string)
}

pub struct DesktopYtdlpDownloader {
    ytdlp_dir: PathBuf,
    bundled_ytdlp: Option<PathBuf>,
    bundled_ffmpeg: Option<PathBuf>,
    js_runtime_arg: Option<String>,
    /// Ephemeral in-memory map: candidate_id -> source_url (NEVER persisted to DB/events/logs).
    ephemeral_urls: Mutex<HashMap<String, String>>,
    /// Active yt-dlp child processes keyed by job_id for cancellation.
    active_jobs: Mutex<HashMap<String, oneshot::Sender<()>>>,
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
            active_jobs: Mutex::new(HashMap::new()),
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

    pub fn prepare_update_target(&self) -> CoreResult<PathBuf> {
        if let Some(bundled) = &self.bundled_ytdlp {
            let exe_name = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
            let writable = self.ytdlp_dir.join(exe_name);
            if !writable.exists() && bundled.is_file() {
                std::fs::create_dir_all(&self.ytdlp_dir)?;
                std::fs::copy(bundled, &writable)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    if let Ok(meta) = std::fs::metadata(&writable) {
                        let mut perms = meta.permissions();
                        let mode = perms.mode();
                        if mode & 0o111 == 0 {
                            perms.set_mode(mode | 0o755);
                            let _ = std::fs::set_permissions(&writable, perms);
                        }
                    }
                }
            }
        }
        Ok(self.resolve_ytdlp_bin())
    }

    async fn download_standalone_ytdlp(&self) -> CoreResult<String> {
        let (asset_name, exe_name) = if cfg!(windows) {
            ("yt-dlp.exe", "yt-dlp.exe")
        } else if cfg!(target_os = "macos") {
            ("yt-dlp_macos", "yt-dlp")
        } else {
            ("yt-dlp_linux", "yt-dlp")
        };
        let url = format!(
            "https://github.com/yt-dlp/yt-dlp/releases/latest/download/{asset_name}"
        );
        std::fs::create_dir_all(&self.ytdlp_dir)?;

        let client = reqwest::Client::builder()
            .user_agent(format!("Udeck/{}", env!("CARGO_PKG_VERSION")))
            .timeout(std::time::Duration::from_secs(90))
            .build()
            .map_err(|e| CoreError::Download(format!("yt-dlp update failed: {e}")))?;

        let response = client
            .get(&url)
            .send()
            .await
            .map_err(|e| CoreError::Download(format!("yt-dlp update failed: {e}")))?;
        if !response.status().is_success() {
            return Err(CoreError::Download(format!(
                "yt-dlp update failed: HTTP {}",
                response.status()
            )));
        }

        let bytes = response
            .bytes()
            .await
            .map_err(|e| CoreError::Download(format!("yt-dlp update failed: {e}")))?;
        if (bytes.len() as u64) < MIN_NATIVE_BINARY_BYTES {
            return Err(CoreError::Download(
                "yt-dlp update failed: downloaded binary is unexpectedly small".into(),
            ));
        }

        let tmp_path = self
            .ytdlp_dir
            .join(format!("{exe_name}.tmp.{}", Uuid::new_v4()));
        std::fs::write(&tmp_path, &bytes)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp_path, std::fs::Permissions::from_mode(0o755));
        }

        let dest_path = self.ytdlp_dir.join(exe_name);
        if dest_path.exists() {
            let _ = std::fs::remove_file(&dest_path);
        }
        std::fs::rename(&tmp_path, &dest_path)?;

        let mut ver_cmd = Command::new(&dest_path);
        Self::apply_no_window(&mut ver_cmd);
        ver_cmd.arg("--version");
        if let Ok(out) = ver_cmd.output().await {
            if out.status.success() {
                let version = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !version.is_empty() {
                    return Ok(format!("yt-dlp atualizado para {version}"));
                }
            }
        }
        Ok("yt-dlp atualizado com sucesso.".to_string())
    }

    pub fn cookies_path(&self) -> PathBuf {
        self.ytdlp_dir.join("cookies.txt")
    }

    fn stage_job_cookies(&self, staging_dir: &Path) -> CoreResult<Option<PathBuf>> {
        let master = self.cookies_path();
        let Ok(meta) = std::fs::metadata(&master) else {
            return Ok(None);
        };
        if !meta.is_file() || meta.len() == 0 {
            return Ok(None);
        }
        std::fs::create_dir_all(staging_dir)?;
        let staged = staging_dir.join("cookies.txt");
        let bytes = std::fs::read(&master)?;
        if bytes.is_empty() {
            return Ok(None);
        }
        let _ = std::fs::remove_file(&staged);
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        use std::io::Write;
        let mut file = opts.open(&staged)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = file.set_permissions(std::fs::Permissions::from_mode(0o600));
        }
        file.write_all(&bytes)?;
        Ok(Some(staged))
    }

    fn apply_staged_cookies(cmd: &mut Command, staged: Option<&Path>) {
        if let Some(path) = staged {
            cmd.args(["--cookies", &path.to_string_lossy()]);
        }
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

    async fn run_tracked_command(
        &self,
        job_id: &str,
        mut cmd: Command,
        on_progress: Option<Arc<dyn Fn(DownloadProgressEvent) + Send + Sync>>,
    ) -> CoreResult<std::process::Output> {
        cmd.stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        let (cancel_tx, mut cancel_rx) = oneshot::channel::<()>();
        {
            let mut active = self
                .active_jobs
                .lock()
                .map_err(|_| CoreError::Download("Active jobs map poisoned".into()))?;
            active.insert(job_id.to_string(), cancel_tx);
        }

        let spawn_res = cmd.spawn();
        let mut child = match spawn_res {
            Ok(c) => c,
            Err(e) => {
                if let Ok(mut active) = self.active_jobs.lock() {
                    active.remove(job_id);
                }
                return Err(CoreError::Download(format!(
                    "yt-dlp download failed to start: {e}"
                )));
            }
        };

        async fn read_stream_with_lines(
            mut reader: Option<impl tokio::io::AsyncRead + Unpin>,
            line_tx: mpsc::UnboundedSender<String>,
        ) -> Vec<u8> {
            let mut all = Vec::new();
            let mut pending = Vec::new();
            let mut buf = [0u8; 4096];
            let Some(ref mut r) = reader else {
                return all;
            };
            while let Ok(n) = r.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                let slice = &buf[..n];
                all.extend_from_slice(slice);
                for &b in slice {
                    if b == b'\n' || b == b'\r' {
                        if !pending.is_empty() {
                            let line = String::from_utf8_lossy(&pending).into_owned();
                            let _ = line_tx.send(line);
                            pending.clear();
                        }
                    } else {
                        pending.push(b);
                    }
                }
            }
            if !pending.is_empty() {
                let line = String::from_utf8_lossy(&pending).into_owned();
                let _ = line_tx.send(line);
            }
            all
        }

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let (line_tx, mut line_rx) = mpsc::unbounded_channel::<String>();
        let stdout_task = tokio::spawn(read_stream_with_lines(stdout, line_tx.clone()));
        let stderr_task = tokio::spawn(read_stream_with_lines(stderr, line_tx));

        let mut tracker = YtdlpProgressTracker::new(job_id);
        let mut last_emitted = tracker.current_snapshot();
        let mut last_emit_at = tokio::time::Instant::now();
        if let Some(ref cb) = on_progress {
            cb(last_emitted.clone());
        }

        let mut process_line = |line: &str| {
            let snapshot = tracker.on_line(line);
            let Some(ref cb) = on_progress else {
                return;
            };
            let stage_changed =
                snapshot.stage != last_emitted.stage || snapshot.stage_detail != last_emitted.stage_detail;
            let percent_advanced = match (last_emitted.percent, snapshot.percent) {
                (None, Some(_)) => true,
                (Some(prev), Some(next)) => (next - prev) >= 1.0 || next >= 100.0,
                _ => false,
            };
            let elapsed = last_emit_at.elapsed() >= std::time::Duration::from_millis(250);
            if stage_changed || percent_advanced || (elapsed && snapshot != last_emitted) {
                last_emitted = snapshot.clone();
                last_emit_at = tokio::time::Instant::now();
                cb(snapshot);
            }
        };

        let mut lines_open = true;
        let wait_result = loop {
            tokio::select! {
                _ = &mut cancel_rx => {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    stdout_task.abort();
                    stderr_task.abort();
                    break Err(CoreError::Download(format!("Download cancelado: {job_id}")));
                }
                maybe_line = line_rx.recv(), if lines_open => {
                    match maybe_line {
                        Some(line) => process_line(&line),
                        None => lines_open = false,
                    }
                }
                status = child.wait() => {
                    let status = match status {
                        Ok(s) => s,
                        Err(e) => break Err(CoreError::Download(format!("yt-dlp wait failed: {e}"))),
                    };
                    let stdout_bytes = stdout_task.await.unwrap_or_default();
                    let stderr_bytes = stderr_task.await.unwrap_or_default();
                    while let Ok(line) = line_rx.try_recv() {
                        process_line(&line);
                    }
                    break Ok(std::process::Output {
                        status,
                        stdout: stdout_bytes,
                        stderr: stderr_bytes,
                    });
                }
            }
        };

        if let Ok(mut active) = self.active_jobs.lock() {
            active.remove(job_id);
        }

        wait_result
    }

    pub async fn extract_cookies_from_browser(
        &self,
        browser: &str,
    ) -> CoreResult<YtdlpCookiesStatus> {
        self.validate_runtime_binaries()?;
        std::fs::create_dir_all(&self.ytdlp_dir)?;

        let canonical_browser = normalize_cookie_browser(browser).map_err(CoreError::Download)?;
        let tmp_path = self
            .ytdlp_dir
            .join(format!("cookies.{}.txt.extract", Uuid::new_v4().simple()));
        let args = build_extract_browser_cookies_args(canonical_browser, &tmp_path)?;

        let mut cmd = self.base_command();
        cmd.args(&args);
        self.run_extract_cookies_command(
            canonical_browser,
            &tmp_path,
            cmd,
            std::time::Duration::from_secs(COOKIE_EXTRACT_TIMEOUT_SECS),
        )
        .await
    }

    async fn run_extract_cookies_command(
        &self,
        canonical_browser: &str,
        tmp_path: &Path,
        mut cmd: Command,
        timeout: std::time::Duration,
    ) -> CoreResult<YtdlpCookiesStatus> {
        let _extract_guard = create_private_temp_file(tmp_path)?;
        cmd.stdin(Stdio::null());
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());
        cmd.kill_on_drop(true);
        let child = cmd
            .spawn()
            .map_err(|e| CoreError::Download(format!("Falha ao iniciar yt-dlp para extrair cookies: {e}")))?;
        let output = match tokio::time::timeout(timeout, child.wait_with_output()).await {
            Ok(res) => res.map_err(|e| {
                CoreError::Download(format!("Falha ao aguardar yt-dlp para extrair cookies: {e}"))
            })?,
            Err(_) => {
                return Err(CoreError::Download(format!(
                    "Tempo limite de {}s excedido ao extrair cookies do {canonical_browser}. Verifique se há um pedido de senha do chaveiro do sistema ou feche o navegador e tente novamente.",
                    timeout.as_secs()
                )));
            }
        };

        if let Ok(content) = std::fs::read_to_string(tmp_path) {
            if !content.trim().is_empty() {
                if let Ok(status) = import_and_save_cookies(&self.cookies_path(), &content) {
                    return Ok(status);
                }
            }
        }

        if !output.status.success() {
            let stderr_text = String::from_utf8_lossy(&output.stderr);
            let lower = stderr_text.to_ascii_lowercase();
            if lower.contains("dpapi")
                || lower.contains("decrypt")
                || lower.contains("database is locked")
                || lower.contains("could not copy")
                || lower.contains("permission denied")
                || lower.contains("used by another process")
                || lower.contains("access is denied")
                || lower.contains("sqlite")
            {
                return Err(CoreError::Download(format!(
                    "Não foi possível ler os cookies do {canonical_browser} porque o banco do navegador está bloqueado ou protegido. Feche completamente o {canonical_browser} e tente novamente, ou use Firefox, Edge ou a importação manual."
                )));
            }
            if lower.contains("could not find")
                || lower.contains("not found")
                || lower.contains("no such file")
            {
                return Err(CoreError::Download(format!(
                    "Navegador {canonical_browser} não encontrado ou sem perfil configurado neste computador."
                )));
            }
            let tail = stderr_text
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .map(str::trim)
                .unwrap_or("erro desconhecido");
            return Err(CoreError::Download(format!(
                "Falha ao extrair cookies do {canonical_browser}: {tail}"
            )));
        }

        let content = std::fs::read_to_string(&tmp_path)
            .map_err(|e| CoreError::Download(format!("Falha ao ler cookies extraídos: {e}")))?;

        import_and_save_cookies(&self.cookies_path(), &content).map_err(CoreError::Download)
    }

    pub async fn test_cookies_session(&self) -> YtdlpCookiesStatus {
        let mut status = read_cookies_status(&self.cookies_path());
        if !status.configured {
            status.session_check_status = Some(CookiesSessionCheckStatus::Untestable);
            status.session_check_message = Some("Nenhum cookie configurado para testar.".to_string());
            return status;
        }
        if self.validate_runtime_binaries().is_err() {
            status.session_check_status = Some(CookiesSessionCheckStatus::Untestable);
            status.session_check_message =
                Some("yt-dlp indisponível para testar a sessão.".to_string());
            return status;
        }

        let staging_dir = self
            .ytdlp_dir
            .join(format!("cookie_test_{}", Uuid::new_v4().simple()));
        let _guard = TempDirGuard(staging_dir.clone());
        let staged = match self.stage_job_cookies(&staging_dir) {
            Ok(Some(path)) => path,
            _ => {
                status.session_check_status = Some(CookiesSessionCheckStatus::Untestable);
                status.session_check_message =
                    Some("Não foi possível preparar a cópia de cookies para teste.".to_string());
                return status;
            }
        };

        let args = build_test_cookies_args(&staged);
        let mut cmd = self.base_command();
        cmd.args(&args);
        let (check_status, check_msg) = Self::run_test_cookies_command(
            cmd,
            std::time::Duration::from_secs(COOKIE_TEST_TIMEOUT_SECS),
        )
        .await;
        status.session_check_status = Some(check_status);
        status.session_check_message = check_msg;
        status
    }

    pub async fn ytdlp_version(&self) -> Option<String> {
        self.validate_runtime_binaries().ok()?;
        let mut cmd = self.base_command();
        cmd.arg("--version");
        cmd.stdin(Stdio::null());
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::null());
        cmd.kill_on_drop(true);
        let child = cmd.spawn().ok()?;
        let output = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            child.wait_with_output(),
        )
        .await
        .ok()?
        .ok()?;
        if !output.status.success() {
            return None;
        }
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .next()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    }

    async fn run_test_cookies_command(
        mut cmd: Command,
        timeout: std::time::Duration,
    ) -> (CookiesSessionCheckStatus, Option<String>) {
        cmd.stdin(Stdio::null());
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());
        cmd.kill_on_drop(true);
        let Ok(child) = cmd.spawn() else {
            return (
                CookiesSessionCheckStatus::Untestable,
                Some("Falha ao iniciar o yt-dlp para testar a sessão.".to_string()),
            );
        };
        match tokio::time::timeout(timeout, child.wait_with_output()).await {
            Ok(Ok(output)) => {
                let combined = format!(
                    "{}\n{}",
                    String::from_utf8_lossy(&output.stdout),
                    String::from_utf8_lossy(&output.stderr)
                );
                classify_session_test_result(output.status.success(), false, &combined)
            }
            Ok(Err(e)) => (
                CookiesSessionCheckStatus::Untestable,
                Some(format!("Falha ao executar teste com yt-dlp: {e}")),
            ),
            Err(_) => classify_session_test_result(false, true, ""),
        }
    }
}

/// Parse a single yt-dlp JSON entry into a `SearchCandidate`, detecting Topic/Tema tracks
/// from `channel` / `uploader` / `artist` or `"Provided to YouTube by"` in `description`.
pub fn parse_ytdlp_search_entry(entry: &Value, candidate_id: String) -> Option<SearchCandidate> {
    let _webpage_url = entry.get("webpage_url").and_then(Value::as_str)?;
    let title = entry
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("Unknown")
        .to_string();
    let channel = entry
        .get("channel")
        .or_else(|| entry.get("uploader"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let artist = entry
        .get("artist")
        .or_else(|| entry.get("channel"))
        .or_else(|| entry.get("uploader"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let description = entry.get("description").and_then(Value::as_str);
    let is_topic = is_topic_track(channel, description) || is_topic_channel(&artist);
    let duration_sec = entry
        .get("duration")
        .and_then(Value::as_f64)
        .map(|d| d.round() as u32);
    Some(SearchCandidate {
        candidate_id,
        title,
        artist,
        duration_sec,
        is_topic,
    })
}

fn topic_matches_query_and_duration(
    query: &str,
    topic: &SearchCandidate,
    reference_duration: Option<u32>,
) -> bool {
    if let (Some(ref_d), Some(topic_d)) = (reference_duration, topic.duration_sec) {
        if ref_d.abs_diff(topic_d) > 10 {
            return false;
        }
    }
    let clean_artist = strip_channel_suffixes(&topic.artist);
    let clean_title = strip_video_suffixes(&topic.title);
    let combined = format!("{clean_artist} {clean_title}");
    let sim = title_similarity(query, &combined).max(title_similarity(query, &clean_title));
    if sim >= 60.0 {
        return true;
    }
    let norm_query = normalize_text(query);
    let norm_combined = normalize_text(&combined);
    let q_tokens: Vec<&str> = norm_query.split_whitespace().collect();
    if q_tokens.is_empty() {
        return false;
    }
    let matched = q_tokens
        .iter()
        .filter(|tok| norm_combined.split_whitespace().any(|c| c == **tok))
        .count();
    (matched as f64 / q_tokens.len() as f64) >= 0.65
}

/// Ensure any Topic/Tema candidate is included among options (even if outside top N),
/// and prioritize it at index 0 ONLY when artist, title, and duration match.
/// Without a Topic candidate, returns `primary` unchanged.
pub fn merge_and_prioritize_topic_candidates(
    query: &str,
    mut primary: Vec<SearchCandidate>,
    extra: Vec<SearchCandidate>,
) -> Vec<SearchCandidate> {
    if !primary.iter().any(|c| c.is_topic) {
        if let Some(topic_cand) = extra.into_iter().find(|c| {
            c.is_topic
                && !primary
                    .iter()
                    .any(|p| p.candidate_id == c.candidate_id)
        }) {
            primary.push(topic_cand);
        }
    }

    let Some(topic_idx) = primary.iter().position(|c| c.is_topic) else {
        return primary;
    };

    let ref_duration = primary
        .iter()
        .find(|c| !c.is_topic && c.duration_sec.is_some())
        .and_then(|c| c.duration_sec);

    if topic_idx > 0 && topic_matches_query_and_duration(query, &primary[topic_idx], ref_duration) {
        let topic = primary.remove(topic_idx);
        primary.insert(0, topic);
    }

    primary
}

impl DesktopYtdlpDownloader {
    async fn run_ytsearch(&self, search_term: &str, limit: usize) -> CoreResult<Vec<SearchCandidate>> {
        let bounded = limit.clamp(1, 10);
        let search_expr = format!("ytsearch{bounded}:{search_term}");
        let mut cmd = self.base_command();
        cmd.args(["--dump-single-json", "--skip-download", &search_expr]);
        let output = tokio::time::timeout(std::time::Duration::from_secs(15), cmd.output())
            .await
            .map_err(|_| CoreError::Download("yt-dlp search timed out after 15s".to_string()))?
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
            let candidate_id = self.register_ephemeral_candidate(webpage_url.to_string());
            if let Some(cand) = parse_ytdlp_search_entry(&entry, candidate_id) {
                candidates.push(cand);
            }
        }
        Ok(candidates)
    }
}

#[async_trait]
impl Downloader for DesktopYtdlpDownloader {
    async fn search(&self, query: &str, limit: usize) -> CoreResult<Vec<SearchCandidate>> {
        self.validate_runtime_binaries()?;
        let primary = self.run_ytsearch(query, limit).await?;
        let query_lower = query.to_ascii_lowercase();
        let extra = if !primary.iter().any(|c| c.is_topic)
            && !query_lower.contains("topic")
            && !query_lower.contains("tema")
        {
            let topic_query = format!("{query} Topic");
            self.run_ytsearch(&topic_query, 3).await.unwrap_or_default()
        } else {
            Vec::new()
        };
        Ok(merge_and_prioritize_topic_candidates(query, primary, extra))
    }

    async fn download(&self, request: DownloadRequest) -> CoreResult<DownloadProgress> {
        let noop: Arc<dyn Fn(DownloadProgressEvent) + Send + Sync> = Arc::new(|_| {});
        self.download_with_progress(request, noop).await
    }

    async fn download_with_progress(
        &self,
        request: DownloadRequest,
        on_progress: Arc<dyn Fn(DownloadProgressEvent) + Send + Sync>,
    ) -> CoreResult<DownloadProgress> {
        self.validate_runtime_binaries()?;
        let source_url = self.resolve_ephemeral_url(&request.candidate_id)?;
        let out_dir = Path::new(&request.output_dir);
        std::fs::create_dir_all(out_dir)?;

        let job_id = request
            .job_id
            .unwrap_or_else(|| Uuid::new_v4().simple().to_string());
        let staging_dir = std::env::temp_dir().join(format!("udeck_dl_staging_{job_id}"));
        std::fs::create_dir_all(&staging_dir)?;
        let _staging_guard = TempDirGuard(staging_dir.clone());

        let fmt_str = match request.format {
            DownloadFormat::M4a => "m4a",
            DownloadFormat::Opus => "opus",
            DownloadFormat::Mp3 => "mp3",
        };
        let template = staging_dir.join("%(title)s.%(ext)s");
        let staged_cookies = self.stage_job_cookies(&staging_dir)?;
        let mut cmd = self.base_command();
        Self::apply_staged_cookies(&mut cmd, staged_cookies.as_deref());
        let dl_args = build_download_args(fmt_str, &template, &source_url);
        cmd.args(&dl_args);

        let output = self
            .run_tracked_command(&job_id, cmd, Some(Arc::clone(&on_progress)))
            .await?;

        if !output.status.success() {
            let stderr_tail = String::from_utf8_lossy(&output.stderr)
                .lines()
                .rev()
                .map(str::trim)
                .find(|l| !l.is_empty())
                .map(str::to_string);
            let detail = match stderr_tail {
                Some(line) => format!("yt-dlp download exited with {}: {line}", output.status),
                None => format!("yt-dlp download exited with {}", output.status),
            };
            return Err(CoreError::Download(detail));
        }

        let printed_path = extract_output_path(&output.stdout);

        let final_path = match printed_path {
            Some(staged_str) => {
                on_progress(DownloadProgressEvent {
                    job_id: job_id.clone(),
                    status: YtdlpProgressStage::Saving.job_status().to_string(),
                    stage: YtdlpProgressStage::Saving.wire_stage().to_string(),
                    stage_detail: None,
                    percent: None,
                    speed_bytes_per_sec: None,
                    eta_sec: None,
                });
                let moved = move_staged_file_to_dir(Path::new(&staged_str), out_dir);
                Some(moved?.to_string_lossy().into_owned())
            }
            None => None,
        };

        Ok(DownloadProgress {
            job_id,
            stage: "completed".to_string(),
            percent: Some(100.0),
            output_path: final_path,
        })
    }

    async fn preview_audio(&self, candidate_id: &str) -> CoreResult<Vec<u8>> {
        self.validate_runtime_binaries()?;
        let source_url = self.resolve_ephemeral_url(candidate_id)?;
        let preview_dir = std::env::temp_dir().join(format!("udeck_preview_{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&preview_dir)?;
        let _preview_guard = TempDirGuard(preview_dir.clone());
        let staged_cookies = self.stage_job_cookies(&preview_dir)?;
        let mut cmd = self.base_command();
        Self::apply_staged_cookies(&mut cmd, staged_cookies.as_deref());
        cmd.args(["-f", "bestaudio", "-o", "-", &source_url]);
        cmd.stdin(Stdio::null());
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());
        cmd.kill_on_drop(true);
        let child = cmd
            .spawn()
            .map_err(|e| CoreError::Download(format!("yt-dlp preview failed: {e}")))?;
        let output = tokio::time::timeout(
            std::time::Duration::from_secs(60),
            child.wait_with_output(),
        )
        .await
        .map_err(|_| CoreError::Download("Tempo limite de 60s excedido na prévia de áudio.".into()))?
        .map_err(|e| CoreError::Download(format!("yt-dlp preview failed: {e}")))?;
        if !output.status.success() {
            return Err(CoreError::Download("Failed to stream preview audio".into()));
        }
        Ok(output.stdout)
    }

    async fn update_runtime(&self) -> CoreResult<String> {
        let target = self.prepare_update_target()?;
        let in_writable_dir = target.parent() == Some(self.ytdlp_dir.as_path()) && target.is_file();
        if !in_writable_dir {
            return self.download_standalone_ytdlp().await;
        }

        let mut cmd = Command::new(&target);
        Self::apply_no_window(&mut cmd);
        cmd.arg("-U");
        let output = match cmd.output().await {
            Ok(out) => out,
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied
                ) =>
            {
                return self.download_standalone_ytdlp().await;
            }
            Err(e) => return Err(CoreError::Download(format!("yt-dlp update failed: {e}"))),
        };
        if !output.status.success() {
            let stderr_all = String::from_utf8_lossy(&output.stderr);
            let stdout_all = String::from_utf8_lossy(&output.stdout);
            let combined_lower = format!("{stderr_all}\n{stdout_all}").to_ascii_lowercase();
            if combined_lower.contains("installed yt-dlp with pip")
                || combined_lower.contains("package manager")
                || combined_lower.contains("unable to self-update")
            {
                return self.download_standalone_ytdlp().await;
            }

            let stderr_tail = stderr_all
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .map(str::trim)
                .unwrap_or("")
                .to_string();
            let stdout_tail = stdout_all
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .map(str::trim)
                .unwrap_or("")
                .to_string();
            let detail = if !stderr_tail.is_empty() {
                stderr_tail
            } else if !stdout_tail.is_empty() {
                stdout_tail
            } else {
                "erro desconhecido".to_string()
            };
            return Err(CoreError::Download(format!(
                "yt-dlp update exited with {}: {detail}",
                output.status
            )));
        }
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    }

    async fn cancel(&self, job_id: &str) -> CoreResult<bool> {
        let sender = self
            .active_jobs
            .lock()
            .map_err(|_| CoreError::Download("Active jobs map poisoned".into()))?
            .remove(job_id);
        if let Some(tx) = sender {
            let _ = tx.send(());
            Ok(true)
        } else {
            Ok(false)
        }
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

    #[test]
    fn applies_cookies_flag_only_when_cookies_file_exists_and_non_empty() {
        let dir = tempfile::tempdir().unwrap();
        let ytdlp_dir = dir.path().join("yt-dlp");
        std::fs::create_dir_all(&ytdlp_dir).unwrap();

        let dl = DesktopYtdlpDownloader::new(ytdlp_dir.clone(), None, None);
        let staging_dir = dir.path().join("staging");

        let mut cmd_without = dl.base_command();
        let staged_without = dl.stage_job_cookies(&staging_dir).unwrap();
        DesktopYtdlpDownloader::apply_staged_cookies(&mut cmd_without, staged_without.as_deref());
        let args_without: Vec<String> = cmd_without
            .as_std()
            .get_args()
            .map(|s| s.to_string_lossy().into_owned())
            .collect();
        assert!(!args_without.iter().any(|a| a == "--cookies"));

        let cookies_file = dl.cookies_path();
        std::fs::write(&cookies_file, ".youtube.com\tTRUE\t/\tTRUE\t1799999999\tPREF\tf6=400\n").unwrap();

        let mut cmd_with = dl.base_command();
        let staged_with = dl.stage_job_cookies(&staging_dir).unwrap().unwrap();
        DesktopYtdlpDownloader::apply_staged_cookies(&mut cmd_with, Some(&staged_with));
        let args_with: Vec<String> = cmd_with
            .as_std()
            .get_args()
            .map(|s| s.to_string_lossy().into_owned())
            .collect();
        let idx = args_with.iter().position(|a| a == "--cookies").expect("--cookies flag missing");
        assert_eq!(args_with.get(idx + 1).map(String::as_str), Some(staged_with.to_string_lossy().as_ref()));
    }

    #[test]
    fn build_extract_browser_cookies_args_validates_browser_allowlist() {
        let out_path = Path::new("/tmp/udeck-cookies.txt");
        for browser in ["chrome", "firefox", "edge", "brave", "chromium"] {
            let args = build_extract_browser_cookies_args(browser, out_path).unwrap();
            assert_eq!(
                args,
                vec![
                    "--cookies-from-browser",
                    browser,
                    "--cookies",
                    "/tmp/udeck-cookies.txt",
                    "--skip-download",
                    "https://www.youtube.com/robots.txt",
                ]
            );
        }

        assert!(build_extract_browser_cookies_args("safari", out_path).is_err());
        assert!(build_extract_browser_cookies_args("", out_path).is_err());
        assert!(build_extract_browser_cookies_args("chrome; rm -rf /", out_path).is_err());
        assert!(build_extract_browser_cookies_args("chrome --exec", out_path).is_err());
    }

    #[tokio::test]
    async fn cancel_returns_false_for_unknown_job_and_kills_active_child() {
        let dir = tempfile::tempdir().unwrap();
        let dl = std::sync::Arc::new(DesktopYtdlpDownloader::new(
            dir.path().to_path_buf(),
            None,
            None,
        ));

        assert!(!dl.cancel("non-existent-job").await.unwrap());

        #[cfg(unix)]
        {
            let dl_bg = std::sync::Arc::clone(&dl);
            let mut cmd = Command::new("sh");
            cmd.args(["-c", "sleep 30"]);
            let handle = tokio::spawn(async move {
                dl_bg.run_tracked_command("job-kill-me", cmd, None).await
            });

            // Wait until the job is registered in active_jobs
            for _ in 0..50 {
                let present = dl
                    .active_jobs
                    .lock()
                    .map(|m| m.contains_key("job-kill-me"))
                    .unwrap_or(false);
                if present {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }

            let cancelled = dl.cancel("job-kill-me").await.unwrap();
            assert!(cancelled, "expected cancel() to find and kill active subprocess");

            let result = tokio::time::timeout(std::time::Duration::from_secs(5), handle)
                .await
                .expect("tracked command should terminate promptly after cancel")
                .expect("join ok");
            assert!(result.is_err());
            assert!(
                result.unwrap_err().to_string().contains("cancelado"),
                "error should report cancellation"
            );
            assert!(
                !dl.active_jobs.lock().unwrap().contains_key("job-kill-me"),
                "active_jobs entry must be removed after cancel"
            );
        }
    }

    #[test]
    fn build_download_args_includes_windows_filenames() {
        let args = build_download_args(
            "m4a",
            Path::new("/tmp/out/%(title)s.%(ext)s"),
            "https://www.youtube.com/watch?v=Mtd24QIBJ5Y",
        );
        assert!(
            args.iter().any(|a| a == "--windows-filenames"),
            "download args must include --windows-filenames"
        );
    }

    #[test]
    fn build_download_args_uses_native_m4a_format_selector_only_for_m4a() {
        let template = Path::new("/tmp/out/%(title)s.%(ext)s");
        let url = "https://www.youtube.com/watch?v=Mtd24QIBJ5Y";

        let m4a_args = build_download_args("m4a", template, url);
        let f_pos = m4a_args
            .iter()
            .position(|a| a == "-f")
            .expect("m4a args must include -f");
        assert_eq!(m4a_args.get(f_pos + 1).map(String::as_str), Some("ba[ext=m4a]/ba"));

        for other in ["opus", "mp3"] {
            let args = build_download_args(other, template, url);
            assert!(
                !args.iter().any(|a| a == "-f"),
                "{other} args should not force m4a -f selector"
            );
        }
    }

    #[test]
    fn prepare_update_target_copies_bundled_and_returns_writable_path() {
        let dir = tempfile::tempdir().unwrap();
        let ytdlp_dir = dir.path().join("writable");
        let bundled = dir.path().join("bundled-yt-dlp");
        std::fs::write(&bundled, b"stub-binary").unwrap();

        let dl = DesktopYtdlpDownloader::new(ytdlp_dir.clone(), Some(bundled.clone()), None);
        let target = dl.prepare_update_target().expect("prepare_update_target");
        let exe_name = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
        let expected = ytdlp_dir.join(exe_name);
        assert_eq!(target, expected, "target must resolve to writable copy after copy");
        assert!(expected.is_file());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn update_runtime_runs_copied_writable_binary_and_fails_on_nonzero_exit() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let ytdlp_dir = dir.path().join("writable");
        let bundled = dir.path().join("bundled-yt-dlp");
        // Script echoes its own path ($0) and arg ($1) so we verify writable copy ran
        std::fs::write(&bundled, "#!/bin/sh\necho \"$0:$1\"\n").unwrap();
        std::fs::set_permissions(&bundled, std::fs::Permissions::from_mode(0o755)).unwrap();

        let dl = DesktopYtdlpDownloader::new(ytdlp_dir.clone(), Some(bundled), None);
        let out = dl.update_runtime().await.expect("update_runtime ok");
        let expected_bin = ytdlp_dir.join("yt-dlp");
        assert_eq!(out, format!("{}:-U", expected_bin.display()));

        // Now overwrite writable binary to fail with non-zero exit code
        std::fs::write(&expected_bin, "#!/bin/sh\necho \"update boom\" >&2\nexit 2\n").unwrap();
        std::fs::set_permissions(&expected_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let err = dl.update_runtime().await.expect_err("must fail on nonzero exit");
        assert!(err.to_string().contains("update boom"), "err was: {err}");
    }

    #[test]
    fn create_private_temp_file_sets_0600_and_removes_on_drop() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested/cookies.test.txt.extract");
        {
            let _guard = create_private_temp_file(&path).unwrap();
            assert!(path.is_file());
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
                assert_eq!(mode, 0o600);
            }
        }
        assert!(!path.exists(), ".extract temp file must be removed on drop");
    }

    #[test]
    fn stage_job_cookies_isolates_per_job_copy_from_master() {
        let dir = tempfile::tempdir().unwrap();
        let ytdlp_dir = dir.path().join("yt-dlp");
        let staging_dir = dir.path().join("staging_job_1");
        std::fs::create_dir_all(&ytdlp_dir).unwrap();

        let dl = DesktopYtdlpDownloader::new(ytdlp_dir.clone(), None, None);
        assert!(dl.stage_job_cookies(&staging_dir).unwrap().is_none());

        let master = dl.cookies_path();
        let master_content = ".youtube.com\tTRUE\t/\tTRUE\t1799999999\tLOGIN_INFO\tmaster_val\n";
        std::fs::write(&master, master_content).unwrap();

        let staged = dl.stage_job_cookies(&staging_dir).unwrap().expect("staged cookies path");
        assert_ne!(staged, master);
        assert_eq!(std::fs::read_to_string(&staged).unwrap(), master_content);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&staged).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        // Simulate yt-dlp mutating or truncating its per-job cookie copy
        std::fs::write(&staged, "").unwrap();
        assert_eq!(std::fs::read_to_string(&master).unwrap(), master_content);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn extract_cookies_from_browser_times_out_and_cleans_up_temp_file() {
        let dir = tempfile::tempdir().unwrap();
        let ytdlp_dir = dir.path().join("yt-dlp");
        std::fs::create_dir_all(&ytdlp_dir).unwrap();
        let tmp_path = ytdlp_dir.join("cookies.timeout.txt.extract");

        let dl = DesktopYtdlpDownloader::new(ytdlp_dir.clone(), None, None);
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "sleep 10"]);

        let started = std::time::Instant::now();
        let err = dl
            .run_extract_cookies_command(
                "firefox",
                &tmp_path,
                cmd,
                std::time::Duration::from_millis(200),
            )
            .await
            .expect_err("must time out when yt-dlp hangs");

        assert!(started.elapsed() < std::time::Duration::from_secs(3));
        assert!(err.to_string().contains("Tempo limite"), "err was: {err}");
        assert!(!tmp_path.exists(), ".extract file must be deleted on timeout");
    }

    #[test]
    fn build_test_cookies_args_passes_skip_download_and_staged_cookies() {
        let staged = Path::new("/tmp/job-1/cookies.txt");
        let args = build_test_cookies_args(staged);
        assert_eq!(
            args,
            vec![
                "--skip-download",
                "--no-playlist",
                "--cookies",
                "/tmp/job-1/cookies.txt",
                COOKIE_TEST_VIDEO_URL,
            ]
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn run_test_cookies_command_reports_working_rejected_and_untestable() {
        let mut ok_cmd = Command::new("sh");
        ok_cmd.args(["-c", "exit 0"]);
        assert_eq!(
            DesktopYtdlpDownloader::run_test_cookies_command(
                ok_cmd,
                std::time::Duration::from_secs(2),
            )
            .await,
            (CookiesSessionCheckStatus::Working, None)
        );

        let mut rej_cmd = Command::new("sh");
        rej_cmd.args(["-c", "echo 'ERROR: [youtube] Please sign in' >&2; exit 1"]);
        let (rej_status, rej_msg) = DesktopYtdlpDownloader::run_test_cookies_command(
            rej_cmd,
            std::time::Duration::from_secs(2),
        )
        .await;
        assert_eq!(rej_status, CookiesSessionCheckStatus::Rejected);
        assert!(rej_msg.unwrap().contains("Please sign in"));

        let mut to_cmd = Command::new("sh");
        to_cmd.args(["-c", "sleep 10"]);
        let (to_status, to_msg) = DesktopYtdlpDownloader::run_test_cookies_command(
            to_cmd,
            std::time::Duration::from_millis(150),
        )
        .await;
        assert_eq!(to_status, CookiesSessionCheckStatus::Untestable);
        assert!(to_msg.unwrap().contains("Tempo limite"));
    }

    #[test]
    fn progress_tracker_is_monotonic_and_parses_speed_eta_frag_and_output_path() {
        let mut tracker = YtdlpProgressTracker::new("job-1");
        let init = tracker.current_snapshot();
        assert_eq!(init.stage, "extracting");
        assert_eq!(init.status, "resolving");
        assert_eq!(init.percent, None);

        let jsc1 = tracker.on_line("[youtube] [jsc:quickjs] Solving JS challenges using quickjs");
        assert_eq!(jsc1.stage, "solving_challenge");
        assert_eq!(jsc1.status, "resolving");
        assert_eq!(jsc1.percent, None);
        assert_eq!(jsc1.stage_detail, None);

        let jsc2 = tracker.on_line("[youtube] [jsc:quickjs] Solving JS challenges using quickjs");
        assert_eq!(jsc2.stage, "solving_challenge");
        assert_eq!(jsc2.stage_detail.as_deref(), Some("Desafio 2"));

        // Never regresses back to extracting
        let reg = tracker.on_line("[youtube] Mtd24QIBJ5Y: Downloading player");
        assert_eq!(reg.stage, "solving_challenge");

        let dl = tracker.on_line(
            "[download]  23.5% of ~  7.20MiB at    1.50MiB/s ETA 00:12 (frag 4/17)",
        );
        assert_eq!(dl.stage, "downloading");
        assert_eq!(dl.status, "downloading");
        assert!((dl.percent.unwrap() - 23.5).abs() < 0.01);
        assert_eq!(dl.speed_bytes_per_sec, Some((1.50 * 1024.0 * 1024.0) as u64));
        assert_eq!(dl.eta_sec, Some(12));
        assert_eq!(dl.stage_detail.as_deref(), Some("Parte 4/17"));

        // Non-progress line must preserve last percent
        let noise = tracker.on_line("[debug] [hlsnative] Downloading m3u8 manifest");
        assert_eq!(noise.stage, "downloading");
        assert!((noise.percent.unwrap() - 23.5).abs() < 0.01);

        // Converting and deleting original file never regress
        let conv = tracker.on_line("[ExtractAudio] Destination: track.m4a");
        assert_eq!(conv.stage, "converting");
        assert_eq!(conv.status, "converting");
        assert_eq!(conv.percent, None);

        let del = tracker.on_line("Deleting original file track.webm (pass -k to keep)");
        assert_eq!(del.stage, "converting");
        assert_eq!(del.percent, None);

        let cover = tracker.on_line("[EmbedThumbnail] ffmpeg: Adding thumbnail to track.m4a");
        assert_eq!(cover.stage, "embedding_cover");
        assert_eq!(cover.status, "tagging");

        let saving = tracker.enter_stage(YtdlpProgressStage::Saving, None);
        assert_eq!(saving.stage, "saving");
        assert_eq!(saving.status, "indexing");

        let stdout = b"[download] 100%\nUDECK_OUTPUT_PATH:/tmp/staging/track.m4a\nDeleting original file\n";
        assert_eq!(
            extract_output_path(stdout).as_deref(),
            Some("/tmp/staging/track.m4a")
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn extract_cookies_from_browser_succeeds_when_cookies_written_despite_robots_txt_nonzero_exit() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let ytdlp_dir = dir.path().join("yt-dlp");
        std::fs::create_dir_all(&ytdlp_dir).unwrap();
        let tmp_path = ytdlp_dir.join("cookies.robots.txt.extract");

        // Stub yt-dlp writes valid YouTube Netscape cookies to tmp_path and exits 1 (simulating Unsupported URL: robots.txt)
        let script = dir.path().join("fake-ytdlp.sh");
        std::fs::write(
            &script,
            format!(
                "#!/bin/sh\nprintf '# Netscape HTTP Cookie File\\n.youtube.com\\tTRUE\\t/\\tTRUE\\t2147483647\\tLOGIN_INFO\\tabc123\\n.youtube.com\\tTRUE\\t/\\tTRUE\\t2147483647\\tSAPISID\\txyz789\\n' > \"{}\"\necho 'ERROR: Unsupported URL: https://www.youtube.com/robots.txt' >&2\nexit 1\n",
                tmp_path.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let dl = DesktopYtdlpDownloader::new(ytdlp_dir.clone(), None, None);
        let cmd = Command::new(&script);
        let status = dl
            .run_extract_cookies_command(
                "chrome",
                &tmp_path,
                cmd,
                std::time::Duration::from_secs(5),
            )
            .await
            .expect("should succeed when cookies file was written even if robots.txt exited 1");

        assert!(status.configured);
        assert_eq!(status.has_auth_cookies, Some(true));
    }
}
