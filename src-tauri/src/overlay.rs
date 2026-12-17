use serde_json::Value;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Runtime, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};

pub const PILL_WINDOW_LABEL: &str = "overlay-pill";
pub const CANVAS_WINDOW_LABEL: &str = "overlay-canvas";

const DEFAULT_PILL_WIDTH: f64 = 680.0;
const DEFAULT_PILL_HEIGHT: f64 = 84.0;
const PILL_TOP_MARGIN: f64 = 12.0;
const PILL_SIDE_MARGIN: f64 = 16.0;

fn resolve_overlay_url<R: Runtime>(app: &AppHandle<R>, route_path: &str) -> WebviewUrl {
    let clean = route_path.trim_start_matches('/');
    if let Some(main_win) = app.get_webview_window("main") {
        if let Ok(mut url) = main_win.url() {
            if url.scheme() == "http" || url.scheme() == "https" {
                url.set_path(&format!("/{clean}"));
                url.set_query(None);
                url.set_fragment(None);
                return WebviewUrl::External(url);
            }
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
        GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, HWND_TOPMOST,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, WS_EX_LAYERED, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT,
    };

    if let Ok(hwnd_raw) = window.hwnd() {
        let hwnd = hwnd_raw.0 as HWND;
        unsafe {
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

pub fn ensure_canvas_window<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<WebviewWindow<R>> {
    if let Some(existing) = app.get_webview_window(CANVAS_WINDOW_LABEL) {
        let _ = existing.set_ignore_cursor_events(true);
        apply_windows_click_through_styles(&existing);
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
    Ok(window)
}

pub fn ensure_pill_window<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<WebviewWindow<R>> {
    if let Some(existing) = app.get_webview_window(PILL_WINDOW_LABEL) {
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

    Ok(window)
}

pub fn show_overlay<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let canvas = ensure_canvas_window(app)?;
    let (mx, my, mw, mh) = primary_monitor_logical_bounds(app);
    let _ = canvas.set_position(LogicalPosition::new(mx, my));
    let _ = canvas.set_size(LogicalSize::new(mw, mh));
    let _ = canvas.set_ignore_cursor_events(true);
    let _ = canvas.show();
    apply_windows_click_through_styles(&canvas);

    let pill = ensure_pill_window(app)?;
    let _ = pill.show();
    let _ = pill.set_always_on_top(true);
    let _ = pill.set_focus();

    let _ = app.emit("rico://overlay-visibility", serde_json::json!({ "visible": true }));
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
    let clamped_w = width.clamp(360.0, 920.0);
    let clamped_h = height.clamp(60.0, 440.0);
    pill.set_size(LogicalSize::new(clamped_w, clamped_h))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn emit_overlay_draw(app: AppHandle, payload: Value) -> Result<(), String> {
    let kind = payload
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    if kind != "clear_all" && kind != "clear_ink" {
        let canvas = ensure_canvas_window(&app).map_err(|e| e.to_string())?;
        if !canvas.is_visible().unwrap_or(false) {
            let (mx, my, mw, mh) = primary_monitor_logical_bounds(&app);
            let _ = canvas.set_position(LogicalPosition::new(mx, my));
            let _ = canvas.set_size(LogicalSize::new(mw, mh));
            let _ = canvas.set_ignore_cursor_events(true);
            let _ = canvas.show();
            apply_windows_click_through_styles(&canvas);
        }
    }

    app.emit("rico://overlay-draw", payload)
        .map_err(|e| e.to_string())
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
