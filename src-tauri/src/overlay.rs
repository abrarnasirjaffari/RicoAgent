use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Runtime, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};

pub const PILL_WINDOW_LABEL: &str = "overlay-pill";
pub const CANVAS_WINDOW_LABEL: &str = "overlay-canvas";

const DEFAULT_PILL_WIDTH: f64 = 460.0;
const DEFAULT_PILL_HEIGHT: f64 = 76.0;
const PILL_TOP_MARGIN: f64 = 12.0;
const PILL_SIDE_MARGIN: f64 = 16.0;

static CURRENT_PILL_DOCK: Mutex<Option<String>> = Mutex::new(None);
/// Default ON (matches OpenAI Skydive "Let the model see Skydive: OFF"):
/// Rico's floating pill & overlay canvas are hidden from DXGI/GDI screen capture via
/// Win32 `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` so vision sees a 100%
/// unobstructed desktop (Canva/Chrome top toolbars never covered).
static OVERLAY_EXCLUDED_FROM_CAPTURE: AtomicBool = AtomicBool::new(true);
static PILL_CLICK_THROUGH_DEPTH: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new(0);
#[cfg(target_os = "windows")]
static PILL_SAVED_EX_STYLE: Mutex<Option<(isize, isize)>> = Mutex::new(None);

pub fn is_overlay_excluded_from_capture() -> bool {
    OVERLAY_EXCLUDED_FROM_CAPTURE.load(Ordering::SeqCst)
}

fn current_dock_position() -> String {
    CURRENT_PILL_DOCK
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or_else(|| "top-center".to_string())
}

fn set_dock_position(pos: &str) {
    if let Ok(mut g) = CURRENT_PILL_DOCK.lock() {
        *g = Some(pos.to_string());
    }
}

/// Automatically grants WebView2 microphone permission strictly for Rico's own
/// local loopback origins (`127.0.0.1`, `localhost`, `tauri.localhost`) so the
/// compact frameless floating pill never silently clips or drops a mic prompt.
#[cfg(target_os = "windows")]
pub fn configure_local_mic_permission<R: Runtime>(window: &WebviewWindow<R>) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    };
    use webview2_com::{take_pwstr, PermissionRequestedEventHandler};
    use windows::core::PWSTR;

    let _ = window.with_webview(|platform_webview| unsafe {
        if let Ok(core) = platform_webview.controller().CoreWebView2() {
            let handler = PermissionRequestedEventHandler::create(Box::new(|_sender, args| {
                if let Some(args) = args {
                    let mut kind =
                        webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PERMISSION_KIND(
                            0,
                        );
                    if args.PermissionKind(&mut kind).is_ok()
                        && kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                    {
                        let mut uri_ptr = PWSTR::null();
                        let uri = if args.Uri(&mut uri_ptr).is_ok() {
                            take_pwstr(uri_ptr)
                        } else {
                            String::new()
                        };
                        let is_local = uri.starts_with("http://127.0.0.1")
                            || uri.starts_with("http://localhost")
                            || uri.starts_with("tauri://localhost")
                            || uri.starts_with("http://tauri.localhost")
                            || uri.starts_with("https://tauri.localhost");
                        if is_local {
                            let _ = args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW);
                        }
                    }
                }
                Ok(())
            }));
            let mut token = 0i64;
            let _ = core.add_PermissionRequested(&handler, &mut token);
        }
    });
}

#[cfg(not(target_os = "windows"))]
pub fn configure_local_mic_permission<R: Runtime>(_window: &WebviewWindow<R>) {}

