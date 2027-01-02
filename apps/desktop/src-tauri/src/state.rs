use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::sync::Notify;

#[cfg(not(target_os = "android"))]
use udeck_core::adapters::FsStorage;
use udeck_core::albums::MusicBrainzClient;
use udeck_core::capabilities::RuntimeCapabilities;
use udeck_core::config::AppConfig;
use udeck_core::db::Database;
use udeck_core::jobs::JobManager;
use udeck_core::ports::{Downloader, LlmEngine, NoopLlmEngine, Player, Storage};

#[cfg(target_os = "android")]
use tauri::{AppHandle, Wry};

#[cfg(target_os = "android")]
use crate::android_adapters::{AndroidMedia3Player, AndroidSafStorage, AndroidYtdlpDownloader};

#[cfg(not(target_os = "android"))]
use udeck_core::adapters::{
    desktop_llm::DesktopLlamaEngine, desktop_player::DesktopAudioPlayer,
    desktop_ytdlp::DesktopYtdlpDownloader, switchable_player::SwitchablePlayer,
};

#[cfg(target_os = "linux")]
use udeck_core::adapters::mpris_coordinator::{ActivePlayerBackend, MprisCoordinator};
#[cfg(target_os = "linux")]
use udeck_core::capabilities::MprisOverrideMode;

pub struct ScanControl {
    cancelled: AtomicBool,
    skip_current: AtomicBool,
    pub skip_notify: Notify,
}

impl ScanControl {
    pub fn new() -> Self {
        Self {
            cancelled: AtomicBool::new(false),
            skip_current: AtomicBool::new(false),
            skip_notify: Notify::new(),
        }
    }

    pub fn reset(&self) {
        self.cancelled.store(false, Ordering::SeqCst);
        self.skip_current.store(false, Ordering::SeqCst);
    }

    pub fn request_cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.skip_notify.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    pub fn request_skip(&self) {
        self.skip_current.store(true, Ordering::SeqCst);
        self.skip_notify.notify_waiters();
    }

    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub fn take_skip(&self) -> bool {
        self.skip_current.swap(false, Ordering::SeqCst)
    }
}

#[cfg(not(target_os = "android"))]
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BundledBinaries {
    pub ytdlp: Option<PathBuf>,
    pub ffmpeg: Option<PathBuf>,
    pub js_runtime_arg: Option<String>,
    pub llama_server: Option<PathBuf>,
}

#[cfg(not(target_os = "android"))]
fn find_bundled_bin_dir(roots: &[PathBuf]) -> Option<PathBuf> {
    let platform_subdir = if cfg!(windows) {
        "win-x64"
    } else {
        "linux-x64"
    };
    for root in roots {
        let candidates = [
            root.join("resources").join("bin").join(platform_subdir),
            root.join("resources").join("bin"),
            root.join("bin").join(platform_subdir),
            root.join("bin"),
        ];
        if let Some(found) = candidates.into_iter().find(|p| p.is_dir()) {
            return Some(found);
        }
    }
    None
}

#[cfg(not(target_os = "android"))]
pub fn resolve_bundled_binaries(
    resource_dir: Option<&std::path::Path>,
    exe_dir: Option<&std::path::Path>,
) -> BundledBinaries {
    let mut roots = Vec::new();
    if let Some(dir) = resource_dir {
        roots.push(dir.to_path_buf());
    }
    if let Some(dir) = exe_dir {
        roots.push(dir.to_path_buf());
    }
    let bin_dir = find_bundled_bin_dir(&roots);
    let ytdlp_name = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
    let ffmpeg_name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    let qjs_name = if cfg!(windows) { "qjs.exe" } else { "qjs" };
    let llama_name = if cfg!(windows) { "llama-server.exe" } else { "llama-server" };

    BundledBinaries {
        ytdlp: bin_dir
            .as_ref()
            .map(|d| d.join(ytdlp_name))
            .filter(|p| p.is_file()),
        ffmpeg: bin_dir
            .as_ref()
            .map(|d| d.join(ffmpeg_name))
            .filter(|p| p.is_file()),
        js_runtime_arg: bin_dir
            .as_ref()
            .map(|d| d.join(qjs_name))
            .filter(|p| p.is_file())
            .map(|p| format!("quickjs:{}", p.to_string_lossy())),
        llama_server: bin_dir
            .as_ref()
            .map(|d| d.join(llama_name))
            .filter(|p| p.is_file()),
    }
}

