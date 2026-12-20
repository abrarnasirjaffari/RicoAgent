pub mod hotkeys;
pub mod os_control;
pub mod overlay;
pub mod platform;
pub mod sidecar;
pub mod tray;
pub mod vault;

use serde::Serialize;
use tauri::{AppHandle, Manager, WindowEvent};

#[derive(Serialize)]
pub struct DesktopRuntimeInfo {
    pub os: &'static str,
    pub keystore_backend: &'static str,
    pub sidecar_port: u16,
    pub extension_ws_url: String,
    pub os_bridge_url: String,
    pub summon_shortcut: String,
    pub workspace_shortcut: String,
    pub tray_enabled: bool,
    pub overlay_enabled: bool,
    pub whole_pc_os_control: bool,
}

#[tauri::command]
fn get_runtime_info() -> DesktopRuntimeInfo {
    let port = sidecar::default_dev_or_allocated_port();
    DesktopRuntimeInfo {
        os: platform::os_name(),
        keystore_backend: platform::keystore_backend_name(),
        sidecar_port: port,
        extension_ws_url: format!("ws://127.0.0.1:{}/ws/extension", port + 10),
        os_bridge_url: format!("http://127.0.0.1:{}", os_control::bridge::OS_BRIDGE_PORT),
        summon_shortcut: hotkeys::active_summon_shortcut_label(),
        workspace_shortcut: hotkeys::active_workspace_shortcut_label(),
        tray_enabled: true,
        overlay_enabled: true,
        whole_pc_os_control: cfg!(target_os = "windows"),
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
            os_control::init_os_engine(app.handle().clone());
            if let Some(main_win) = app.get_webview_window("main") {
                overlay::configure_local_mic_permission(&main_win);
            }
            // Pre-warm the compact floating pill (hidden) so Ctrl+Space appears instantaneously
            let warm_handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(900));
                let handle_for_main = warm_handle.clone();
                let _ = warm_handle.run_on_main_thread(move || {
                    let _ = overlay::ensure_pill_window(&handle_for_main);
                });
            });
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
            overlay::set_live_overlay_capture_excluded,
            os_control::os_get_status,
            os_control::os_set_cursor_speed,
            os_control::os_trigger_emergency_stop,
            os_control::os_clear_emergency_stop,
            os_control::os_launch_app,
            os_control::os_launch_chrome_with_extension,
            os_control::os_list_windows,
            os_control::os_get_active_window,
            os_control::os_focus_window,
            os_control::os_window_action,
            os_control::os_read_ui_tree,
            os_control::os_background_click,
            os_control::os_background_type,
            os_control::os_drive_click,
            os_control::os_drive_type,
            os_control::os_drive_hotkey,
            os_control::os_drive_scroll,
            os_control::os_drive_paste,
            os_control::os_drive_drag,
            os_control::os_capture_screen,
            os_control::os_capture_zoom,
            os_control::os_capture_ring,
            os_control::os_check_roi,
            os_control::os_wait_settle,
            vault::vault_store_secret,
            vault::vault_delete_secret,
            vault::vault_has_secret
        ])
        .run(tauri::generate_context!())
        .expect("error while running Rico desktop application");
}
