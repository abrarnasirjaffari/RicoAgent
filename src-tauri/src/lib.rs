pub mod hotkeys;
pub mod overlay;
pub mod platform;
pub mod sidecar;
pub mod tray;
pub mod vault;

use serde::Serialize;
use tauri::{AppHandle, WindowEvent};

#[derive(Serialize)]
pub struct DesktopRuntimeInfo {
    pub os: &'static str,
    pub keystore_backend: &'static str,
    pub sidecar_port: u16,
    pub extension_ws_url: String,
    pub summon_shortcut: String,
    pub workspace_shortcut: String,
    pub tray_enabled: bool,
    pub overlay_enabled: bool,
}

#[tauri::command]
fn get_runtime_info() -> DesktopRuntimeInfo {
    let port = sidecar::default_dev_or_allocated_port();
    DesktopRuntimeInfo {
        os: platform::os_name(),
        keystore_backend: platform::keystore_backend_name(),
        sidecar_port: port,
        extension_ws_url: format!("ws://127.0.0.1:{}/ws/extension", port + 10),
        summon_shortcut: hotkeys::active_summon_shortcut_label(),
        workspace_shortcut: hotkeys::active_workspace_shortcut_label(),
        tray_enabled: true,
        overlay_enabled: true,
    }
}

#[tauri::command]
fn summon_main_window(app: AppHandle) {
    tray::summon_or_focus_main(&app);
}

#[tauri::command]
fn hide_main_window(app: AppHandle) {
    tray::hide_main(&app);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(hotkeys::init_plugin())
        .setup(|app| {
            tray::setup_tray(app)?;
            hotkeys::register_default_shortcuts(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            let label = window.label();
            if label == "main"
                || label == overlay::PILL_WINDOW_LABEL
                || label == overlay::CANVAS_WINDOW_LABEL
            {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    // Keep Rico alive in the system tray so Ctrl+Space summons it instantly.
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_runtime_info,
            summon_main_window,
            hide_main_window,
            overlay::show_live_overlay,
            overlay::hide_live_overlay,
            overlay::toggle_live_overlay,
            overlay::is_live_overlay_visible,
            overlay::dock_overlay_pill,
            overlay::resize_overlay_pill,
            overlay::emit_overlay_draw,
            overlay::emit_overlay_state,
            overlay::emit_overlay_command,
            vault::vault_store_secret,
            vault::vault_delete_secret,
            vault::vault_has_secret
        ])
        .run(tauri::generate_context!())
        .expect("error while running Rico desktop application");
}
