use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use serde_json::Value;
use tauri::State;
use udeck_core::albums::{AlbumCandidate, AlbumTrackItem, ArtistCandidate, MusicBrainzClient};
use udeck_core::capabilities::{MprisOverrideMode, RuntimeCapabilities};
use udeck_core::db::{ActivityLogRecord, ChatEventRecord, ChatThreadRecord, DownloadJobRecord, TrackMetadataPatch, TrackRecord};
use udeck_core::duplicates::{duplicate_verdict, VerdictCopyInput};
use udeck_core::intent::{parse_intent, IntentProposal};
use udeck_core::library_query::{
    query_library_track_ids, query_library_tracks, track_has_complete_tags, LibraryQueryParams,
    LibraryQueryResult,
};
use udeck_core::plans::{consume_confirmed_plan, create_plan, PlanCard};
use udeck_core::ports::{DownloadFormat, DownloadRequest, PlayerOptions, PlayerState, QueueItem, SearchCandidate};
use udeck_core::rules::normalize_text;
use udeck_core::scanner::{reconcile_library, ReconcileStats};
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
    query_library_tracks(&tracks, &params, &HashSet::new()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_track_ids(
    state: State<'_, CoreState>,
    params: LibraryQueryParams,
) -> Result<Vec<String>, String> {
    let tracks = state.db.list_tracks("", true).map_err(|e| e.to_string())?;
    query_library_track_ids(&tracks, &params, &HashSet::new()).map_err(|e| e.to_string())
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

fn active_music_dir(state: &CoreState) -> String {
    state
        .db
        .get_setting("music_dir")
        .ok()
        .flatten()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| state.config.music_dir.to_string_lossy().to_string())
}

#[tauri::command]
pub fn get_music_folder(state: State<'_, CoreState>) -> String {
    active_music_dir(&state)
}

#[tauri::command]
pub async fn library_scan(state: State<'_, CoreState>) -> Result<ReconcileStats, String> {
    let root = active_music_dir(&state);
    if root.starts_with("content://") {
        let entries = state
            .storage
            .list_audio_files(&root)
            .await
            .map_err(|e| e.to_string())?;
        let mut added = 0usize;
        for entry in &entries {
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
            let (artist, title) = stem
                .split_once(" - ")
                .map(|(a, t)| (a.trim().to_string(), t.trim().to_string()))
                .unwrap_or_else(|| (String::new(), stem.trim().to_string()));
            let track = TrackRecord {
                id: uuid::Uuid::new_v4().to_string(),
                path: entry.path.clone(),
                title,
                artist,
                album: String::new(),
                album_artist: String::new(),
                track_number: None,
                disc_number: None,
                year: None,
                genre: String::new(),
                labels: Vec::new(),
                duration_sec: 0,
                bitrate_kbps: 0,
                codec,
                file_size_bytes: i64::try_from(entry.size_bytes).unwrap_or(0),
                has_cover: false,
                fingerprint: None,
                is_live: false,
                status: "present".to_string(),
                created_at: chrono::Utc::now().timestamp(),
            };
            state.db.upsert_track(&track).map_err(|e| e.to_string())?;
            added += 1;
        }
        return Ok(ReconcileStats {
            scanned: entries.len(),
            added,
            restored: 0,
            missing: 0,
        });
    }
    let root_path = Path::new(&root);
    let trash_path = root_path.join(".trash");
    reconcile_library(&state.db, root_path, &trash_path).map_err(|e| e.to_string())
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

#[tauri::command]
pub fn track_update_tags(
    state: State<'_, CoreState>,
    track_id: String,
    patch: Value,
) -> Result<TrackRecord, String> {
    let track = state
        .db
        .get_track(&track_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Faixa não encontrada.".to_string())?;

    let str_field = |k: &str| patch.get(k).and_then(Value::as_str).map(str::to_string);
    let audio_patch = AudioTagPatch {
        title: str_field("title"),
        artist: str_field("artist"),
        album: str_field("album"),
        album_artist: str_field("album_artist"),
        genre: str_field("genre"),
        ..Default::default()
    };
    write_audio_tags(Path::new(&track.path), &audio_patch).map_err(|e| e.to_string())?;

    let db_patch = TrackMetadataPatch {
        title: audio_patch.title,
        artist: audio_patch.artist,
        album: audio_patch.album,
        album_artist: audio_patch.album_artist,
        genre: audio_patch.genre,
        ..Default::default()
    };
    state
        .db
        .update_track_metadata(&track_id, &db_patch)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Faixa não encontrada após atualização.".to_string())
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

#[tauri::command]
pub async fn download_start(
    state: State<'_, CoreState>,
    query: String,
    candidate_id: String,
    format: Option<DownloadFormat>,
    chat_id: Option<String>,
) -> Result<DownloadJobRecord, String> {
    let fmt = format.unwrap_or(DownloadFormat::M4a);
    let fmt_str = match fmt {
        DownloadFormat::M4a => "m4a",
        DownloadFormat::Opus => "opus",
        DownloadFormat::Mp3 => "mp3",
    };
    let job = state
        .jobs
        .create_job(&query, fmt_str, chat_id.as_deref())
        .map_err(|e| e.to_string())?;
    let out_dir = active_music_dir(&state);
    let res = state
        .downloader
        .download(DownloadRequest {
            query,
            candidate_id,
            format: fmt,
            output_dir: out_dir,
            title: None,
            artist: None,
        })
        .await;
    match res {
        Ok(progress) => state
            .jobs
            .update_status(
                &job.job_id,
                "completed",
                100.0,
                progress.output_path.as_deref(),
                None,
            )
            .map_err(|e| e.to_string()),
        Err(err) => state
            .jobs
            .update_status(&job.job_id, "failed", 0.0, None, Some(&err.to_string()))
            .map_err(|e| e.to_string()),
    }
}

#[tauri::command]
pub fn download_cancel(state: State<'_, CoreState>, job_id: String) -> Result<DownloadJobRecord, String> {
    state.jobs.cancel_job(&job_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn download_retry(state: State<'_, CoreState>, job_id: String) -> Result<DownloadJobRecord, String> {
    state.jobs.retry_job(&job_id).map_err(|e| e.to_string())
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
pub fn intent_parse(
    text: String,
    mode: Option<String>,
    has_active_plan: Option<bool>,
) -> IntentProposal {
    parse_intent(&text, mode.as_deref(), has_active_plan.unwrap_or(false))
}

#[tauri::command]
pub fn trash_plan(state: State<'_, CoreState>, track_ids: Vec<String>) -> Result<PlanCard, String> {
    create_plan(
        &state.db,
        "trash",
        &format!("Mover {} faixa(s) para .trash", track_ids.len()),
        track_ids.clone(),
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
    let entry = move_tracks_to_trash(
        &state.db,
        state.storage.as_ref(),
        &track_ids,
        &state.config.trash_dir(),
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

#[tauri::command]
pub fn activity_purge(state: State<'_, CoreState>) -> Result<usize, String> {
    purge_expired_trash(&state.db, None).map_err(|e| e.to_string())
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
    state: State<'_, CoreState>,
    track_ids: Vec<String>,
) -> Result<PlayerState, String> {
    state
        .player
        .enqueue(track_ids)
        .await
        .map_err(|e| e.to_string())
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
        let _ = (state, enabled);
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
        if let Some(ref uri) = res.tree_uri {
            let _ = state.db.set_setting("music_dir", uri);
        }
        Ok(res.tree_uri)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        if let Some(custom) = path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty()) {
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
pub fn activity_clear(state: State<'_, CoreState>) -> Result<usize, String> {
    state.db.clear_activity().map_err(|e| e.to_string())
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
    let client = MusicBrainzClient::new(
        state.config.musicbrainz_user_agent.clone(),
        state.config.musicbrainz_cache_ttl_sec,
    )
    .map_err(|e| e.to_string())?;
    client
        .search_albums(Some(&state.db), &album, artist.as_deref(), limit.unwrap_or(8))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn artists_search(
    state: State<'_, CoreState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<ArtistCandidate>, String> {
    let client = MusicBrainzClient::new(
        state.config.musicbrainz_user_agent.clone(),
        state.config.musicbrainz_cache_ttl_sec,
    )
    .map_err(|e| e.to_string())?;
    client
        .search_artists(Some(&state.db), &query, limit.unwrap_or(5))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn album_tracks(
    state: State<'_, CoreState>,
    release_group_id: String,
) -> Result<Vec<AlbumTrackItem>, String> {
    let client = MusicBrainzClient::new(
        state.config.musicbrainz_user_agent.clone(),
        state.config.musicbrainz_cache_ttl_sec,
    )
    .map_err(|e| e.to_string())?;
    client
        .get_album_tracks(Some(&state.db), &release_group_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn artist_latest(
    state: State<'_, CoreState>,
    artist_id: String,
    count: Option<usize>,
) -> Result<Vec<AlbumCandidate>, String> {
    let client = MusicBrainzClient::new(
        state.config.musicbrainz_user_agent.clone(),
        state.config.musicbrainz_cache_ttl_sec,
    )
    .map_err(|e| e.to_string())?;
    client
        .get_artist_latest(Some(&state.db), &artist_id, count.unwrap_or(10))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn duplicates_list(state: State<'_, CoreState>) -> Result<Vec<Value>, String> {
    let tracks = state.db.list_tracks("", false).map_err(|e| e.to_string())?;
    let mut grouped: BTreeMap<String, Vec<TrackRecord>> = BTreeMap::new();
    for tr in tracks {
        let a = normalize_text(&tr.artist);
        let t = normalize_text(&tr.title);
        if !a.is_empty() && !t.is_empty() {
            let key = format!("{a}::{t}");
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
        groups.push(serde_json::json!({
            "group_id": key,
            "copies": copies,
            "verdict": verdict,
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
    create_plan(
        &state.db,
        "trash",
        &format!("Limpar duplicadas ({group_id})"),
        trash_track_ids.clone(),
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
    state: State<'_, CoreState>,
    from: usize,
    to: usize,
) -> Result<Vec<QueueItem>, String> {
    #[cfg(not(target_os = "android"))]
    {
        state
            .native_player
            .move_queue_item(from, to)
            .map_err(|e| e.to_string())
    }
    #[cfg(target_os = "android")]
    {
        let _ = (from, to);
        state.player.queue().await.map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub async fn player_remove_queue_item(
    state: State<'_, CoreState>,
    position: usize,
) -> Result<Vec<QueueItem>, String> {
    #[cfg(not(target_os = "android"))]
    {
        state
            .native_player
            .remove_queue_item(position)
            .map_err(|e| e.to_string())
    }
    #[cfg(target_os = "android")]
    {
        let _ = position;
        state.player.queue().await.map_err(|e| e.to_string())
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