fn resolve_overlay_url<R: Runtime>(app: &AppHandle<R>, route_path: &str) -> WebviewUrl {
    let clean = route_path.trim_start_matches('/');
    if let Some(main_win) = app.get_webview_window("main") {
        if let Ok(mut url) = main_win.url() {
            if (url.scheme() == "http" || url.scheme() == "https")
                && url.host_str().map(|h| h != "tauri.localhost").unwrap_or(false)
            {
                url.set_path(&format!("/{clean}"));
                url.set_query(None);
                url.set_fragment(None);
                return WebviewUrl::External(url);
            }
        }
    }
    if cfg!(debug_assertions) {
        if let Ok(url) = format!("http://127.0.0.1:3000/{clean}").parse() {
            return WebviewUrl::External(url);
        }
    }
    WebviewUrl::App(clean.into())
}

fn primary_monitor_logical_bounds<R: Runtime>(app: &AppHandle<R>) -> (f64, f64, f64, f64) {
    if let Ok(Some(monitor)) = app.primary_monitor() {
        let scale = monitor.scale_factor().max(0.5);
        let pos = monitor.position();
        let size = monitor.size();
        return (
            pos.x as f64 / scale,
            pos.y as f64 / scale,
            size.width as f64 / scale,
            size.height as f64 / scale,
        );
    }
    (0.0, 0.0, 1440.0, 900.0)
}

#[cfg(target_os = "windows")]
fn apply_windows_click_through_styles<R: Runtime>(window: &WebviewWindow<R>) {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, GWL_STYLE, HWND_TOPMOST,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, WS_DISABLED, WS_EX_LAYERED, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT,
    };

    if let Ok(hwnd_raw) = window.hwnd() {
        let hwnd = hwnd_raw.0 as HWND;
        unsafe {
            // WS_DISABLED + WS_EX_TRANSPARENT guarantees 100% OS-level click-through
            // across both the outer Tauri HWND and all WebView2 child HWNDs!
            let current_style = GetWindowLongPtrW(hwnd, GWL_STYLE);
            SetWindowLongPtrW(hwnd, GWL_STYLE, current_style | (WS_DISABLED as isize));

            let current_ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let next_ex = current_ex
                | (WS_EX_LAYERED
                    | WS_EX_TRANSPARENT
                    | WS_EX_TOPMOST
                    | WS_EX_NOACTIVATE
                    | WS_EX_TOOLWINDOW) as isize;
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next_ex);
            SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn apply_windows_click_through_styles<R: Runtime>(_window: &WebviewWindow<R>) {}

/// Hides or shows a Tauri overlay window from Windows screen capture (DXGI Desktop Duplication,
/// GDI BitBlt, PrintWindow) using Win32 `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`.
/// When `exclude = true`, the user still sees Rico's pill on screen, while Rico's own vision
/// sees a 100% unobstructed desktop underneath (Canva/Chrome toolbars stay completely visible).
#[cfg(target_os = "windows")]
pub fn apply_windows_capture_affinity<R: Runtime>(
    window: &WebviewWindow<R>,
    exclude: bool,
) -> bool {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_MONITOR, WDA_NONE,
    };

    if let Ok(hwnd_raw) = window.hwnd() {
        let hwnd = hwnd_raw.0 as HWND;
        unsafe {
            if exclude {
                if SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) != 0 {
                    return true;
                }
                // Fallback for older Windows 10 builds (< 2004)
                return SetWindowDisplayAffinity(hwnd, WDA_MONITOR) != 0;
            } else {
                return SetWindowDisplayAffinity(hwnd, WDA_NONE) != 0;
            }
        }
    }
    false
}

#[cfg(not(target_os = "windows"))]
pub fn apply_windows_capture_affinity<R: Runtime>(
    _window: &WebviewWindow<R>,
    _exclude: bool,
) -> bool {
    false
}

pub fn set_overlay_capture_excluded<R: Runtime>(app: &AppHandle<R>, excluded: bool) -> bool {
    OVERLAY_EXCLUDED_FROM_CAPTURE.store(excluded, Ordering::SeqCst);
    if let Some(pill) = app.get_webview_window(PILL_WINDOW_LABEL) {
        let _ = apply_windows_capture_affinity(&pill, excluded);
    }
    if let Some(canvas) = app.get_webview_window(CANVAS_WINDOW_LABEL) {
        let _ = apply_windows_capture_affinity(&canvas, excluded);
    }
    excluded
}

