pub mod platform;
pub mod sidecar;
pub mod vault;

use serde::Serialize;

#[derive(Serialize)]
pub struct DesktopRuntimeInfo {
    pub os: &'static str,
    pub keystore_backend: &'static str,
    pub sidecar_port: u16,
    pub extension_ws_url: String,
}

#[tauri::command]
fn get_runtime_info() -> DesktopRuntimeInfo {
    let port = sidecar::default_dev_or_allocated_port();
    DesktopRuntimeInfo {
        os: platform::os_name(),
        keystore_backend: platform::keystore_backend_name(),
        sidecar_port: port,
        extension_ws_url: format!("ws://127.0.0.1:{}/ws/extension", port + 10),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            get_runtime_info,
            vault::vault_store_secret,
            vault::vault_delete_secret,
            vault::vault_has_secret
        ])
        .run(tauri::generate_context!())
        .expect("error while running Rico desktop application");
}