pub struct CoreState {
    pub config: AppConfig,
    pub capabilities: RuntimeCapabilities,
    pub db: Arc<Database>,
    pub storage: Arc<dyn Storage>,
    pub jobs: Arc<JobManager>,
    pub scan_control: Arc<ScanControl>,
    pub player: Arc<dyn Player>,
    #[cfg(not(target_os = "android"))]
    pub native_player: Arc<DesktopAudioPlayer>,
    #[cfg(not(target_os = "android"))]
    #[allow(dead_code)]
    pub switchable_player: Arc<SwitchablePlayer>,
    #[cfg(target_os = "linux")]
    pub mpris_coordinator: Arc<MprisCoordinator>,
    pub downloader: Arc<dyn Downloader>,
    pub llm: Arc<dyn LlmEngine>,
    pub musicbrainz: Arc<MusicBrainzClient>,
    pub album_plan_lock: Arc<tokio::sync::Mutex<()>>,
    pub cover_extract_semaphore: Arc<tokio::sync::Semaphore>,
    pub download_semaphore: Arc<tokio::sync::Semaphore>,
    pub cover_search: Arc<udeck_core::cover_search::CoverSearchClient>,
    pub cover_candidates_cache: Arc<tokio::sync::RwLock<std::collections::HashMap<String, String>>>,
    pub cover_batch_cancel: Arc<std::sync::atomic::AtomicBool>,
    pub update_cancel: Arc<std::sync::atomic::AtomicBool>,
    pub update_cancel_notify: Arc<tokio::sync::Notify>,
    #[cfg(not(target_os = "android"))]
    pub desktop_llm: Arc<DesktopLlamaEngine>,
}

