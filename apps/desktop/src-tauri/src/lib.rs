#[cfg(target_os = "android")]
mod android_adapters;
mod commands;
mod debug_log;
mod protocol;
mod state;

use tauri::{Emitter, Manager};

#[cfg(desktop)]
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
};

#[cfg(desktop)]
fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg(target_os = "linux")]
fn apply_linux_webkit_wayland_nvidia_fallback() {
    let wayland_active = std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty());
    let has_nvidia = std::path::Path::new("/proc/driver/nvidia/version").exists();
    let already_set = std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_some();
    if wayland_active && has_nvidia && !already_set {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    apply_linux_webkit_wayland_nvidia_fallback();

    std::panic::set_hook(Box::new(|info| {
        let log_path = std::env::temp_dir().join("udeck-crash.log");
        let _ = std::fs::write(&log_path, format!("Udeck panic: {info}\n"));
    }));

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_udeck_android::init());
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    builder
        .register_asynchronous_uri_scheme_protocol("udeck", |ctx, req, responder| {
            let app_handle = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                let resp = if let Some(core_state) = app_handle.try_state::<state::CoreState>() {
                    protocol::handle_udeck_protocol(&app_handle, &core_state, &req).await
                } else {
                    http::Response::builder()
                        .status(http::StatusCode::SERVICE_UNAVAILABLE)
                        .body(Vec::new())
                        .unwrap()
                };
                responder.respond(resp);
            });
        })
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Unable to resolve app data dir: {e}"))?;
            let music_dir = app
                .path()
                .audio_dir()
                .unwrap_or_else(|_| data_dir.join("Music"))
                .join("Udeck");

            #[cfg(not(target_os = "android"))]
            let core_state = state::CoreState::bootstrap(
                data_dir,
                music_dir,
                app.path().resource_dir().ok(),
            )?;
            #[cfg(target_os = "android")]
            let core_state = state::CoreState::bootstrap_android(app.handle().clone(), data_dir, music_dir)?;

            #[cfg(not(target_os = "android"))]
            {
                let mut player_rx = core_state.native_player.subscribe();
                let app_handle_p = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    while let Ok(st) = player_rx.recv().await {
                        let _ = app_handle_p.emit("player:event", st);
                    }
                });
            }

            {
                let mut dl_rx = core_state.jobs.subscribe();
                let app_handle_d = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    while let Ok(job) = dl_rx.recv().await {
                        let _ = app_handle_d.emit("downloads:event", job);
                    }
                });
            }

            #[cfg(target_os = "linux")]
            {
                let coord = std::sync::Arc::clone(&core_state.mpris_coordinator);
                let native = std::sync::Arc::clone(&core_state.native_player);
                let coord_cb = std::sync::Arc::clone(&coord);
                coord.start_name_owner_watcher(move |_mpdris2_present| {
                    native.set_mpris_publishing(coord_cb.should_publish());
                });
            }

            #[cfg(target_os = "windows")]
            {
                let hwnd = app
                    .get_webview_window("main")
                    .and_then(|w| w.hwnd().ok())
                    .map(|h| h.0 as *mut std::ffi::c_void);
                core_state.native_player.attach_window_hwnd(hwnd);
            }

            app.manage(core_state);

            {
                let app_handle_purge = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Some(st) = app_handle_purge.try_state::<state::CoreState>() {
                        let _ = commands::purge_expired_trash_if_needed(&st).await;
                    }
                });
            }

            if let Ok(app_data_dir) = app.path().app_data_dir() {
                let covers_dir = app_data_dir.join("covers");
                std::thread::spawn(move || {
                    let _ = udeck_core::covers::cleanup_legacy_cover_thumbnails(&covers_dir);
                });
            }

            #[cfg(desktop)]
            {
                let show_item =
                    MenuItem::with_id(app, "show", "Abrir Udeck", true, None::<&str>)?;
                let quit_item = MenuItem::with_id(app, "quit", "Sair", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

                let mut tray = TrayIconBuilder::new()
                    .menu(&menu)
                    .on_menu_event(|app_handle, event| match event.id.as_ref() {
                        "show" => focus_main_window(app_handle),
                        "quit" => {
                            app_handle.exit(0);
                        }
                        _ => {}
                    });

                if let Some(icon) = app.default_window_icon() {
                    tray = tray.icon(icon.clone());
                }
                if let Err(err) = tray.build(app) {
                    eprintln!("Udeck tray init skipped: {err}");
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_runtime_capabilities,
            commands::library_list,
            commands::library_query,
            commands::library_track_ids,
            commands::library_incomplete_tags_count,
            commands::library_tracks_by_ids,
            commands::library_scan,
            commands::library_scan_cancel,
            commands::library_scan_skip,
            commands::is_debug_build,
            commands::library_labels,
            commands::library_suggest_metadata,
            commands::track_update_tags,
            commands::track_bulk_update_tags,
            commands::search_tracks,
            commands::download_start,
            commands::download_cancel,
            commands::download_retry,
            commands::download_skip,
            commands::system_ytdlp_update,
            commands::system_ytdlp_version,
            commands::system_ytdlp_cookies_status,
            commands::system_ytdlp_cookies_save,
            commands::system_ytdlp_cookies_clear,
            commands::system_ytdlp_cookies_pick_file,
            commands::system_ytdlp_cookies_connect,
            commands::system_ytdlp_cookies_test,
            commands::intent_parse,
            commands::trash_plan,
            commands::trash_execute,
            commands::activity_list,
            commands::activity_undo,
            commands::activity_purge,
            commands::player_state,
            commands::player_queue,
            commands::player_play,
            commands::player_enqueue,
            commands::player_pause,
            commands::player_resume,
            commands::player_next,
            commands::player_prev,
            commands::player_seek,
            commands::player_volume,
            commands::player_options,
            commands::player_restore_queue_order,
            commands::player_remove_track,
            commands::player_clear_queue,
            commands::player_set_mpris_override,
            commands::llm_status,
            commands::llm_download_start,
            commands::llm_download_cancel,
            commands::llm_delete_model,
            commands::llm_set_enabled,
            commands::llm_unload,
            commands::get_music_folder,
            commands::get_music_folder_status,
            commands::confirm_music_folder,
            commands::pick_music_folder,
            commands::downloads_list,
            commands::downloads_clear_logs,
            commands::download_delete_job,
            commands::preview_normalize_title,
            commands::preview_normalize_titles_batch,
            commands::activity_clear,
            commands::chat_get_state,
            commands::chat_state_get,
            commands::chat_state_save,
            commands::batch_cancel,
            commands::batch_retry_failed,
            commands::downloads_retry_all_failed,
            commands::chat_save_active_thread,
            commands::chat_archive_active_thread,
            commands::chat_clear_active_thread,
            commands::chat_list_events,
            commands::albums_search,
            commands::albums_search_detailed,
            commands::artists_search,
            commands::album_tracks,
            commands::album_tracks_detailed,
            commands::analyze_library_album,
            commands::plan_album,
            commands::retry_album_plan_tracks,
            commands::confirm_album,
            commands::artist_latest,
            commands::suggest_musicbrainz_metadata,
            commands::duplicates_list,
            commands::duplicates_plan,
            commands::duplicates_apply,
            commands::player_move_queue_item,
            commands::player_remove_queue_item,
            commands::android_battery_optimization_status,
            commands::android_open_battery_settings,
            commands::search_cover_candidates,
            commands::apply_album_cover,
            commands::trim_track_cover,
            commands::batch_fetch_missing_covers,
            commands::cancel_batch_fetch_covers,
            commands::get_track_spectrum,
            commands::updater_get_settings,
            commands::updater_set_include_prereleases,
            commands::updater_check,
            commands::updater_install,
            commands::updater_cancel,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Udeck Tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                #[cfg(not(target_os = "android"))]
                if let Some(core_state) = app_handle.try_state::<state::CoreState>() {
                    core_state.desktop_llm.stop_server();
                }
            }
        });
}
