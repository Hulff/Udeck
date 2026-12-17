mod commands;
mod protocol;
mod sidecar;
mod state;

use serde::Serialize;
use tauri::{Emitter, Manager, RunEvent};

#[cfg(desktop)]
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ApiConnectionDto {
    base_url: String,
    token: String,
}

#[tauri::command]
fn get_api_connection(
    state: tauri::State<'_, sidecar::SidecarGuard>,
) -> Result<ApiConnectionDto, String> {
    let conn = state.connection();
    Ok(ApiConnectionDto {
        base_url: conn.base_url,
        token: conn.token,
    })
}

#[cfg(desktop)]
fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .register_uri_scheme_protocol("udeck", |ctx, req| {
            if let Some(core_state) = ctx.app_handle().try_state::<state::CoreState>() {
                protocol::handle_udeck_protocol(&core_state, &req)
            } else {
                http::Response::builder()
                    .status(http::StatusCode::SERVICE_UNAVAILABLE)
                    .body(Vec::new())
                    .unwrap()
            }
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

            let core_state = state::CoreState::bootstrap(data_dir, music_dir)?;

            #[cfg(not(target_os = "android"))]
            {
                let mut player_rx = core_state.native_player.subscribe();
                let app_handle_p = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    while let Ok(st) = player_rx.recv().await {
                        let _ = app_handle_p.emit("player:event", st);
                    }
                });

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

            app.manage(core_state);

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
                            if let Some(guard) = app_handle.try_state::<sidecar::SidecarGuard>() {
                                guard.shutdown();
                            }
                            app_handle.exit(0);
                        }
                        _ => {}
                    });

                if let Some(icon) = app.default_window_icon() {
                    tray = tray.icon(icon.clone());
                }
                tray.build(app)?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_api_connection,
            commands::get_runtime_capabilities,
            commands::library_list,
            commands::library_query,
            commands::library_scan,
            commands::library_labels,
            commands::library_suggest_metadata,
            commands::track_update_tags,
            commands::search_tracks,
            commands::download_start,
            commands::download_cancel,
            commands::download_retry,
            commands::download_skip,
            commands::system_ytdlp_update,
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
            commands::player_remove_track,
            commands::player_clear_queue,
            commands::player_set_mpris_override,
            commands::llm_status,
            commands::llm_unload,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Udeck Tauri application")
        .run(|app_handle, event| {
            if let RunEvent::Exit = event {
                if let Some(guard) = app_handle.try_state::<sidecar::SidecarGuard>() {
                    guard.shutdown();
                }
            }
        });
}