impl CoreState {
    #[cfg(not(target_os = "android"))]
    pub fn bootstrap(
        data_dir: PathBuf,
        music_dir: PathBuf,
        resource_dir: Option<PathBuf>,
    ) -> Result<Self, String> {
        let config = AppConfig::new(data_dir, music_dir);
        config.ensure_dirs().map_err(|e| e.to_string())?;
        let db = Arc::new(Database::open(&config.db_path()).map_err(|e| e.to_string())?);
        db.delete_expired_plans(chrono::Utc::now().timestamp()).map_err(|e| e.to_string())?;
        let storage: Arc<dyn Storage> = Arc::new(FsStorage);
        let jobs = Arc::new(JobManager::new(Arc::clone(&db)));
        jobs.recover_orphaned_jobs().map_err(|e| e.to_string())?;
        let scan_control = Arc::new(ScanControl::new());

        #[cfg(target_os = "linux")]
        let capabilities = RuntimeCapabilities::desktop_linux();
        #[cfg(target_os = "windows")]
        let capabilities = RuntimeCapabilities::desktop_windows();
        #[cfg(target_os = "android")]
        let capabilities = RuntimeCapabilities::android();

        #[cfg(not(target_os = "android"))]
        let native_player = Arc::new(DesktopAudioPlayer::new(Arc::clone(&db), true));

        #[cfg(not(target_os = "android"))]
        let switchable_player = Arc::new(SwitchablePlayer::new(native_player.clone()));

        #[cfg(target_os = "linux")]
        let mpris_coordinator = Arc::new(MprisCoordinator::new(
            ActivePlayerBackend::Native,
            MprisOverrideMode::Auto,
        ));

        #[cfg(not(target_os = "android"))]
        let player: Arc<dyn Player> = switchable_player.clone();

        #[cfg(not(target_os = "android"))]
        let bundled = {
            let exe_dir = std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.to_path_buf()));
            resolve_bundled_binaries(resource_dir.as_deref(), exe_dir.as_deref())
        };
        #[cfg(not(target_os = "android"))]
        let (bundled_ytdlp, bundled_ffmpeg, js_runtime_arg, bundled_llama_server) = (
            bundled.ytdlp,
            bundled.ffmpeg,
            bundled.js_runtime_arg,
            bundled.llama_server,
        );

        #[cfg(not(target_os = "android"))]
        let downloader: Arc<dyn Downloader> = Arc::new(
            DesktopYtdlpDownloader::new(config.ytdlp_dir(), bundled_ytdlp, js_runtime_arg)
                .with_ffmpeg(bundled_ffmpeg),
        );

        #[cfg(not(target_os = "android"))]
        let desktop_llm = Arc::new(
            DesktopLlamaEngine::new(
                "http://127.0.0.1:8080/v1/chat/completions".to_string(),
                config
                    .model_dir()
                    .join(udeck_core::adapters::desktop_llm::DEFAULT_MODEL_FILENAME),
                config.llm_intent_enabled,
            )
            .map_err(|e| e.to_string())?
            .with_server_bin(bundled_llama_server),
        );
        #[cfg(not(target_os = "android"))]
        let llm: Arc<dyn LlmEngine> = desktop_llm.clone();

        // Keep NoopLlmEngine referenced for Android/fallback paths
        let _noop_marker: fn() -> NoopLlmEngine = NoopLlmEngine::default;
        let _ = _noop_marker;

        let musicbrainz = Arc::new(
            MusicBrainzClient::new(
                config.musicbrainz_user_agent.clone(),
                config.musicbrainz_cache_ttl_sec,
            )
            .map_err(|e| e.to_string())?,
        );

        let cover_search = Arc::new(
            udeck_core::cover_search::CoverSearchClient::new(&config.musicbrainz_user_agent)
                .map_err(|e| e.to_string())?,
        );

        Ok(Self {
            config,
            capabilities,
            db,
            storage,
            jobs,
            scan_control,
            player,
            native_player,
            switchable_player,
            #[cfg(target_os = "linux")]
            mpris_coordinator,
            downloader,
            llm,
            musicbrainz,
            album_plan_lock: Arc::new(tokio::sync::Mutex::new(())),
            cover_extract_semaphore: Arc::new(tokio::sync::Semaphore::new(3)),
            download_semaphore: Arc::new(tokio::sync::Semaphore::new(
                udeck_core::jobs::resolve_download_concurrency(),
            )),
            cover_search,
            cover_candidates_cache: Arc::new(tokio::sync::RwLock::new(std::collections::HashMap::new())),
            cover_batch_cancel: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            update_cancel: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            update_cancel_notify: Arc::new(tokio::sync::Notify::new()),
            desktop_llm,
        })
    }

    #[cfg(target_os = "android")]
    pub fn bootstrap_android(
        app: AppHandle<Wry>,
        data_dir: PathBuf,
        music_dir: PathBuf,
    ) -> Result<Self, String> {
        let config = AppConfig::new(data_dir, music_dir);
        config.ensure_dirs().map_err(|e| e.to_string())?;
        let db = Arc::new(Database::open(&config.db_path()).map_err(|e| e.to_string())?);
        db.delete_expired_plans(chrono::Utc::now().timestamp()).map_err(|e| e.to_string())?;
        let storage: Arc<dyn Storage> = Arc::new(AndroidSafStorage::new(app.clone()));
        let jobs = Arc::new(JobManager::new(Arc::clone(&db)));
        jobs.recover_orphaned_jobs().map_err(|e| e.to_string())?;
        let scan_control = Arc::new(ScanControl::new());
        let capabilities = RuntimeCapabilities::android();
        let player: Arc<dyn Player> = Arc::new(AndroidMedia3Player::new(app.clone(), Arc::clone(&db)));
        let downloader: Arc<dyn Downloader> = Arc::new(AndroidYtdlpDownloader::new(app));
        let llm: Arc<dyn LlmEngine> = Arc::new(NoopLlmEngine);
        let musicbrainz = Arc::new(
            MusicBrainzClient::new(
                config.musicbrainz_user_agent.clone(),
                config.musicbrainz_cache_ttl_sec,
            )
            .map_err(|e| e.to_string())?,
        );

        let cover_search = Arc::new(
            udeck_core::cover_search::CoverSearchClient::new(&config.musicbrainz_user_agent)
                .map_err(|e| e.to_string())?,
        );

        Ok(Self {
            config,
            capabilities,
            db,
            storage,
            jobs,
            scan_control,
            player,
            downloader,
            llm,
            musicbrainz,
            album_plan_lock: Arc::new(tokio::sync::Mutex::new(())),
            cover_extract_semaphore: Arc::new(tokio::sync::Semaphore::new(3)),
            download_semaphore: Arc::new(tokio::sync::Semaphore::new(
                udeck_core::jobs::resolve_download_concurrency(),
            )),
            cover_search,
            cover_candidates_cache: Arc::new(tokio::sync::RwLock::new(std::collections::HashMap::new())),
            cover_batch_cancel: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            update_cancel: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            update_cancel_notify: Arc::new(tokio::sync::Notify::new()),
        })
    }
}