/// RAII guard that makes `overlay-pill` temporarily click-through (`WS_EX_TRANSPARENT | WS_EX_NOACTIVATE`)
/// whenever Rico's own `SendInput` cursor clicks or drags inside the pill's physical screen rectangle.
///
/// Because `WDA_EXCLUDEFROMCAPTURE` hides the pill from screenshots, vision sees Chrome tabs,
/// URL bars, YouTube search bars, and Canva toolbars underneath the pill. Without this guard,
/// Windows would physically deliver Rico's own click to `overlay-pill` instead of the app underneath!
pub struct PillClickThroughGuard<R: Runtime> {
    app: AppHandle<R>,
    active: bool,
}

impl<R: Runtime> PillClickThroughGuard<R> {
    pub fn enter_for_points(app: &AppHandle<R>, points: &[(i32, i32)]) -> Self {
        #[cfg(target_os = "windows")]
        {
            use windows_sys::Win32::Foundation::{HWND, RECT};
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                GetWindowLongPtrW, GetWindowRect, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE,
                SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
                WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TRANSPARENT,
            };

            if let Some(pill) = app.get_webview_window(PILL_WINDOW_LABEL) {
                if pill.is_visible().unwrap_or(false) {
                    if let Ok(hwnd_handle) = pill.hwnd() {
                        let hwnd = hwnd_handle.0 as HWND;
                        let mut rect = RECT {
                            left: 0,
                            top: 0,
                            right: 0,
                            bottom: 0,
                        };
                        let has_rect = unsafe { GetWindowRect(hwnd, &mut rect) != 0 };
                        if has_rect {
                            let pad = 16;
                            let min_x = points.iter().map(|p| p.0).min().unwrap_or(i32::MAX);
                            let max_x = points.iter().map(|p| p.0).max().unwrap_or(i32::MIN);
                            let min_y = points.iter().map(|p| p.1).min().unwrap_or(i32::MAX);
                            let max_y = points.iter().map(|p| p.1).max().unwrap_or(i32::MIN);
                            let padded_l = rect.left - pad;
                            let padded_t = rect.top - pad;
                            let padded_r = rect.right + pad;
                            let padded_b = rect.bottom + pad;

                            let intersects = !points.is_empty()
                                && max_x >= padded_l
                                && min_x <= padded_r
                                && max_y >= padded_t
                                && min_y <= padded_b;

                            if intersects {
                                let prev_depth =
                                    PILL_CLICK_THROUGH_DEPTH.fetch_add(1, Ordering::SeqCst);
                                if prev_depth == 0 {
                                    let prev_ex = unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) };
                                    if let Ok(mut saved) = PILL_SAVED_EX_STYLE.lock() {
                                        *saved = Some((hwnd_handle.0 as isize, prev_ex));
                                    }
                                    let next_ex = prev_ex
                                        | (WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE)
                                            as isize;
                                    unsafe {
                                        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next_ex);
                                        SetWindowPos(
                                            hwnd,
                                            std::ptr::null_mut(),
                                            0,
                                            0,
                                            0,
                                            0,
                                            SWP_NOMOVE
                                                | SWP_NOSIZE
                                                | SWP_NOZORDER
                                                | SWP_NOACTIVATE
                                                | SWP_FRAMECHANGED,
                                        );
                                    }
                                    let _ = pill.set_ignore_cursor_events(true);
                                    // Brief settle so Windows hit-testing routes the click straight underneath
                                    std::thread::sleep(std::time::Duration::from_millis(8));
                                }
                                return Self {
                                    app: app.clone(),
                                    active: true,
                                };
                            }
                        }
                    }
                }
            }
            Self {
                app: app.clone(),
                active: false,
            }
        }

        #[cfg(not(target_os = "windows"))]
        {
            let _ = points;
            Self {
                app: app.clone(),
                active: false,
            }
        }
    }
}

