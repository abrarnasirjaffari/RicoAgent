pub mod bridge;
pub mod capture;
pub mod input;
pub mod launcher;
pub mod safety;
pub mod uia;

use serde::Serialize;
use tauri::{AppHandle, Runtime};

#[derive(Debug, Clone, Serialize)]
pub struct OsEngineStatus {
    pub os: &'static str,
    pub bridge_url: String,
    pub cursor_speed: &'static str,
    pub emergency_stopped: bool,
    pub user_took_over: bool,
    pub supports_background_uia: bool,
    pub supports_dxgi_capture: bool,
}

pub fn init_os_engine<R: Runtime + 'static>(app: AppHandle<R>) {
    safety::start_global_escape_kill_watcher(app.clone());
    bridge::start_loopback_bridge(app);
}

#[tauri::command]
pub fn os_get_status() -> OsEngineStatus {
    OsEngineStatus {
        os: std::env::consts::OS,
        bridge_url: format!("http://127.0.0.1:{}", bridge::OS_BRIDGE_PORT),
        cursor_speed: safety::get_cursor_speed().as_str(),
        emergency_stopped: safety::is_emergency_stopped(),
        user_took_over: safety::is_user_taken_over(),
        supports_background_uia: cfg!(target_os = "windows"),
        supports_dxgi_capture: cfg!(target_os = "windows"),
    }
}

#[tauri::command]
pub fn os_set_cursor_speed(speed: String) -> String {
    let parsed = safety::CursorSpeed::parse_loose(&speed);
    safety::set_cursor_speed(parsed);
    parsed.as_str().to_string()
}

#[tauri::command]
pub fn os_trigger_emergency_stop(app: AppHandle, reason: Option<String>) -> bool {
    safety::trigger_emergency_stop(&app, reason.as_deref().unwrap_or("User Stop"));
    true
}

#[tauri::command]
pub fn os_clear_emergency_stop() -> bool {
    safety::clear_emergency_stop();
    true
}

#[tauri::command]
pub fn os_launch_app(app_name: String, arg: Option<String>) -> launcher::AppLaunchResult {
    safety::clear_emergency_stop();
    launcher::launch_app(&app_name, arg.as_deref())
}

#[tauri::command]
pub fn os_launch_chrome_with_extension(
    extension_dir: Option<String>,
    url: Option<String>,
) -> launcher::AppLaunchResult {
    safety::clear_emergency_stop();
    launcher::launch_chrome_with_extension(extension_dir.as_deref(), url.as_deref())
}

#[tauri::command]
pub fn os_list_windows() -> Vec<uia::DesktopWindowInfo> {
    uia::list_windows()
}

#[tauri::command]
pub fn os_get_active_window() -> Option<uia::DesktopWindowInfo> {
    uia::get_active_target_window()
}

#[tauri::command]
pub fn os_focus_window(
    hwnd: Option<isize>,
    title: Option<String>,
) -> Result<Option<uia::DesktopWindowInfo>, String> {
    if let Some(h) = hwnd {
        uia::focus_window_by_hwnd(h)?;
        Ok(None)
    } else if let Some(t) = title {
        let win = uia::focus_window_by_title(&t)?;
        Ok(Some(win))
    } else {
        Err("Provide either hwnd or title to focus.".into())
    }
}

#[tauri::command]
pub fn os_read_ui_tree(
    hwnd: Option<isize>,
    title: Option<String>,
    max_elements: Option<usize>,
) -> uia::UiaTreeSnapshot {
    uia::read_ui_tree(hwnd, title.as_deref(), max_elements.unwrap_or(90))
}

#[tauri::command]
pub fn os_background_click(
    hwnd: Option<isize>,
    title: Option<String>,
    target: String,
) -> uia::BackgroundActionResult {
    uia::background_invoke(hwnd, title.as_deref(), &target)
}

#[tauri::command]
pub fn os_background_type(
    hwnd: Option<isize>,
    title: Option<String>,
    target: String,
    text: String,
) -> uia::BackgroundActionResult {
    uia::background_set_value(hwnd, title.as_deref(), &target, &text)
}