#[cfg(all(test, not(target_os = "android")))]
mod tests {
    use super::*;

    #[test]
    fn resolves_bundled_binaries_from_resource_dir_when_exe_dir_is_usr_bin() {
        let base = std::env::temp_dir().join(format!("udeck_f04_test_{}", uuid::Uuid::new_v4()));
        let exe_dir = base.join("usr").join("bin");
        let resource_dir = base.join("usr").join("lib").join("Udeck");
        let platform_subdir = if cfg!(windows) {
            "win-x64"
        } else {
            "linux-x64"
        };
        let bin_dir = resource_dir.join("resources").join("bin").join(platform_subdir);
        std::fs::create_dir_all(&exe_dir).unwrap();
        std::fs::create_dir_all(&bin_dir).unwrap();

        let ytdlp_name = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
        let ffmpeg_name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
        let qjs_name = if cfg!(windows) { "qjs.exe" } else { "qjs" };
        let llama_name = if cfg!(windows) { "llama-server.exe" } else { "llama-server" };

        for name in [ytdlp_name, ffmpeg_name, qjs_name, llama_name] {
            std::fs::write(bin_dir.join(name), b"stub").unwrap();
        }

        let resolved = resolve_bundled_binaries(Some(&resource_dir), Some(&exe_dir));

        let _ = std::fs::remove_dir_all(&base);

        assert_eq!(resolved.ytdlp, Some(bin_dir.join(ytdlp_name)));
        assert_eq!(resolved.ffmpeg, Some(bin_dir.join(ffmpeg_name)));
        assert_eq!(
            resolved.js_runtime_arg,
            Some(format!("quickjs:{}", bin_dir.join(qjs_name).to_string_lossy()))
        );
        assert_eq!(resolved.llama_server, Some(bin_dir.join(llama_name)));
    }

    #[test]
    fn bootstrap_recovers_orphaned_jobs() {
        let dir = std::env::temp_dir().join(format!("udeck_f13_state_{}", uuid::Uuid::new_v4()));
        let data_dir = dir.join("data");
        let music_dir = dir.join("music");
        let cfg = AppConfig::new(data_dir.clone(), music_dir.clone());
        cfg.ensure_dirs().unwrap();
        let db = Arc::new(Database::open(&cfg.db_path()).unwrap());
        let jobs = JobManager::new(Arc::clone(&db));
        let j = jobs.create_job("Orphaned Track", "m4a", None).unwrap();
        jobs.update_status(&j.job_id, "downloading", 35.0, None, None).unwrap();
        drop(jobs);
        drop(db);

        let state = CoreState::bootstrap(data_dir, music_dir, None).expect("bootstrap");
        let after = state.db.get_job(&j.job_id).unwrap().unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(after.status, "interrupted");
        assert_eq!(after.progress_pct, 0.0);
    }
}