impl<R: Runtime> Drop for PillClickThroughGuard<R> {
    fn drop(&mut self) {
        if !self.active {
            return;
        }
        let prev_depth = PILL_CLICK_THROUGH_DEPTH.fetch_sub(1, Ordering::SeqCst);
        if prev_depth != 1 {
            return;
        }
        #[cfg(target_os = "windows")]
        {
            use windows_sys::Win32::Foundation::HWND;
            use windows_sys::Win32::UI::WindowsAndMessaging::{
                SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, SWP_FRAMECHANGED, SWP_NOACTIVATE,
                SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
            };

            // Give the underlying target app a moment to receive mouse-up before restoring pill hit-testing
            std::thread::sleep(std::time::Duration::from_millis(14));
            let saved = PILL_SAVED_EX_STYLE
                .lock()
                .ok()
                .and_then(|mut g| g.take());
            if let Some((raw, prev_ex)) = saved {
                let hwnd = raw as HWND;
                unsafe {
                    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, prev_ex);
                    SetWindowPos(
                        hwnd,
                        std::ptr::null_mut(),
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE
                            | SWP_NOSIZE
                            | SWP_NOZORDER
                            | SWP_NOACTIVATE
                            | SWP_FRAMECHANGED,
                    );
                }
            }
            if let Some(pill) = self.app.get_webview_window(PILL_WINDOW_LABEL) {
                let _ = pill.set_ignore_cursor_events(false);
            }
        }
    }
}

pub fn ensure_canvas_window<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<WebviewWindow<R>> {
    let exclude = is_overlay_excluded_from_capture();
    if let Some(existing) = app.get_webview_window(CANVAS_WINDOW_LABEL) {
        let _ = existing.set_ignore_cursor_events(true);
        apply_windows_click_through_styles(&existing);
        apply_windows_capture_affinity(&existing, exclude);
        return Ok(existing);
    }

    let (mx, my, mw, mh) = primary_monitor_logical_bounds(app);
    let url = resolve_overlay_url(app, "overlay/canvas");

    let window = WebviewWindowBuilder::new(app, CANVAS_WINDOW_LABEL, url)
        .title("Rico Screen Overlay")
        .position(mx, my)
        .inner_size(mw, mh)
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .visible(false)
        .build()?;

    let _ = window.set_ignore_cursor_events(true);
    apply_windows_click_through_styles(&window);
    apply_windows_capture_affinity(&window, exclude);
    Ok(window)
}

pub fn ensure_pill_window<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<WebviewWindow<R>> {
    let exclude = is_overlay_excluded_from_capture();
    if let Some(existing) = app.get_webview_window(PILL_WINDOW_LABEL) {
        apply_windows_capture_affinity(&existing, exclude);
        return Ok(existing);
    }

    let (mx, my, mw, _mh) = primary_monitor_logical_bounds(app);
    let x = mx + ((mw - DEFAULT_PILL_WIDTH) / 2.0).max(PILL_SIDE_MARGIN);
    let y = my + PILL_TOP_MARGIN;
    let url = resolve_overlay_url(app, "overlay/pill");

    let window = WebviewWindowBuilder::new(app, PILL_WINDOW_LABEL, url)
        .title("Rico Live Pill")
        .position(x, y)
        .inner_size(DEFAULT_PILL_WIDTH, DEFAULT_PILL_HEIGHT)
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(true)
        .visible(false)
        .build()?;

    configure_local_mic_permission(&window);
    apply_windows_capture_affinity(&window, exclude);
    Ok(window)
}

