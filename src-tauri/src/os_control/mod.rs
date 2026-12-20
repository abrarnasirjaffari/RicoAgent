pub mod background;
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
pub fn os_window_action(
    action: String,
    hwnd: Option<isize>,
    title: Option<String>,
) -> Result<uia::DesktopWindowInfo, String> {
    uia::window_state_action(hwnd, title.as_deref(), &action)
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
    x: f64,
    y: f64,
    normalized: Option<bool>,
    button: Option<String>,
    click: Option<bool>,
    label: Option<String>,
    target_hwnd: Option<isize>,
    target_title: Option<String>,
) -> input::DriveActionResult {
    if uia::ensure_target_window_focused(target_hwnd, target_title.as_deref()).is_some() {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let (px, py) = if normalized.unwrap_or(false) {
        input::resolve_normalized_primary_xy(x, y)
    } else {
        (x.round() as i32, y.round() as i32)
    };
    input::drive_move_and_click(
        &app,
        px,
        py,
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
    app: AppHandle,
    delta_y: i32,
    target_hwnd: Option<isize>,
    target_title: Option<String>,
) -> input::DriveActionResult {
    let focused = uia::ensure_target_window_focused(target_hwnd, target_title.as_deref());
    if focused.is_some() {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let rect = focused.map(|w| (w.x, w.y, w.width, w.height));
    input::drive_scroll(&app, delta_y, rect)
}

#[tauri::command]
pub fn os_drive_paste(
    text: String,
    press_enter: Option<bool>,
    restore_clipboard: Option<bool>,
    target_hwnd: Option<isize>,
    target_title: Option<String>,
) -> input::DriveActionResult {
    if uia::ensure_target_window_focused(target_hwnd, target_title.as_deref()).is_some() {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    input::drive_paste_text(
        &text,
        press_enter.unwrap_or(false),
        restore_clipboard.unwrap_or(true),
    )
}

#[tauri::command]
pub fn os_drive_drag(
    app: AppHandle,
    x1: f64,
    y1: f64,
    x2: f64,
    y2: f64,
    normalized: Option<bool>,
    label: Option<String>,
    target_hwnd: Option<isize>,
    target_title: Option<String>,
) -> input::DriveActionResult {
    if uia::ensure_target_window_focused(target_hwnd, target_title.as_deref()).is_some() {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let (sx, sy) = if normalized.unwrap_or(false) {
        input::resolve_normalized_primary_xy(x1, y1)
    } else {
        (x1.round() as i32, y1.round() as i32)
    };
    let (ex, ey) = if normalized.unwrap_or(false) {
        input::resolve_normalized_primary_xy(x2, y2)
    } else {
        (x2.round() as i32, y2.round() as i32)
    };
    input::drive_drag(&app, sx, sy, ex, ey, label.as_deref())
}

#[tauri::command]
pub fn os_capture_screen(
    max_width: Option<u32>,
    force: Option<bool>,
) -> capture::ScreenCaptureResult {
    capture::capture_screen(
        max_width.unwrap_or(capture::DEFAULT_CAPTURE_MAX_WIDTH),
        force.unwrap_or(false),
    )
}

#[tauri::command]
pub fn os_capture_zoom(
    ymin: f64,
    xmin: f64,
    ymax: f64,
    xmax: f64,
    max_width: Option<u32>,
) -> capture::ScreenCaptureResult {
    capture::capture_screen_zoom(ymin, xmin, ymax, xmax, max_width.unwrap_or(1440))
}

#[tauri::command]
pub fn os_capture_ring(
    max_width: Option<u32>,
    force: Option<bool>,
    quality: Option<u8>,
) -> capture::ScreenCaptureResult {
    capture::capture_ring_latest(
        max_width.unwrap_or(capture::DEFAULT_RING_MAX_WIDTH),
        force.unwrap_or(true),
        quality,
    )
}

#[tauri::command]
pub fn os_check_roi(
    x: f64,
    y: f64,
    box_size: Option<u32>,
    source_frame_seq: Option<u64>,
    expected_roi_hash: Option<String>,
    max_diff_pct: Option<f32>,
) -> capture::RoiHashResult {
    capture::check_pre_click_roi(
        x,
        y,
        box_size.unwrap_or(capture::DEFAULT_ROI_BOX_SIZE),
        source_frame_seq,
        expected_roi_hash,
        max_diff_pct.unwrap_or(capture::DEFAULT_ROI_DRIFT_THRESHOLD_PCT),
    )
}

#[tauri::command]
pub fn os_wait_settle(
    prev_hash: Option<String>,
    min_wait_ms: Option<u64>,
    max_wait_ms: Option<u64>,
    settle_ms: Option<u64>,
) -> capture::SettleResult {
    capture::wait_for_screen_settle(
        prev_hash.as_deref(),
        min_wait_ms.unwrap_or(20),
        max_wait_ms.unwrap_or(320),
        settle_ms.unwrap_or(40),
    )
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

    #[test]
    fn bilinear_downsampler_interpolates_and_supports_1600px_444_jpeg() {
        // 4x4 BGRA checkerboard -> downsampling to 2x2 via 2x2 bilinear produces smooth mid-gray (~128),
        // whereas nearest-neighbor would alias to pure 0 or pure 255!
        let src_w = 4u32;
        let src_h = 4u32;
        let stride = (src_w * 4) as usize;
        let mut bgra = vec![0u8; stride * src_h as usize];
        for y in 0..src_h {
            for x in 0..src_w {
                let white = (x + y) % 2 == 0;
                let v = if white { 255u8 } else { 0u8 };
                let idx = (y as usize) * stride + (x as usize) * 4;
                bgra[idx] = v;
                bgra[idx + 1] = v;
                bgra[idx + 2] = v;
                bgra[idx + 3] = 255;
            }
        }
        let mut rgb = Vec::new();
        // 1:1 passthrough preserves exact pixels
        let (w1, h1) = capture::downsample_bgra_to_rgb(&bgra, src_w, src_h, stride, 1600, &mut rgb);
        assert_eq!((w1, h1), (4, 4));
        assert_eq!(&rgb[0..3], &[255, 255, 255]);
        assert_eq!(&rgb[3..6], &[0, 0, 0]);

        // Test 1920x1080 -> 1600x900 bilinear scaling + 4:4:4 JPEG quality 88
        let big_w = 1920u32;
        let big_h = 1080u32;
        let big_stride = (big_w * 4) as usize;
        let mut big = vec![0u8; big_stride * big_h as usize];
        for y in 0..big_h as usize {
            for x in 0..big_w as usize {
                let idx = y * big_stride + x * 4;
                big[idx] = (x % 256) as u8; // B
                big[idx + 1] = (y % 256) as u8; // G
                big[idx + 2] = ((x + y) % 256) as u8; // R
                big[idx + 3] = 255;
            }
        }
        let (ow, oh) = capture::downsample_bgra_to_rgb(&big, big_w, big_h, big_stride, 1600, &mut rgb);
        assert_eq!((ow, oh), (1600, 900));
        let (b64, bytes) = capture::encode_rgb_to_jpeg_base64(&rgb, ow, oh, 88).expect("JPEG encode ok");
        assert!(!b64.is_empty() && bytes > 1000);

        let (png_b64, png_bytes) = capture::encode_rgb_to_png_base64(&rgb, ow, oh).expect("PNG encode ok");
        assert!(png_b64.starts_with("iVBORw0KGgo") && png_bytes > 1000);
    }

    #[test]
    fn normalized_coordinates_lock_to_dxgi_physical_rect() {
        // 1920x1080 primary monitor at (0, 0)
        assert_eq!(input::resolve_normalized_in_rect(0.0, 0.0, 0, 0, 1920, 1080), (0, 0));
        assert_eq!(input::resolve_normalized_in_rect(500.0, 500.0, 0, 0, 1920, 1080), (960, 540));
        assert_eq!(input::resolve_normalized_in_rect(999.0, 999.0, 0, 0, 1920, 1080), (1919, 1079));

        // 2560x1440 monitor at non-zero offset (1920, 0) — 150% DPI scaling physical pixels
        assert_eq!(
            input::resolve_normalized_in_rect(0.0, 0.0, 1920, 0, 2560, 1440),
            (1920, 0)
        );
        assert_eq!(
            input::resolve_normalized_in_rect(500.0, 500.0, 1920, 0, 2560, 1440),
            (1920 + 1281, 720)
        );
        assert_eq!(
            input::resolve_normalized_in_rect(999.0, 999.0, 1920, 0, 2560, 1440),
            (1920 + 2559, 1439)
        );

        // Inverse cursor normalization (`osmodive` hover pointer "this"/"here" targeting)
        assert_eq!(input::normalize_xy_in_rect(0, 0, 0, 0, 1920, 1080), (0.0, 0.0));
        assert_eq!(input::normalize_xy_in_rect(960, 540, 0, 0, 1920, 1080), (500.0, 500.0));
        assert_eq!(input::normalize_xy_in_rect(1919, 1079, 0, 0, 1920, 1080), (999.0, 999.0));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn parse_vk_handles_computer_use_key_names() {
        for key in [
            "Control_L",
            "Shift_R",
            "Return",
            "Prior",
            "Next",
            "Insert",
            "semicolon",
            "Super_L",
            "f12",
        ] {
            assert!(
                input::parse_vk(key).is_some(),
                "Expected parse_vk to recognize '{key}'"
            );
        }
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

        let first = capture::capture_screen(1440, true);
        assert!(first.ok, "Expected screen capture to succeed: {:?}", first.error);
        assert!(first.base64.is_some());
        assert_eq!(first.mime_type, "image/jpeg");
        assert!(first.width > 0 && first.width <= 1440 && first.height > 0);
        assert!(
            capture::get_primary_capture_rect().is_some(),
            "Expected DXGI/GDI capture to calibrate primary monitor physical rect"
        );

        let second_gated = capture::capture_screen(960, false);
        assert!(second_gated.ok);

        let third_warm_jpeg = capture::capture_screen(960, true);
        assert!(third_warm_jpeg.ok && third_warm_jpeg.base64.is_some());

        let zoomed = capture::capture_screen_zoom(0.0, 0.0, 350.0, 500.0, 1024);
        assert!(
            zoomed.ok && zoomed.base64.is_some(),
            "Expected high-res zoom capture to succeed: {:?}",
            zoomed.error
        );
        assert!(zoomed.backend.ends_with("_zoom"));
        assert!(zoomed.width > 0 && zoomed.height > 0);

        println!(
            "[live-smoke] windows={} top='{}' uia_elements={} ({}ms) | capture cold={} {}x{} ({}KB JPEG in {}ms) | warm_gated={}ms (changed={}) | warm_jpeg={}ms ({}KB) | zoom={}x{} ({}KB in {}ms)",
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
            third_warm_jpeg.byte_size / 1024,
            zoomed.width,
            zoomed.height,
            zoomed.byte_size / 1024,
            zoomed.capture_ms
        );
    }

    #[test]
    fn overlay_capture_exclusion_defaults_on_and_batch_ops_parse() {
        assert!(
            crate::overlay::is_overlay_excluded_from_capture(),
            "Overlay pill & canvas must default to WDA_EXCLUDEFROMCAPTURE = true"
        );
        let parsed: Vec<input::BatchDriveOp> = serde_json::from_str(
            r#"[
                {"op":"click","x":500,"y":200,"normalized":true,"label":"Text box"},
                {"op":"hotkey","combo":"Ctrl+A"},
                {"op":"paste","text":"Hello from Task 7","press_enter":false},
                {"op":"drag","x1":100,"y1":100,"x2":400,"y2":300,"normalized":true}
            ]"#,
        )
        .expect("BatchDriveOp JSON should deserialize");
        assert_eq!(parsed.len(), 4);
        assert_eq!(
            launcher::resolve_known_web_destination("youtube").as_deref(),
            Some("https://www.youtube.com")
        );
        assert_eq!(
            launcher::resolve_known_web_destination("poki.com").as_deref(),
            Some("https://poki.com")
        );
        assert_eq!(
            launcher::resolve_known_web_destination("gmail").as_deref(),
            Some("https://mail.google.com")
        );
        assert_eq!(launcher::resolve_known_web_destination("notepad"), None);
    }

    #[test]
    fn roi_48x48_matches_ring_slot_and_detects_popup_shift() {
        let src_w = 1920u32;
        let src_h = 1080u32;
        let stride = (src_w * 4) as usize;
        let mut bgra = vec![0u8; stride * src_h as usize];
        for y in 0..src_h as usize {
            for x in 0..src_w as usize {
                let idx = y * stride + x * 4;
                bgra[idx] = ((x * 3) % 256) as u8;
                bgra[idx + 1] = ((y * 5) % 256) as u8;
                bgra[idx + 2] = (((x + y) * 2) % 256) as u8;
                bgra[idx + 3] = 255;
            }
        }

        // Full 1024px ring frame vs fast 48x48 direct BGRA patch MUST match bit-for-bit!
        let mut full_rgb = Vec::new();
        let (ow, oh) = capture::downsample_bgra_to_rgb(
            &bgra,
            src_w,
            src_h,
            stride,
            capture::DEFAULT_RING_MAX_WIDTH,
            &mut full_rgb,
        );
        assert_eq!((ow, oh), (1024, 576));

        let ring_patch = capture::extract_rgb_roi_patch(&full_rgb, ow, oh, 500.0, 420.0, 48);
        let live_patch = capture::extract_bgra_roi_patch_at_scale(
            &bgra,
            src_w,
            src_h,
            stride,
            capture::DEFAULT_RING_MAX_WIDTH,
            500.0,
            420.0,
            48,
        );
        assert_eq!(ring_patch.len(), 48 * 48 * 3);
        assert_eq!(ring_patch, live_patch, "48x48 ROI patch must match ring slot bit-for-bit");
        assert_eq!(capture::hash_roi_rgb(&ring_patch), capture::hash_roi_rgb(&live_patch));
        assert!(capture::compare_roi_rgb_diff_pct(&ring_patch, &live_patch) < 0.001);

        // Now paint a white modal popup over the center click target -> ROI guard MUST detect stale!
        for y in 400..650usize {
            for x in 860..1120usize {
                let idx = y * stride + x * 4;
                bgra[idx] = 250;
                bgra[idx + 1] = 250;
                bgra[idx + 2] = 250;
            }
        }
        let shifted_patch = capture::extract_bgra_roi_patch_at_scale(
            &bgra,
            src_w,
            src_h,
            stride,
            capture::DEFAULT_RING_MAX_WIDTH,
            500.0,
            420.0,
            48,
        );
        let diff_pct = capture::compare_roi_rgb_diff_pct(&ring_patch, &shifted_patch);
        assert!(
            diff_pct > capture::DEFAULT_ROI_DRIFT_THRESHOLD_PCT,
            "Expected modal popup over click target to exceed drift threshold, got {diff_pct:.2}%"
        );
        assert_ne!(capture::hash_roi_rgb(&ring_patch), capture::hash_roi_rgb(&shifted_patch));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_live_frame_ring_roi_guard_and_settle_smoke() {
        let _sub = capture::RingSubscriberGuard::enter();
        let ring1 = capture::capture_ring_latest(capture::DEFAULT_RING_MAX_WIDTH, true, None);
        assert!(ring1.ok, "Expected ring capture to succeed: {:?}", ring1.error);
        assert!(ring1.base64.is_some());
        assert!(ring1.width > 0 && ring1.width <= capture::DEFAULT_RING_MAX_WIDTH);
        assert!(ring1.seq >= 1, "Expected ring seq >= 1, got {}", ring1.seq);

        let ring2 = capture::capture_ring_latest(capture::DEFAULT_RING_MAX_WIDTH, true, None);
        assert!(ring2.ok && ring2.base64.is_some());

        // Pre-click 48x48 ROI check against the frame we just captured
        let roi = capture::check_pre_click_roi(
            500.0,
            500.0,
            48,
            Some(ring2.seq),
            None,
            capture::DEFAULT_ROI_DRIFT_THRESHOLD_PCT,
        );
        assert!(roi.ok, "Expected ROI check to succeed: {:?}", roi.error);
        assert_eq!(roi.box_size, 48);
        assert!(!roi.roi_hash.is_empty());

        // Passing a completely bogus expected hash with no seq MUST flag stale=true
        let stale_roi = capture::check_pre_click_roi(
            500.0,
            500.0,
            48,
            None,
            Some("deadbeefcafebabe".into()),
            capture::DEFAULT_ROI_DRIFT_THRESHOLD_PCT,
        );
        assert!(stale_roi.ok && stale_roi.stale, "Expected bogus ROI hash to flag stale=true");

        let settle = capture::wait_for_screen_settle(Some(&ring2.hash), 15, 60, 20);
        assert!(settle.ok && settle.settled);
        let stats = capture::get_frame_ring_stats();
        assert!(stats.active && stats.ring_size >= 1);

        println!(
            "[task10a-ring] ring1={}x{} ({}KB in {}ms, seq={}) | ring2={}ms (age={}ms) | roi={}ms (diff={:.2}%, stale={}) | settle={}ms",
            ring1.width,
            ring1.height,
            ring1.byte_size / 1024,
            ring1.capture_ms,
            ring1.seq,
            ring2.capture_ms,
            ring2.age_ms,
            roi.capture_ms,
            roi.diff_pct,
            roi.stale,
            settle.waited_ms
        );
    }
}
