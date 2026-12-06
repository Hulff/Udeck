mod sidecar;

use serde::Serialize;
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Manager, RunEvent,
};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ApiConnectionDto {
    base_url: String,
    token: String,
}

#[tauri::command]
fn get_api_connection(state: tauri::State<'_, sidecar::SidecarGuard>) -> Result<ApiConnectionDto, String> {
    let conn = state.connection();
    Ok(ApiConnectionDto {
        base_url: conn.base_url,
        token: conn.token,
    })
}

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
        .setup(|app| {
            let exe_dir = std::env::current_exe()
                .ok()
                .and_then(|path| path.parent().map(|p| p.to_path_buf()))
                .or_else(|| std::env::current_dir().ok())
                .ok_or_else(|| "Unable to determine Udeck application directory".to_string())?;

            let guard = sidecar::SidecarGuard::spawn(&exe_dir)?;
            app.manage(guard);

            let show_item = MenuItem::with_id(app, "show", "Abrir Udeck", true, None::<&str>)?;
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
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![get_api_connection])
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
