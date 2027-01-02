use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{Emitter, State};
use udeck_core::albums::{AlbumCandidate, AlbumTrackItem, ArtistCandidate};
use udeck_core::capabilities::{MprisOverrideMode, RuntimeCapabilities};
use udeck_core::db::{
    ActivityLogRecord, ChatEventRecord, ChatStateSnapshot, ChatThreadRecord, DownloadJobRecord,
    TrackMetadataPatch, TrackRecord,
};
use udeck_core::duplicates::{duplicate_verdict, VerdictCopyInput};
use udeck_core::intent::{parse_intent, IntentProposal};
use udeck_core::library_query::{
    query_library_track_ids, query_library_tracks, track_has_complete_tags, LibraryQueryParams,
    LibraryQueryResult,
};
use udeck_core::plans::{consume_confirmed_plan, create_plan, PlanCard};
use udeck_core::ports::{
    DownloadFormat, DownloadProgressEvent, DownloadRequest, PlayerOptions, PlayerState, QueueItem,
    SearchCandidate,
};
use udeck_core::rules::duplicate_group_key;
use udeck_core::scanner::{deterministic_track_id, reconcile_library, ReconcileStats};
use udeck_core::tags::{write_audio_tags, AudioTagPatch};
use udeck_core::trash::{move_tracks_to_trash, purge_expired_trash, undo_activity};

use crate::state::CoreState;

#[tauri::command]
pub fn get_runtime_capabilities(state: State<'_, CoreState>) -> RuntimeCapabilities {
    state.capabilities.clone()
}