/// Shows ONLY the sleek floating top pill — never covers the desktop with a
/// full-screen overlay window unless Guide Mode or Drive Cursor explicitly draws ink!
pub fn show_overlay<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    // Capture the user's active non-Rico foreground window BEFORE the pill takes focus,
    // so hotkeys/typing/clicking immediately target the user's exact open Chrome profile or app!
    let active_window = crate::os_control::uia::remember_foreground_target_window();

    // Keep full-screen canvas hidden until actual drawing is requested
    if let Some(canvas) = app.get_webview_window(CANVAS_WINDOW_LABEL) {
        let _ = canvas.hide();
    }

    let pill = ensure_pill_window(app)?;
    let _ = pill.show();
    let _ = pill.set_always_on_top(true);
    apply_windows_capture_affinity(&pill, is_overlay_excluded_from_capture());
    let _ = pill.set_focus();

    let _ = app.emit(
        "rico://overlay-visibility",
        serde_json::json!({
            "visible": true,
            "activeWindow": active_window,
        }),
    );
    Ok(())
}

pub fn hide_overlay<R: Runtime>(app: &AppHandle<R>) {
    if let Some(pill) = app.get_webview_window(PILL_WINDOW_LABEL) {
        let _ = pill.hide();
    }
    if let Some(canvas) = app.get_webview_window(CANVAS_WINDOW_LABEL) {
        let _ = canvas.hide();
    }
    let _ = app.emit("rico://overlay-visibility", serde_json::json!({ "visible": false }));
}