#[tauri::command]
pub fn os_drive_click(
    app: AppHandle,
    x: i32,
    y: i32,
    button: Option<String>,
    click: Option<bool>,
    label: Option<String>,
) -> input::DriveActionResult {
    input::drive_move_and_click(
        &app,
        x,
        y,
        button.as_deref().unwrap_or("left"),
        click.unwrap_or(true),
        label.as_deref(),
    )
}

#[tauri::command]
pub fn os_drive_type(
    app: AppHandle,
    text: String,
    target_hwnd: Option<isize>,
    target_title: Option<String>,
) -> input::DriveActionResult {
    if uia::ensure_target_window_focused(target_hwnd, target_title.as_deref()).is_some() {
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    input::drive_type_text(&app, &text)
}

#[tauri::command]
pub fn os_drive_hotkey(
    combo: String,
    target_hwnd: Option<isize>,
    target_title: Option<String>,
) -> input::DriveActionResult {
    if uia::ensure_target_window_focused(target_hwnd, target_title.as_deref()).is_some() {
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    input::drive_hotkey(&combo)
}

#[tauri::command]
pub fn os_drive_scroll(
    delta_y: i32,
    target_hwnd: Option<isize>,
    target_title: Option<String>,
) -> input::DriveActionResult {
    if uia::ensure_target_window_focused(target_hwnd, target_title.as_deref()).is_some() {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    input::drive_scroll(delta_y)
}

#[tauri::command]
pub fn os_capture_screen(
    max_width: Option<u32>,
    force: Option<bool>,
) -> capture::ScreenCaptureResult {
    capture::capture_screen(max_width.unwrap_or(1024), force.unwrap_or(false))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sensitive_field_firewall_masks_secrets() {
        assert!(safety::is_sensitive_field("Enter Password", "", false));
        assert!(safety::is_sensitive_field("Card Number", "", false));
        assert!(safety::is_sensitive_field("CVV", "", false));
        assert!(safety::is_sensitive_field("Input", "otp_code", false));
        assert!(safety::is_sensitive_field("Text", "", true));
        assert!(!safety::is_sensitive_field("Search chats", "SearchBox", false));
    }

    #[test]
    fn cursor_speed_profiles_are_ordered() {
        assert!(
            safety::CursorSpeed::Deliberate.move_duration_ms()
                > safety::CursorSpeed::Balanced.move_duration_ms()
        );
        assert!(
            safety::CursorSpeed::Balanced.move_duration_ms()
                > safety::CursorSpeed::Fast.move_duration_ms()
        );
        assert!(
            safety::CursorSpeed::Fast.move_duration_ms()
                > safety::CursorSpeed::Turbo.move_duration_ms()
        );
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_live_uia_and_capture_smoke() {
        let windows = uia::list_windows();
        assert!(!windows.is_empty(), "Expected at least one visible Windows desktop window");

        let tree = uia::read_ui_tree(Some(windows[0].hwnd), None, 40);
        assert!(
            tree.ok,
            "Expected UIA tree capture to succeed on '{}': {:?}",
            windows[0].title, tree.error
        );

        let first = capture::capture_screen(960, true);
        assert!(first.ok, "Expected screen capture to succeed: {:?}", first.error);
        assert!(first.base64.is_some());
        assert_eq!(first.mime_type, "image/jpeg");
        assert!(first.width > 0 && first.height > 0);

        let second_gated = capture::capture_screen(960, false);
        assert!(second_gated.ok);

        let third_warm_jpeg = capture::capture_screen(960, true);
        assert!(third_warm_jpeg.ok && third_warm_jpeg.base64.is_some());

        println!(
            "[live-smoke] windows={} top='{}' uia_elements={} ({}ms) | capture cold={} {}x{} ({}KB JPEG in {}ms) | warm_gated={}ms (changed={}) | warm_jpeg={}ms ({}KB)",
            windows.len(),
            windows[0].title,
            tree.elements.len(),
            tree.captured_ms,
            first.backend,
            first.width,
            first.height,
            first.byte_size / 1024,
            first.capture_ms,
            second_gated.capture_ms,
            second_gated.changed,
            third_warm_jpeg.capture_ms,
            third_warm_jpeg.byte_size / 1024
        );
    }
}