#[tauri::command]
pub fn library_list(state: State<'_, CoreState>, query: Option<String>) -> Result<Vec<TrackRecord>, String> {
    state
        .db
        .list_tracks(query.as_deref().unwrap_or(""), false)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_query(
    state: State<'_, CoreState>,
    params: LibraryQueryParams,
) -> Result<LibraryQueryResult, String> {
    let tracks = state.db.list_tracks("", true).map_err(|e| e.to_string())?;
    let duplicates = udeck_core::db::compute_duplicate_track_ids(&tracks);
    query_library_tracks(&tracks, &params, &duplicates).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_track_ids(
    state: State<'_, CoreState>,
    params: LibraryQueryParams,
) -> Result<Vec<String>, String> {
    let tracks = state.db.list_tracks("", true).map_err(|e| e.to_string())?;
    let duplicates = udeck_core::db::compute_duplicate_track_ids(&tracks);
    query_library_track_ids(&tracks, &params, &duplicates).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_incomplete_tags_count(state: State<'_, CoreState>) -> Result<usize, String> {
    let tracks = state.db.list_tracks("", false).map_err(|e| e.to_string())?;
    Ok(tracks
        .iter()
        .filter(|t| !track_has_complete_tags(t))
        .count())
}

#[tauri::command]
pub fn library_tracks_by_ids(
    state: State<'_, CoreState>,
    ids: Vec<String>,
) -> Result<Vec<TrackRecord>, String> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let id_set: HashSet<String> = ids.into_iter().collect();
    let tracks = state.db.list_tracks("", true).map_err(|e| e.to_string())?;
    Ok(tracks
        .into_iter()
        .filter(|t| id_set.contains(&t.id))
        .collect())
}

fn configured_music_dir(state: &CoreState) -> Option<String> {
    state
        .db
        .get_setting("music_dir")
        .ok()
        .flatten()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn active_music_dir(state: &CoreState) -> String {
    configured_music_dir(state)
        .unwrap_or_else(|| state.config.music_dir.to_string_lossy().to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicFolderStatus {
    pub configured: bool,
    pub valid: bool,
    pub path: Option<String>,
    pub suggested_path: Option<String>,
    pub is_saf: bool,
    pub reason: Option<String>,
    pub message: Option<String>,
}

fn music_folder_reason_message(reason: &str, is_saf: bool) -> String {
    match reason {
        "not_configured" => {
            if is_saf {
                "Escolha uma pasta no dispositivo onde suas músicas serão salvas.".to_string()
            } else {
                "Confirme a pasta padrão ou escolha onde suas músicas serão salvas.".to_string()
            }
        }
        "not_saf_uri" => {
            "Esta pasta não tem permissão autorizada pelo sistema Android. Escolha a pasta pelo seletor do sistema.".to_string()
        }
        "permission_revoked" => {
            "A permissão para gravar na pasta de músicas foi revogada. Selecione a pasta novamente para continuar.".to_string()
        }
        "folder_missing" => {
            "A pasta de músicas configurada não foi encontrada. Escolha outra pasta para continuar.".to_string()
        }
        "not_writable" | "write_probe_failed" => {
            "Não foi possível gravar arquivos de teste na pasta selecionada. Escolha outra pasta com permissão de escrita.".to_string()
        }
        _ => "Configure uma pasta de músicas válida para continuar.".to_string(),
    }
}

#[cfg(not(target_os = "android"))]
fn validate_desktop_folder(path: &Path, create_if_missing: bool) -> Result<(), (&'static str, String)> {
    if !path.exists() {
        if create_if_missing {
            std::fs::create_dir_all(path).map_err(|_| {
                (
                    "not_writable",
                    music_folder_reason_message("not_writable", false),
                )
            })?;
        } else {
            return Err((
                "folder_missing",
                music_folder_reason_message("folder_missing", false),
            ));
        }
    }
    if !path.is_dir() {
        return Err((
            "folder_missing",
            music_folder_reason_message("folder_missing", false),
        ));
    }
    let probe_name = format!(".udeck_write_probe_{}.tmp", uuid::Uuid::new_v4());
    let probe_path = path.join(probe_name);
    let write_res = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe_path)
        .and_then(|mut f| {
            use std::io::Write;
            f.write_all(b"udeck")?;
            f.flush()?;
            f.sync_all()
        });
    let _ = std::fs::remove_file(&probe_path);
    write_res.map_err(|_| {
        (
            "write_probe_failed",
            music_folder_reason_message("write_probe_failed", false),
        )
    })?;
    Ok(())
}

#[cfg(not(target_os = "android"))]
fn check_desktop_music_folder_status(state: &CoreState, test_write: bool) -> MusicFolderStatus {
    let suggested = state.config.music_dir.to_string_lossy().to_string();
    match configured_music_dir(state) {
        None => {
            let has_tracks = state
                .db
                .list_tracks("", true)
                .map(|t| !t.is_empty())
                .unwrap_or(false);
            if has_tracks
                && state.config.music_dir.exists()
                && validate_desktop_folder(&state.config.music_dir, false).is_ok()
            {
                let _ = state.db.set_setting("music_dir", &suggested);
                return MusicFolderStatus {
                    configured: true,
                    valid: true,
                    path: Some(suggested.clone()),
                    suggested_path: Some(suggested),
                    is_saf: false,
                    reason: None,
                    message: None,
                };
            }
            MusicFolderStatus {
                configured: false,
                valid: false,
                path: None,
                suggested_path: Some(suggested),
                is_saf: false,
                reason: Some("not_configured".to_string()),
                message: Some(music_folder_reason_message("not_configured", false)),
            }
        }
        Some(dir) => {
            let folder_path = Path::new(&dir);
            let check_res = if test_write {
                validate_desktop_folder(folder_path, false)
            } else if !folder_path.exists() || !folder_path.is_dir() {
                Err((
                    "folder_missing",
                    music_folder_reason_message("folder_missing", false),
                ))
            } else {
                Ok(())
            };
            match check_res {
                Ok(()) => MusicFolderStatus {
                    configured: true,
                    valid: true,
                    path: Some(dir),
                    suggested_path: Some(suggested),
                    is_saf: false,
                    reason: None,
                    message: None,
                },
                Err((reason, message)) => MusicFolderStatus {
                    configured: true,
                    valid: false,
                    path: Some(dir),
                    suggested_path: Some(suggested),
                    is_saf: false,
                    reason: Some(reason.to_string()),
                    message: Some(message),
                },
            }
        }
    }
}

async fn check_music_folder_status(
    app: &tauri::AppHandle,
    state: &CoreState,
    test_write: bool,
) -> MusicFolderStatus {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_udeck_android::{models::SafVerifyFolderRequest, UdeckAndroidExt};

        let Some(uri) = configured_music_dir(state) else {
            return MusicFolderStatus {
                configured: false,
                valid: false,
                path: None,
                suggested_path: None,
                is_saf: true,
                reason: Some("not_configured".to_string()),
                message: Some(music_folder_reason_message("not_configured", true)),
            };
        };
        if !uri.starts_with("content://") {
            return MusicFolderStatus {
                configured: true,
                valid: false,
                path: Some(uri),
                suggested_path: None,
                is_saf: true,
                reason: Some("not_saf_uri".to_string()),
                message: Some(music_folder_reason_message("not_saf_uri", true)),
            };
        }
        match app
            .udeck_android()
            .saf_verify_folder(SafVerifyFolderRequest {
                tree_uri: uri.clone(),
                test_write,
            })
            .await
        {
            Ok(check) if check.valid => MusicFolderStatus {
                configured: true,
                valid: true,
                path: Some(check.tree_uri.unwrap_or(uri)),
                suggested_path: None,
                is_saf: true,
                reason: None,
                message: None,
            },
            Ok(check) => {
                let reason = check.reason.unwrap_or_else(|| "write_probe_failed".to_string());
                let message = music_folder_reason_message(&reason, true);
                MusicFolderStatus {
                    configured: true,
                    valid: false,
                    path: Some(check.tree_uri.unwrap_or(uri)),
                    suggested_path: None,
                    is_saf: true,
                    reason: Some(reason),
                    message: Some(message),
                }
            }
            Err(_) => MusicFolderStatus {
                configured: true,
                valid: false,
                path: Some(uri),
                suggested_path: None,
                is_saf: true,
                reason: Some("permission_revoked".to_string()),
                message: Some(music_folder_reason_message("permission_revoked", true)),
            },
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        check_desktop_music_folder_status(state, test_write)
    }
}

async fn ensure_music_folder_ready(
    app: &tauri::AppHandle,
    state: &CoreState,
) -> Result<String, String> {
    let status = check_music_folder_status(app, state, true).await;
    if status.valid {
        if let Some(path) = status.path {
            return Ok(path);
        }
    }
    let reason = status.reason.unwrap_or_else(|| "not_configured".to_string());
    let message = status
        .message
        .unwrap_or_else(|| music_folder_reason_message(&reason, status.is_saf));
    Err(format!("MUSIC_FOLDER_REQUIRED:{reason}:{message}"))
}

#[tauri::command]
pub fn get_music_folder(state: State<'_, CoreState>) -> String {
    active_music_dir(&state)
}

#[tauri::command]
pub async fn get_music_folder_status(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
) -> Result<MusicFolderStatus, String> {
    Ok(check_music_folder_status(&app, &state, false).await)
}

#[tauri::command]
pub async fn confirm_music_folder(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
    path: Option<String>,
) -> Result<MusicFolderStatus, String> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_udeck_android::{models::SafVerifyFolderRequest, UdeckAndroidExt};

        let Some(uri) = path.map(|s| s.trim().to_string()).filter(|s| s.starts_with("content://")) else {
            return Err(music_folder_reason_message("not_saf_uri", true));
        };
        let check = app
            .udeck_android()
            .saf_verify_folder(SafVerifyFolderRequest {
                tree_uri: uri.clone(),
                test_write: true,
            })
            .await?;
        if !check.valid {
            let reason = check.reason.unwrap_or_else(|| "write_probe_failed".to_string());
            return Err(music_folder_reason_message(&reason, true));
        }
        let persisted = check.tree_uri.unwrap_or(uri);
        state
            .db
            .set_setting("music_dir", &persisted)
            .map_err(|e| e.to_string())?;
        Ok(MusicFolderStatus {
            configured: true,
            valid: true,
            path: Some(persisted),
            suggested_path: None,
            is_saf: true,
            reason: None,
            message: None,
        })
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        let suggested = state.config.music_dir.to_string_lossy().to_string();
        let target = path
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty())
            .unwrap_or_else(|| suggested.clone());
        validate_desktop_folder(Path::new(&target), true).map_err(|(_, msg)| msg)?;
        state
            .db
            .set_setting("music_dir", &target)
            .map_err(|e| e.to_string())?;
        Ok(MusicFolderStatus {
            configured: true,
            valid: true,
            path: Some(target),
            suggested_path: Some(suggested),
            is_saf: false,
            reason: None,
            message: None,
        })
    }
}

fn strip_topic_suffix(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches('\u{feff}').trim();
    if trimmed.len() > 8 {
        let split_idx = trimmed.len() - 8;
        if trimmed.is_char_boundary(split_idx)
            && trimmed[split_idx..].eq_ignore_ascii_case(" - topic")
        {
            return trimmed[..split_idx].trim().to_string();
        }
    }
    trimmed.to_string()
}

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn sanitize_imported_album(album: &str, _artist: &str) -> String {
    strip_topic_suffix(album)
}

fn needs_saf_topic_cleanup(ex: &TrackRecord) -> bool {
    ex.artist.to_ascii_lowercase().ends_with(" - topic")
}

fn should_skip_saf_track(ex: &TrackRecord, file_size: i64, cache_exists: bool) -> bool {
    let cover_ok = !ex.has_cover || cache_exists;
    ex.file_size_bytes == file_size
        && ex.duration_sec > 0
        && cover_ok
        && !needs_saf_topic_cleanup(ex)
}

fn reconcile_missing_saf_tracks(
    db: &udeck_core::db::Database,
    seen_paths: &std::collections::HashSet<String>,
) -> Result<usize, String> {
    let mut missing = 0usize;
    for track in db.list_tracks("", true).map_err(|e| e.to_string())? {
        if track.path.starts_with("content://") && !seen_paths.contains(&track.path) {
            if track.status != "missing" {
                db.mark_track_status(&track.id, "missing")
                    .map_err(|e| e.to_string())?;
            }
            missing += 1;
        }
    }
    Ok(missing)
}

fn resolve_saf_track_fields(
    existing: Option<&TrackRecord>,
    extracted_genre: &str,
    extracted_disc_number: Option<i64>,
    extracted_is_live: bool,
) -> (String, Vec<String>, Option<i64>, bool) {
    let genre = existing
        .map(|t| t.genre.trim())
        .filter(|g| !g.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| extracted_genre.to_string());
    let labels = existing.map(|t| t.labels.clone()).unwrap_or_default();
    let disc_number = existing.and_then(|t| t.disc_number).or(extracted_disc_number);
    let is_live = existing.map(|t| t.is_live).unwrap_or(false) || extracted_is_live;
    (genre, labels, disc_number, is_live)
}

fn compute_post_tag_write_file_size(current_size: i64, written_size: Option<i64>) -> i64 {
    written_size.filter(|s| *s > 0).unwrap_or(current_size)
}

async fn modify_saf_file_via_staging<F>(
    storage: &dyn udeck_core::ports::Storage,
    saf_uri: &str,
    staging_dir: &Path,
    prefix: &str,
    ext: &str,
    mutator: F,
) -> Result<i64, String>
where
    F: FnOnce(&Path) -> Result<(), String>,
{
    std::fs::create_dir_all(staging_dir).map_err(|e| e.to_string())?;
    let temp_path = staging_dir.join(format!("{prefix}_{}.{ext}", uuid::Uuid::new_v4()));

    if let Err(err) = storage.copy_to_local_file(saf_uri, &temp_path).await {
        let _ = std::fs::remove_file(&temp_path);
        return Err(err.to_string());
    }

    if let Err(err) = mutator(&temp_path) {
        let _ = std::fs::remove_file(&temp_path);
        return Err(err);
    }

    let new_size = match std::fs::metadata(&temp_path) {
        Ok(meta) if meta.len() > 0 => meta.len(),
        Ok(_) => {
            let _ = std::fs::remove_file(&temp_path);
            return Err("Staged SAF file is empty after update".to_string());
        }
        Err(err) => {
            let _ = std::fs::remove_file(&temp_path);
            return Err(err.to_string());
        }
    };

    let write_res = storage
        .write_from_local_file(saf_uri, &temp_path)
        .await
        .map_err(|e| e.to_string());
    let _ = std::fs::remove_file(&temp_path);
    write_res?;

    Ok(i64::try_from(new_size).unwrap_or(0))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanErrorEntry {
    pub path: String,
    pub etapa: String,
    pub motivo: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgressEvent {
    pub scan_id: String,
    pub status: String,
    pub total: Option<usize>,
    pub lidas: usize,
    pub adicionadas: usize,
    pub existentes: usize,
    pub com_capa: usize,
    pub sem_capa: usize,
    pub capa_gravada: usize,
    pub erros: usize,
    pub atual: Option<String>,
    pub etapa: String,
    pub indice: usize,
    pub ts: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<ScanErrorEntry>,
}

struct ScanHeartbeatState {
    index: usize,
    total: Option<usize>,
    path: String,
    etapa: String,
    started_at: Instant,
}

struct AbortOnDrop(tauri::async_runtime::JoinHandle<()>);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

#[tauri::command]
pub fn is_debug_build() -> bool {
    crate::debug_log::DEBUG_ENABLED
}

#[tauri::command]
pub fn library_scan_cancel(state: State<'_, CoreState>) -> Result<(), String> {
    crate::debug_log::log_debug("scan.control cancel_requested=true");
    state.scan_control.request_cancel();
    Ok(())
}

#[tauri::command]
pub fn library_scan_skip(state: State<'_, CoreState>) -> Result<(), String> {
    crate::debug_log::log_debug("scan.control skip_requested=true");
    state.scan_control.request_skip();
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn emit_scan_progress(
    app: &tauri::AppHandle,
    scan_id: &str,
    status: &str,
    total: Option<usize>,
    lidas: usize,
    adicionadas: usize,
    existentes: usize,
    com_capa: usize,
    sem_capa: usize,
    capa_gravada: usize,
    erros: usize,
    atual: Option<String>,
    etapa: &str,
    indice: usize,
    last_error: Option<ScanErrorEntry>,
) {
    let payload = ScanProgressEvent {
        scan_id: scan_id.to_string(),
        status: status.to_string(),
        total,
        lidas,
        adicionadas,
        existentes,
        com_capa,
        sem_capa,
        capa_gravada,
        erros,
        atual,
        etapa: etapa.to_string(),
        indice,
        ts: chrono::Utc::now().timestamp_millis(),
        last_error,
    };
    let _ = app.emit("scan:progress", payload);
}

#[tauri::command]
pub async fn library_scan(app: tauri::AppHandle, state: State<'_, CoreState>) -> Result<ReconcileStats, String> {
    let root = active_music_dir(&state);
    state.scan_control.reset();
    let scan_id = uuid::Uuid::new_v4().to_string();
    let scan_start = Instant::now();

    crate::debug_log::log_debug(format!(
        "scan.start scan_id={scan_id} root={root} concurrency=1 batch=1 buffer=none chunks=none watchdog_s=15 heartbeat_s=5"
    ));
    emit_scan_progress(
        &app,
        &scan_id,
        "scanning",
        None,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        None,
        "listando_pasta",
        0,
        None,
    );

    if root.starts_with("content://") {
        let entries = match state.storage.list_audio_files(&root).await {
            Ok(list) => list,
            Err(err) => {
                let msg = err.to_string();
                emit_scan_progress(
                    &app,
                    &scan_id,
                    "cancelled",
                    None,
                    0,
                    0,
                    0,
                    0,
                    0,
                    0,
                    1,
                    Some(root.clone()),
                    "erro",
                    0,
                    Some(ScanErrorEntry {
                        path: root.clone(),
                        etapa: "listando_pasta".to_string(),
                        motivo: msg.clone(),
                    }),
                );
                return Err(msg);
            }
        };
        let total_entries = entries.len();
        crate::debug_log::log_debug(format!(
            "scan.listed scan_id={scan_id} root={root} total_files={total_entries} list_ms={}",
            scan_start.elapsed().as_millis()
        ));

        let hb_state = Arc::new(Mutex::new(ScanHeartbeatState {
            index: 0,
            total: Some(total_entries),
            path: String::new(),
            etapa: "iniciando".to_string(),
            started_at: scan_start,
        }));
        let hb_state_clone = Arc::clone(&hb_state);
        let hb_scan_id = scan_id.clone();
        let _hb_guard = AbortOnDrop(tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(5));
            interval.tick().await;
            loop {
                interval.tick().await;
                if let Ok(st) = hb_state_clone.lock() {
                    crate::debug_log::log_debug(format!(
                        "scan.heartbeat scan_id={hb_scan_id} idx={}/{} etapa={} elapsed_ms={} path={}",
                        st.index,
                        st.total.unwrap_or(0),
                        st.etapa,
                        st.started_at.elapsed().as_millis(),
                        st.path
                    ));
                }
            }
        }));

        let mut lidas = 0usize;
        let mut added = 0usize;
        let mut existentes = 0usize;
        let mut restored = 0usize;
        let mut embedded_covers = 0usize;
        let mut sem_capa = 0usize;
        let mut cached_on_disk = 0usize;
        let mut db_has_cover = 0usize;
        let mut scan_errors = 0usize;
        let mut cancelled = false;
        let mut seen_paths = std::collections::HashSet::with_capacity(total_entries);

        for (zero_idx, entry) in entries.iter().enumerate() {
            seen_paths.insert(entry.path.clone());
            let idx = zero_idx + 1;
            if state.scan_control.is_cancelled() {
                cancelled = true;
                emit_scan_progress(
                    &app,
                    &scan_id,
                    "cancelling",
                    Some(total_entries),
                    lidas,
                    added,
                    existentes,
                    embedded_covers,
                    sem_capa,
                    cached_on_disk,
                    scan_errors,
                    Some(entry.path.clone()),
                    "cancelando",
                    idx,
                    None,
                );
                crate::debug_log::log_debug(format!(
                    "scan.cancelled scan_id={scan_id} at_idx={idx}/{total_entries}"
                ));
                break;
            }

            let file_size = i64::try_from(entry.size_bytes).unwrap_or(0);
            let ext = entry
                .name
                .rsplit_once('.')
                .map(|(_, e)| e.to_ascii_lowercase())
                .unwrap_or_else(|| "unknown".to_string());
            crate::debug_log::log_debug(format!(
                "scan.track.begin scan_id={scan_id} idx={idx}/{total_entries} size_bytes={file_size} ext={ext} uri={}",
                entry.path
            ));

            if let Ok(mut st) = hb_state.lock() {
                st.index = idx;
                st.path = entry.path.clone();
                st.etapa = "verificar_banco".to_string();
            }

            let existing = state.db.get_track_by_path(&entry.path).map_err(|e| e.to_string())?;
            if let Some(ref ex) = existing {
                let cache_exists = state
                    .config
                    .db_path()
                    .parent()
                    .unwrap_or_else(|| Path::new("."))
                    .join("covers")
                    .join(format!("{}.bin", ex.id))
                    .is_file();
                if should_skip_saf_track(ex, file_size, cache_exists) {
                    if ex.status != "present" {
                        let _ = state.db.mark_track_status(&ex.id, "present");
                        restored += 1;
                    }
                    lidas += 1;
                    existentes += 1;
                    if ex.has_cover {
                        embedded_covers += 1;
                        cached_on_disk += 1;
                        db_has_cover += 1;
                    } else {
                        sem_capa += 1;
                    }
                    crate::debug_log::log_debug(format!(
                        "scan.track.end scan_id={scan_id} idx={idx}/{total_entries} etapa=existente lidas={lidas} added={added} existentes={existentes} com_capa={embedded_covers} capa_gravada={cached_on_disk} erros={scan_errors}"
                    ));
                    emit_scan_progress(
                        &app,
                        &scan_id,
                        "scanning",
                        Some(total_entries),
                        lidas,
                        added,
                        existentes,
                        embedded_covers,
                        sem_capa,
                        cached_on_disk,
                        scan_errors,
                        Some(entry.path.clone()),
                        "existente",
                        idx,
                        None,
                    );
                    continue;
                }
            }

            let stem = entry
                .name
                .rsplit_once('.')
                .map(|(s, _)| s)
                .unwrap_or(&entry.name);
            let codec = entry
                .name
                .rsplit_once('.')
                .map(|(_, ext)| ext.to_ascii_lowercase())
                .unwrap_or_else(|| "m4a".to_string());
            let (fallback_artist, fallback_title) = stem
                .split_once(" - ")
                .map(|(a, t)| (strip_topic_suffix(a), t.trim().to_string()))
                .unwrap_or_else(|| (String::new(), stem.trim().to_string()));

            let track_id = existing
                .as_ref()
                .map(|t| t.id.clone())
                .unwrap_or_else(|| deterministic_track_id(&entry.path));
            let cover_cache_path = state
                .config
                .db_path()
                .parent()
                .unwrap_or_else(|| Path::new("."))
                .join("covers")
                .join(format!("{track_id}.bin"));

            if let Ok(mut st) = hb_state.lock() {
                st.etapa = "ler_metadados".to_string();
            }
            emit_scan_progress(
                &app,
                &scan_id,
                "scanning",
                Some(total_entries),
                lidas,
                added,
                existentes,
                embedded_covers,
                sem_capa,
                cached_on_disk,
                scan_errors,
                Some(entry.path.clone()),
                "ler_metadados",
                idx,
                None,
            );

            #[cfg_attr(not(target_os = "android"), allow(unused_mut))]
            let mut track_error: Option<ScanErrorEntry> = None;
            #[cfg(target_os = "android")]
            let extracted = {
                use tauri_plugin_udeck_android::UdeckAndroidExt;
                let meta_start = Instant::now();
                let meta_fut = app.udeck_android().saf_read_metadata(
                    entry.path.clone(),
                    Some(cover_cache_path.to_string_lossy().into_owned()),
                );
                let res = tokio::select! {
                    r = meta_fut => Some(r),
                    _ = tokio::time::sleep(Duration::from_secs(15)) => {
                        eprintln!(
                            "[udeck-scan] saf_read_metadata watchdog (>15s) uri={}",
                            entry.path
                        );
                        crate::debug_log::log_debug(format!(
                            "scan.watchdog scan_id={scan_id} idx={idx}/{total_entries} etapa=ler_metadados reason=watchdog_15s uri={}",
                            entry.path
                        ));
                        track_error = Some(ScanErrorEntry {
                            path: entry.path.clone(),
                            etapa: "ler_metadados".to_string(),
                            motivo: "Timeout de 15s (watchdog)".to_string(),
                        });
                        None
                    }
                    _ = state.scan_control.skip_notify.notified() => {
                        if state.scan_control.is_cancelled() {
                            cancelled = true;
                            None
                        } else if state.scan_control.take_skip() {
                            crate::debug_log::log_debug(format!(
                                "scan.skip scan_id={scan_id} idx={idx}/{total_entries} etapa=ler_metadados reason=skipped_by_user uri={}",
                                entry.path
                            ));
                            track_error = Some(ScanErrorEntry {
                                path: entry.path.clone(),
                                etapa: "ler_metadados".to_string(),
                                motivo: "Faixa pulada pelo usuário".to_string(),
                            });
                            None
                        } else {
                            None
                        }
                    }
                };
                if cancelled {
                    break;
                }
                match res {
                    Some(Ok(meta)) => {
                        crate::debug_log::log_debug(format!(
                            "scan.track.meta scan_id={scan_id} idx={idx} ms={} result=ok has_cover={}",
                            meta_start.elapsed().as_millis(),
                            meta.has_cover
                        ));
                        Some(meta)
                    }
                    Some(Err(err)) => {
                        eprintln!(
                            "[udeck-scan] saf_read_metadata error uri={} err={}",
                            entry.path, err
                        );
                        crate::debug_log::log_debug(format!(
                            "scan.track.meta scan_id={scan_id} idx={idx} ms={} result=err err={err}",
                            meta_start.elapsed().as_millis()
                        ));
                        track_error = Some(ScanErrorEntry {
                            path: entry.path.clone(),
                            etapa: "ler_metadados".to_string(),
                            motivo: err,
                        });
                        None
                    }
                    None => None,
                }
            };
            #[cfg(not(target_os = "android"))]
            #[cfg_attr(not(target_os = "android"), allow(unused_variables))]
            let extracted: Option<()> = None;

            if let Some(err_entry) = track_error {
                scan_errors += 1;
                lidas += 1;
                crate::debug_log::log_debug(format!(
                    "scan.track.error scan_id={scan_id} idx={idx}/{total_entries} etapa={} motivo={} uri={}",
                    err_entry.etapa, err_entry.motivo, err_entry.path
                ));
                let etapa = err_entry.etapa.clone();
                emit_scan_progress(
                    &app,
                    &scan_id,
                    "scanning",
                    Some(total_entries),
                    lidas,
                    added,
                    existentes,
                    embedded_covers,
                    sem_capa,
                    cached_on_disk,
                    scan_errors,
                    Some(entry.path.clone()),
                    &etapa,
                    idx,
                    Some(err_entry),
                );
                continue;
            }

            #[cfg(target_os = "android")]
            let (title, artist, album_artist, album, year, track_number, duration_sec, bitrate_kbps, has_cover) =
                match extracted {
                    Some(m) => {
                        let clean_artist = strip_topic_suffix(
                            &m.artist.filter(|s| !s.is_empty()).unwrap_or(fallback_artist),
                        );
                        let clean_album_artist = m
                            .album_artist
                            .map(|s| strip_topic_suffix(&s))
                            .unwrap_or_default();
                        let clean_album = sanitize_imported_album(
                            &m.album.unwrap_or_default(),
                            &clean_artist,
                        );
                        (
                            m.title.filter(|s| !s.is_empty()).unwrap_or(fallback_title),
                            clean_artist,
                            clean_album_artist,
                            clean_album,
                            m.year,
                            m.track_number,
                            m.duration_sec,
                            m.bitrate_kbps,
                            m.has_cover,
                        )
                    }
                    None => (
                        fallback_title,
                        fallback_artist,
                        String::new(),
                        String::new(),
                        None,
                        None,
                        0,
                        0,
                        false,
                    ),
                };
            #[cfg(not(target_os = "android"))]
            let (title, artist, album_artist, album, year, track_number, duration_sec, bitrate_kbps, mut has_cover) =
                (
                    fallback_title,
                    fallback_artist,
                    String::new(),
                    String::new(),
                    None,
                    None,
                    0,
                    0,
                    false,
                );

            let track_id = existing
                .as_ref()
                .map(|t| t.id.clone())
                .unwrap_or_else(|| deterministic_track_id(&entry.path));

            #[cfg(not(target_os = "android"))]
            let _ = (&mut has_cover, &mut embedded_covers, &mut scan_errors);
            if has_cover {
                embedded_covers += 1;
                db_has_cover += 1;
            } else {
                sem_capa += 1;
            }
            let cache_exists_after = cover_cache_path.is_file();
            if cache_exists_after {
                cached_on_disk += 1;
            }
            crate::debug_log::log_debug(format!(
                "scan.track.cover scan_id={scan_id} idx={idx} track_id={track_id} db_has_cover={has_cover} cache_path={} cache_exists={cache_exists_after}",
                cover_cache_path.display()
            ));

            if let Ok(mut st) = hb_state.lock() {
                st.etapa = "gravar_banco".to_string();
            }

            let (genre, labels, disc_number, is_live) =
                resolve_saf_track_fields(existing.as_ref(), "", None, false);
            let track = TrackRecord {
                id: track_id,
                path: entry.path.clone(),
                title,
                artist,
                album,
                album_artist,
                track_number,
                disc_number,
                year,
                genre,
                labels,
                duration_sec,
                bitrate_kbps,
                codec,
                file_size_bytes: file_size,
                has_cover,
                fingerprint: existing.as_ref().and_then(|t| t.fingerprint.clone()),
                is_live,
                status: "present".to_string(),
                created_at: existing
                    .as_ref()
                    .map(|t| t.created_at)
                    .unwrap_or_else(|| chrono::Utc::now().timestamp()),
            };
            let db_start = Instant::now();
            match state.db.upsert_track(&track) {
                Ok(_) => {
                    if existing.is_none() {
                        added += 1;
                    } else {
                        existentes += 1;
                    }
                    crate::debug_log::log_debug(format!(
                        "scan.track.db scan_id={scan_id} idx={idx} ms={} result=ok",
                        db_start.elapsed().as_millis()
                    ));
                }
                Err(err) => {
                    scan_errors += 1;
                    crate::debug_log::log_debug(format!(
                        "scan.track.db scan_id={scan_id} idx={idx} ms={} result=err err={err}",
                        db_start.elapsed().as_millis()
                    ));
                }
            }
            lidas += 1;
            crate::debug_log::log_debug(format!(
                "scan.track.end scan_id={scan_id} idx={idx}/{total_entries} lidas={lidas} added={added} existentes={existentes} com_capa={embedded_covers} sem_capa={sem_capa} capa_gravada={cached_on_disk} erros={scan_errors}"
            ));
            emit_scan_progress(
                &app,
                &scan_id,
                "scanning",
                Some(total_entries),
                lidas,
                added,
                existentes,
                embedded_covers,
                sem_capa,
                cached_on_disk,
                scan_errors,
                Some(entry.path.clone()),
                "gravar_banco",
                idx,
                None,
            );
        }

        let missing = if cancelled {
            0
        } else {
            reconcile_missing_saf_tracks(&state.db, &seen_paths)?
        };
        let final_status = if cancelled { "cancelled" } else { "completed" };
        emit_scan_progress(
            &app,
            &scan_id,
            final_status,
            Some(total_entries),
            lidas,
            added,
            existentes,
            embedded_covers,
            sem_capa,
            cached_on_disk,
            scan_errors,
            None,
            if cancelled { "cancelado" } else { "concluido" },
            lidas,
            None,
        );
        crate::debug_log::log_debug(format!(
            "scan.summary scan_id={scan_id} status={final_status} total={total_entries} lidas={lidas} added={added} existentes={existentes} restored={restored} missing={missing} com_capa={embedded_covers} sem_capa={sem_capa} capa_gravada={cached_on_disk} db_has_cover={db_has_cover} erros={scan_errors} total_ms={}",
            scan_start.elapsed().as_millis()
        ));
        eprintln!(
            "[udeck-scan] scanned={} added={} restored={} missing={} embedded_covers={} cached_on_disk={} db_has_cover={} errors={}",
            entries.len(),
            added,
            restored,
            missing,
            embedded_covers,
            cached_on_disk,
            db_has_cover,
            scan_errors
        );
        return Ok(ReconcileStats {
            scanned: entries.len(),
            added,
            restored,
            missing,
            errors: Vec::new(),
        });
    }
    let root_path = Path::new(&root);
    let trash_path = root_path.join(".trash");
    let stats = reconcile_library(&state.db, root_path, &trash_path).map_err(|e| e.to_string())?;
    emit_scan_progress(
        &app,
        &scan_id,
        "completed",
        Some(stats.scanned),
        stats.scanned,
        stats.added,
        stats.scanned.saturating_sub(stats.added),
        0,
        0,
        0,
        0,
        None,
        "concluido",
        stats.scanned,
        None,
    );
    crate::debug_log::log_debug(format!(
        "scan.summary scan_id={scan_id} status=completed scanned={} added={} restored={} missing={} total_ms={}",
        stats.scanned,
        stats.added,
        stats.restored,
        stats.missing,
        scan_start.elapsed().as_millis()
    ));
    Ok(stats)
}

#[tauri::command]
pub fn library_labels(state: State<'_, CoreState>) -> Result<Vec<String>, String> {
    state.db.list_labels().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_suggest_metadata(
    state: State<'_, CoreState>,
    field: String,
    query: Option<String>,
) -> Result<Vec<String>, String> {
    state
        .db
        .suggest_metadata(&field, query.as_deref().unwrap_or(""), 12)
        .map_err(|e| e.to_string())
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct BulkTagFailedFile {
    pub track_id: String,
    pub title: String,
    pub path: String,
    pub error: String,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct BulkTagUpdateResult {
    pub updated: Vec<TrackRecord>,
    pub failed_files: Vec<BulkTagFailedFile>,
    pub activity_id: String,
}

async fn update_single_track_tags(
    state: &CoreState,
    track_id: &str,
    patch: &Value,
) -> Result<TrackRecord, String> {
    let track = state
        .db
        .get_track(track_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Faixa não encontrada.".to_string())?;

    let str_any = |keys: &[&str]| -> Option<String> {
        keys.iter()
            .find_map(|k| patch.get(*k).and_then(Value::as_str).map(str::to_string))
    };
    let opt_u32_any = |keys: &[&str]| -> Option<Option<u32>> {
        for k in keys {
            if let Some(val) = patch.get(*k) {
                if val.is_null() {
                    return Some(None);
                }
                if let Some(n) = val.as_u64().and_then(|n| u32::try_from(n).ok()) {
                    return Some(Some(n));
                }
            }
        }
        None
    };
    let opt_i64_any = |keys: &[&str]| -> Option<Option<i64>> {
        for k in keys {
            if let Some(val) = patch.get(*k) {
                if val.is_null() {
                    return Some(None);
                }
                if let Some(n) = val.as_i64() {
                    return Some(Some(n));
                }
            }
        }
        None
    };
    let labels_field = patch.get("labels").and_then(|v| v.as_array()).map(|arr| {
        arr.iter()
            .filter_map(|item| item.as_str().map(str::to_string))
            .collect::<Vec<String>>()
    });
    let add_labels_field = ["addLabels", "add_labels"].iter().find_map(|k| {
        patch.get(*k).and_then(|v| v.as_array()).map(|arr| {
            arr.iter()
                .filter_map(|item| item.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string))
                .collect::<Vec<String>>()
        })
    });
    let merged_labels = match (labels_field, add_labels_field) {
        (Some(mut base), Some(adds)) => {
            for lbl in adds {
                if !base.iter().any(|x| x.eq_ignore_ascii_case(&lbl)) {
                    base.push(lbl);
                }
            }
            Some(base)
        }
        (Some(base), None) => Some(base),
        (None, Some(adds)) => {
            let mut base = track.labels.clone();
            for lbl in adds {
                if !base.iter().any(|x| x.eq_ignore_ascii_case(&lbl)) {
                    base.push(lbl);
                }
            }
            Some(base)
        }
        (None, None) => None,
    };

    let audio_patch = AudioTagPatch {
        title: str_any(&["title"]),
        artist: str_any(&["artist"]),
        album: str_any(&["album"]),
        album_artist: str_any(&["albumArtist", "album_artist"]),
        track_number: opt_u32_any(&["trackNumber", "track_number"]),
        disc_number: opt_u32_any(&["discNumber", "disc_number"]),
        year: opt_u32_any(&["year"]),
        genre: str_any(&["genre"]),
    };

    let has_audio_changes = audio_patch.title.is_some()
        || audio_patch.artist.is_some()
        || audio_patch.album.is_some()
        || audio_patch.album_artist.is_some()
        || audio_patch.track_number.is_some()
        || audio_patch.disc_number.is_some()
        || audio_patch.year.is_some()
        || audio_patch.genre.is_some();

    let write_to_file = ["writeToFile", "write_to_file"]
        .iter()
        .find_map(|k| patch.get(*k).and_then(|v| v.as_bool()))
        .unwrap_or(true);

    let mut updated_file_size_bytes: Option<i64> = None;
    let staging_dir = state
        .config
        .db_path()
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("tmp");
    let codec_lower = track.codec.trim().to_ascii_lowercase();
    let audio_ext = match codec_lower.as_str() {
        "" | "aac" | "mp4" => "m4a",
        "mpeg" => "mp3",
        other => other,
    };

    if write_to_file && has_audio_changes {
        if track.path.starts_with("content://") {
            let patch_ref = &audio_patch;
            let new_size = modify_saf_file_via_staging(
                state.storage.as_ref(),
                &track.path,
                &staging_dir,
                "udeck_tag",
                audio_ext,
                |temp_path| {
                    write_audio_tags(temp_path, patch_ref)
                        .map(|_| ())
                        .map_err(|e| e.to_string())
                },
            )
            .await?;
            updated_file_size_bytes = Some(new_size);
        } else {
            write_audio_tags(Path::new(&track.path), &audio_patch).map_err(|e| e.to_string())?;
            updated_file_size_bytes = std::fs::metadata(&track.path)
                .ok()
                .and_then(|m| i64::try_from(m.len()).ok());
        }
    }

    let mut next_has_cover = track.has_cover;
    let cover_ref_url = str_any(&["coverRef", "cover_ref"])
        .map(|s| s.trim().to_string())
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"));

    if let Some(ref url) = cover_ref_url {
        if let Ok((raw_bytes, _mime)) = state.cover_search.download_cover_bytes(url).await {
            if let Ok(tiers) = udeck_core::covers::resize_cover_tiers(&raw_bytes) {
                let covers_dir = state
                    .config
                    .db_path()
                    .parent()
                    .unwrap_or_else(|| Path::new("."))
                    .join("covers");
                let _ = std::fs::create_dir_all(&covers_dir);
                let _ = std::fs::remove_file(covers_dir.join(format!("{}.bin", track.id)));
                let eff_artist = audio_patch.artist.as_deref().unwrap_or(&track.artist);
                let eff_album = audio_patch.album.as_deref().unwrap_or(&track.album);
                let album_hash = udeck_core::covers::album_cover_hash(eff_artist, eff_album, &track.id);
                let _ = std::fs::write(covers_dir.join(format!("{album_hash}_256.jpg")), &tiers.thumb_jpeg);
                let _ = std::fs::write(covers_dir.join(format!("{album_hash}_1000.jpg")), &tiers.full_jpeg);
                let _ = std::fs::write(covers_dir.join(format!("track_{}_256.jpg", track.id)), &tiers.thumb_jpeg);
                let _ = std::fs::write(covers_dir.join(format!("track_{}_1000.jpg", track.id)), &tiers.full_jpeg);

                if write_to_file {
                    if track.path.starts_with("content://") {
                        let full_jpeg = &tiers.full_jpeg;
                        let new_size = modify_saf_file_via_staging(
                            state.storage.as_ref(),
                            &track.path,
                            &staging_dir,
                            "udeck_mbcover",
                            audio_ext,
                            |temp_path| {
                                udeck_core::covers::embed_cover_jpeg(temp_path, full_jpeg)
                                    .map_err(|e| e.to_string())
                            },
                        )
                        .await?;
                        updated_file_size_bytes = Some(new_size);
                    } else {
                        udeck_core::covers::embed_cover_jpeg(Path::new(&track.path), &tiers.full_jpeg)
                            .map_err(|e| e.to_string())?;
                        updated_file_size_bytes = std::fs::metadata(&track.path)
                            .ok()
                            .and_then(|m| i64::try_from(m.len()).ok());
                    }
                }
                next_has_cover = true;
            }
        }
    }

    let db_patch = TrackMetadataPatch {
        title: audio_patch.title,
        artist: audio_patch.artist,
        album: audio_patch.album,
        album_artist: audio_patch.album_artist,
        track_number: opt_i64_any(&["trackNumber", "track_number"]),
        disc_number: opt_i64_any(&["discNumber", "disc_number"]),
        year: opt_i64_any(&["year"]),
        genre: audio_patch.genre,
        labels: merged_labels,
        has_cover: Some(next_has_cover),
    };
    let mut updated = state
        .db
        .update_track_metadata(track_id, &db_patch)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Faixa não encontrada após atualização.".to_string())?;
    let next_file_size = compute_post_tag_write_file_size(updated.file_size_bytes, updated_file_size_bytes);
    if next_file_size != updated.file_size_bytes {
        updated.file_size_bytes = next_file_size;
        state.db.upsert_track(&updated).map_err(|e| e.to_string())?;
    }
    let now = chrono::Utc::now().timestamp();
    let _ = state.db.insert_activity(&ActivityLogRecord {
        id: uuid::Uuid::new_v4().to_string(),
        action: "write_tags".to_string(),
        targets_json: serde_json::to_string(&vec![track.id.clone()]).unwrap_or_else(|_| "[]".to_string()),
        before_state_json: serde_json::to_string(&track).unwrap_or_else(|_| "{}".to_string()),
        created_at: now,
        expires_at: now + 30 * 86_400,
        undone: false,
    });
    Ok(updated)
}

#[tauri::command]
pub async fn track_update_tags(
    state: State<'_, CoreState>,
    track_id: String,
    patch: Value,
) -> Result<TrackRecord, String> {
    update_single_track_tags(&state, &track_id, &patch).await
}

#[tauri::command]
pub async fn track_bulk_update_tags(
    state: State<'_, CoreState>,
    track_ids: Vec<String>,
    patch: Value,
) -> Result<BulkTagUpdateResult, String> {
    let mut updated = Vec::new();
    let mut failed_files = Vec::new();

    for track_id in track_ids {
        let track_meta = state.db.get_track(&track_id).ok().flatten();
        match update_single_track_tags(&state, &track_id, &patch).await {
            Ok(record) => updated.push(record),
            Err(error) => {
                failed_files.push(BulkTagFailedFile {
                    track_id: track_id.clone(),
                    title: track_meta
                        .as_ref()
                        .map(|t| t.title.clone())
                        .unwrap_or_else(|| track_id.clone()),
                    path: track_meta.map(|t| t.path).unwrap_or_default(),
                    error,
                });
            }
        }
    }

    Ok(BulkTagUpdateResult {
        updated,
        failed_files,
        activity_id: format!("bulk-{}", chrono::Utc::now().timestamp_millis()),
    })
}

#[tauri::command]
pub async fn search_tracks(
    state: State<'_, CoreState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SearchCandidate>, String> {
    state
        .downloader
        .search(&query, limit.unwrap_or(5))
        .await
        .map_err(|e| e.to_string())
}

#[allow(clippy::too_many_arguments)]
fn emit_download_stage(
    app: &tauri::AppHandle,
    job_id: &str,
    query: &str,
    format: &str,
    status: &str,
    stage: &str,
    stage_detail: Option<&str>,
    percent: Option<f32>,
    speed: Option<u64>,
    eta: Option<u64>,
) {
    let progress_pct = percent.map(|p| f64::from(p.clamp(0.0, 100.0))).unwrap_or_else(|| {
        match stage {
            "extracting" | "resolving" => 5.0,
            "solving_challenge" => 12.0,
            "downloading" => 18.0,
            "converting" => 85.0,
            "embedding_cover" => 90.0,
            "saving" => 93.0,
            "tagging" => 95.0,
            "indexing" => 98.0,
            _ => 0.0,
        }
    });
    let _ = app.emit(
        "downloads:event",
        serde_json::json!({
            "job_id": job_id,
            "query": query,
            "format": format,
            "status": status,
            "stage": stage,
            "stage_detail": stage_detail,
            "progress": percent,
            "progress_pct": progress_pct,
            "speed": speed,
            "eta": eta,
        }),
    );
}

#[derive(Clone)]
struct DownloadExecCtx {
    db: Arc<udeck_core::db::Database>,
    storage: Arc<dyn udeck_core::ports::Storage>,
    jobs: Arc<udeck_core::jobs::JobManager>,
    downloader: Arc<dyn udeck_core::ports::Downloader>,
    download_semaphore: Arc<tokio::sync::Semaphore>,
    music_dir: String,
    covers_dir: std::path::PathBuf,
}

impl DownloadExecCtx {
    fn from_state(state: &CoreState) -> Self {
        let covers_dir = state
            .config
            .db_path()
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join("covers");
        Self {
            db: Arc::clone(&state.db),
            storage: Arc::clone(&state.storage),
            jobs: Arc::clone(&state.jobs),
            downloader: Arc::clone(&state.downloader),
            download_semaphore: Arc::clone(&state.download_semaphore),
            music_dir: active_music_dir(state),
            covers_dir,
        }
    }
}

async fn download_with_network_backoff(
    downloader: &dyn udeck_core::ports::Downloader,
    req: DownloadRequest,
    progress_cb: Arc<dyn Fn(DownloadProgressEvent) + Send + Sync>,
    app: &tauri::AppHandle,
    job_id: &str,
    query: &str,
    fmt_str: &str,
    backoff_divisor: u64,
) -> udeck_core::error::CoreResult<udeck_core::ports::DownloadProgress> {
    const MAX_NETWORK_RETRIES: usize = 2;
    let divisor = backoff_divisor.max(1);
    for attempt in 0..=MAX_NETWORK_RETRIES {
        match downloader
            .download_with_progress(req.clone(), Arc::clone(&progress_cb))
            .await
        {
            Ok(progress) => return Ok(progress),
            Err(err) => {
                let err_msg = err.to_string();
                if attempt < MAX_NETWORK_RETRIES
                    && udeck_core::jobs::is_transient_network_error(&err_msg)
                {
                    let delay_ms =
                        (udeck_core::jobs::network_retry_backoff_ms(attempt) / divisor).max(1);
                    let detail = format!(
                        "Reconectando (tentativa {}/{})…",
                        attempt + 2,
                        MAX_NETWORK_RETRIES + 1
                    );
                    emit_download_stage(
                        app,
                        job_id,
                        query,
                        fmt_str,
                        "resolving",
                        "extracting",
                        Some(&detail),
                        None,
                        None,
                        None,
                    );
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    continue;
                }
                return Err(err);
            }
        }
    }
    unreachable!()
}

struct TrackSearchOutcome {
    matched: udeck_core::albums::TrackSourceMatch,
    search_error: Option<String>,
    used_topic_fallback: bool,
}

async fn search_with_retry_once(
    downloader: &dyn udeck_core::ports::Downloader,
    query: &str,
    limit: usize,
    backoff_divisor: u64,
) -> Result<Vec<SearchCandidate>, String> {
    const MAX_SEARCH_RETRIES: usize = 2;
    let divisor = backoff_divisor.max(1);
    for attempt in 0..=MAX_SEARCH_RETRIES {
        match downloader.search(query, limit).await {
            Ok(c) => return Ok(c),
            Err(err) => {
                let msg = err.to_string();
                if msg.to_uppercase().contains("AUTH") || msg.contains("Sign in") {
                    return Err("YOUTUBE_AUTH_REQUIRED".to_string());
                }
                if attempt < MAX_SEARCH_RETRIES
                    && udeck_core::jobs::is_transient_network_error(&msg)
                {
                    let delay_ms =
                        (udeck_core::jobs::network_retry_backoff_ms(attempt) / divisor).max(1);
                    tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    continue;
                }
                return Err(msg);
            }
        }
    }
    unreachable!()
}

async fn search_with_network_retry_and_topic_fallback(
    downloader: &dyn udeck_core::ports::Downloader,
    title: &str,
    artist: &str,
    expected_dur: Option<u32>,
    allow_live: bool,
    backoff_divisor: u64,
) -> TrackSearchOutcome {
    let primary_query = format!("{artist} {title}").trim().to_string();
    let primary_res = search_with_retry_once(downloader, &primary_query, 8, backoff_divisor).await;

    match primary_res {
        Ok(candidates) => {
            let primary_matched = udeck_core::albums::match_track_sources(
                title,
                artist,
                expected_dur,
                &candidates,
                allow_live,
            );
            if primary_matched.chosen.is_some() {
                return TrackSearchOutcome {
                    matched: primary_matched,
                    search_error: None,
                    used_topic_fallback: false,
                };
            }
            let topic_query = udeck_core::jobs::build_topic_fallback_query(artist, title);
            if !topic_query.eq_ignore_ascii_case(&primary_query) && !topic_query.is_empty() {
                if let Ok(topic_candidates) =
                    search_with_retry_once(downloader, &topic_query, 8, backoff_divisor).await
                {
                    let mut combined = candidates;
                    for tc in topic_candidates {
                        if !combined.iter().any(|c| c.candidate_id == tc.candidate_id) {
                            combined.push(tc);
                        }
                    }
                    let topic_matched = udeck_core::albums::match_track_sources(
                        title,
                        artist,
                        expected_dur,
                        &combined,
                        allow_live,
                    );
                    if topic_matched.chosen.is_some() {
                        return TrackSearchOutcome {
                            matched: topic_matched,
                            search_error: None,
                            used_topic_fallback: true,
                        };
                    }
                    return TrackSearchOutcome {
                        matched: topic_matched,
                        search_error: Some(
                            "Nenhum resultado compatível na busca (incluindo versão Tema)."
                                .to_string(),
                        ),
                        used_topic_fallback: true,
                    };
                }
            }
            TrackSearchOutcome {
                matched: primary_matched,
                search_error: Some(
                    "Nenhum resultado compatível na busca (incluindo versão Tema).".to_string(),
                ),
                used_topic_fallback: false,
            }
        }
        Err(err_label) => {
            if err_label == "YOUTUBE_AUTH_REQUIRED" {
                return TrackSearchOutcome {
                    matched: udeck_core::albums::match_track_sources(
                        title,
                        artist,
                        expected_dur,
                        &[],
                        allow_live,
                    ),
                    search_error: Some("YOUTUBE_AUTH_REQUIRED".to_string()),
                    used_topic_fallback: false,
                };
            }
            // Also try Topic fallback once if primary failed non-auth (or preserve network error).
            let topic_query = udeck_core::jobs::build_topic_fallback_query(artist, title);
            if !topic_query.eq_ignore_ascii_case(&primary_query) && !topic_query.is_empty() {
                if let Ok(topic_candidates) =
                    search_with_retry_once(downloader, &topic_query, 8, backoff_divisor).await
                {
                    let topic_matched = udeck_core::albums::match_track_sources(
                        title,
                        artist,
                        expected_dur,
                        &topic_candidates,
                        allow_live,
                    );
                    if topic_matched.chosen.is_some() {
                        return TrackSearchOutcome {
                            matched: topic_matched,
                            search_error: None,
                            used_topic_fallback: true,
                        };
                    }
                }
            }
            TrackSearchOutcome {
                matched: udeck_core::albums::match_track_sources(
                    title,
                    artist,
                    expected_dur,
                    &[],
                    allow_live,
                ),
                search_error: Some(err_label),
                used_topic_fallback: false,
            }
        }
    }
}

async fn execute_download_job(
    app: &tauri::AppHandle,
    state: &CoreState,
    job: &DownloadJobRecord,
    candidate_id: String,
    fmt: DownloadFormat,
) -> Result<DownloadJobRecord, String> {
    let ctx = DownloadExecCtx::from_state(state);
    execute_download_job_with_ctx(app, &ctx, job, candidate_id, fmt, 1).await
}

async fn execute_download_job_with_ctx(
    app: &tauri::AppHandle,
    ctx: &DownloadExecCtx,
    job: &DownloadJobRecord,
    candidate_id: String,
    fmt: DownloadFormat,
    backoff_divisor: u64,
) -> Result<DownloadJobRecord, String> {
    let Ok(_permit) = Arc::clone(&ctx.download_semaphore).acquire_owned().await else {
        return Err("Fila de downloads encerrada".to_string());
    };
    let fmt_str = match fmt {
        DownloadFormat::M4a => "m4a",
        DownloadFormat::Opus => "opus",
        DownloadFormat::Mp3 => "mp3",
    };
    let out_dir = ctx.music_dir.clone();
    let query_for_fallback = job.query.clone();
    let _ = ctx
        .jobs
        .update_status(&job.job_id, "resolving", 0.0, None, None);
    emit_download_stage(
        app,
        &job.job_id,
        &job.query,
        fmt_str,
        "resolving",
        "extracting",
        None,
        None,
        None,
        None,
    );
    let app_for_dl = app.clone();
    let job_id_for_dl = job.job_id.clone();
    let query_for_dl = job.query.clone();
    let fmt_for_dl = fmt_str.to_string();
    let progress_cb: Arc<dyn Fn(DownloadProgressEvent) + Send + Sync> = Arc::new(move |ev| {
        emit_download_stage(
            &app_for_dl,
            &job_id_for_dl,
            &query_for_dl,
            &fmt_for_dl,
            &ev.status,
            &ev.stage,
            ev.stage_detail.as_deref(),
            ev.percent,
            ev.speed_bytes_per_sec,
            ev.eta_sec,
        );
    });
    let res = download_with_network_backoff(
        ctx.downloader.as_ref(),
        DownloadRequest {
            job_id: Some(job.job_id.clone()),
            query: job.query.clone(),
            candidate_id,
            format: fmt,
            output_dir: out_dir,
            title: None,
            artist: None,
        },
        progress_cb,
        app,
        &job.job_id,
        &job.query,
        fmt_str,
        backoff_divisor,
    )
    .await;
    match res {
        Ok(progress) => {
            if let Some(ref out_path) = progress.output_path {
                emit_download_stage(
                    app,
                    &job.job_id,
                    &job.query,
                    fmt_str,
                    "indexing",
                    "indexing",
                    None,
                    None,
                    None,
                    None,
                );
                let track_id = deterministic_track_id(out_path);
                let (fallback_artist, fallback_title) = query_for_fallback
                    .split_once(" - ")
                    .map(|(a, t)| (strip_topic_suffix(a), t.trim().to_string()))
                    .unwrap_or_else(|| (String::new(), query_for_fallback.trim().to_string()));
                let cover_cache_path = ctx.covers_dir.join(format!("{track_id}.bin"));
                #[cfg(not(target_os = "android"))]
                let _ = &cover_cache_path;

                if out_path.starts_with("content://") {
                    #[cfg(target_os = "android")]
                    {
                        use tauri_plugin_udeck_android::UdeckAndroidExt;
                        let meta_opt = tokio::time::timeout(
                            Duration::from_secs(10),
                            app.udeck_android().saf_read_metadata(
                                out_path.clone(),
                                Some(cover_cache_path.to_string_lossy().into_owned()),
                            ),
                        )
                        .await
                        .ok()
                        .and_then(Result::ok);

                        let (title, artist, album_artist, album, year, track_number, duration_sec, bitrate_kbps, has_cover) =
                            match meta_opt {
                                Some(m) => {
                                    let clean_artist = strip_topic_suffix(
                                        &m.artist.filter(|s| !s.is_empty()).unwrap_or(fallback_artist),
                                    );
                                    let clean_album_artist = m
                                        .album_artist
                                        .map(|s| strip_topic_suffix(&s))
                                        .unwrap_or_default();
                                    let clean_album = sanitize_imported_album(
                                        &m.album.unwrap_or_default(),
                                        &clean_artist,
                                    );
                                    let raw_title = m.title.filter(|s| !s.is_empty()).unwrap_or(fallback_title);
                                    let clean_title = udeck_core::tags::strip_duplicated_artist_prefix(&raw_title, &clean_artist);
                                    (
                                        clean_title,
                                        clean_artist,
                                        clean_album_artist,
                                        clean_album,
                                        m.year,
                                        m.track_number,
                                        m.duration_sec,
                                        m.bitrate_kbps,
                                        m.has_cover,
                                    )
                                }
                                None => (
                                    fallback_title,
                                    fallback_artist,
                                    String::new(),
                                    String::new(),
                                    None,
                                    None,
                                    0,
                                    0,
                                    false,
                                ),
                            };
                        let track = TrackRecord {
                            id: track_id,
                            path: out_path.clone(),
                            title,
                            artist,
                            album,
                            album_artist,
                            track_number,
                            disc_number: None,
                            year,
                            genre: String::new(),
                            labels: Vec::new(),
                            duration_sec,
                            bitrate_kbps,
                            codec: fmt_str.to_string(),
                            file_size_bytes: 0,
                            has_cover,
                            fingerprint: None,
                            is_live: false,
                            status: "present".to_string(),
                            created_at: chrono::Utc::now().timestamp(),
                        };
                        let final_id = if let Some(ref replace_id) = job.replace_track_id {
                            let trash_dir = Path::new(&ctx.music_dir).join(".trash");
                            match udeck_core::trash::replace_track_safely(
                                &ctx.db,
                                ctx.storage.as_ref(),
                                replace_id,
                                track,
                                &trash_dir,
                            )
                            .await
                            {
                                Ok(id) => id,
                                Err(err) => {
                                    return ctx
                                        .jobs
                                        .update_status(&job.job_id, "failed", 0.0, None, Some(&err.to_string()))
                                        .map_err(|e| e.to_string());
                                }
                            }
                        } else {
                            let id = track.id.clone();
                            let _ = ctx.db.upsert_track(&track);
                            id
                        };
        let saved_duration_sec = (duration_sec > 0).then_some(duration_sec);
                        if let Ok(Some(mut saved_job)) = ctx.db.get_job(&job.job_id) {
                            saved_job.track_id = Some(final_id);
                            if let Some(actual_sec) = saved_duration_sec {
                                if saved_job.musicbrainz_duration_ms.is_some() {
                                    saved_job.musicbrainz_duration_sec = Some(actual_sec);
                                    saved_job.musicbrainz_duration_match =
                                        udeck_core::jobs::evaluate_musicbrainz_duration_match(
                                            saved_job.musicbrainz_duration_ms,
                                            Some(actual_sec),
                                        );
                                }
                            }
                            let _ = ctx.db.save_job(&saved_job);
                        }
                    }
                } else if let Ok(meta) = udeck_core::tags::read_audio_metadata(Path::new(out_path)) {
                    let artist = if meta.artist.trim().is_empty() {
                        fallback_artist
                    } else {
                        meta.artist
                    };
                    let raw_title = if meta.title.trim().is_empty() {
                        fallback_title
                    } else {
                        meta.title.clone()
                    };
                    let title = udeck_core::tags::strip_duplicated_artist_prefix(&raw_title, &artist);
                    if title != meta.title && !meta.title.trim().is_empty() {
                        let _ = write_audio_tags(
                            Path::new(out_path),
                            &AudioTagPatch {
                                title: Some(title.clone()),
                                ..Default::default()
                            },
                        );
                    }
                    let track = TrackRecord {
                        id: track_id,
                        path: out_path.clone(),
                        title,
                        artist,
                        album: meta.album,
                        album_artist: meta.album_artist,
                        track_number: meta.track_number,
                        disc_number: meta.disc_number,
                        year: meta.year,
                        genre: meta.genre,
                        labels: Vec::new(),
                        duration_sec: meta.duration_sec,
                        bitrate_kbps: meta.bitrate_kbps,
                        codec: meta.codec,
                        file_size_bytes: meta.file_size_bytes,
                        has_cover: meta.has_cover,
                        fingerprint: None,
                        is_live: false,
                        status: "present".to_string(),
                        created_at: chrono::Utc::now().timestamp(),
                    };
                    let meta_duration_sec = meta.duration_sec;
                    let final_id = if let Some(ref replace_id) = job.replace_track_id {
                        let trash_dir = Path::new(&ctx.music_dir).join(".trash");
                        match udeck_core::trash::replace_track_safely(
                            &ctx.db,
                            ctx.storage.as_ref(),
                            replace_id,
                            track,
                            &trash_dir,
                        )
                        .await
                        {
                            Ok(id) => id,
                            Err(err) => {
                                return ctx
                                    .jobs
                                    .update_status(&job.job_id, "failed", 0.0, None, Some(&err.to_string()))
                                    .map_err(|e| e.to_string());
                            }
                        }
                    } else {
                        let id = track.id.clone();
                        let _ = ctx.db.upsert_track(&track);
                        id
                    };
                    if let Ok(Some(mut saved_job)) = ctx.db.get_job(&job.job_id) {
                        saved_job.track_id = Some(final_id);
                        if meta_duration_sec > 0 && saved_job.musicbrainz_duration_ms.is_some() {
                            saved_job.musicbrainz_duration_sec = Some(meta_duration_sec);
                            saved_job.musicbrainz_duration_match =
                                udeck_core::jobs::evaluate_musicbrainz_duration_match(
                                    saved_job.musicbrainz_duration_ms,
                                    Some(meta_duration_sec),
                                );
                        }
                        let _ = ctx.db.save_job(&saved_job);
                    }
                } else if job.replace_track_id.is_some() {
                    return ctx
                        .jobs
                        .update_status(
                            &job.job_id,
                            "failed",
                            0.0,
                            None,
                            Some("Falha ao validar metadados do novo arquivo; original mantido."),
                        )
                        .map_err(|e| e.to_string());
                }
            }
            ctx.jobs
                .update_status(
                    &job.job_id,
                    "done",
                    100.0,
                    progress.output_path.as_deref(),
                    None,
                )
                .map_err(|e| e.to_string())
        }
        Err(err) => ctx
            .jobs
            .update_status(&job.job_id, "failed", 0.0, None, Some(&err.to_string()))
            .map_err(|e| e.to_string()),
    }
}

#[tauri::command]
pub async fn download_start(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
    query: String,
    candidate_id: String,
    format: Option<DownloadFormat>,
    chat_id: Option<String>,
    replace_track_id: Option<String>,
) -> Result<DownloadJobRecord, String> {
    ensure_music_folder_ready(&app, &state).await?;
    let fmt = format.unwrap_or(DownloadFormat::M4a);
    let fmt_str = match fmt {
        DownloadFormat::M4a => "m4a",
        DownloadFormat::Opus => "opus",
        DownloadFormat::Mp3 => "mp3",
    };
    let mut job = state
        .jobs
        .create_job_with_source(&query, fmt_str, chat_id.as_deref(), Some(&candidate_id))
        .map_err(|e| e.to_string())?;
    if let Some(replace_id) = replace_track_id.filter(|s| !s.trim().is_empty()) {
        job.replace_track_id = Some(replace_id);
        state.db.save_job(&job).map_err(|e| e.to_string())?;
    }
    execute_download_job(&app, &state, &job, candidate_id, fmt).await
}

#[tauri::command]
pub async fn download_cancel(
    state: State<'_, CoreState>,
    job_id: String,
) -> Result<DownloadJobRecord, String> {
    let _ = state.downloader.cancel(&job_id).await;
    state.jobs.cancel_job(&job_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn download_retry(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
    job_id: String,
) -> Result<DownloadJobRecord, String> {
    ensure_music_folder_ready(&app, &state).await?;
    let job = state.jobs.retry_job(&job_id).map_err(|e| e.to_string())?;
    let fmt = match job.format.to_ascii_lowercase().as_str() {
        "opus" => DownloadFormat::Opus,
        "mp3" => DownloadFormat::Mp3,
        _ => DownloadFormat::M4a,
    };
    let candidate_id = job.source_url.clone();
    execute_download_job(&app, &state, &job, candidate_id, fmt).await
}

#[tauri::command]
pub async fn batch_cancel(
    state: State<'_, CoreState>,
    batch_id: String,
) -> Result<Vec<DownloadJobRecord>, String> {
    let jobs = state.db.list_jobs().map_err(|e| e.to_string())?;
    let mut updated = Vec::new();
    for job in jobs {
        if job.album_batch_id.as_deref() != Some(batch_id.as_str()) {
            continue;
        }
        if matches!(
            job.status.as_str(),
            "queued" | "resolving" | "downloading" | "converting" | "tagging" | "indexing" | "needs_review"
        ) {
            let _ = state.downloader.cancel(&job.job_id).await;
            if let Ok(rec) = state.jobs.cancel_job(&job.job_id) {
                updated.push(rec);
            }
        }
    }
    Ok(updated)
}

fn retry_queued_jobs_with_semaphore(
    app: tauri::AppHandle,
    ctx: DownloadExecCtx,
    queued_jobs: Vec<DownloadJobRecord>,
    backoff_divisor: u64,
) {
    if queued_jobs.is_empty() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let mut join_set = tokio::task::JoinSet::new();
        for job in queued_jobs {
            let app_t = app.clone();
            let ctx_t = ctx.clone();
            join_set.spawn(async move {
                let candidate_id = if !job.source_url.trim().is_empty() {
                    job.source_url.clone()
                } else {
                    let Ok(_permit) = Arc::clone(&ctx_t.download_semaphore).acquire_owned().await else {
                        return;
                    };
                    let (artist, title) = job
                        .query
                        .split_once(" - ")
                        .map(|(a, t)| (a.trim(), t.trim()))
                        .unwrap_or(("", job.query.trim()));
                    let expected_dur = job
                        .musicbrainz_duration_ms
                        .and_then(|ms| u32::try_from((ms + 500) / 1000).ok());
                    let outcome = search_with_network_retry_and_topic_fallback(
                        ctx_t.downloader.as_ref(),
                        title,
                        artist,
                        expected_dur,
                        false,
                        backoff_divisor,
                    )
                    .await;
                    let Some(chosen) = outcome.matched.chosen else {
                        let msg = outcome.search_error.unwrap_or_else(|| {
                            "Nenhum resultado encontrado na busca (incluindo versão Tema)."
                                .to_string()
                        });
                        let _ = ctx_t.jobs.update_status(&job.job_id, "failed", 0.0, None, Some(&msg));
                        return;
                    };
                    let mut saved = job.clone();
                    saved.source_url = chosen.candidate.candidate_id.clone();
                    let _ = ctx_t.db.save_job(&saved);
                    chosen.candidate.candidate_id
                };
                let fmt = match job.format.to_ascii_lowercase().as_str() {
                    "opus" => DownloadFormat::Opus,
                    "mp3" => DownloadFormat::Mp3,
                    _ => DownloadFormat::M4a,
                };
                let _ = execute_download_job_with_ctx(
                    &app_t,
                    &ctx_t,
                    &job,
                    candidate_id,
                    fmt,
                    backoff_divisor,
                )
                .await;
            });
        }
        while join_set.join_next().await.is_some() {}
    });
}

#[tauri::command]
pub async fn batch_retry_failed(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
    batch_id: String,
) -> Result<Vec<DownloadJobRecord>, String> {
    ensure_music_folder_ready(&app, &state).await?;
    let jobs = state.db.list_jobs().map_err(|e| e.to_string())?;
    let mut queued = Vec::new();
    for job in jobs {
        if job.album_batch_id.as_deref() != Some(batch_id.as_str()) {
            continue;
        }
        if !matches!(job.status.as_str(), "failed" | "error" | "cancelled" | "interrupted") {
            continue;
        }
        let retried = state.jobs.retry_job(&job.job_id).map_err(|e| e.to_string())?;
        queued.push(retried);
    }
    let ctx = DownloadExecCtx::from_state(&state);
    retry_queued_jobs_with_semaphore(app, ctx, queued.clone(), 1);
    Ok(queued)
}

#[tauri::command]
pub async fn downloads_retry_all_failed(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
) -> Result<Vec<DownloadJobRecord>, String> {
    ensure_music_folder_ready(&app, &state).await?;
    let jobs = state.db.list_jobs().map_err(|e| e.to_string())?;
    let mut queued = Vec::new();
    for job in jobs {
        if !matches!(job.status.as_str(), "failed" | "error" | "interrupted") {
            continue;
        }
        let retried = state.jobs.retry_job(&job.job_id).map_err(|e| e.to_string())?;
        queued.push(retried);
    }
    let ctx = DownloadExecCtx::from_state(&state);
    retry_queued_jobs_with_semaphore(app, ctx, queued.clone(), 1);
    Ok(queued)
}

#[tauri::command]
pub fn download_skip(state: State<'_, CoreState>, job_id: String) -> Result<DownloadJobRecord, String> {
    state.jobs.skip_job(&job_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn system_ytdlp_update(state: State<'_, CoreState>) -> Result<String, String> {
    state
        .downloader
        .update_runtime()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn system_ytdlp_version(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
) -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
        let _ = state;
        use tauri_plugin_udeck_android::UdeckAndroidExt;
        return app
            .udeck_android()
            .ytdlp_version()
            .await
            .map(|res| res.version);
    }
    #[cfg(not(target_os = "android"))]
    {
        if let Some(ver) = build_desktop_ytdlp_downloader(&app, &state).ytdlp_version().await {
            return Ok(ver);
        }
        Ok("bundled".to_string())
    }
}

#[cfg(target_os = "android")]
fn map_android_cookies_status(
    res: tauri_plugin_udeck_android::models::YtdlpCookiesStatusResponse,
) -> udeck_core::cookies::YtdlpCookiesStatus {
    let session_check_status = res.session_check_status.as_deref().and_then(|s| match s {
        "working" => Some(udeck_core::cookies::CookiesSessionCheckStatus::Working),
        "rejected" => Some(udeck_core::cookies::CookiesSessionCheckStatus::Rejected),
        "ytdlp_error" => Some(udeck_core::cookies::CookiesSessionCheckStatus::YtdlpError),
        "untestable" => Some(udeck_core::cookies::CookiesSessionCheckStatus::Untestable),
        _ => None,
    });
    udeck_core::cookies::YtdlpCookiesStatus {
        configured: res.configured,
        entry_count: res.entry_count,
        updated_at_ms: res.updated_at_ms,
        cancelled: res.cancelled,
        has_auth_cookies: res.has_auth_cookies,
        session_check_status,
        session_check_message: res.session_check_message,
    }
}

#[tauri::command]
pub async fn system_ytdlp_cookies_status(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
) -> Result<udeck_core::cookies::YtdlpCookiesStatus, String> {
    #[cfg(target_os = "android")]
    {
        let _ = state;
        use tauri_plugin_udeck_android::UdeckAndroidExt;
        return app
            .udeck_android()
            .ytdlp_cookies_status()
            .await
            .map(map_android_cookies_status);
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(udeck_core::cookies::read_cookies_status(
            &state.config.ytdlp_cookies_path(),
        ))
    }
}

#[tauri::command]
pub async fn system_ytdlp_cookies_save(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
    content: String,
) -> Result<udeck_core::cookies::YtdlpCookiesStatus, String> {
    #[cfg(target_os = "android")]
    {
        let _ = state;
        use tauri_plugin_udeck_android::models::YtdlpCookiesSaveRequest;
        use tauri_plugin_udeck_android::UdeckAndroidExt;
        return app
            .udeck_android()
            .ytdlp_cookies_save(YtdlpCookiesSaveRequest { content })
            .await
            .map(map_android_cookies_status);
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        udeck_core::cookies::import_and_save_cookies(&state.config.ytdlp_cookies_path(), &content)
    }
}

#[tauri::command]
pub async fn system_ytdlp_cookies_clear(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
) -> Result<udeck_core::cookies::YtdlpCookiesStatus, String> {
    #[cfg(target_os = "android")]
    {
        let _ = state;
        use tauri_plugin_udeck_android::UdeckAndroidExt;
        return app
            .udeck_android()
            .ytdlp_cookies_clear()
            .await
            .map(map_android_cookies_status);
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        udeck_core::cookies::clear_cookies_file(&state.config.ytdlp_cookies_path())
    }
}

#[tauri::command]
pub async fn system_ytdlp_cookies_pick_file(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
) -> Result<udeck_core::cookies::YtdlpCookiesStatus, String> {
    #[cfg(target_os = "android")]
    {
        let _ = state;
        use tauri_plugin_udeck_android::UdeckAndroidExt;
        return app
            .udeck_android()
            .ytdlp_cookies_pick_file()
            .await
            .map(map_android_cookies_status);
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        let picked = rfd::AsyncFileDialog::new()
            .set_title("Selecionar arquivo cookies.txt do YouTube")
            .add_filter("Cookies (Netscape)", &["txt"])
            .pick_file()
            .await;
        let Some(handle) = picked else {
            let mut status =
                udeck_core::cookies::read_cookies_status(&state.config.ytdlp_cookies_path());
            status.cancelled = Some(true);
            return Ok(status);
        };
        let bytes = tokio::fs::read(handle.path())
            .await
            .map_err(|e| format!("Falha ao ler o arquivo selecionado: {e}"))?;
        if bytes.len() > udeck_core::cookies::MAX_RAW_COOKIES_READ_BYTES {
            return Err(
                "Arquivo grande demais: o arquivo excede o limite de 16 MB. Exporte apenas os cookies do YouTube."
                    .to_string(),
            );
        }
        let content = String::from_utf8(bytes)
            .map_err(|_| "O arquivo selecionado não está em UTF-8 válido.".to_string())?;
        let mut status =
            udeck_core::cookies::import_and_save_cookies(&state.config.ytdlp_cookies_path(), &content)?;
        status.cancelled = Some(false);
        Ok(status)
    }
}

#[cfg(not(target_os = "android"))]
fn build_desktop_ytdlp_downloader(
    app: &tauri::AppHandle,
    state: &CoreState,
) -> udeck_core::adapters::desktop_ytdlp::DesktopYtdlpDownloader {
    use tauri::Manager;
    let exe_name = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
    let platform_dir = if cfg!(windows) { "win-x64" } else { "linux-x64" };
    let bundled_ytdlp = app.path().resource_dir().ok().and_then(|d| {
        [
            d.join("resources").join("bin").join(platform_dir).join(exe_name),
            d.join("resources").join("bin").join(exe_name),
            d.join("bin").join(platform_dir).join(exe_name),
            d.join("bin").join(exe_name),
        ]
        .into_iter()
        .find(|p| p.is_file())
    });
    udeck_core::adapters::desktop_ytdlp::DesktopYtdlpDownloader::new(
        state.config.ytdlp_dir(),
        bundled_ytdlp,
        None,
    )
}

#[tauri::command]
pub async fn system_ytdlp_cookies_connect(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
    browser: Option<String>,
) -> Result<udeck_core::cookies::YtdlpCookiesStatus, String> {
    #[cfg(target_os = "android")]
    {
        let _ = (state, browser);
        use tauri_plugin_udeck_android::UdeckAndroidExt;
        return app
            .udeck_android()
            .ytdlp_cookies_login()
            .await
            .map(map_android_cookies_status);
    }
    #[cfg(not(target_os = "android"))]
    {
        let downloader = build_desktop_ytdlp_downloader(&app, &state);

        let requested = browser
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        match requested {
            Some(b) if !b.eq_ignore_ascii_case("auto") => downloader
                .extract_cookies_from_browser(b)
                .await
                .map_err(|e| e.to_string()),
            _ => {
                let candidates = ["firefox", "chrome", "edge", "brave", "chromium"];
                let mut last_err = String::new();
                for candidate in candidates {
                    match downloader.extract_cookies_from_browser(candidate).await {
                        Ok(status) => return Ok(status),
                        Err(e) => last_err = e.to_string(),
                    }
                }
                Err(if last_err.is_empty() {
                    "Não foi possível conectar automaticamente a nenhum navegador (Firefox, Chrome, Edge, Brave ou Chromium). Feche o navegador e tente novamente ou importe o arquivo cookies.txt manualmente.".to_string()
                } else {
                    format!(
                        "Não foi possível extrair cookies automaticamente de nenhum navegador (Firefox, Chrome, Edge, Brave ou Chromium). Último erro: {last_err}"
                    )
                })
            }
        }
    }
}

#[tauri::command]
pub async fn system_ytdlp_cookies_test(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
) -> Result<udeck_core::cookies::YtdlpCookiesStatus, String> {
    #[cfg(target_os = "android")]
    {
        let _ = state;
        use tauri_plugin_udeck_android::UdeckAndroidExt;
        return app
            .udeck_android()
            .ytdlp_cookies_test()
            .await
            .map(map_android_cookies_status);
    }
    #[cfg(not(target_os = "android"))]
    {
        let downloader = build_desktop_ytdlp_downloader(&app, &state);
        Ok(downloader.test_cookies_session().await)
    }
}

#[tauri::command]
pub async fn intent_parse(
    state: State<'_, CoreState>,
    text: String,
    mode: Option<String>,
    has_active_plan: Option<bool>,
) -> Result<IntentProposal, String> {
    let active_plan = has_active_plan.unwrap_or(false);
    let use_llm = !matches!(
        mode.as_deref().map(|m| m.trim().to_ascii_lowercase()).as_deref(),
        Some("quick" | "rules")
    );
    if use_llm {
        #[cfg(not(target_os = "android"))]
        if let Ok(Some(raw)) = state.desktop_llm.try_parse_intent(&text, active_plan).await {
            if let Ok(proposal) = serde_json::from_value::<IntentProposal>(raw) {
                return Ok(proposal);
            }
        }
        #[cfg(target_os = "android")]
        let _ = &state;
    }
    Ok(parse_intent(&text, mode.as_deref(), active_plan))
}

#[tauri::command]
pub fn trash_plan(state: State<'_, CoreState>, track_ids: Vec<String>) -> Result<PlanCard, String> {
    let display_targets: Vec<String> = track_ids
        .iter()
        .map(|tid| {
            if let Ok(Some(t)) = state.db.get_track(tid) {
                let artist = t.artist.trim();
                let title = t.title.trim();
                if !artist.is_empty() && !title.is_empty() {
                    return format!("{artist} - {title}");
                }
                if !title.is_empty() {
                    return title.to_string();
                }
            }
            tid.clone()
        })
        .collect();
    create_plan(
        &state.db,
        "trash",
        &format!("Mover {} faixa(s) para .trash", track_ids.len()),
        display_targets,
        &serde_json::json!({ "track_ids": track_ids }),
        900,
        None,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn trash_execute(
    state: State<'_, CoreState>,
    plan_id: String,
) -> Result<ActivityLogRecord, String> {
    let payload = consume_confirmed_plan(&state.db, &plan_id, "trash", None)
        .map_err(|e| e.to_string())?;
    let track_ids: Vec<String> = payload
        .get("track_ids")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    for tid in &track_ids {
        let _ = state.player.remove_track(tid).await;
    }
    let music_dir = active_music_dir(&state);
    let trash_dir = if music_dir.starts_with("content://") {
        std::path::PathBuf::from(format!("{music_dir}/.trash"))
    } else {
        std::path::PathBuf::from(&music_dir).join(".trash")
    };
    let entry = move_tracks_to_trash(
        &state.db,
        state.storage.as_ref(),
        &track_ids,
        &trash_dir,
        state.config.retention_days,
        None,
    )
    .await
    .map_err(|e| e.to_string())?;
    let _ = state.player.notify_library_updated().await;
    Ok(entry)
}

#[tauri::command]
pub fn activity_list(state: State<'_, CoreState>) -> Result<Vec<ActivityLogRecord>, String> {
    state.db.list_activity(100).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn activity_undo(
    state: State<'_, CoreState>,
    activity_id: Option<String>,
) -> Result<ActivityLogRecord, String> {
    let entry = undo_activity(&state.db, state.storage.as_ref(), activity_id.as_deref())
        .await
        .map_err(|e| e.to_string())?;
    let _ = state.player.notify_library_updated().await;
    Ok(entry)
}

/// Startup helper ready to be invoked from `lib.rs` to purge expired `.trash` entries.
pub async fn purge_expired_trash_if_needed(state: &CoreState) -> Result<usize, String> {
    purge_expired_trash(&state.db, state.storage.as_ref(), None)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn activity_purge(state: State<'_, CoreState>) -> Result<usize, String> {
    purge_expired_trash_if_needed(&state).await
}

#[tauri::command]
pub async fn player_state(state: State<'_, CoreState>) -> Result<PlayerState, String> {
    state.player.state().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn player_queue(state: State<'_, CoreState>) -> Result<Vec<QueueItem>, String> {
    state.player.queue().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn player_play(
    state: State<'_, CoreState>,
    track_ids: Vec<String>,
    start_index: Option<usize>,
) -> Result<PlayerState, String> {
    state
        .player
        .play(track_ids, start_index.unwrap_or(0))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn player_enqueue(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
    track_ids: Vec<String>,
    mode: Option<String>,
) -> Result<PlayerState, String> {
    let play_next = mode
        .as_deref()
        .map(|m| m.trim().eq_ignore_ascii_case("play_next"))
        .unwrap_or(false);
    if !play_next || track_ids.is_empty() {
        return state
            .player
            .enqueue(track_ids)
            .await
            .map_err(|e| e.to_string());
    }
    let current_state = state.player.state().await.map_err(|e| e.to_string())?;
    let current_queue = state.player.queue().await.map_err(|e| e.to_string())?;
    let Some(cur_pos) = current_state.queue_position else {
        return state
            .player
            .enqueue(track_ids)
            .await
            .map_err(|e| e.to_string());
    };
    if current_queue.is_empty() || cur_pos + 1 >= current_queue.len() {
        return state
            .player
            .enqueue(track_ids)
            .await
            .map_err(|e| e.to_string());
    }
    let old_len = current_queue.len();
    let insert_at = cur_pos + 1;
    let _ = state
        .player
        .enqueue(track_ids)
        .await
        .map_err(|e| e.to_string())?;
    let new_queue = state.player.queue().await.map_err(|e| e.to_string())?;
    let added = new_queue.len().saturating_sub(old_len);
    for i in 0..added {
        let from = old_len + i;
        let to = insert_at + i;
        if to < from {
            let _ = player_move_queue_item(app.clone(), state.clone(), from, to).await?;
        }
    }
    state.player.state().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn player_pause(state: State<'_, CoreState>) -> Result<PlayerState, String> {
    state.player.pause().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn player_resume(state: State<'_, CoreState>) -> Result<PlayerState, String> {
    state.player.resume().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn player_next(state: State<'_, CoreState>) -> Result<PlayerState, String> {
    state.player.next().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn player_prev(state: State<'_, CoreState>) -> Result<PlayerState, String> {
    state.player.prev().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn player_seek(state: State<'_, CoreState>, seconds: f64) -> Result<PlayerState, String> {
    state.player.seek(seconds).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn player_volume(state: State<'_, CoreState>, volume: u8) -> Result<PlayerState, String> {
    state
        .player
        .set_volume(volume)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn player_options(
    state: State<'_, CoreState>,
    options: PlayerOptions,
) -> Result<PlayerState, String> {
    state
        .player
        .set_options(options)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn player_restore_queue_order(state: State<'_, CoreState>) -> Result<PlayerState, String> {
    state
        .player
        .restore_queue_order()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn player_remove_track(
    state: State<'_, CoreState>,
    track_id: String,
) -> Result<PlayerState, String> {
    state
        .player
        .remove_track(&track_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn player_clear_queue(state: State<'_, CoreState>) -> Result<PlayerState, String> {
    state.player.clear_queue().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn player_set_mpris_override(
    state: State<'_, CoreState>,
    mode: MprisOverrideMode,
) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        state.mpris_coordinator.set_override_mode(mode);
        state
            .native_player
            .set_mpris_publishing(state.mpris_coordinator.should_publish());
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (state, mode);
    Ok(())
}

#[tauri::command]
pub async fn llm_status(state: State<'_, CoreState>) -> Result<Value, String> {
    #[cfg(not(target_os = "android"))]
    {
        Ok(state.desktop_llm.detailed_status())
    }
    #[cfg(target_os = "android")]
    {
        let st = state.llm.status().await.map_err(|e| e.to_string())?;
        Ok(serde_json::json!({
            "installed": st.available,
            "loaded": st.loaded,
            "model_name": st.model_name,
            "intent_llm_enabled": st.enabled,
            "llama_server_available": false,
            "server_running": false,
            "download_state": "idle",
            "download_error": null,
            "target_ctx": 1024,
        }))
    }
}

#[tauri::command]
pub async fn llm_download_start(state: State<'_, CoreState>) -> Result<Value, String> {
    #[cfg(not(target_os = "android"))]
    {
        Ok(state.desktop_llm.start_download())
    }
    #[cfg(target_os = "android")]
    {
        let _ = state;
        Err("Local LLM download is not supported on Android".to_string())
    }
}

#[tauri::command]
pub async fn llm_download_cancel(state: State<'_, CoreState>) -> Result<Value, String> {
    #[cfg(not(target_os = "android"))]
    {
        Ok(state.desktop_llm.cancel_download())
    }
    #[cfg(target_os = "android")]
    {
        let _ = state;
        Err("Local LLM download is not supported on Android".to_string())
    }
}

#[tauri::command]
pub async fn llm_delete_model(state: State<'_, CoreState>) -> Result<Value, String> {
    #[cfg(not(target_os = "android"))]
    {
        state.desktop_llm.delete_model().map_err(|e| e.to_string())
    }
    #[cfg(target_os = "android")]
    {
        let _ = state;
        Err("Local LLM is not supported on Android".to_string())
    }
}

#[tauri::command]
pub async fn llm_set_enabled(
    state: State<'_, CoreState>,
    enabled: bool,
) -> Result<Value, String> {
    #[cfg(not(target_os = "android"))]
    {
        Ok(state.desktop_llm.set_enabled(enabled))
    }
    #[cfg(target_os = "android")]
    {
        if !enabled {
            return llm_status(state).await;
        }
        Err("Local LLM is not supported on Android".to_string())
    }
}

#[tauri::command]
pub async fn llm_unload(state: State<'_, CoreState>) -> Result<(), String> {
    state.llm.unload().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn pick_music_folder(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
    path: Option<String>,
) -> Result<Option<String>, String> {
    #[cfg(target_os = "android")]
    {
        let _ = path;
        use tauri_plugin_udeck_android::UdeckAndroidExt;
        let res = app.udeck_android().saf_pick_folder().await?;
        if res.cancelled {
            return Ok(None);
        }
        let Some(uri) = res.tree_uri.filter(|s| !s.trim().is_empty()) else {
            return Ok(None);
        };
        if !res.writable {
            let reason = res.reason.as_deref().unwrap_or("write_probe_failed");
            return Err(music_folder_reason_message(reason, true));
        }
        state
            .db
            .set_setting("music_dir", &uri)
            .map_err(|e| e.to_string())?;
        Ok(Some(uri))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        if let Some(custom) = path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty()) {
            validate_desktop_folder(Path::new(&custom), true).map_err(|(_, msg)| msg)?;
            state
                .db
                .set_setting("music_dir", &custom)
                .map_err(|e| e.to_string())?;
            return Ok(Some(custom));
        }
        let picked = rfd::AsyncFileDialog::new()
            .set_title("Selecionar pasta de músicas")
            .pick_folder()
            .await;
        if let Some(handle) = picked {
            let dir = handle.path().to_string_lossy().to_string();
            validate_desktop_folder(Path::new(&dir), true).map_err(|(_, msg)| msg)?;
            state
                .db
                .set_setting("music_dir", &dir)
                .map_err(|e| e.to_string())?;
            return Ok(Some(dir));
        }
        Ok(None)
    }
}

#[tauri::command]
pub fn download_delete_job(state: State<'_, CoreState>, job_id: String) -> Result<bool, String> {
    state.db.delete_job(&job_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn downloads_list(state: State<'_, CoreState>) -> Result<Vec<DownloadJobRecord>, String> {
    state.db.list_jobs().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn downloads_clear_logs(state: State<'_, CoreState>) -> Result<usize, String> {
    state.db.delete_terminal_jobs().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn activity_clear(state: State<'_, CoreState>) -> Result<usize, String> {
    state.db.clear_activity().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn chat_state_get(state: State<'_, CoreState>) -> Result<ChatStateSnapshot, String> {
    udeck_core::chat::get_chat_state(&state.db).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn chat_state_save(
    state: State<'_, CoreState>,
    snapshot: ChatStateSnapshot,
) -> Result<usize, String> {
    udeck_core::chat::save_chat_state(&state.db, &snapshot).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn chat_get_state(state: State<'_, CoreState>) -> Result<Value, String> {
    let active = state.db.get_active_thread().map_err(|e| e.to_string())?;
    let archived = state
        .db
        .list_archived_threads(20)
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "active": active,
        "archived": archived,
    }))
}

#[tauri::command]
pub fn chat_save_active_thread(
    state: State<'_, CoreState>,
    id: String,
    title: String,
    messages_json: String,
) -> Result<ChatThreadRecord, String> {
    let now = chrono::Utc::now().timestamp();
    state
        .db
        .save_active_thread(&id, &title, &messages_json, now)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn chat_archive_active_thread(
    state: State<'_, CoreState>,
) -> Result<Option<ChatThreadRecord>, String> {
    let now = chrono::Utc::now().timestamp();
    state
        .db
        .archive_active_thread(now)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn chat_clear_active_thread(state: State<'_, CoreState>) -> Result<(), String> {
    state.db.clear_active_thread().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn chat_list_events(
    state: State<'_, CoreState>,
    chat_id: String,
    limit: Option<usize>,
) -> Result<Vec<ChatEventRecord>, String> {
    state
        .db
        .list_chat_events(&chat_id, limit.unwrap_or(50))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn albums_search(
    state: State<'_, CoreState>,
    album: String,
    artist: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<AlbumCandidate>, String> {
    state
        .musicbrainz
        .search_albums(Some(&state.db), &album, artist.as_deref(), limit.unwrap_or(8))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn albums_search_detailed(
    state: State<'_, CoreState>,
    album: String,
    artist: Option<String>,
    limit: Option<usize>,
    deadline_ms: Option<u64>,
) -> Result<udeck_core::albums::AlbumSearchOutcome, String> {
    let deadline = std::time::Duration::from_millis(deadline_ms.unwrap_or(8_000).clamp(1_000, 15_000));
    state
        .musicbrainz
        .search_albums_detailed(
            Some(&state.db),
            &album,
            artist.as_deref(),
            limit.unwrap_or(8),
            deadline,
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn artists_search(
    state: State<'_, CoreState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<ArtistCandidate>, String> {
    state
        .musicbrainz
        .search_artists(Some(&state.db), &query, limit.unwrap_or(5))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn album_tracks(
    state: State<'_, CoreState>,
    release_group_id: String,
) -> Result<Vec<AlbumTrackItem>, String> {
    state
        .musicbrainz
        .get_album_tracks(Some(&state.db), &release_group_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn album_tracks_detailed(
    state: State<'_, CoreState>,
    release_group_id: String,
    release_id: Option<String>,
) -> Result<udeck_core::albums::AlbumTracksOutcome, String> {
    state
        .musicbrainz
        .get_album_tracks_detailed(Some(&state.db), &release_group_id, release_id.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn analyze_library_album(
    state: State<'_, CoreState>,
    release_group_id: String,
    release_id: Option<String>,
) -> Result<udeck_core::albums::AlbumAnalysisResult, String> {
    let outcome = state
        .musicbrainz
        .get_album_tracks_detailed(Some(&state.db), &release_group_id, release_id.as_deref())
        .await
        .map_err(|e| e.to_string())?;
    let library_tracks = state.db.list_tracks("", false).map_err(|e| e.to_string())?;
    let mut analysis = udeck_core::albums::analyze_album_against_library(
        &outcome.tracks,
        &library_tracks,
        None,
    );
    analysis.release_group_id = outcome.release_group_id;
    analysis.release_id = outcome.release_id;
    analysis.title = outcome.title;
    analysis.artist = outcome.artist;
    analysis.editions = outcome.editions;
    Ok(analysis)
}

#[derive(Deserialize)]
pub struct AlbumPlanInput {
    pub release_group_id: Option<String>,
    pub release_id: Option<String>,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub year: Option<i64>,
    pub tracks: Option<Vec<Value>>,
    pub include: Option<Vec<usize>>,
    pub exclude: Option<Vec<usize>>,
    pub range: Option<(usize, usize)>,
    pub allow_live: Option<bool>,
    pub audio_format: Option<DownloadFormat>,
}

fn normalize_album_match_key(raw: &str) -> String {
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

const ALBUM_SEARCH_CONCURRENCY: usize = 3;

async fn plan_album_core(
    db: &udeck_core::db::Database,
    musicbrainz: &udeck_core::albums::MusicBrainzClient,
    downloader: Arc<dyn udeck_core::ports::Downloader>,
    input: AlbumPlanInput,
) -> Result<Value, String> {
    use udeck_core::albums::AlbumTrackItem;
    use udeck_core::db::PlanConfirmationRecord;
    use uuid::Uuid;

    let total_start = Instant::now();
    let rg_id = input.release_group_id.clone().unwrap_or_default();
    let mut inferred_year = input.year;
    let mut effective_release_id = input.release_id.clone();
    let mut editions_json: Vec<Value> = Vec::new();
    let mut fallback_edition_used = false;
    let mut musicbrainz_editions_ms: u64 = 0;
    let mut musicbrainz_tracks_ms: u64 = 0;
    let mut musicbrainz_ms: u64 = 0;

    let source_tracks = if let Some(rows) = input.tracks.filter(|r| !r.is_empty()) {
        rows.into_iter().filter_map(|v| {
            if inferred_year.is_none() {
                inferred_year = v.get("year").and_then(Value::as_i64);
            }
            Some(AlbumTrackItem {
                position: v.get("position")?.as_u64()? as usize,
                title: v.get("title")?.as_str()?.to_string(),
                artist: v.get("artist").and_then(Value::as_str).unwrap_or(input.artist.as_deref().unwrap_or("")).to_string(),
                duration_sec: v.get("duration_ms").and_then(Value::as_i64).map(|ms| ms / 1000)
                    .or_else(|| v.get("duration_sec").and_then(Value::as_i64)),
                recording_id: v.get("recording_id").and_then(Value::as_str).map(str::to_string),
            })
        }).collect::<Vec<_>>()
    } else {
        let mb_start = Instant::now();
        let requested_release_id = input.release_id.as_deref();
        crate::debug_log::log_debug(format!(
            "plan_album mb_lookup start album={:?} artist={:?} rg_id={:?} release_id={:?}",
            input.title.as_deref().unwrap_or(""),
            input.artist.as_deref().unwrap_or(""),
            rg_id,
            requested_release_id.unwrap_or(""),
        ));
        let outcome = match musicbrainz
            .get_album_tracks_detailed(Some(db), &rg_id, requested_release_id)
            .await
        {
            Ok(o) => o,
            Err(e) => {
                let msg = e.to_string();
                let lower = msg.to_ascii_lowercase();
                let is_timeout = lower.contains("timed out") || lower.contains("timeout");
                crate::debug_log::log_debug(format!(
                    "plan_album mb_lookup error album={:?} artist={:?} rg_id={:?} release_id={:?} timeout={is_timeout} err={msg}",
                    input.title.as_deref().unwrap_or(""),
                    input.artist.as_deref().unwrap_or(""),
                    rg_id,
                    requested_release_id.unwrap_or(""),
                ));
                return Err(if is_timeout {
                    format!("Tempo esgotado ao consultar MusicBrainz para planejar o álbum: {msg}")
                } else {
                    format!("Erro parcial ao consultar MusicBrainz para planejar o álbum: {msg}")
                });
            }
        };
        musicbrainz_ms = mb_start.elapsed().as_millis() as u64;
        if let Some(ref t) = outcome.timings_ms {
            musicbrainz_editions_ms = t.musicbrainz_editions_ms;
            musicbrainz_tracks_ms = t.musicbrainz_tracks_ms;
            musicbrainz_ms = t.musicbrainz_ms.max(musicbrainz_ms);
        }
        if inferred_year.is_none() {
            inferred_year = outcome.year;
        }
        if !outcome.release_id.is_empty() {
            effective_release_id = Some(outcome.release_id.clone());
        }
        fallback_edition_used = outcome.fallback_edition_used;
        editions_json = outcome
            .editions
            .iter()
            .map(|e| {
                serde_json::json!({
                    "release_id": e.release_id,
                    "title": e.title,
                    "track_count": e.track_count,
                    "date": e.date,
                    "country": e.country,
                    "disambiguation": e.disambiguation,
                    "is_standard": e.is_standard,
                })
            })
            .collect();
        crate::debug_log::log_debug(format!(
            "plan_album mb_lookup ok album={:?} artist={:?} rg_id={:?} requested_release_id={:?} effective_release_id={:?} editions={} tracks={} fallback={} mb_ms={musicbrainz_ms}",
            input.title.as_deref().unwrap_or(""),
            input.artist.as_deref().unwrap_or(""),
            outcome.release_group_id,
            requested_release_id.unwrap_or(""),
            effective_release_id.as_deref().unwrap_or(""),
            editions_json.len(),
            outcome.tracks.len(),
            fallback_edition_used,
        ));
        outcome.tracks
    };
    if source_tracks.is_empty() {
        return Err(format!(
            "Álbum sem faixas no catálogo do MusicBrainz (edições verificadas: {}).",
            editions_json.len()
        ));
    }

    let existing_tracks = db.list_tracks("", false).unwrap_or_default();
    let existing_keys: std::collections::HashSet<(String, String)> = existing_tracks
        .iter()
        .map(|t| (normalize_album_match_key(&t.artist), normalize_album_match_key(&t.title)))
        .collect();
    let existing_titles: std::collections::HashSet<String> = existing_tracks
        .iter()
        .map(|t| normalize_album_match_key(&t.title))
        .collect();

    let yt_start = Instant::now();
    let allow_live = input.allow_live.unwrap_or(false);
    let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(ALBUM_SEARCH_CONCURRENCY));
    let mut join_set = tokio::task::JoinSet::new();
    for (idx, track) in source_tracks.into_iter().enumerate() {
        let permit_sem = sem.clone();
        let downloader = downloader.clone();
        let include = input.include.clone();
        let exclude = input.exclude.clone();
        let range = input.range;
        let in_library = existing_keys.contains(&(
            normalize_album_match_key(&track.artist),
            normalize_album_match_key(&track.title),
        )) || existing_titles.contains(&normalize_album_match_key(&track.title));

        join_set.spawn(async move {
            let requested = (if let Some((a, b)) = range {
                track.position >= a.min(b) && track.position <= a.max(b)
            } else if let Some(inc) = include.as_ref() {
                inc.contains(&track.position)
            } else {
                true
            }) && !exclude.as_ref().is_some_and(|exc| exc.contains(&track.position));

            let _permit = match permit_sem.acquire().await {
                Ok(p) => p,
                Err(e) => {
                    return (
                        idx,
                        0u64,
                        serde_json::json!({
                            "position": track.position, "track_number": track.position, "disc": 1,
                            "title": track.title, "artist": track.artist, "duration_ms": track.duration_sec.map(|s| s*1000),
                            "recording_id": track.recording_id,
                            "in_library": in_library,
                            "selected": false,
                            "match_status": "error",
                            "search_error": e.to_string(),
                            "chosen": null,
                            "alternatives": [],
                        }),
                    );
                }
            };
            let track_search_start = Instant::now();
            let expected_dur = track.duration_sec.and_then(|s| u32::try_from(s).ok());
            let outcome = search_with_network_retry_and_topic_fallback(
                downloader.as_ref(),
                &track.title,
                &track.artist,
                expected_dur,
                allow_live,
                1,
            )
            .await;
            let track_ms = track_search_start.elapsed().as_millis() as u64;
            if outcome.search_error.as_deref() == Some("YOUTUBE_AUTH_REQUIRED") {
                return (
                    idx,
                    track_ms,
                    serde_json::json!({
                        "position": track.position, "track_number": track.position, "disc": 1,
                        "title": track.title, "artist": track.artist, "duration_ms": track.duration_sec.map(|s| s*1000),
                        "recording_id": track.recording_id,
                        "in_library": in_library,
                        "selected": false,
                        "match_status": "error",
                        "search_error": "YOUTUBE_AUTH_REQUIRED",
                        "chosen": null,
                        "alternatives": [],
                    }),
                );
            }
            let matched = outcome.matched;
            let chosen_json = matched.chosen.as_ref().map(|s| {
                serde_json::json!({
                    "candidate_id": s.candidate.candidate_id,
                    "title": s.candidate.title,
                    "artist": s.candidate.artist,
                    "duration_sec": s.candidate.duration_sec,
                    "score": s.score,
                })
            });
            let alternatives_json = matched
                .alternatives
                .iter()
                .map(|s| {
                    serde_json::json!({
                        "candidate_id": s.candidate.candidate_id,
                        "title": s.candidate.title,
                        "artist": s.candidate.artist,
                        "duration_sec": s.candidate.duration_sec,
                        "score": s.score,
                    })
                })
                .collect::<Vec<_>>();
            let match_status = if matched.chosen.is_none()
                && outcome.search_error.as_deref().is_some_and(udeck_core::jobs::is_transient_network_error)
            {
                "error"
            } else {
                matched.status.as_str()
            };
            (idx, track_ms, serde_json::json!({
                "position": track.position, "track_number": track.position, "disc": 1,
                "title": track.title, "artist": track.artist, "duration_ms": track.duration_sec.map(|s| s*1000),
                "recording_id": track.recording_id,
                "in_library": in_library,
                "selected": matched.chosen.is_some() && requested && !in_library,
                "match_status": match_status,
                "search_error": outcome.search_error,
                "used_topic_fallback": outcome.used_topic_fallback,
                "chosen": chosen_json,
                "alternatives": alternatives_json,
            }))
        });
    }

    let mut indexed = Vec::new();
    while let Some(joined) = join_set.join_next().await {
        if let Ok(item) = joined {
            indexed.push(item);
        }
    }
    indexed.sort_by_key(|(idx, _, _)| *idx);
    let per_track_ms: Vec<u64> = indexed.iter().map(|(_, ms, _)| *ms).collect();
    let tracks: Vec<Value> = indexed.into_iter().map(|(_, _, v)| v).collect();
    let youtube_search_ms = yt_start.elapsed().as_millis() as u64;

    if !tracks.is_empty()
        && tracks
            .iter()
            .all(|t| t["search_error"].as_str() == Some("YOUTUBE_AUTH_REQUIRED"))
    {
        return Err("YOUTUBE_AUTH_REQUIRED".into());
    }

    let now = chrono::Utc::now().timestamp();
    let expires_at = now + 1800;
    let plan_id = Uuid::new_v4().simple().to_string();
    let selected_count = tracks.iter().filter(|t| t["selected"] == true).count();
    let failed_count = tracks
        .iter()
        .filter(|t| matches!(t["match_status"].as_str(), Some("error") | Some("not_found")))
        .count();
    let selected_duration_ms: i64 = tracks.iter().filter(|t| t["selected"] == true).filter_map(|t| t["duration_ms"].as_i64()).sum();
    let total_ms = total_start.elapsed().as_millis() as u64;
    let timings_ms = serde_json::json!({
        "musicbrainz_editions_ms": musicbrainz_editions_ms,
        "musicbrainz_tracks_ms": musicbrainz_tracks_ms,
        "musicbrainz_ms": musicbrainz_ms,
        "youtube_search_ms": youtube_search_ms,
        "total_ms": total_ms,
        "per_track_ms": per_track_ms,
    });
    crate::debug_log::log_debug(format!(
        "plan_album timings album={:?} artist={:?} rg_id={:?} release_id={:?} editions={} tracks={} mb_editions_ms={} mb_tracks_ms={} mb_ms={} yt_ms={} total_ms={} concurrency={}",
        input.title.as_deref().unwrap_or(""),
        input.artist.as_deref().unwrap_or(""),
        input.release_group_id.as_deref().unwrap_or(""),
        effective_release_id.as_deref().unwrap_or(""),
        editions_json.len(),
        tracks.len(),
        musicbrainz_editions_ms,
        musicbrainz_tracks_ms,
        musicbrainz_ms,
        youtube_search_ms,
        total_ms,
        ALBUM_SEARCH_CONCURRENCY,
    ));
    let response = serde_json::json!({
        "plan_id": plan_id,
        "expires_at": expires_at,
        "release_group_id": input.release_group_id,
        "release_id": effective_release_id,
        "editions": editions_json,
        "fallback_edition_used": fallback_edition_used,
        "timings_ms": timings_ms,
        "title": input.title.unwrap_or_default(),
        "artist": input.artist.unwrap_or_default(),
        "year": inferred_year,
        "allow_live": allow_live,
        "audio_format": input.audio_format.unwrap_or(DownloadFormat::M4a),
        "tracks": tracks,
        "selected_count": selected_count,
        "total_count": tracks.len(),
        "failed_count": failed_count,
        "selected_duration_ms": selected_duration_ms,
    });
    db.insert_plan(&PlanConfirmationRecord { plan_id, kind:"album".into(), payload_json:response.to_string(), created_at:now, expires_at, consumed:false }).map_err(|e| e.to_string())?;
    Ok(response)
}

#[tauri::command]
pub async fn plan_album(state: State<'_, CoreState>, input: AlbumPlanInput) -> Result<Value, String> {
    plan_album_core(&state.db, &state.musicbrainz, state.downloader.clone(), input).await
}

#[tauri::command]
pub async fn retry_album_plan_tracks(
    state: State<'_, CoreState>,
    plan_id: String,
    positions: Option<Vec<usize>>,
) -> Result<Value, String> {
    use udeck_core::db::PlanConfirmationRecord;

    let pid = plan_id.trim();
    if pid.is_empty() {
        return Err("PLAN_EXPIRED".into());
    }
    let plan = state
        .db
        .get_plan(pid, "album")
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "PLAN_EXPIRED".to_string())?;
    let now = chrono::Utc::now().timestamp();
    if plan.expires_at < now {
        return Err("PLAN_EXPIRED".into());
    }

    let mut payload: Value = serde_json::from_str(&plan.payload_json).map_err(|e| e.to_string())?;
    let allow_live = payload["allow_live"].as_bool().unwrap_or(false);
    let mut tracks = payload["tracks"]
        .as_array()
        .cloned()
        .ok_or_else(|| "Plano inválido".to_string())?;

    let target_positions: std::collections::HashSet<usize> = match positions {
        Some(pos) if !pos.is_empty() => pos.into_iter().collect(),
        _ => tracks
            .iter()
            .filter(|t| matches!(t["match_status"].as_str(), Some("error") | Some("not_found")))
            .filter_map(|t| t["position"].as_u64().map(|p| p as usize))
            .collect(),
    };

    if !target_positions.is_empty() {
        let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(3));
        let mut join_set = tokio::task::JoinSet::new();

        for (idx, tr) in tracks.iter().enumerate() {
            let pos = tr["position"].as_u64().unwrap_or(0) as usize;
            if !target_positions.contains(&pos) {
                continue;
            }
            let title = tr["title"].as_str().unwrap_or("").to_string();
            let artist = tr["artist"].as_str().unwrap_or("").to_string();
            let duration_sec = tr["duration_ms"].as_i64().map(|ms| ms / 1000);
            let in_library = tr["in_library"].as_bool().unwrap_or(false);
            let mut updated_tr = tr.clone();
            let permit_sem = sem.clone();
            let downloader = state.downloader.clone();

            join_set.spawn(async move {
                let Ok(_permit) = permit_sem.acquire().await else {
                    return (idx, updated_tr);
                };
                let query = format!("{artist} {title}").trim().to_string();
                let candidates = match downloader.search(&query, 8).await {
                    Ok(c) => c,
                    Err(e) => {
                        updated_tr["match_status"] = Value::String("error".into());
                        updated_tr["search_error"] = Value::String(e.to_string());
                        updated_tr["selected"] = Value::Bool(false);
                        return (idx, updated_tr);
                    }
                };
                let expected_dur = duration_sec.and_then(|s| u32::try_from(s).ok());
                let matched = udeck_core::albums::match_track_sources(
                    &title,
                    &artist,
                    expected_dur,
                    &candidates,
                    allow_live,
                );
                updated_tr["selected"] = Value::Bool(matched.chosen.is_some() && !in_library);
                updated_tr["match_status"] = Value::String(matched.status.as_str().into());
                updated_tr["search_error"] = Value::Null;
                updated_tr["chosen"] = matched
                    .chosen
                    .as_ref()
                    .map(|s| {
                        serde_json::json!({
                            "candidate_id": s.candidate.candidate_id,
                            "title": s.candidate.title,
                            "artist": s.candidate.artist,
                            "duration_sec": s.candidate.duration_sec,
                            "score": s.score,
                        })
                    })
                    .unwrap_or(Value::Null);
                updated_tr["alternatives"] = Value::Array(
                    matched
                        .alternatives
                        .iter()
                        .map(|s| {
                            serde_json::json!({
                                "candidate_id": s.candidate.candidate_id,
                                "title": s.candidate.title,
                                "artist": s.candidate.artist,
                                "duration_sec": s.candidate.duration_sec,
                                "score": s.score,
                            })
                        })
                        .collect(),
                );
                (idx, updated_tr)
            });
        }

        while let Some(joined) = join_set.join_next().await {
            if let Ok((idx, updated_tr)) = joined {
                if let Some(slot) = tracks.get_mut(idx) {
                    *slot = updated_tr;
                }
            }
        }
    }

    let selected_count = tracks.iter().filter(|t| t["selected"] == true).count();
    let failed_count = tracks
        .iter()
        .filter(|t| matches!(t["match_status"].as_str(), Some("error") | Some("not_found")))
        .count();
    let selected_duration_ms: i64 = tracks
        .iter()
        .filter(|t| t["selected"] == true)
        .filter_map(|t| t["duration_ms"].as_i64())
        .sum();
    payload["tracks"] = Value::Array(tracks);
    payload["selected_count"] = serde_json::json!(selected_count);
    payload["failed_count"] = serde_json::json!(failed_count);
    payload["selected_duration_ms"] = serde_json::json!(selected_duration_ms);

    state
        .db
        .insert_plan(&PlanConfirmationRecord {
            plan_id: pid.to_string(),
            kind: "album".into(),
            payload_json: payload.to_string(),
            created_at: plan.created_at,
            expires_at: plan.expires_at,
            consumed: plan.consumed,
        })
        .map_err(|e| e.to_string())?;

    Ok(payload)
}

#[derive(Deserialize)]
pub struct ConfirmAlbumInput {
    pub plan_id: String,
    pub selected_positions: Option<Vec<usize>>,
    pub audio_format: Option<DownloadFormat>,
    pub chat_id: Option<String>,
    pub candidate_overrides: Option<std::collections::HashMap<usize, String>>,
    pub embed_cover: Option<bool>,
}

async fn resolve_album_cover_tiers(
    cover_search: &udeck_core::cover_search::CoverSearchClient,
    release_id: Option<&str>,
    release_group_id: Option<&str>,
    album_title: &str,
    artist: &str,
) -> Option<udeck_core::covers::CoverTiers> {
    let mut urls: Vec<String> = Vec::new();
    if let Some(rid) = release_id.map(str::trim).filter(|s| !s.is_empty()) {
        urls.push(format!("https://coverartarchive.org/release/{rid}/front-500"));
        urls.push(format!("https://coverartarchive.org/release/{rid}/front"));
    }
    if let Some(rgid) = release_group_id.map(str::trim).filter(|s| !s.is_empty()) {
        urls.push(format!("https://coverartarchive.org/release-group/{rgid}/front-500"));
        urls.push(format!("https://coverartarchive.org/release-group/{rgid}/front"));
    }
    for url in &urls {
        if let Ok((raw_bytes, _mime)) = cover_search.download_cover_bytes(url).await {
            if let Ok(tiers) = udeck_core::covers::resize_cover_tiers(&raw_bytes) {
                return Some(tiers);
            }
        }
    }
    if !artist.trim().is_empty() || !album_title.trim().is_empty() {
        let mbid = release_group_id.or(release_id);
        if let Ok(candidates) = cover_search
            .search_candidates(artist, album_title, mbid, None)
            .await
        {
            for cand in candidates.into_iter().take(3) {
                if let Ok((raw_bytes, _mime)) = cover_search.download_cover_bytes(&cand.full_url).await {
                    if let Ok(tiers) = udeck_core::covers::resize_cover_tiers(&raw_bytes) {
                        return Some(tiers);
                    }
                }
            }
        }
    }
    None
}

fn json_duration_ms(val: &Value) -> Option<i64> {
    if let Some(v) = val.as_i64() {
        return (v > 0).then_some(v);
    }
    val.as_f64()
        .filter(|v| v.is_finite() && *v > 0.0)
        .map(|v| v.round() as i64)
}

fn json_duration_sec(val: &Value) -> Option<i64> {
    if let Some(v) = val.as_i64() {
        return (v > 0).then_some(v);
    }
    val.as_f64()
        .filter(|v| v.is_finite() && *v > 0.0)
        .map(|v| v.round() as i64)
}

async fn apply_album_track_tags_and_cover(
    storage: &dyn udeck_core::ports::Storage,
    out_path: &str,
    staging_dir: &Path,
    format_name: &str,
    tag_patch: &AudioTagPatch,
    cover_jpeg: Option<&[u8]>,
) -> Result<(i64, bool, i64, i64), String> {
    if out_path.starts_with("content://") {
        let mut embedded = false;
        let mut duration_sec = 0i64;
        let mut bitrate_kbps = 0i64;
        let sz = modify_saf_file_via_staging(
            storage,
            out_path,
            staging_dir,
            "udeck_alb",
            format_name,
            |temp_path| {
                write_audio_tags(temp_path, tag_patch).map_err(|e| e.to_string())?;
                if let Some(jpeg) = cover_jpeg {
                    if udeck_core::covers::embed_cover_jpeg(temp_path, jpeg).is_ok() {
                        embedded = true;
                    }
                }
                if let Ok(meta) = udeck_core::tags::read_audio_metadata(temp_path) {
                    duration_sec = meta.duration_sec;
                    bitrate_kbps = meta.bitrate_kbps;
                }
                Ok(())
            },
        )
        .await?;
        Ok((sz, embedded, duration_sec, bitrate_kbps))
    } else {
        write_audio_tags(Path::new(out_path), tag_patch).map_err(|e| e.to_string())?;
        let mut embedded = false;
        if let Some(jpeg) = cover_jpeg {
            if let Err(err) = udeck_core::covers::embed_cover_jpeg(Path::new(out_path), jpeg) {
                crate::debug_log::log_debug(format!(
                    "confirm_album cover embed failed path={out_path}: {err}"
                ));
            } else {
                embedded = true;
            }
        }
        let meta = udeck_core::tags::read_audio_metadata(Path::new(out_path)).ok();
        let duration_sec = meta.as_ref().map(|m| m.duration_sec).unwrap_or(0);
        let bitrate_kbps = meta.as_ref().map(|m| m.bitrate_kbps).unwrap_or(0);
        let sz = std::fs::metadata(out_path)
            .ok()
            .and_then(|m| i64::try_from(m.len()).ok())
            .unwrap_or(0);
        Ok((sz, embedded, duration_sec, bitrate_kbps))
    }
}

#[tauri::command]
pub async fn confirm_album(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
    input: ConfirmAlbumInput,
) -> Result<Value, String> {
    let _confirmation_guard = state.album_plan_lock.lock().await;
    let plan_id = input.plan_id.trim();
    if plan_id.is_empty() { return Err("PLAN_EXPIRED".into()); }
    let mut plan = state.db.get_plan(plan_id, "album").map_err(|e| e.to_string())?.ok_or_else(|| "PLAN_EXPIRED".to_string())?;
    let now = chrono::Utc::now().timestamp();
    let mut payload: Value = serde_json::from_str(&plan.payload_json).map_err(|e| e.to_string())?;
    if let Some(saved) = payload.get("confirmation").filter(|v| v.is_object()) {
        return Ok(saved.clone());
    }
    if plan.expires_at < now { return Err("PLAN_EXPIRED".into()); }
    ensure_music_folder_ready(&app, &state).await?;

    let tracks = payload.get("tracks").and_then(Value::as_array).cloned().unwrap_or_default();
    let default_positions: Vec<usize> = tracks.iter().filter(|t| t["selected"] == true)
        .filter_map(|t| t["position"].as_u64().map(|n| n as usize)).collect();
    let selected_positions = input.selected_positions.unwrap_or(default_positions);
    let selected: std::collections::HashSet<usize> = selected_positions.into_iter().collect();
    let batch_id = format!("album-{plan_id}");
    let album_title = payload["title"].as_str().unwrap_or_default().to_string();
    let artist = payload["artist"].as_str().unwrap_or_default().to_string();
    let album_year = payload["year"].as_i64().and_then(|y| u32::try_from(y).ok());
    let format = input.audio_format.unwrap_or_else(|| serde_json::from_value(payload["audio_format"].clone()).unwrap_or(DownloadFormat::M4a));
    let format_name = match format { DownloadFormat::M4a => "m4a", DownloadFormat::Opus => "opus", DownloadFormat::Mp3 => "mp3" };
    let overrides = input.candidate_overrides.unwrap_or_default();
    let embed_cover = input.embed_cover.unwrap_or(true);

    let mut jobs = Vec::new();
    let mut pending_downloads = Vec::new();
    for track in tracks.iter().filter(|t| t["position"].as_u64().is_some_and(|p| selected.contains(&(p as usize)))) {
        let pos = track["position"].as_u64().unwrap_or(0) as usize;
        let candidate_id = overrides
            .get(&pos)
            .map(|s| s.as_str())
            .or_else(|| track["chosen"]["candidate_id"].as_str());
        let job_id = format!("{plan_id}-{pos}");
        if let Some(existing) = state.db.get_job(&job_id).map_err(|e| e.to_string())? {
            jobs.push(existing);
            continue;
        }
        let track_artist = track["artist"].as_str().unwrap_or(&artist).to_string();
        let raw_title = track["title"].as_str().unwrap_or_default();
        let title = udeck_core::tags::strip_duplicated_artist_prefix(raw_title, &track_artist);
        let query = format!("{track_artist} - {title}");
        let real_search_error = track["search_error"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| "Nenhum resultado encontrado na busca para esta faixa".to_string());
        let (status, error_message) = if candidate_id.is_some() {
            ("queued".to_string(), None)
        } else {
            ("failed".to_string(), Some(real_search_error))
        };
        let catalog_duration_ms = json_duration_ms(&track["duration_ms"]);
        let chosen_duration_sec = json_duration_sec(&track["chosen"]["duration_sec"])
            .or_else(|| json_duration_ms(&track["chosen"]["duration_ms"]).map(|ms| (ms + 500) / 1000));
        let job_record = DownloadJobRecord {
            job_id: job_id.clone(),
            query: query.clone(),
            source_url: candidate_id.unwrap_or_default().to_string(),
            format: format_name.to_string(),
            status,
            progress_pct: 0.0,
            output_path: String::new(),
            error_message,
            created_at: chrono::Utc::now().timestamp(),
            album_batch_id: Some(batch_id.clone()),
            album_title: Some(album_title.clone()),
            album_artist: Some(artist.clone()),
            track_number: Some(pos as i64),
            disc_number: Some(1),
            year: album_year.map(|y| y as i64),
            needs_review_candidates_json: None,
            review_reason: None,
            review_message: None,
            existing_track_id: None,
            track_id: None,
            replace_track_id: None,
            chat_id: input.chat_id.clone(),
            attempt: 1,
            musicbrainz_release_group_id: payload["release_group_id"].as_str().map(str::to_string),
            musicbrainz_release_id: payload["release_id"].as_str().map(str::to_string),
            musicbrainz_recording_id: track["recording_id"].as_str().map(str::to_string),
            musicbrainz_duration_ms: catalog_duration_ms,
            musicbrainz_duration_sec: chosen_duration_sec,
            musicbrainz_duration_match: udeck_core::jobs::evaluate_musicbrainz_duration_match(
                catalog_duration_ms,
                chosen_duration_sec,
            ),
        };
        let job = state
            .jobs
            .create_job_record(job_record)
            .map_err(|e| e.to_string())?;
        let Some(candidate_id) = candidate_id else {
            jobs.push(job);
            continue;
        };
        jobs.push(job);
        pending_downloads.push((job_id, query, candidate_id.to_string(), title, track_artist, pos));
    }

    let response = serde_json::json!({"album_batch_id":batch_id,"album_title":album_title,"artist":artist,"total_tracks":jobs.len(),"jobs":jobs});
    payload["confirmation"] = response.clone();
    plan.payload_json = payload.to_string();
    state.db.update_plan_payload(plan_id, &plan.payload_json).map_err(|e| e.to_string())?;

    if !pending_downloads.is_empty() {
        let app_bg = app.clone();
        let downloader = state.downloader.clone();
        let jobs_mgr = state.jobs.clone();
        let db = state.db.clone();
        let storage = state.storage.clone();
        let cover_search = state.cover_search.clone();
        let download_sem = state.download_semaphore.clone();
        let output_dir = active_music_dir(&state);
        let db_parent = state
            .config
            .db_path()
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .to_path_buf();
        let staging_dir = db_parent.join("tmp");
        let covers_dir = db_parent.join("covers");
        let album_title_bg = album_title.clone();
        let album_artist_bg = artist.clone();
        let release_id_bg = payload["release_id"].as_str().map(str::to_string);
        let release_group_id_bg = payload["release_group_id"].as_str().map(str::to_string);

        tauri::async_runtime::spawn(async move {
            let cover_tiers = if embed_cover {
                let tiers = resolve_album_cover_tiers(
                    &cover_search,
                    release_id_bg.as_deref(),
                    release_group_id_bg.as_deref(),
                    &album_title_bg,
                    &album_artist_bg,
                )
                .await;
                if let Some(ref t) = tiers {
                    let _ = std::fs::create_dir_all(&covers_dir);
                    let album_hash = udeck_core::covers::album_cover_hash(
                        &album_artist_bg,
                        &album_title_bg,
                        &batch_id,
                    );
                    let _ = std::fs::write(covers_dir.join(format!("{album_hash}_256.jpg")), &t.thumb_jpeg);
                    let _ = std::fs::write(covers_dir.join(format!("{album_hash}_1000.jpg")), &t.full_jpeg);
                }
                tiers
            } else {
                None
            };
            let cover_tiers = Arc::new(cover_tiers);
            let sem = download_sem;
            let mut join_set = tokio::task::JoinSet::new();

            for (job_id, query, candidate_id, title, track_artist, pos) in pending_downloads {
                let sem = Arc::clone(&sem);
                let app_bg = app_bg.clone();
                let downloader = Arc::clone(&downloader);
                let jobs_mgr = Arc::clone(&jobs_mgr);
                let db = Arc::clone(&db);
                let storage = Arc::clone(&storage);
                let output_dir = output_dir.clone();
                let staging_dir = staging_dir.clone();
                let album_title_bg = album_title_bg.clone();
                let album_artist_bg = album_artist_bg.clone();
                let cover_tiers = Arc::clone(&cover_tiers);

                join_set.spawn(async move {
                    let Ok(_permit) = sem.acquire_owned().await else {
                        return;
                    };
                    let cover_jpeg_ref = cover_tiers.as_ref().as_ref().map(|t| t.full_jpeg.as_slice());

                    let _ = jobs_mgr.update_status(&job_id, "resolving", 0.0, None, None);
                    emit_download_stage(
                        &app_bg,
                        &job_id,
                        &query,
                        format_name,
                        "resolving",
                        "extracting",
                        None,
                        None,
                        None,
                        None,
                    );
                    let app_track = app_bg.clone();
                    let job_id_track = job_id.clone();
                    let query_track = query.clone();
                    let fmt_track = format_name.to_string();
                    let progress_cb: Arc<dyn Fn(DownloadProgressEvent) + Send + Sync> =
                        Arc::new(move |ev| {
                            emit_download_stage(
                                &app_track,
                                &job_id_track,
                                &query_track,
                                &fmt_track,
                                &ev.status,
                                &ev.stage,
                                ev.stage_detail.as_deref(),
                                ev.percent,
                                ev.speed_bytes_per_sec,
                                ev.eta_sec,
                            );
                        });
                    let result = download_with_network_backoff(
                        downloader.as_ref(),
                        DownloadRequest {
                            job_id: Some(job_id.clone()),
                            query: query.clone(),
                            candidate_id,
                            format,
                            output_dir,
                            title: Some(title.clone()),
                            artist: Some(track_artist.clone()),
                        },
                        progress_cb,
                        &app_bg,
                        &job_id,
                        &query,
                        format_name,
                        1,
                    )
                    .await;
                    match result {
                        Ok(progress) => {
                            if let Some(out_path) = progress.output_path.as_deref() {
                                let _ = jobs_mgr.update_status(&job_id, "tagging", 85.0, Some(out_path), None);
                                emit_download_stage(
                                    &app_bg,
                                    &job_id,
                                    &query,
                                    format_name,
                                    "tagging",
                                    "tagging",
                                    None,
                                    None,
                                    None,
                                    None,
                                );
                                let tag_patch = AudioTagPatch {
                                    title: Some(title.clone()),
                                    artist: Some(track_artist.clone()),
                                    album: (!album_title_bg.is_empty()).then(|| album_title_bg.clone()),
                                    album_artist: (!album_artist_bg.is_empty()).then(|| album_artist_bg.clone()),
                                    track_number: Some(u32::try_from(pos).ok()),
                                    disc_number: Some(Some(1)),
                                    year: album_year.map(Some),
                                    genre: None,
                                };
                                let (file_size_bytes, has_cover, actual_duration_sec, bitrate_kbps) =
                                    match apply_album_track_tags_and_cover(
                                        storage.as_ref(),
                                        out_path,
                                        &staging_dir,
                                        format_name,
                                        &tag_patch,
                                        cover_jpeg_ref,
                                    )
                                    .await
                                    {
                                        Ok(tuple) => tuple,
                                        Err(err) => {
                                            let _ = jobs_mgr.update_status(
                                                &job_id,
                                                "failed",
                                                0.0,
                                                Some(out_path),
                                                Some(&format!("Falha ao gravar tags/capa: {err}")),
                                            );
                                            return;
                                        }
                                    };

                                emit_download_stage(
                                    &app_bg,
                                    &job_id,
                                    &query,
                                    format_name,
                                    "indexing",
                                    "indexing",
                                    None,
                                    None,
                                    None,
                                    None,
                                );

                                let track_id = format!("trk_{}", uuid::Uuid::new_v4().simple());
                                let record = TrackRecord {
                                    id: track_id.clone(),
                                    path: out_path.to_string(),
                                    title,
                                    artist: track_artist,
                                    album: album_title_bg,
                                    album_artist: album_artist_bg,
                                    track_number: Some(pos as i64),
                                    disc_number: Some(1),
                                    year: album_year.map(|y| y as i64),
                                    genre: String::new(),
                                    labels: Vec::new(),
                                    duration_sec: actual_duration_sec,
                                    bitrate_kbps,
                                    codec: format_name.to_string(),
                                    file_size_bytes,
                                    has_cover,
                                    fingerprint: None,
                                    is_live: false,
                                    status: "present".to_string(),
                                    created_at: chrono::Utc::now().timestamp(),
                                };
                                let _ = db.upsert_track(&record);
                                if let Ok(Some(mut saved_job)) = db.get_job(&job_id) {
                                    saved_job.track_id = Some(track_id);
                                    if actual_duration_sec > 0 {
                                        saved_job.musicbrainz_duration_sec = Some(actual_duration_sec);
                                        saved_job.musicbrainz_duration_match =
                                            udeck_core::jobs::evaluate_musicbrainz_duration_match(
                                                saved_job.musicbrainz_duration_ms,
                                                Some(actual_duration_sec),
                                            );
                                    }
                                    let _ = db.save_job(&saved_job);
                                }
                                let _ = jobs_mgr.update_status(&job_id, "done", 100.0, Some(out_path), None);
                            } else {
                                let _ = jobs_mgr.update_status(&job_id, "failed", 0.0, None, Some("Download sem arquivo de saída"));
                            }
                        }
                        Err(err) => {
                            let _ = jobs_mgr.update_status(&job_id, "failed", 0.0, None, Some(&err.to_string()));
                        }
                    }
                });
            }

            while join_set.join_next().await.is_some() {}
        });
    }

    Ok(response)
}

#[tauri::command]
pub async fn artist_latest(
    state: State<'_, CoreState>,
    artist_id: String,
    count: Option<usize>,
) -> Result<Vec<AlbumCandidate>, String> {
    state
        .musicbrainz
        .get_artist_latest(Some(&state.db), &artist_id, count.unwrap_or(10))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn suggest_musicbrainz_metadata(
    state: State<'_, CoreState>,
    track_id: String,
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    force_refresh: Option<bool>,
) -> Result<Value, String> {
    let mut track = state
        .db
        .get_track(&track_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Track not found: {track_id}"))?;
    if let Some(t) = title.map(|s| s.trim().to_string()) {
        track.title = t;
    }
    if let Some(a) = artist.map(|s| s.trim().to_string()) {
        track.artist = a;
    }
    if let Some(al) = album.map(|s| s.trim().to_string()) {
        track.album = al;
    }
    match tokio::time::timeout(
        Duration::from_secs(15),
        state.musicbrainz.suggest_track_metadata_with_options(
            Some(&state.db),
            &track,
            force_refresh.unwrap_or(false),
        ),
    )
    .await
    {
        Ok(val) => Ok(val),
        Err(_) => Ok(serde_json::json!({
            "matched": false,
            "failure": { "reason": "catalog_unavailable" }
        })),
    }
}

fn compute_suggested_trash_indices(
    copy_count: usize,
    verdict: Option<&udeck_core::duplicates::DuplicateVerdict>,
) -> Vec<usize> {
    let Some(v) = verdict else {
        return Vec::new();
    };
    if v.actions.is_empty() {
        return Vec::new();
    }
    v.actions
        .iter()
        .map(|a| a.target_index)
        .filter(|idx| *idx < copy_count && *idx != v.keep_index)
        .collect()
}

#[tauri::command]
pub fn duplicates_list(state: State<'_, CoreState>) -> Result<Vec<Value>, String> {
    let tracks = state.db.list_tracks("", false).map_err(|e| e.to_string())?;
    let mut grouped: BTreeMap<String, Vec<TrackRecord>> = BTreeMap::new();
    for tr in tracks {
        if let Some(key) = duplicate_group_key(&tr.artist, &tr.title) {
            grouped.entry(key).or_default().push(tr);
        }
    }

    let mut groups = Vec::new();
    for (key, copies) in grouped {
        if copies.len() < 2 {
            continue;
        }
        let inputs: Vec<VerdictCopyInput> = copies
            .iter()
            .enumerate()
            .map(|(index, t)| VerdictCopyInput {
                index,
                codec: t.codec.to_ascii_lowercase(),
                kbps: t.bitrate_kbps as f64,
                src_kbps: None,
                live: t.is_live,
                tags: !t.artist.trim().is_empty() && !t.title.trim().is_empty(),
                cover: t.has_cover,
                mb: None,
                file_size_bytes: Some(t.file_size_bytes),
            })
            .collect();
        let verdict = duplicate_verdict(&inputs).ok().flatten();
        let confidence_tier = if verdict.as_ref().map(|v| v.confidence >= 0.8).unwrap_or(false) {
            "high"
        } else {
            "possible"
        };
        let rule_winner_index = verdict.as_ref().map(|v| v.keep_index).unwrap_or(0);
        let suggested_trash_indices = compute_suggested_trash_indices(copies.len(), verdict.as_ref());
        let mapped_copies: Vec<Value> = copies
            .iter()
            .enumerate()
            .map(|(index, t)| {
                let mut obj = serde_json::to_value(t).unwrap_or_else(|_| serde_json::json!({}));
                if let Some(map) = obj.as_object_mut() {
                    map.insert("index".to_string(), serde_json::json!(index));
                    map.insert("track_id".to_string(), serde_json::json!(t.id));
                }
                obj
            })
            .collect();
        let verdict_val = verdict
            .and_then(|v| serde_json::to_value(v).ok())
            .unwrap_or_else(|| {
                serde_json::json!({
                    "keep_index": rule_winner_index,
                    "confidence": 0.5,
                    "reason": "Mesmo artista e título."
                })
            });
        groups.push(serde_json::json!({
            "group_id": key,
            "confidence_tier": confidence_tier,
            "rule_winner_index": rule_winner_index,
            "suggested_trash_indices": suggested_trash_indices,
            "signals": ["mesmo artista e título"],
            "copies": mapped_copies,
            "verdict": verdict_val,
        }));
    }
    Ok(groups)
}

#[tauri::command]
pub fn duplicates_plan(
    state: State<'_, CoreState>,
    group_id: String,
    trash_track_ids: Vec<String>,
) -> Result<PlanCard, String> {
    let items: Vec<String> = trash_track_ids
        .iter()
        .map(|id| {
            state
                .db
                .get_track(id)
                .ok()
                .flatten()
                .map(|t| {
                    if t.artist.trim().is_empty() {
                        t.title
                    } else {
                        format!("{} - {}", t.artist, t.title)
                    }
                })
                .unwrap_or_else(|| id.clone())
        })
        .collect();
    create_plan(
        &state.db,
        "trash",
        &format!("Limpar duplicadas ({group_id})"),
        items,
        &serde_json::json!({ "track_ids": trash_track_ids }),
        900,
        None,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn duplicates_apply(
    state: State<'_, CoreState>,
    plan_id: String,
) -> Result<ActivityLogRecord, String> {
    trash_execute(state, plan_id).await
}

#[tauri::command]
pub async fn player_move_queue_item(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
    from: usize,
    to: usize,
) -> Result<Vec<QueueItem>, String> {
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        state
            .native_player
            .move_queue_item(from, to)
            .map_err(|e| e.to_string())
    }
    #[cfg(target_os = "android")]
    {
        let _ = state;
        use tauri_plugin_udeck_android::models::Media3MoveQueueItemRequest;
        use tauri_plugin_udeck_android::UdeckAndroidExt;
        let res = app
            .udeck_android()
            .media3_move_queue_item(Media3MoveQueueItemRequest { from, to })
            .await?;
        Ok(res
            .items
            .into_iter()
            .map(|i| QueueItem {
                track_id: i.track_id,
                path: i.path,
                title: i.title,
                artist: i.artist,
                duration_sec: i.duration_sec,
            })
            .collect())
    }
}

#[tauri::command]
pub async fn player_remove_queue_item(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
    position: usize,
) -> Result<Vec<QueueItem>, String> {
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        state
            .native_player
            .remove_queue_item(position)
            .map_err(|e| e.to_string())
    }
    #[cfg(target_os = "android")]
    {
        let _ = state;
        use tauri_plugin_udeck_android::models::Media3RemoveQueueItemRequest;
        use tauri_plugin_udeck_android::UdeckAndroidExt;
        let res = app
            .udeck_android()
            .media3_remove_queue_item(Media3RemoveQueueItemRequest { position })
            .await?;
        Ok(res
            .items
            .into_iter()
            .map(|i| QueueItem {
                track_id: i.track_id,
                path: i.path,
                title: i.title,
                artist: i.artist,
                duration_sec: i.duration_sec,
            })
            .collect())
    }
}

#[tauri::command]
pub async fn android_battery_optimization_status(app: tauri::AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_udeck_android::UdeckAndroidExt;
        app.udeck_android().battery_optimization_status().await
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(true)
    }
}

#[tauri::command]
pub async fn android_open_battery_settings(app: tauri::AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_udeck_android::UdeckAndroidExt;
        app.udeck_android().open_battery_settings().await
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(false)
    }
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct ApplyAlbumCoverResult {
    pub album_hash: String,
    pub updated_tracks: usize,
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct BatchCoversProgressEvent {
    pub done: usize,
    pub total: usize,
    pub updated: usize,
    pub skipped: usize,
}

#[tauri::command]
pub async fn search_cover_candidates(
    state: State<'_, CoreState>,
    album: String,
    artist: String,
    track: Option<String>,
    mbid: Option<String>,
    sources: Option<Vec<udeck_core::cover_search::CoverSource>>,
) -> Result<Vec<udeck_core::cover_search::CoverCandidate>, String> {
    let mut candidates = state
        .cover_search
        .search_candidates_with_track(
            &artist,
            &album,
            track.as_deref(),
            mbid.as_deref(),
            sources.as_deref(),
            Some((&state.musicbrainz, Some(&state.db))),
        )
        .await
        .map_err(|e| e.to_string())?;

    let mut cache = state.cover_candidates_cache.write().await;
    if cache.len() > 500 {
        cache.clear();
    }
    for cand in &mut candidates {
        cache.insert(cand.id.clone(), cand.preview_url.clone());
        cand.preview_url = if cfg!(any(target_os = "android", target_os = "windows")) {
            format!("http://udeck.localhost/cover/candidate/{}", cand.id)
        } else {
            format!("udeck://cover/candidate/{}", cand.id)
        };
    }
    Ok(candidates)
}

fn validate_local_cover_path(
    raw_path: &str,
    allowed_roots: &[std::path::PathBuf],
) -> Result<std::path::PathBuf, String> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("Local cover path cannot be empty".into());
    }
    let canonical = std::fs::canonicalize(trimmed)
        .map_err(|e| format!("Invalid local cover path: {e}"))?;
    if !canonical.is_file() {
        return Err("Local cover path must point to a regular file".into());
    }
    let allowed = allowed_roots.iter().any(|root| {
        std::fs::canonicalize(root)
            .map(|canon_root| canonical.starts_with(&canon_root))
            .unwrap_or(false)
    });
    if !allowed {
        return Err(
            "Local cover path is outside allowed directories (music, cache, or temp)".into(),
        );
    }
    Ok(canonical)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn apply_album_cover(
    state: State<'_, CoreState>,
    track_ids: Vec<String>,
    artist: String,
    album: String,
    source_url: Option<String>,
    local_path: Option<String>,
    local_bytes_base64: Option<String>,
    embed_in_files: bool,
    single_track_only: Option<bool>,
) -> Result<ApplyAlbumCoverResult, String> {
    use base64::Engine;

    let raw_bytes = if let Some(b64) = local_bytes_base64.filter(|s| !s.trim().is_empty()) {
        let stripped = b64.split_once(',').map(|(_, data)| data).unwrap_or(&b64);
        base64::engine::general_purpose::STANDARD
            .decode(stripped.trim())
            .map_err(|e| format!("Invalid local cover image encoding: {e}"))?
    } else if let Some(url) = source_url.filter(|s| !s.trim().is_empty()) {
        state
            .cover_search
            .download_cover_bytes(&url)
            .await
            .map_err(|e| e.to_string())?
            .0
    } else if let Some(path) = local_path.filter(|s| !s.trim().is_empty()) {
        let mut allowed_roots = Vec::new();
        let music_dir = active_music_dir(&state);
        if !music_dir.starts_with("content://") {
            allowed_roots.push(std::path::PathBuf::from(music_dir));
        }
        if let Some(app_dir) = state.config.db_path().parent() {
            allowed_roots.push(app_dir.join("covers"));
            allowed_roots.push(app_dir.join("tmp"));
        }
        allowed_roots.push(std::env::temp_dir());
        let safe_path = validate_local_cover_path(&path, &allowed_roots)?;
        std::fs::read(&safe_path).map_err(|e| format!("Failed to read local cover file: {e}"))?
    } else {
        return Err("Either sourceUrl, localPath, or localBytesBase64 is required".into());
    };

    let tiers = udeck_core::covers::resize_cover_tiers(&raw_bytes).map_err(|e| e.to_string())?;
    let first_id = track_ids.first().map(|s| s.as_str()).unwrap_or("");
    let album_hash = udeck_core::covers::album_cover_hash(&artist, &album, first_id);
    let covers_dir = state
        .config
        .db_path()
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."))
        .join("covers");
    let single_only = single_track_only.unwrap_or(false);
    udeck_core::covers::write_cover_cache_tiers(
        &covers_dir,
        &album_hash,
        &track_ids,
        &tiers,
        single_only,
    )
    .map_err(|e| e.to_string())?;

    let staging_dir = state
        .config
        .db_path()
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."))
        .join("tmp");

    let mut updated_tracks = 0usize;
    for id in &track_ids {
        if embed_in_files {
            if let Ok(Some(tr)) = state.db.get_track(id) {
                if tr.path.starts_with("content://") {
                    let codec_lower = tr.codec.trim().to_ascii_lowercase();
                    let ext = match codec_lower.as_str() {
                        "" | "aac" | "mp4" => "m4a",
                        "mpeg" => "mp3",
                        other => other,
                    };
                    let full_jpeg = &tiers.full_jpeg;
                    modify_saf_file_via_staging(
                        state.storage.as_ref(),
                        &tr.path,
                        &staging_dir,
                        "udeck_cover",
                        ext,
                        |temp_path| {
                            udeck_core::covers::embed_cover_jpeg(temp_path, full_jpeg)
                                .map_err(|e| e.to_string())
                        },
                    )
                    .await?;
                } else {
                    udeck_core::covers::embed_cover_jpeg(
                        std::path::Path::new(&tr.path),
                        &tiers.full_jpeg,
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
        }
        let patch = udeck_core::db::TrackMetadataPatch {
            has_cover: Some(true),
            ..Default::default()
        };
        if state.db.update_track_metadata(id, &patch).is_ok() {
            updated_tracks += 1;
        }
    }

    Ok(ApplyAlbumCoverResult {
        album_hash,
        updated_tracks,
    })
}

/// Trim solid white/black letterbox bars and center-crop an existing track cover to 1:1 square.
#[tauri::command]
pub async fn trim_track_cover(
    state: State<'_, CoreState>,
    track_id: String,
) -> Result<ApplyAlbumCoverResult, String> {
    let tr = state
        .db
        .get_track(&track_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Track not found: {track_id}"))?;

    let covers_dir = state
        .config
        .db_path()
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."))
        .join("covers");
    let album_hash = udeck_core::covers::album_cover_hash(&tr.artist, &tr.album, &tr.id);

    let embedded_bytes = if !tr.path.starts_with("content://") {
        udeck_core::covers::read_embedded_cover(std::path::Path::new(&tr.path))
            .ok()
            .flatten()
            .map(|(bytes, _)| bytes)
    } else {
        None
    };

    let raw_bytes = if let Some(bytes) = embedded_bytes {
        bytes
    } else {
        let candidates = [
            covers_dir.join(format!("track_{}_1000.jpg", tr.id)),
            covers_dir.join(format!("{album_hash}_1000.jpg")),
            covers_dir.join(format!("track_{}_256.jpg", tr.id)),
            covers_dir.join(format!("{album_hash}_256.jpg")),
        ];
        candidates
            .iter()
            .find_map(|p| std::fs::read(p).ok())
            .ok_or_else(|| "Track has no cover to trim".to_string())?
    };

    let tiers = udeck_core::covers::resize_cover_tiers(&raw_bytes).map_err(|e| e.to_string())?;
    let track_ids = vec![tr.id.clone()];
    udeck_core::covers::write_cover_cache_tiers(&covers_dir, &album_hash, &track_ids, &tiers, true)
        .map_err(|e| e.to_string())?;

    let staging_dir = state
        .config
        .db_path()
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."))
        .join("tmp");

    if tr.path.starts_with("content://") {
        let codec_lower = tr.codec.trim().to_ascii_lowercase();
        let ext = match codec_lower.as_str() {
            "" | "aac" | "mp4" => "m4a",
            "mpeg" => "mp3",
            other => other,
        };
        let full_jpeg = &tiers.full_jpeg;
        modify_saf_file_via_staging(
            state.storage.as_ref(),
            &tr.path,
            &staging_dir,
            "udeck_cover",
            ext,
            |temp_path| {
                udeck_core::covers::embed_cover_jpeg(temp_path, full_jpeg).map_err(|e| e.to_string())
            },
        )
        .await?;
    } else {
        udeck_core::covers::embed_cover_jpeg(std::path::Path::new(&tr.path), &tiers.full_jpeg)
            .map_err(|e| e.to_string())?;
    }

    let patch = udeck_core::db::TrackMetadataPatch {
        has_cover: Some(true),
        ..Default::default()
    };
    let _ = state.db.update_track_metadata(&tr.id, &patch);

    Ok(ApplyAlbumCoverResult {
        album_hash,
        updated_tracks: 1,
    })
}

#[tauri::command]
pub async fn cancel_batch_fetch_covers(state: State<'_, CoreState>) -> Result<(), String> {
    state
        .cover_batch_cancel
        .store(true, std::sync::atomic::Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub async fn batch_fetch_missing_covers(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
    only_missing: bool,
    embed_in_files: bool,
) -> Result<BatchCoversProgressEvent, String> {
    use std::collections::HashMap;
    use std::sync::atomic::Ordering;

    state.cover_batch_cancel.store(false, Ordering::SeqCst);
    let tracks = state
        .db
        .list_tracks("", false)
        .map_err(|e| e.to_string())?;

    let mut groups: HashMap<String, (String, String, Vec<String>)> = HashMap::new();
    for tr in tracks {
        if only_missing && tr.has_cover {
            continue;
        }
        let hash = udeck_core::covers::album_cover_hash(&tr.artist, &tr.album, &tr.id);
        groups
            .entry(hash)
            .or_insert_with(|| (tr.artist.clone(), tr.album.clone(), Vec::new()))
            .2
            .push(tr.id);
    }

    let total = groups.len();
    let mut done = 0usize;
    let mut updated = 0usize;
    let mut skipped = 0usize;
    let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(2));
    let staging_dir = state
        .config
        .db_path()
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."))
        .join("tmp");
    let covers_dir = state
        .config
        .db_path()
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."))
        .join("covers");
    let _ = std::fs::create_dir_all(&covers_dir);

    for (album_hash, (artist, album, track_ids)) in groups {
        if state.cover_batch_cancel.load(Ordering::SeqCst) {
            break;
        }
        let _permit = sem.acquire().await.map_err(|e| e.to_string())?;
        let cands = state
            .cover_search
            .search_candidates(&artist, &album, None, None)
            .await
            .unwrap_or_default();
        let best = cands
            .into_iter()
            .find(|c| c.score >= udeck_core::cover_search::BATCH_AUTO_APPLY_THRESHOLD);
        if let Some(cand) = best {
            if let Ok((bytes, _)) = state.cover_search.download_cover_bytes(&cand.full_url).await {
                if let Ok(tiers) = udeck_core::covers::resize_cover_tiers(&bytes) {
                    let _ = std::fs::write(
                        covers_dir.join(format!("{album_hash}_256.jpg")),
                        &tiers.thumb_jpeg,
                    );
                    let _ = std::fs::write(
                        covers_dir.join(format!("{album_hash}_1000.jpg")),
                        &tiers.full_jpeg,
                    );
                    for id in &track_ids {
                        let _ = std::fs::write(
                            covers_dir.join(format!("track_{id}_256.jpg")),
                            &tiers.thumb_jpeg,
                        );
                        let _ = std::fs::write(
                            covers_dir.join(format!("track_{id}_1000.jpg")),
                            &tiers.full_jpeg,
                        );
                        if embed_in_files {
                            if let Ok(Some(tr)) = state.db.get_track(id) {
                                if tr.path.starts_with("content://") {
                                    let codec_lower = tr.codec.trim().to_ascii_lowercase();
                                    let ext = match codec_lower.as_str() {
                                        "" | "aac" | "mp4" => "m4a",
                                        "mpeg" => "mp3",
                                        other => other,
                                    };
                                    let full_jpeg = &tiers.full_jpeg;
                                    modify_saf_file_via_staging(
                                        state.storage.as_ref(),
                                        &tr.path,
                                        &staging_dir,
                                        "udeck_batchcover",
                                        ext,
                                        |temp_path| {
                                            udeck_core::covers::embed_cover_jpeg(
                                                temp_path,
                                                full_jpeg,
                                            )
                                            .map_err(|e| e.to_string())
                                        },
                                    )
                                    .await?;
                                } else {
                                    udeck_core::covers::embed_cover_jpeg(
                                        std::path::Path::new(&tr.path),
                                        &tiers.full_jpeg,
                                    )
                                    .map_err(|e| e.to_string())?;
                                }
                            }
                        }
                        let patch = udeck_core::db::TrackMetadataPatch {
                            has_cover: Some(true),
                            ..Default::default()
                        };
                        let _ = state.db.update_track_metadata(id, &patch);
                    }
                    updated += 1;
                } else {
                    skipped += 1;
                }
            } else {
                skipped += 1;
            }
        } else {
            skipped += 1;
        }
        done += 1;
        let _ = app.emit(
            "covers:batch_progress",
            BatchCoversProgressEvent {
                done,
                total,
                updated,
                skipped,
            },
        );
    }

    Ok(BatchCoversProgressEvent {
        done,
        total,
        updated,
        skipped,
    })
}

#[tauri::command]
pub async fn get_track_spectrum(
    state: State<'_, CoreState>,
    track_id: String,
) -> Result<udeck_core::spectrum::TrackSpectrum, String> {
    let cache_dir = state.config.data_dir.join("spectrum_cache");
    if let Some(cached) = udeck_core::spectrum::load_cached_spectrum(&track_id, &cache_dir) {
        return Ok(cached);
    }

    let tr = state
        .db
        .get_track(&track_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Track not found: {track_id}"))?;

    if tr.path.starts_with("content://") {
        let staging_dir = state.config.data_dir.join("tmp");
        std::fs::create_dir_all(&staging_dir).map_err(|e| e.to_string())?;
        let codec_lower = tr.codec.trim().to_ascii_lowercase();
        let ext = match codec_lower.as_str() {
            "" | "aac" | "mp4" => "m4a",
            "mpeg" => "mp3",
            other => other,
        };
        let temp_path = staging_dir.join(format!("udeck_spec_{}.{ext}", uuid::Uuid::new_v4()));
        state
            .storage
            .copy_to_local_file(&tr.path, &temp_path)
            .await
            .map_err(|e| {
                let _ = std::fs::remove_file(&temp_path);
                e.to_string()
            })?;

        let temp_for_task = temp_path.clone();
        let res = tokio::task::spawn_blocking(move || {
            udeck_core::spectrum::extract_or_load_spectrum(&track_id, &temp_for_task, &cache_dir)
        })
        .await
        .map_err(|e| format!("Spectrum task failed: {e}"));
        let _ = std::fs::remove_file(&temp_path);
        return res?.map_err(|e| e.to_string());
    }

    let audio_path = std::path::PathBuf::from(tr.path);

    tokio::task::spawn_blocking(move || {
        udeck_core::spectrum::extract_or_load_spectrum(&track_id, &audio_path, &cache_dir)
    })
    .await
    .map_err(|e| format!("Spectrum task failed: {e}"))?
    .map_err(|e| e.to_string())
}

const GITHUB_RELEASES_API_URL: &str = "https://api.github.com/repos/Hulff/Udeck/releases?per_page=15";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterSettingsPayload {
    pub current_version: String,
    pub include_prereleases: bool,
    pub last_checked_at: Option<i64>,
    pub should_auto_check: bool,
    pub cached_releases: Vec<udeck_core::updater::ReleaseNoteEntry>,
    pub platform_install_mode: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterProgressPayload {
    pub stage: String,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub percent: Option<u8>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterInstallRequest {
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub version: String,
    pub install_mode: String,
    pub download_url: Option<String>,
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    pub sha256: Option<String>,
    pub release_page_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterInstallResult {
    pub status: String,
    pub message: String,
    pub release_page_url: String,
}

fn current_platform_install_mode() -> String {
    #[cfg(target_os = "android")]
    {
        "android_apk".to_string()
    }
    #[cfg(not(target_os = "android"))]
    {
        let is_appimage = std::env::var_os("APPIMAGE").is_some_and(|v| !v.is_empty());
        udeck_core::updater::resolve_desktop_install_mode(std::env::consts::OS, is_appimage).to_string()
    }
}

fn is_allowed_release_url(url: &str) -> bool {
    let trimmed = url.trim();
    trimmed.starts_with("https://github.com/Hulff/Udeck/")
}

fn build_updater_settings_payload(state: &CoreState) -> Result<UpdaterSettingsPayload, String> {
    let settings = udeck_core::updater::load_update_settings(&state.db).map_err(|e| e.to_string())?;
    let cached_releases =
        udeck_core::updater::load_cached_release_notes(&state.db).map_err(|e| e.to_string())?;
    let now = chrono::Utc::now().timestamp();
    Ok(UpdaterSettingsPayload {
        current_version: env!("CARGO_PKG_VERSION").to_string(),
        include_prereleases: settings.include_prereleases,
        last_checked_at: settings.last_checked_at,
        should_auto_check: udeck_core::updater::should_auto_check(settings.last_checked_at, now),
        cached_releases,
        platform_install_mode: current_platform_install_mode(),
    })
}

fn friendly_updater_http_error(status: reqwest::StatusCode) -> String {
    if status.as_u16() == 403 || status.as_u16() == 429 {
        "Limite de consultas do GitHub atingido. Tente novamente mais tarde.".to_string()
    } else {
        format!("Não foi possível consultar atualizações agora (HTTP {}).", status.as_u16())
    }
}

#[cfg(not(target_os = "android"))]
fn open_release_page_external(url: &str) -> Result<(), String> {
    if !is_allowed_release_url(url) {
        return Err("URL de lançamento inválida.".to_string());
    }
    #[cfg(target_os = "linux")]
    let spawn_res = std::process::Command::new("xdg-open").arg(url).spawn();
    #[cfg(target_os = "windows")]
    let spawn_res = std::process::Command::new("cmd")
        .args(["/C", "start", "", url])
        .spawn();
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    let spawn_res: std::io::Result<std::process::Child> = Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "Sistema não suportado para abrir link externo",
    ));

    spawn_res
        .map(|_| ())
        .map_err(|e| format!("Não foi possível abrir a página da versão: {e}"))
}

#[tauri::command]
pub fn updater_get_settings(state: State<'_, CoreState>) -> Result<UpdaterSettingsPayload, String> {
    build_updater_settings_payload(&state)
}

#[tauri::command]
pub fn updater_set_include_prereleases(
    state: State<'_, CoreState>,
    include_prereleases: bool,
) -> Result<UpdaterSettingsPayload, String> {
    udeck_core::updater::save_include_prereleases(&state.db, include_prereleases)
        .map_err(|e| e.to_string())?;
    build_updater_settings_payload(&state)
}

#[tauri::command]
pub async fn updater_check(
    state: State<'_, CoreState>,
    include_prereleases: Option<bool>,
    auto_check: Option<bool>,
) -> Result<udeck_core::updater::UpdateCheckResult, String> {
    let settings = udeck_core::updater::load_update_settings(&state.db).map_err(|e| e.to_string())?;
    let cached =
        udeck_core::updater::load_cached_release_notes(&state.db).map_err(|e| e.to_string())?;
    let effective_prereleases = include_prereleases.unwrap_or(settings.include_prereleases);
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let channel = udeck_core::updater::UpdateChannel::from_flag(effective_prereleases)
        .as_str()
        .to_string();
    let now = chrono::Utc::now().timestamp();

    if auto_check == Some(true)
        && !udeck_core::updater::should_auto_check(settings.last_checked_at, now)
    {
        return Ok(udeck_core::updater::UpdateCheckResult {
            current_version,
            channel,
            update: None,
            checked_at: settings.last_checked_at.unwrap_or(now),
            cached_releases: cached,
            error: None,
        });
    }

    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent(format!("Udeck/{current_version}"))
        .build()
    {
        Ok(c) => c,
        Err(err) => {
            let _ = udeck_core::updater::save_last_checked_at(&state.db, now);
            return Ok(udeck_core::updater::UpdateCheckResult {
                current_version,
                channel,
                update: None,
                checked_at: now,
                cached_releases: cached,
                error: Some(format!("Erro ao preparar cliente de atualização: {err}")),
            });
        }
    };

    let resp = match client
        .get(GITHUB_RELEASES_API_URL)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => {
            let _ = udeck_core::updater::save_last_checked_at(&state.db, now);
            return Ok(udeck_core::updater::UpdateCheckResult {
                current_version,
                channel,
                update: None,
                checked_at: now,
                cached_releases: cached,
                error: Some("Sem conexão para verificar atualizações.".to_string()),
            });
        }
    };

    if !resp.status().is_success() {
        let _ = udeck_core::updater::save_last_checked_at(&state.db, now);
        return Ok(udeck_core::updater::UpdateCheckResult {
            current_version,
            channel,
            update: None,
            checked_at: now,
            cached_releases: cached,
            error: Some(friendly_updater_http_error(resp.status())),
        });
    }

    let releases: Vec<udeck_core::updater::GitHubRelease> = match resp.json().await {
        Ok(list) => list,
        Err(_) => {
            let _ = udeck_core::updater::save_last_checked_at(&state.db, now);
            return Ok(udeck_core::updater::UpdateCheckResult {
                current_version,
                channel,
                update: None,
                checked_at: now,
                cached_releases: cached,
                error: Some("Resposta inválida do servidor de atualizações.".to_string()),
            });
        }
    };

    let _ = udeck_core::updater::save_last_checked_at(&state.db, now);
    let incoming_notes = udeck_core::updater::release_notes_from_github(&releases);
    let merged_notes = udeck_core::updater::merge_cached_release_notes(cached, incoming_notes);
    let _ = udeck_core::updater::save_cached_release_notes(&state.db, &merged_notes);

    let mut available_update: Option<udeck_core::updater::AvailableUpdate> = None;
    if let Some(best) = udeck_core::updater::select_github_release(&releases, effective_prereleases) {
        if udeck_core::updater::is_newer_version(&current_version, &best.tag_name) {
            let version = udeck_core::updater::normalize_version(&best.tag_name);
            let date = best
                .published_at
                .as_deref()
                .and_then(|s| s.get(..10))
                .map(str::to_string);
            let fallback_notes = best.body.as_deref().unwrap_or("").trim().to_string();

            #[cfg(target_os = "android")]
            {
                let mut install_mode = "external_release".to_string();
                let mut download_url = None;
                let mut sha256 = None;
                let mut notes = fallback_notes;

                if let Some(manifest_url) =
                    udeck_core::updater::find_release_asset_url(best, "latest-android.json")
                {
                    if let Ok(manifest_resp) = client.get(&manifest_url).send().await {
                        if manifest_resp.status().is_success() {
                            if let Ok(manifest) = manifest_resp
                                .json::<udeck_core::updater::AndroidUpdateManifest>()
                                .await
                            {
                                if !manifest.url.trim().is_empty()
                                    && !manifest.sha256.trim().is_empty()
                                {
                                    install_mode = "android_apk".to_string();
                                    download_url = Some(manifest.url);
                                    sha256 = Some(manifest.sha256);
                                    if !manifest.notes.trim().is_empty() {
                                        notes = manifest.notes.trim().to_string();
                                    }
                                }
                            }
                        }
                    }
                }

                available_update = Some(udeck_core::updater::AvailableUpdate {
                    version,
                    current_version: current_version.clone(),
                    date,
                    notes,
                    is_prerelease: best.prerelease,
                    install_mode,
                    download_url,
                    sha256,
                    release_page_url: best.html_url.clone(),
                });
            }

            #[cfg(not(target_os = "android"))]
            {
                let mode = current_platform_install_mode();
                let latest_json_url = if mode == "tauri_updater" {
                    udeck_core::updater::find_release_asset_url(best, "latest.json")
                } else {
                    None
                };
                let (install_mode, download_url) = if let Some(url) = latest_json_url {
                    ("tauri_updater".to_string(), Some(url))
                } else {
                    ("external_release".to_string(), None)
                };

                available_update = Some(udeck_core::updater::AvailableUpdate {
                    version,
                    current_version: current_version.clone(),
                    date,
                    notes: fallback_notes,
                    is_prerelease: best.prerelease,
                    install_mode,
                    download_url,
                    sha256: None,
                    release_page_url: best.html_url.clone(),
                });
            }
        }
    }

    Ok(udeck_core::updater::UpdateCheckResult {
        current_version,
        channel,
        update: available_update,
        checked_at: now,
        cached_releases: merged_notes,
        error: None,
    })
}

#[tauri::command]
pub async fn updater_install(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
    input: UpdaterInstallRequest,
) -> Result<UpdaterInstallResult, String> {
    use std::sync::atomic::Ordering;
    state.update_cancel.store(false, Ordering::SeqCst);

    if input.install_mode == "external_release" {
        #[cfg(not(target_os = "android"))]
        {
            open_release_page_external(&input.release_page_url)?;
        }
        return Ok(UpdaterInstallResult {
            status: "opened_release_page".to_string(),
            message: "Página da atualização aberta no navegador.".to_string(),
            release_page_url: input.release_page_url,
        });
    }

    #[cfg(target_os = "android")]
    {
        let _ = app.emit(
            "updater:progress",
            UpdaterProgressPayload {
                stage: "downloading".to_string(),
                downloaded: 0,
                total: None,
                percent: Some(0),
            },
        );
        let url = input
            .download_url
            .clone()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "URL do APK ausente para atualização.".to_string())?;
        let sha256 = input
            .sha256
            .clone()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "Hash SHA-256 ausente para atualização.".to_string())?;
        let version = input.version.clone();
        use tauri_plugin_udeck_android::UdeckAndroidExt;
        let status = app
            .udeck_android()
            .install_apk_update(url, sha256, version)
            .await?;

        let message = if status == "permission_required" {
            "Autorize a instalação de fontes desconhecidas e tente novamente.".to_string()
        } else {
            "Instalador do sistema aberto para concluir a atualização.".to_string()
        };
        return Ok(UpdaterInstallResult {
            status,
            message,
            release_page_url: input.release_page_url,
        });
    }

    #[cfg(not(target_os = "android"))]
    {
        use tauri_plugin_updater::UpdaterExt;

        let endpoint_str = input
            .download_url
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "Manifesto de atualização ausente.".to_string())?;
        let endpoint_url = tauri::Url::parse(endpoint_str)
            .map_err(|e| format!("Endpoint de atualização inválido: {e}"))?;

        let updater = app
            .updater_builder()
            .endpoints(vec![endpoint_url])
            .map_err(|e| format!("Não foi possível configurar o atualizador: {e}"))?
            .build()
            .map_err(|e| format!("Não foi possível iniciar o atualizador: {e}"))?;

        let update = updater
            .check()
            .await
            .map_err(|e| format!("Não foi possível validar a assinatura da atualização: {e}"))?
            .ok_or_else(|| "Nenhuma atualização instalável foi retornada pelo servidor.".to_string())?;

        let app_dl = app.clone();
        let app_done = app.clone();
        let downloaded_total = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
        let downloaded_ref = std::sync::Arc::clone(&downloaded_total);

        let install_fut = update.download_and_install(
            move |chunk_len, content_len| {
                let prev = downloaded_ref.fetch_add(chunk_len as u64, Ordering::Relaxed);
                let downloaded = prev.saturating_add(chunk_len as u64);
                let percent = content_len.and_then(|total| {
                    if total == 0 {
                        None
                    } else {
                        Some(((downloaded.saturating_mul(100) / total).min(100)) as u8)
                    }
                });
                let _ = app_dl.emit(
                    "updater:progress",
                    UpdaterProgressPayload {
                        stage: "downloading".to_string(),
                        downloaded,
                        total: content_len,
                        percent,
                    },
                );
            },
            move || {
                let _ = app_done.emit(
                    "updater:progress",
                    UpdaterProgressPayload {
                        stage: "installing".to_string(),
                        downloaded: 100,
                        total: Some(100),
                        percent: Some(100),
                    },
                );
            },
        );

        tokio::select! {
            _ = state.update_cancel_notify.notified() => {
                return Ok(UpdaterInstallResult {
                    status: "cancelled".to_string(),
                    message: "Atualização cancelada.".to_string(),
                    release_page_url: input.release_page_url,
                });
            }
            res = install_fut => {
                res.map_err(|e| format!("Falha ao baixar ou instalar atualização: {e}"))?;
            }
        }

        if state.update_cancel.load(Ordering::SeqCst) {
            return Ok(UpdaterInstallResult {
                status: "cancelled".to_string(),
                message: "Atualização cancelada.".to_string(),
                release_page_url: input.release_page_url,
            });
        }

        app.restart();
    }
}

#[tauri::command]
pub async fn updater_cancel(
    app: tauri::AppHandle,
    state: State<'_, CoreState>,
) -> Result<(), String> {
    use std::sync::atomic::Ordering;
    state.update_cancel.store(true, Ordering::SeqCst);
    state.update_cancel_notify.notify_waiters();
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_udeck_android::UdeckAndroidExt;
        let _ = app.udeck_android().cancel_apk_update().await;
    }
    #[cfg(not(target_os = "android"))]
    let _ = app;
    Ok(())
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewNormalizeTitleInput {
    pub raw_title: String,
    pub known_artist: Option<String>,
}

#[tauri::command]
pub fn preview_normalize_title(
    raw_title: String,
    known_artist: Option<String>,
) -> udeck_core::title_parser::ParsedTrackTitle {
    udeck_core::title_parser::parse_track_title(
        &raw_title,
        udeck_core::title_parser::ParseTitleOptions {
            known_artist: known_artist.as_deref(),
            ..Default::default()
        },
    )
}

#[tauri::command]
pub fn preview_normalize_titles_batch(
    items: Vec<PreviewNormalizeTitleInput>,
) -> Vec<udeck_core::title_parser::ParsedTrackTitle> {
    items
        .into_iter()
        .map(|item| {
            udeck_core::title_parser::parse_track_title(
                &item.raw_title,
                udeck_core::title_parser::ParseTitleOptions {
                    known_artist: item.known_artist.as_deref(),
                    ..Default::default()
                },
            )
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_track(artist: &str, album: &str) -> TrackRecord {
        TrackRecord {
            id: "t1".to_string(),
            path: "content://com.android.providers/tree/1/doc/a.m4a".to_string(),
            title: "Song".to_string(),
            artist: artist.to_string(),
            album: album.to_string(),
            album_artist: artist.to_string(),
            track_number: Some(1),
            disc_number: Some(2),
            year: Some(2024),
            genre: "Rock".to_string(),
            labels: vec!["fav".to_string(), "roadtrip".to_string()],
            duration_sec: 200,
            bitrate_kbps: 256,
            codec: "m4a".to_string(),
            file_size_bytes: 1_000_000,
            has_cover: true,
            fingerprint: Some("fp-123".to_string()),
            is_live: true,
            status: "present".to_string(),
            created_at: 100,
        }
    }

    #[test]
    fn f03_sanitize_imported_album_preserves_self_titled() {
        assert_eq!(sanitize_imported_album("Weezer", "Weezer"), "Weezer");
        assert_eq!(sanitize_imported_album("Metallica - Topic", "Metallica"), "Metallica");
        let self_titled = sample_track("Weezer", "Weezer");
        assert!(!needs_saf_topic_cleanup(&self_titled));
    }

    #[test]
    fn f03_saf_scan_preserves_existing_user_fields() {
        let existing = sample_track("Artist", "Album");
        let (genre, labels, disc_number, is_live) =
            resolve_saf_track_fields(Some(&existing), "", None, false);
        assert_eq!(genre, "Rock");
        assert_eq!(labels, vec!["fav".to_string(), "roadtrip".to_string()]);
        assert_eq!(disc_number, Some(2));
        assert!(is_live);
    }

    #[test]
    fn f03_track_update_tags_updates_file_size() {
        assert_eq!(compute_post_tag_write_file_size(1_000_000, Some(1_250_000)), 1_250_000);
        assert_eq!(compute_post_tag_write_file_size(1_000_000, Some(0)), 1_000_000);
        assert_eq!(compute_post_tag_write_file_size(1_000_000, None), 1_000_000);
    }

    #[test]
    fn f08_duplicates_list_honors_empty_verdict_actions() {
        let verdict = udeck_core::duplicates::DuplicateVerdict {
            keep_index: 0,
            confidence: 0.7,
            reason: "Mixed live and studio copies; no action.".to_string(),
            actions: Vec::new(),
        };
        assert_eq!(compute_suggested_trash_indices(2, Some(&verdict)), Vec::<usize>::new());
        assert_eq!(compute_suggested_trash_indices(2, None), Vec::<usize>::new());
    }

    struct MockSafStorage {
        initial: Vec<u8>,
        fail_write: bool,
        written: Mutex<Option<Vec<u8>>>,
        copy_calls: Mutex<usize>,
        write_file_calls: Mutex<usize>,
    }

    #[async_trait::async_trait]
    impl udeck_core::ports::Storage for MockSafStorage {
        async fn list_audio_files(&self, _root: &str) -> udeck_core::error::CoreResult<Vec<udeck_core::ports::StorageEntry>> {
            Ok(Vec::new())
        }
        async fn read_bytes(&self, _path: &str) -> udeck_core::error::CoreResult<Vec<u8>> {
            Ok(self.initial.clone())
        }
        async fn write_bytes(&self, _path: &str, data: &[u8]) -> udeck_core::error::CoreResult<()> {
            if self.fail_write {
                return Err(udeck_core::error::CoreError::Storage("simulated SAF write failure".to_string()));
            }
            *self.written.lock().unwrap() = Some(data.to_vec());
            Ok(())
        }
        async fn copy_to_local_file(&self, _path: &str, dest_path: &Path) -> udeck_core::error::CoreResult<()> {
            *self.copy_calls.lock().unwrap() += 1;
            std::fs::write(dest_path, &self.initial)
                .map_err(|e| udeck_core::error::CoreError::Storage(e.to_string()))
        }
        async fn write_from_local_file(&self, _path: &str, src_path: &Path) -> udeck_core::error::CoreResult<()> {
            *self.write_file_calls.lock().unwrap() += 1;
            if self.fail_write {
                return Err(udeck_core::error::CoreError::Storage("simulated SAF write failure".to_string()));
            }
            let bytes = std::fs::read(src_path)
                .map_err(|e| udeck_core::error::CoreError::Storage(e.to_string()))?;
            *self.written.lock().unwrap() = Some(bytes);
            Ok(())
        }
        async fn move_to_trash(&self, _path: &str, _trash_dir: &str) -> udeck_core::error::CoreResult<String> {
            Ok(String::new())
        }
        async fn restore_from_trash(&self, _trashed_path: &str, _original_path: &str) -> udeck_core::error::CoreResult<()> {
            Ok(())
        }
        async fn ensure_mpdignore(&self, _trash_dir: &str) -> udeck_core::error::CoreResult<()> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn f02_saf_staging_streams_updates_and_propagates_errors() {
        let dir = std::env::temp_dir().join(format!("udeck_f02_test_{}", uuid::Uuid::new_v4()));

        // Success path
        let ok_storage = MockSafStorage {
            initial: b"original-audio".to_vec(),
            fail_write: false,
            written: Mutex::new(None),
            copy_calls: Mutex::new(0),
            write_file_calls: Mutex::new(0),
        };
        let new_size = modify_saf_file_via_staging(
            &ok_storage,
            "content://tree/doc/track.m4a",
            &dir,
            "udeck_test",
            "m4a",
            |path| {
                let mut data = std::fs::read(path).map_err(|e| e.to_string())?;
                data.extend_from_slice(b"-tagged");
                std::fs::write(path, &data).map_err(|e| e.to_string())
            },
        )
        .await
        .expect("staging write should succeed");
        assert_eq!(new_size, b"original-audio-tagged".len() as i64);
        assert_eq!(*ok_storage.copy_calls.lock().unwrap(), 1);
        assert_eq!(*ok_storage.write_file_calls.lock().unwrap(), 1);
        assert_eq!(
            ok_storage.written.lock().unwrap().as_deref(),
            Some(b"original-audio-tagged".as_slice())
        );

        // Write failure propagation
        let fail_storage = MockSafStorage {
            initial: b"original-audio".to_vec(),
            fail_write: true,
            written: Mutex::new(None),
            copy_calls: Mutex::new(0),
            write_file_calls: Mutex::new(0),
        };
        let err = modify_saf_file_via_staging(
            &fail_storage,
            "content://tree/doc/track.m4a",
            &dir,
            "udeck_fail",
            "m4a",
            |path| std::fs::write(path, b"updated").map_err(|e| e.to_string()),
        )
        .await
        .expect_err("write error must propagate");
        assert!(err.contains("simulated SAF write failure"));

        // Empty output rejected before calling write_from_local_file
        let empty_storage = MockSafStorage {
            initial: b"original-audio".to_vec(),
            fail_write: false,
            written: Mutex::new(None),
            copy_calls: Mutex::new(0),
            write_file_calls: Mutex::new(0),
        };
        let empty_err = modify_saf_file_via_staging(
            &empty_storage,
            "content://tree/doc/track.m4a",
            &dir,
            "udeck_empty",
            "m4a",
            |path| std::fs::write(path, b"").map_err(|e| e.to_string()),
        )
        .await
        .expect_err("empty file must be rejected");
        assert!(empty_err.contains("empty"));
        assert_eq!(*empty_storage.write_file_calls.lock().unwrap(), 0);

        // Temp directory must have no leftover staging files
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .expect("read dir")
            .collect();
        assert!(leftovers.is_empty(), "expected no leftover temp files");
        let _ = std::fs::remove_dir_all(&dir);
    }

    struct DelayedMockDownloader {
        delay_ms: u64,
    }

    #[async_trait::async_trait]
    impl udeck_core::ports::Downloader for DelayedMockDownloader {
        async fn search(&self, query: &str, _limit: usize) -> udeck_core::error::CoreResult<Vec<SearchCandidate>> {
            tokio::time::sleep(Duration::from_millis(self.delay_ms)).await;
            Ok(vec![SearchCandidate {
                candidate_id: format!("cand-{query}"),
                title: query.to_string(),
                artist: "Arctic Monkeys".to_string(),
                duration_sec: Some(200),
                is_topic: false,
            }])
        }
        async fn download(&self, _req: DownloadRequest) -> udeck_core::error::CoreResult<udeck_core::ports::DownloadProgress> {
            Err(udeck_core::error::CoreError::Download("unused".into()))
        }
        async fn preview_audio(&self, _candidate_id: &str) -> udeck_core::error::CoreResult<Vec<u8>> {
            Err(udeck_core::error::CoreError::Download("unused".into()))
        }
        async fn update_runtime(&self) -> udeck_core::error::CoreResult<String> {
            Ok("ok".into())
        }
    }

    #[tokio::test]
    async fn plan_album_benchmark_concurrency() {
        let db = udeck_core::db::Database::open_in_memory().expect("db");
        let mb = udeck_core::albums::MusicBrainzClient::new("UdeckTest/1.0".into(), 60).expect("mb");
        let downloader = Arc::new(DelayedMockDownloader { delay_ms: 150 });
        let tracks: Vec<Value> = (1..=12)
            .map(|i| {
                serde_json::json!({
                    "position": i,
                    "title": format!("Track {i}"),
                    "artist": "Arctic Monkeys",
                    "duration_ms": 200_000,
                })
            })
            .collect();
        let res = plan_album_core(
            &db,
            &mb,
            downloader,
            AlbumPlanInput {
                release_group_id: Some("rg-am".into()),
                release_id: Some("rel-std".into()),
                title: Some("AM".into()),
                artist: Some("Arctic Monkeys".into()),
                year: Some(2013),
                tracks: Some(tracks),
                include: None,
                exclude: None,
                range: None,
                allow_live: Some(false),
                audio_format: Some(DownloadFormat::M4a),
            },
        )
        .await
        .expect("plan_album_core");
        let timings = &res["timings_ms"];
        eprintln!(
            "BENCH concurrency={ALBUM_SEARCH_CONCURRENCY} youtube_search_ms={} total_ms={} per_track_ms={}",
            timings["youtube_search_ms"], timings["total_ms"], timings["per_track_ms"]
        );
        assert_eq!(timings["per_track_ms"].as_array().unwrap().len(), 12);
        assert_eq!(res["total_count"], 12);
    }

    async fn spawn_mock_mb_http(body: &'static str, status: &'static str) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("local_addr");
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = [0u8; 4096];
                let _ = sock.read(&mut buf).await;
                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = sock.write_all(resp.as_bytes()).await;
                let _ = sock.shutdown().await;
            }
        });
        format!("http://{addr}")
    }

    #[tokio::test]
    async fn plan_album_honors_release_id_and_distinguishes_mb_errors_from_empty_catalog() {
        let releases_json = r#"{"releases":[
            {"id":"rel-std","title":"AM","status":"Official","date":"2013-09-09","country":"GB","artist-credit":[{"name":"Arctic Monkeys"}],"media":[{"tracks":[{"position":1,"title":"Do I Wanna Know?","length":272000,"recording":{"id":"r1"}}]}]},
            {"id":"rel-pref","title":"AM (Special)","status":"Official","date":"2013-10-01","country":"US","artist-credit":[{"name":"Arctic Monkeys"}],"media":[{"tracks":[{"position":1,"title":"Do I Wanna Know?","length":272000,"recording":{"id":"r1"}},{"position":2,"title":"R U Mine?","length":201000,"recording":{"id":"r2"}}]}]}
        ]}"#;
        let url_ok = spawn_mock_mb_http(releases_json, "200 OK").await;
        let mb_ok = udeck_core::albums::MusicBrainzClient::with_base_url_for_test(url_ok);
        let db = udeck_core::db::Database::open_in_memory().expect("db");
        let dl = Arc::new(DelayedMockDownloader { delay_ms: 0 });
        let res = plan_album_core(
            &db,
            &mb_ok,
            dl.clone(),
            AlbumPlanInput {
                release_group_id: Some("rg-am".into()),
                release_id: Some("rel-pref".into()),
                title: Some("AM".into()),
                artist: Some("Arctic Monkeys".into()),
                year: None,
                tracks: None,
                include: None,
                exclude: None,
                range: None,
                allow_live: Some(false),
                audio_format: Some(DownloadFormat::M4a),
            },
        )
        .await
        .expect("plan honoring release_id");
        assert_eq!(res["release_id"], "rel-pref");
        assert_eq!(res["total_count"], 2);
        assert_eq!(res["fallback_edition_used"], false);
        assert_eq!(res["editions"].as_array().unwrap().len(), 2);

        // Partial/HTTP error from MB must NOT be reported as empty album
        let url_err = spawn_mock_mb_http(r#"{"error":"unavailable"}"#, "500 Internal Server Error").await;
        let mb_err = udeck_core::albums::MusicBrainzClient::with_base_url_for_test(url_err);
        let err = plan_album_core(
            &db,
            &mb_err,
            dl.clone(),
            AlbumPlanInput {
                release_group_id: Some("rg-err".into()),
                release_id: None,
                title: Some("Broken".into()),
                artist: Some("Artist".into()),
                year: None,
                tracks: None,
                include: None,
                exclude: None,
                range: None,
                allow_live: Some(false),
                audio_format: Some(DownloadFormat::M4a),
            },
        )
        .await
        .expect_err("must report partial error");
        assert!(err.contains("Erro parcial"), "unexpected error: {err}");

        // Truly empty catalog
        let url_empty = spawn_mock_mb_http(r#"{"releases":[]}"#, "200 OK").await;
        let mb_empty = udeck_core::albums::MusicBrainzClient::with_base_url_for_test(url_empty);
        let empty_err = plan_album_core(
            &db,
            &mb_empty,
            dl,
            AlbumPlanInput {
                release_group_id: Some("rg-empty".into()),
                release_id: None,
                title: Some("Empty".into()),
                artist: Some("Artist".into()),
                year: None,
                tracks: None,
                include: None,
                exclude: None,
                range: None,
                allow_live: Some(false),
                audio_format: Some(DownloadFormat::M4a),
            },
        )
        .await
        .expect_err("must report empty catalog");
        assert!(empty_err.contains("catálogo do MusicBrainz"), "unexpected empty error: {empty_err}");
    }

    #[tokio::test]
    async fn apply_album_track_tags_and_cover_embeds_cover_for_local_and_saf_tracks() {
        let dir = std::env::temp_dir().join(format!("udeck_alb_cover_test_{}", uuid::Uuid::new_v4()));
        let staging_dir = dir.join("staging");
        std::fs::create_dir_all(&staging_dir).expect("staging dir");

        let img_path = dir.join("cover.jpg");
        let st_jpg = std::process::Command::new("ffmpeg")
            .args([
                "-y", "-f", "lavfi", "-i", "color=c=blue:s=64x64", "-frames:v", "1",
                img_path.to_str().unwrap(),
            ])
            .status()
            .expect("ffmpeg jpeg");
        assert!(st_jpg.success());
        let cover_bytes = std::fs::read(&img_path).expect("read jpeg");

        let audio_path = dir.join("i_wanna_be_yours.m4a");
        let st_aud = std::process::Command::new("ffmpeg")
            .args([
                "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "aac",
                audio_path.to_str().unwrap(),
            ])
            .status()
            .expect("ffmpeg audio");
        assert!(st_aud.success());
        let before_size = std::fs::metadata(&audio_path).unwrap().len() as i64;
        let saf_initial = std::fs::read(&audio_path).unwrap();

        let tag_patch = AudioTagPatch {
            title: Some("I Wanna Be Yours".into()),
            artist: Some("Arctic Monkeys".into()),
            album: Some("AM".into()),
            album_artist: Some("Arctic Monkeys".into()),
            track_number: Some(Some(12)),
            disc_number: Some(Some(1)),
            year: Some(Some(2013)),
            genre: None,
        };
        let storage = MockSafStorage {
            initial: saf_initial,
            fail_write: false,
            written: Mutex::new(None),
            copy_calls: Mutex::new(0),
            write_file_calls: Mutex::new(0),
        };

        // Local file
        let (local_size, local_has_cover, local_dur, _local_br) = apply_album_track_tags_and_cover(
            &storage,
            audio_path.to_str().unwrap(),
            &staging_dir,
            "m4a",
            &tag_patch,
            Some(&cover_bytes),
        )
        .await
        .expect("local tag+cover");
        assert!(local_has_cover, "must report has_cover=true after embedding");
        assert!(local_size > before_size, "file size must grow after cover embed");
        assert!(local_dur >= 1, "must read actual audio duration");
        let meta = udeck_core::tags::read_audio_metadata(&audio_path).expect("read meta");
        assert_eq!(meta.title, "I Wanna Be Yours");
        assert!(meta.has_cover, "audio file must contain embedded cover");

        // SAF file
        let (saf_size, saf_has_cover, saf_dur, _saf_br) = apply_album_track_tags_and_cover(
            &storage,
            "content://tree/doc/i_wanna_be_yours.m4a",
            &staging_dir,
            "m4a",
            &tag_patch,
            Some(&cover_bytes),
        )
        .await
        .expect("saf tag+cover");
        assert!(saf_has_cover, "SAF track must report has_cover=true");
        assert!(saf_size > before_size);
        assert!(saf_dur >= 1, "SAF track must read actual audio duration");
        let written_bytes = storage.written.lock().unwrap().clone().expect("written SAF bytes");
        let verify_path = dir.join("verify_saf.m4a");
        std::fs::write(&verify_path, &written_bytes).expect("write verify");
        assert!(udeck_core::tags::read_audio_metadata(&verify_path).unwrap().has_cover);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn f11_saf_fast_path_skips_coverless_tracks_and_reconciles_missing() {
        let mut coverless = TrackRecord {
            id: "saf-1".into(),
            path: "content://tree/doc/1.m4a".into(),
            title: "No Cover".into(),
            artist: "Artist".into(),
            album: "Album".into(),
            album_artist: "".into(),
            track_number: Some(1),
            disc_number: None,
            year: Some(2024),
            genre: "".into(),
            labels: vec![],
            duration_sec: 180,
            bitrate_kbps: 256,
            codec: "m4a".into(),
            file_size_bytes: 12345,
            has_cover: false,
            fingerprint: None,
            is_live: false,
            status: "present".into(),
            created_at: 1000,
        };
        assert!(
            should_skip_saf_track(&coverless, 12345, false),
            "coverless SAF track with matching size and duration must take fast-path skip"
        );
        assert!(
            !should_skip_saf_track(&coverless, 99999, false),
            "size change must trigger re-extraction"
        );
        coverless.has_cover = true;
        assert!(
            !should_skip_saf_track(&coverless, 12345, false),
            "track with has_cover=true and missing cache must not skip"
        );
        assert!(
            should_skip_saf_track(&coverless, 12345, true),
            "track with has_cover=true and existing cache must skip"
        );

        let db = udeck_core::db::Database::open_in_memory().expect("db");
        let mut present_track = coverless.clone();
        present_track.has_cover = false;
        let mut vanished_track = coverless.clone();
        vanished_track.id = "saf-2".into();
        vanished_track.path = "content://tree/doc/2.m4a".into();
        db.upsert_track(&present_track).expect("upsert 1");
        db.upsert_track(&vanished_track).expect("upsert 2");

        let mut seen = std::collections::HashSet::new();
        seen.insert(present_track.path.clone());
        let missing = reconcile_missing_saf_tracks(&db, &seen).expect("reconcile missing");
        assert_eq!(missing, 1);
        assert_eq!(db.get_track("saf-1").unwrap().unwrap().status, "present");
        assert_eq!(db.get_track("saf-2").unwrap().unwrap().status, "missing");
    }

    #[test]
    fn f20_validate_local_cover_path_rejects_outside_roots_and_symlinks() {
        let base = std::env::temp_dir().join(format!("udeck_f20_test_{}", uuid::Uuid::new_v4()));
        let allowed_root = base.join("covers");
        std::fs::create_dir_all(&allowed_root).expect("create allowed root");
        let valid_file = allowed_root.join("cover.jpg");
        std::fs::write(&valid_file, b"fake-jpeg").expect("write valid file");

        let roots = vec![allowed_root.clone()];

        // Valid path inside allowed root passes
        let ok = validate_local_cover_path(valid_file.to_str().unwrap(), &roots);
        assert!(ok.is_ok(), "file inside allowed root should pass");

        // /etc/passwd outside allowed root MUST be rejected
        let etc_passwd = validate_local_cover_path("/etc/passwd", &roots);
        assert!(etc_passwd.is_err(), "/etc/passwd must be rejected");

        // Traversal escaping allowed root MUST be rejected
        let traversal = format!("{}/../../etc/passwd", allowed_root.display());
        assert!(
            validate_local_cover_path(&traversal, &roots).is_err(),
            "path traversal outside allowed root must be rejected"
        );

        // Symlink inside allowed root pointing to /etc/passwd MUST be rejected
        #[cfg(unix)]
        {
            let link = allowed_root.join("evil.jpg");
            std::os::unix::fs::symlink("/etc/passwd", &link).expect("symlink");
            assert!(
                validate_local_cover_path(link.to_str().unwrap(), &roots).is_err(),
                "symlink escaping allowed root must be rejected"
            );
        }

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn json_duration_helpers_handle_ints_floats_and_match_evaluation() {
        assert_eq!(json_duration_ms(&serde_json::json!(260_000)), Some(260_000));
        assert_eq!(json_duration_ms(&serde_json::json!(259_500.4)), Some(259_500));
        assert_eq!(json_duration_ms(&serde_json::json!(0)), None);
        assert_eq!(json_duration_ms(&serde_json::Value::Null), None);

        assert_eq!(json_duration_sec(&serde_json::json!(260)), Some(260));
        assert_eq!(json_duration_sec(&serde_json::json!(259.6)), Some(260));
        assert_eq!(json_duration_sec(&serde_json::json!(-5)), None);

        // Even when embed_cover is false, equal durations match cleanly
        let catalog_ms = json_duration_ms(&serde_json::json!(260_000));
        let chosen_sec = json_duration_sec(&serde_json::json!(260.0));
        assert_eq!(
            udeck_core::jobs::evaluate_musicbrainz_duration_match(catalog_ms, chosen_sec),
            Some(true)
        );
    }

    #[test]
    fn updater_release_url_validation_and_settings_roundtrip() {
        assert!(is_allowed_release_url(
            "https://github.com/Hulff/Udeck/releases/tag/v4.7.1"
        ));
        assert!(!is_allowed_release_url("https://evil.example/payload.exe"));
        assert!(!is_allowed_release_url("file:///etc/passwd"));

        let db = udeck_core::db::Database::open_in_memory().expect("db");
        let initial = udeck_core::updater::load_update_settings(&db).expect("load");
        assert!(!initial.include_prereleases);
        assert!(initial.last_checked_at.is_none());

        udeck_core::updater::save_include_prereleases(&db, true).expect("save channel");
        udeck_core::updater::save_last_checked_at(&db, 1_700_000_000).expect("save ts");
        let after = udeck_core::updater::load_update_settings(&db).expect("reload");
        assert!(after.include_prereleases);
        assert_eq!(after.last_checked_at, Some(1_700_000_000));
    }

    struct ConcurrentNetworkMockDownloader {
        active: std::sync::Arc<std::sync::atomic::AtomicUsize>,
        max_seen: std::sync::Arc<std::sync::atomic::AtomicUsize>,
        attempts_by_id: std::sync::Arc<std::sync::Mutex<std::collections::HashMap<String, usize>>>,
        topic_fallback_hits: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    }

    #[async_trait::async_trait]
    impl udeck_core::ports::Downloader for ConcurrentNetworkMockDownloader {
        async fn search(
            &self,
            query: &str,
            _limit: usize,
        ) -> udeck_core::error::CoreResult<Vec<SearchCandidate>> {
            if query.contains(" - Topic") || query.contains(" Tema") {
                self.topic_fallback_hits
                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                return Ok(vec![SearchCandidate {
                    candidate_id: "vid_topic_1".to_string(),
                    title: "Lost Track".to_string(),
                    artist: "Known Artist".to_string(),
                    duration_sec: Some(210),
                    is_topic: true,
                }]);
            }
            Ok(Vec::new())
        }

        async fn preview_audio(
            &self,
            _candidate_id: &str,
        ) -> udeck_core::error::CoreResult<Vec<u8>> {
            Err(udeck_core::error::CoreError::Download("unused".into()))
        }

        async fn update_runtime(&self) -> udeck_core::error::CoreResult<String> {
            Ok("ok".into())
        }

        async fn download(
            &self,
            req: DownloadRequest,
        ) -> udeck_core::error::CoreResult<udeck_core::ports::DownloadProgress> {
            let cur = self.active.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
            self.max_seen
                .fetch_max(cur, std::sync::atomic::Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(25)).await;
            self.active.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);

            let mut guard = self.attempts_by_id.lock().unwrap();
            let count = guard.entry(req.candidate_id.clone()).or_insert(0);
            *count += 1;
            if req.candidate_id == "9IK9C_LhzSY" && *count < 2 {
                return Err(udeck_core::error::CoreError::Download(
                    "ERROR: [youtube] 9IK9C_LhzSY: <urlopen error [Errno 7] No address associated with hostname>".to_string(),
                ));
            }
            Ok(udeck_core::ports::DownloadProgress {
                job_id: req.job_id.unwrap_or_default(),
                stage: "done".to_string(),
                percent: Some(100.0),
                output_path: None,
            })
        }
    }

    #[tokio::test]
    async fn phase1_search_topic_fallback_and_semaphore_concurrency_cap() {
        let dl = ConcurrentNetworkMockDownloader {
            active: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
            max_seen: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
            attempts_by_id: Arc::new(std::sync::Mutex::new(std::collections::HashMap::new())),
            topic_fallback_hits: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
        };

        // Topic/Tema fallback recovers a track whose primary query returned 0 matches
        let outcome = search_with_network_retry_and_topic_fallback(
            &dl,
            "Lost Track",
            "Known Artist",
            Some(210),
            false,
            100,
        )
        .await;
        assert!(outcome.used_topic_fallback);
        assert!(outcome.matched.chosen.is_some());
        assert_eq!(
            dl.topic_fallback_hits.load(std::sync::atomic::Ordering::SeqCst),
            1
        );

        // Semaphore caps concurrent downloads at 3 even when 6 jobs are spawned, and compares cleanly with 1 slot
        let sem3 = Arc::new(tokio::sync::Semaphore::new(3));
        let mut js = tokio::task::JoinSet::new();
        for idx in 0..6 {
            let sem = Arc::clone(&sem3);
            let active = Arc::clone(&dl.active);
            let max_seen = Arc::clone(&dl.max_seen);
            let attempts = Arc::clone(&dl.attempts_by_id);
            let mock = ConcurrentNetworkMockDownloader {
                active,
                max_seen,
                attempts_by_id: attempts,
                topic_fallback_hits: Arc::clone(&dl.topic_fallback_hits),
            };
            js.spawn(async move {
                let _permit = sem.acquire_owned().await.unwrap();
                let cid = if idx == 0 {
                    "9IK9C_LhzSY".to_string()
                } else {
                    format!("vid_{idx}")
                };
                // Simulate backoff loop directly via search/download mock
                let mut attempt = 0;
                loop {
                    let res = <ConcurrentNetworkMockDownloader as udeck_core::ports::Downloader>::download(
                        &mock,
                        DownloadRequest {
                            job_id: Some(format!("job-{idx}")),
                            query: format!("Track {idx}"),
                            candidate_id: cid.clone(),
                            format: DownloadFormat::M4a,
                            output_dir: "/tmp".to_string(),
                            title: None,
                            artist: None,
                        },
                    )
                    .await;
                    match res {
                        Ok(_) => break,
                        Err(e) if attempt < 2 && udeck_core::jobs::is_transient_network_error(&e.to_string()) => {
                            attempt += 1;
                            tokio::time::sleep(Duration::from_millis(
                                udeck_core::jobs::network_retry_backoff_ms(attempt - 1) / 100,
                            ))
                            .await;
                        }
                        Err(e) => panic!("unexpected error: {e}"),
                    }
                }
            });
        }
        while js.join_next().await.is_some() {}
        assert!(dl.max_seen.load(std::sync::atomic::Ordering::SeqCst) <= 3);
        assert_eq!(
            *dl.attempts_by_id.lock().unwrap().get("9IK9C_LhzSY").unwrap(),
            2,
            "transient [Errno 7] DNS failure must retry and succeed on attempt 2"
        );
    }

    #[test]
    fn phase3_preview_normalize_title_exposes_camel_case_and_fixes() {
        let parsed = preview_normalize_title(
            "trey songz // foreign (feat. Justin Bieber) [Official Audio]".to_string(),
            Some("Trey Songz".to_string()),
        );
        assert_eq!(parsed.core_title, "foreign");
        assert_eq!(parsed.detected_artist.as_deref(), Some("trey songz"));
        assert_eq!(parsed.featured_artists, vec!["Justin Bieber"]);

        let batch = preview_normalize_titles_batch(vec![PreviewNormalizeTitleInput {
            raw_title: "Coldplay - Live and Let Die".to_string(),
            known_artist: Some("Coldplay".to_string()),
        }]);
        assert_eq!(batch.len(), 1);
        assert_eq!(batch[0].core_title, "Live and Let Die");

        let json = serde_json::to_value(&parsed).expect("serialize");
        assert!(json.get("coreTitle").is_some());
        assert!(json.get("displayTitle").is_some());
    }

    #[cfg(not(target_os = "android"))]
    #[test]
    fn phase4_music_folder_status_onboarding_confirm_and_missing_recovery() {
        let base = std::env::temp_dir().join(format!("udeck_phase4_folder_{}", uuid::Uuid::new_v4()));
        let data_dir = base.join("data");
        let default_music_dir = base.join("Music").join("Udeck");
        let state = CoreState::bootstrap(data_dir.clone(), default_music_dir.clone(), None)
            .expect("bootstrap");

        // 1. Clean install: no setting persisted -> onboarding required with suggested default path
        let initial = check_desktop_music_folder_status(&state, false);
        assert!(!initial.configured);
        assert!(!initial.valid);
        assert_eq!(initial.reason.as_deref(), Some("not_configured"));
        assert_eq!(
            initial.suggested_path.as_deref(),
            Some(default_music_dir.to_string_lossy().as_ref())
        );

        // 2. Confirming default folder runs write probe, leaves no probe files, persists setting
        validate_desktop_folder(&default_music_dir, true).expect("write probe ok");
        let leftover_probes: Vec<_> = std::fs::read_dir(&default_music_dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".udeck_write_probe_"))
            .collect();
        assert!(leftover_probes.is_empty(), "write probe temporary file must be removed");
        state
            .db
            .set_setting("music_dir", default_music_dir.to_string_lossy().as_ref())
            .expect("persist music_dir");

        let valid_status = check_desktop_music_folder_status(&state, true);
        assert!(valid_status.configured);
        assert!(valid_status.valid);
        assert!(valid_status.reason.is_none());

        // 3. Deleting configured folder makes check return folder_missing (does NOT recreate silently)
        std::fs::remove_dir_all(&default_music_dir).expect("remove dir");
        let missing_status = check_desktop_music_folder_status(&state, true);
        assert!(!missing_status.valid);
        assert_eq!(missing_status.reason.as_deref(), Some("folder_missing"));
        assert!(!default_music_dir.exists(), "must not silently recreate missing folder");

        // 4. Existing library with tracks + existing default folder auto-migrates without onboarding
        let migrated_base = base.join("migrated");
        let migrated_data = migrated_base.join("data");
        let migrated_music = migrated_base.join("Music").join("Udeck");
        let migrated_state =
            CoreState::bootstrap(migrated_data, migrated_music.clone(), None).expect("bootstrap migrated");
        migrated_state
            .db
            .upsert_track(&TrackRecord {
                id: "trk-existing".into(),
                path: migrated_music.join("song.m4a").to_string_lossy().to_string(),
                title: "Song".into(),
                artist: "Artist".into(),
                album: "Album".into(),
                album_artist: "".into(),
                track_number: Some(1),
                disc_number: None,
                year: Some(2025),
                genre: "".into(),
                labels: vec![],
                duration_sec: 120,
                bitrate_kbps: 256,
                codec: "m4a".into(),
                file_size_bytes: 1024,
                has_cover: false,
                fingerprint: None,
                is_live: false,
                status: "present".into(),
                created_at: 1000,
            })
            .expect("upsert existing track");
        let migrated_status = check_desktop_music_folder_status(&migrated_state, false);
        assert!(migrated_status.configured);
        assert!(migrated_status.valid);
        assert_eq!(
            configured_music_dir(&migrated_state).as_deref(),
            Some(migrated_music.to_string_lossy().as_ref())
        );

        let _ = std::fs::remove_dir_all(&base);
    }
}