pub fn is_overlay_visible<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.get_webview_window(PILL_WINDOW_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

pub fn toggle_overlay<R: Runtime>(app: &AppHandle<R>) -> bool {
    if is_overlay_visible(app) {
        hide_overlay(app);
        false
    } else {
        let _ = show_overlay(app);
        true
    }
}

pub fn clear_canvas_ink<R: Runtime>(app: &AppHandle<R>) {
    let _ = app.emit(
        "rico://overlay-draw",
        serde_json::json!({ "type": "clear_all" }),
    );
}

#[tauri::command]
pub fn show_live_overlay(app: AppHandle) -> Result<bool, String> {
    show_overlay(&app).map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub fn hide_live_overlay(app: AppHandle) -> bool {
    hide_overlay(&app);
    false
}

#[tauri::command]
pub fn toggle_live_overlay(app: AppHandle) -> bool {
    toggle_overlay(&app)
}

#[tauri::command]
pub fn is_live_overlay_visible(app: AppHandle) -> bool {
    is_overlay_visible(&app)
}

#[tauri::command]
pub fn dock_overlay_pill(app: AppHandle, position: String) -> Result<(), String> {
    let pill = ensure_pill_window(&app).map_err(|e| e.to_string())?;
    set_dock_position(&position);
    let (mx, my, mw, _mh) = primary_monitor_logical_bounds(&app);
    let scale = pill.scale_factor().unwrap_or(1.0).max(0.5);
    let current_w = pill
        .outer_size()
        .map(|s| s.width as f64 / scale)
        .unwrap_or(DEFAULT_PILL_WIDTH);

    let x = match position.as_str() {
        "top-left" => mx + PILL_SIDE_MARGIN,
        "top-right" => mx + (mw - current_w - PILL_SIDE_MARGIN).max(PILL_SIDE_MARGIN),
        _ => mx + ((mw - current_w) / 2.0).max(PILL_SIDE_MARGIN),
    };
    let y = my + PILL_TOP_MARGIN;

    pill.set_position(LogicalPosition::new(x, y))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn resize_overlay_pill(app: AppHandle, width: f64, height: f64) -> Result<(), String> {
    let pill = ensure_pill_window(&app).map_err(|e| e.to_string())?;
    let clamped_w = width.clamp(320.0, 760.0);
    let clamped_h = height.clamp(60.0, 440.0);
    pill.set_size(LogicalSize::new(clamped_w, clamped_h))
        .map_err(|e| e.to_string())?;

    // Keep horizontal dock alignment clean when pill width changes between compact voice & expanded modes
    let (mx, _my, mw, _mh) = primary_monitor_logical_bounds(&app);
    let scale = pill.scale_factor().unwrap_or(1.0).max(0.5);
    let current_y = pill
        .outer_position()
        .map(|p| p.y as f64 / scale)
        .unwrap_or(PILL_TOP_MARGIN);
    let dock = current_dock_position();
    let x = match dock.as_str() {
        "top-left" => mx + PILL_SIDE_MARGIN,
        "top-right" => mx + (mw - clamped_w - PILL_SIDE_MARGIN).max(PILL_SIDE_MARGIN),
        _ => mx + ((mw - clamped_w) / 2.0).max(PILL_SIDE_MARGIN),
    };
    let _ = pill.set_position(LogicalPosition::new(x, current_y));
    Ok(())
}

/// Scales optional normalized 0..999 coordinates in an overlay draw command to exact
/// primary-monitor logical coordinates and emits it to the click-through `overlay-canvas`.
pub fn emit_draw_generic<R: Runtime>(app: &AppHandle<R>, mut payload: Value) -> Result<(), String> {
    let kind = payload
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let is_clear_or_stop = kind == "clear_all"
        || kind == "clear_ink"
        || (kind == "drive_status"
            && payload.get("active").and_then(|v| v.as_bool()) == Some(false));

    if is_clear_or_stop {
        let _ = app.emit("rico://overlay-draw", payload);
        if let Some(canvas) = app.get_webview_window(CANVAS_WINDOW_LABEL) {
            let _ = canvas.hide();
        }
        return Ok(());
    }

    let (mx, my, mw, mh) = primary_monitor_logical_bounds(app);
    let normalized = payload
        .get("normalized")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if normalized {
        if let Some(obj) = payload.as_object_mut() {
            let scale_x = |v: f64| (v.clamp(0.0, 1000.0) / 1000.0) * mw;
            let scale_y = |v: f64| (v.clamp(0.0, 1000.0) / 1000.0) * mh;
            for key in ["x", "fromX", "toX", "width"] {
                if let Some(val) = obj.get(key).and_then(|v| v.as_f64()) {
                    obj.insert(key.to_string(), Value::from(scale_x(val).round()));
                }
            }
            for key in ["y", "fromY", "toY", "height"] {
                if let Some(val) = obj.get(key).and_then(|v| v.as_f64()) {
                    obj.insert(key.to_string(), Value::from(scale_y(val).round()));
                }
            }
            obj.remove("normalized");
        }
    }

    let canvas = ensure_canvas_window(app).map_err(|e| e.to_string())?;
    if !canvas.is_visible().unwrap_or(false) {
        let _ = canvas.set_position(LogicalPosition::new(mx, my));
        let _ = canvas.set_size(LogicalSize::new(mw, mh));
        let _ = canvas.set_ignore_cursor_events(true);
        let _ = canvas.show();
        apply_windows_click_through_styles(&canvas);
        apply_windows_capture_affinity(&canvas, is_overlay_excluded_from_capture());
    }

    app.emit("rico://overlay-draw", payload)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn emit_overlay_draw(app: AppHandle, payload: Value) -> Result<(), String> {
    emit_draw_generic(&app, payload)
}

#[tauri::command]
pub fn set_live_overlay_capture_excluded(app: AppHandle, excluded: bool) -> bool {
    set_overlay_capture_excluded(&app, excluded)
}

#[tauri::command]
pub fn emit_overlay_state(app: AppHandle, payload: Value) -> Result<(), String> {
    app.emit("rico://overlay-state", payload)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn emit_overlay_command(app: AppHandle, payload: Value) -> Result<(), String> {
    if payload.get("action").and_then(|v| v.as_str()) == Some("emergency_stop") {
        clear_canvas_ink(&app);
        let _ = app.emit("rico://emergency-stop", ());
    }
    app.emit("rico://overlay-command", payload)
        .map_err(|e| e.to_string())
}
