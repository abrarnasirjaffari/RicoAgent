use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Runtime};
use tungstenite::Message;

use crate::os_control::{background, capture, input, launcher, safety, uia};
use crate::overlay;

pub const OS_BRIDGE_PORT: u16 = 3011;
static BRIDGE_STARTED: AtomicBool = AtomicBool::new(false);

fn write_json_response(stream: &mut TcpStream, status: &str, body: &Value) {
    let payload = body.to_string();
    let response = format!(
        "HTTP/1.1 {status}\r\n\
         Content-Type: application/json\r\n\
         Access-Control-Allow-Origin: http://127.0.0.1:3000\r\n\
         Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
         Access-Control-Allow-Headers: Content-Type\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\r\n{}",
        payload.len(),
        payload
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

fn read_http_request(stream: &mut TcpStream) -> Option<(String, String, Value)> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 2048];
    let mut header_end: Option<usize> = None;
    let mut content_length: usize = 0;

    while buf.len() < 65_536 {
        let n = match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => n,
            Err(_) => break,
        };
        buf.extend_from_slice(&chunk[..n]);

        if header_end.is_none() {
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                header_end = Some(pos + 4);
                let header_text = String::from_utf8_lossy(&buf[..pos]);
                for line in header_text.lines() {
                    if let Some((k, v)) = line.split_once(':') {
                        if k.trim().eq_ignore_ascii_case("content-length") {
                            content_length = v.trim().parse().unwrap_or(0).min(60_000);
                        }
                    }
                }
            }
        }

        if let Some(end) = header_end {
            if buf.len() >= end + content_length {
                break;
            }
        }
    }

    let end = header_end?;
    let header_text = String::from_utf8_lossy(&buf[..end]);
    let mut lines = header_text.lines();
    let request_line = lines.next()?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?.to_string();
    let path = parts
        .next()?
        .split('?')
        .next()
        .unwrap_or("/")
        .to_string();

    let body_bytes = &buf[end..buf.len().min(end + content_length)];
    let body_json: Value = if body_bytes.is_empty() {
        json!({})
    } else {
        serde_json::from_slice(body_bytes).unwrap_or_else(|_| json!({}))
    };

    Some((method, path, body_json))
}

fn to_normalized_xy(raw_x: f64, raw_y: f64, normalized: bool) -> (f64, f64) {
    if normalized {
        return (raw_x.clamp(0.0, 999.0), raw_y.clamp(0.0, 999.0));
    }
    if let Some((left, top, width, height)) = capture::get_primary_capture_rect() {
        let nx = (((raw_x - left as f64) / (width - 1).max(1) as f64) * 999.0).clamp(0.0, 999.0);
        let ny = (((raw_y - top as f64) / (height - 1).max(1) as f64) * 999.0).clamp(0.0, 999.0);
        return (nx, ny);
    }
    (raw_x.clamp(0.0, 999.0), raw_y.clamp(0.0, 999.0))
}

/// Shared request dispatcher used by BOTH legacy HTTP REST and the persistent Task 10A
/// loopback WebSocket (`ws://127.0.0.1:3011/ws`).
pub(crate) fn dispatch_bridge_request<R: Runtime>(
    app: &AppHandle<R>,
    method: &str,
    path: &str,
    body: Value,
) -> (&'static str, Value) {
    match (method, path) {
        ("GET", "/health") | ("GET", "/status") => (
            "200 OK",
            json!({
                "ok": true,
                "os": std::env::consts::OS,
                "port": OS_BRIDGE_PORT,
                "wsUrl": format!("ws://127.0.0.1:{OS_BRIDGE_PORT}/ws"),
                "cursorSpeed": safety::get_cursor_speed().as_str(),
                "emergencyStopped": safety::is_emergency_stopped(),
                "userTookOver": safety::is_user_taken_over(),
                "overlayExcludedFromCapture": overlay::is_overlay_excluded_from_capture(),
                "frameRing": capture::get_frame_ring_stats(),
            }),
        ),
        ("GET", "/ring/stats") => (
            "200 OK",
            json!({
                "ok": true,
                "frameRing": capture::get_frame_ring_stats(),
            }),
        ),
        ("POST", "/ring/control") => {
            let active = body
                .get("active")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let stats = capture::set_ring_explicit_active(active);
            ("200 OK", json!({ "ok": true, "frameRing": stats }))
        }
        ("GET", "/cursor") => (
            "200 OK",
            json!(input::get_normalized_cursor_position()),
        ),
        ("GET", "/windows") => (
            "200 OK",
            json!({
                "ok": true,
                "activeWindow": uia::get_active_target_window(),
                "windows": uia::list_windows(),
            }),
        ),
        ("POST", "/launch") => {
            let app_name = body.get("app").and_then(|v| v.as_str()).unwrap_or("");
            let arg = body.get("arg").and_then(|v| v.as_str());
            let res = launcher::launch_app(app_name, arg);
            ("200 OK", json!(res))
        }
        ("POST", "/launch-chrome") => {
            let ext_dir = body.get("extensionDir").and_then(|v| v.as_str());
            let url = body.get("url").and_then(|v| v.as_str());
            let res = launcher::launch_chrome_with_extension(ext_dir, url);
            ("200 OK", json!(res))
        }
        ("POST", "/focus") => {
            let hwnd = body.get("hwnd").and_then(|v| v.as_i64()).map(|n| n as isize);
            let title = body.get("title").and_then(|v| v.as_str());
            let result = if let Some(h) = hwnd {
                uia::focus_window_by_hwnd(h).map(|_| json!({ "ok": true, "hwnd": h }))
            } else if let Some(t) = title {
                uia::focus_window_by_title(t).map(|w| json!({ "ok": true, "window": w }))
            } else {
                Err("Either hwnd or title is required.".into())
            };
            match result {
                Ok(v) => ("200 OK", v),
                Err(e) => ("400 Bad Request", json!({ "ok": false, "error": e })),
            }
        }
        ("POST", "/window/action") => {
            let hwnd = body.get("hwnd").and_then(|v| v.as_i64()).map(|n| n as isize);
            let title = body.get("title").and_then(|v| v.as_str());
            let action = body
                .get("action")
                .and_then(|v| v.as_str())
                .unwrap_or("minimize");
            match uia::window_state_action(hwnd, title, action) {
                Ok(win) => (
                    "200 OK",
                    json!({ "ok": true, "action": action, "window": win }),
                ),
                Err(e) => ("400 Bad Request", json!({ "ok": false, "error": e })),
            }
        }
        ("POST", "/uia/tree") => {
            let hwnd = body.get("hwnd").and_then(|v| v.as_i64()).map(|n| n as isize);
            let title = body.get("title").and_then(|v| v.as_str());
            let max_el = body
                .get("maxElements")
                .and_then(|v| v.as_u64())
                .unwrap_or(90) as usize;
            let snap = uia::read_ui_tree(hwnd, title, max_el);
            ("200 OK", json!(snap))
        }
        ("POST", "/uia/click") => {
            let hwnd = body.get("hwnd").and_then(|v| v.as_i64()).map(|n| n as isize);
            let title = body.get("title").and_then(|v| v.as_str());
            let target = body.get("target").and_then(|v| v.as_str()).unwrap_or("");
            let res = uia::background_invoke(hwnd, title, target);
            ("200 OK", json!(res))
        }
        ("POST", "/uia/type") => {
            let hwnd = body.get("hwnd").and_then(|v| v.as_i64()).map(|n| n as isize);
            let title = body.get("title").and_then(|v| v.as_str());
            let target = body.get("target").and_then(|v| v.as_str()).unwrap_or("");
            let text = body.get("text").and_then(|v| v.as_str()).unwrap_or("");
            let res = uia::background_set_value(hwnd, title, target, text);
            ("200 OK", json!(res))
        }
        ("POST", "/uia/focus") => {
            let hwnd = body.get("hwnd").and_then(|v| v.as_i64()).map(|n| n as isize);
            let title = body.get("title").and_then(|v| v.as_str());
            let target = body.get("target").and_then(|v| v.as_str()).unwrap_or("");
            let res = uia::background_focus(hwnd, title, target);
            ("200 OK", json!(res))
        }
        ("POST", "/bg/click") => {
            let hwnd = body.get("hwnd").and_then(|v| v.as_i64()).unwrap_or(0) as isize;
            let x = body.get("x").and_then(|v| v.as_f64()).unwrap_or(500.0);
            let y = body.get("y").and_then(|v| v.as_f64()).unwrap_or(500.0);
            let normalized = body
                .get("normalized")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let button = body.get("button").and_then(|v| v.as_str()).unwrap_or("left");
            let res = background::bg_click(hwnd, x, y, normalized, button);
            ("200 OK", json!(res))
        }
        ("POST", "/bg/scroll") => {
            let hwnd = body.get("hwnd").and_then(|v| v.as_i64()).unwrap_or(0) as isize;
            let x = body.get("x").and_then(|v| v.as_f64());
            let y = body.get("y").and_then(|v| v.as_f64());
            let normalized = body
                .get("normalized")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let delta = body.get("deltaY").and_then(|v| v.as_i64()).unwrap_or(-360) as i32;
            let res = background::bg_scroll(hwnd, x, y, normalized, delta);
            ("200 OK", json!(res))
        }
        ("POST", "/bg/type") => {
            let hwnd = body.get("hwnd").and_then(|v| v.as_i64()).unwrap_or(0) as isize;
            let text = body.get("text").and_then(|v| v.as_str()).unwrap_or("");
            let press_enter = body
                .get("pressEnter")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let res = background::bg_type_text(hwnd, text, press_enter);
            ("200 OK", json!(res))
        }
        ("POST", "/bg/key") => {
            let hwnd = body.get("hwnd").and_then(|v| v.as_i64()).unwrap_or(0) as isize;
            let key = body.get("key").and_then(|v| v.as_str()).unwrap_or("");
            let res = background::bg_press_key(hwnd, key);
            ("200 OK", json!(res))
        }
        ("POST", "/capture/window") => {
            let hwnd = body.get("hwnd").and_then(|v| v.as_i64()).unwrap_or(0) as isize;
            let max_w = body.get("maxWidth").and_then(|v| v.as_u64()).unwrap_or(1024) as u32;
            let res = background::capture_window_jpeg(hwnd, max_w);
            ("200 OK", json!(res))
        }
        ("POST", "/drive/click") => {
            let normalized = body
                .get("normalized")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let raw_x = body.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let raw_y = body.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let (x, y) = if normalized {
                input::resolve_normalized_primary_xy(raw_x, raw_y)
            } else {
                (raw_x.round() as i32, raw_y.round() as i32)
            };
            let button = body.get("button").and_then(|v| v.as_str()).unwrap_or("left");
            let click = body.get("click").and_then(|v| v.as_bool()).unwrap_or(true);
            let label = body.get("label").and_then(|v| v.as_str());
            let target_hwnd = body
                .get("targetHwnd")
                .and_then(|v| v.as_i64())
                .map(|n| n as isize);
            let target_title = body.get("targetTitle").and_then(|v| v.as_str());

            // Task 10A: Optional 6 ms 48×48px Pre-Click ROI Guard (beats stale-frame misclicks!)
            let source_frame_seq = body.get("sourceFrameSeq").and_then(|v| v.as_u64());
            let expected_roi_hash = body
                .get("expectedRoiHash")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            if click && (source_frame_seq.is_some() || expected_roi_hash.is_some()) {
                let box_size = body
                    .get("roiBoxSize")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(capture::DEFAULT_ROI_BOX_SIZE as u64) as u32;
                let max_diff = body
                    .get("roiMaxDiffPct")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(capture::DEFAULT_ROI_DRIFT_THRESHOLD_PCT as f64)
                    as f32;
                let (nx, ny) = to_normalized_xy(raw_x, raw_y, normalized);
                let roi = capture::check_pre_click_roi(
                    nx,
                    ny,
                    box_size,
                    source_frame_seq,
                    expected_roi_hash,
                    max_diff,
                );
                if roi.ok && roi.stale {
                    return (
                        "200 OK",
                        json!({
                            "ok": false,
                            "action": "drive_click",
                            "aborted_by_user": false,
                            "emergency_stopped": false,
                            "stale_roi": true,
                            "roi_diff_pct": roi.diff_pct,
                            "roi_hash": roi.roi_hash,
                            "expected_roi_hash": roi.expected_roi_hash,
                            "roi_check_ms": roi.capture_ms,
                            "message": format!(
                                "Pre-click {}x{} ROI guard aborted stale click (diff {:.1}% in {}ms): target shifted under ({}, {}).",
                                roi.box_size,
                                roi.box_size,
                                roi.diff_pct,
                                roi.capture_ms,
                                raw_x.round() as i32,
                                raw_y.round() as i32
                            ),
                        }),
                    );
                }
            }

            if uia::ensure_target_window_focused(target_hwnd, target_title).is_some() {
                std::thread::sleep(Duration::from_millis(12));
            }
            let res = input::drive_move_and_click(app, x, y, button, click, label);
            ("200 OK", json!(res))
        }
        ("POST", "/drive/type") => {
            let text = body.get("text").and_then(|v| v.as_str()).unwrap_or("");
            let target_hwnd = body
                .get("targetHwnd")
                .and_then(|v| v.as_i64())
                .map(|n| n as isize);
            let target_title = body.get("targetTitle").and_then(|v| v.as_str());
            if uia::ensure_target_window_focused(target_hwnd, target_title).is_some() {
                std::thread::sleep(Duration::from_millis(15));
            }
            let res = input::drive_type_text(app, text);
            ("200 OK", json!(res))
        }
        ("POST", "/drive/hotkey") => {
            let combo = body.get("combo").and_then(|v| v.as_str()).unwrap_or("");
            let target_hwnd = body
                .get("targetHwnd")
                .and_then(|v| v.as_i64())
                .map(|n| n as isize);
            let target_title = body.get("targetTitle").and_then(|v| v.as_str());
            if uia::ensure_target_window_focused(target_hwnd, target_title).is_some() {
                std::thread::sleep(Duration::from_millis(15));
            }
            let res = input::drive_hotkey(combo);
            ("200 OK", json!(res))
        }
        ("POST", "/drive/move") => {
            let normalized = body
                .get("normalized")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let raw_x = body.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let raw_y = body.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let (x, y) = if normalized {
                input::resolve_normalized_primary_xy(raw_x, raw_y)
            } else {
                (raw_x.round() as i32, raw_y.round() as i32)
            };
            let label = body.get("label").and_then(|v| v.as_str());
            let target_hwnd = body
                .get("targetHwnd")
                .and_then(|v| v.as_i64())
                .map(|n| n as isize);
            let target_title = body.get("targetTitle").and_then(|v| v.as_str());
            if uia::ensure_target_window_focused(target_hwnd, target_title).is_some() {
                std::thread::sleep(Duration::from_millis(12));
            }
            let res = input::drive_move_and_click(app, x, y, "left", false, label);
            ("200 OK", json!(res))
        }
        ("POST", "/drive/mouse-down") | ("POST", "/drive/mouse-up") => {
            let down = path == "/drive/mouse-down";
            let normalized = body
                .get("normalized")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let raw_x = body.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let raw_y = body.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let (x, y) = if normalized {
                input::resolve_normalized_primary_xy(raw_x, raw_y)
            } else {
                (raw_x.round() as i32, raw_y.round() as i32)
            };
            let button = body.get("button").and_then(|v| v.as_str()).unwrap_or("left");
            let label = body.get("label").and_then(|v| v.as_str());
            let target_hwnd = body
                .get("targetHwnd")
                .and_then(|v| v.as_i64())
                .map(|n| n as isize);
            let target_title = body.get("targetTitle").and_then(|v| v.as_str());
            if uia::ensure_target_window_focused(target_hwnd, target_title).is_some() {
                std::thread::sleep(Duration::from_millis(12));
            }
            let res = input::drive_mouse_button_state(app, x, y, button, down, label);
            ("200 OK", json!(res))
        }
        ("POST", "/drive/key-down") | ("POST", "/drive/key-up") => {
            let down = path == "/drive/key-down";
            let key = body.get("key").and_then(|v| v.as_str()).unwrap_or("");
            let target_hwnd = body
                .get("targetHwnd")
                .and_then(|v| v.as_i64())
                .map(|n| n as isize);
            let target_title = body.get("targetTitle").and_then(|v| v.as_str());
            if down && uia::ensure_target_window_focused(target_hwnd, target_title).is_some() {
                std::thread::sleep(Duration::from_millis(12));
            }
            let res = input::drive_key_state(key, down);
            ("200 OK", json!(res))
        }
        ("POST", "/drive/scroll") => {
            let target_hwnd = body
                .get("targetHwnd")
                .and_then(|v| v.as_i64())
                .map(|n| n as isize);
            let target_title = body.get("targetTitle").and_then(|v| v.as_str());
            let focused = uia::ensure_target_window_focused(target_hwnd, target_title);
            if focused.is_some() {
                std::thread::sleep(Duration::from_millis(12));
            }
            let rect = focused.map(|w| (w.x, w.y, w.width, w.height));

            let has_explicit_xy = body.get("x").and_then(|v| v.as_f64()).is_some()
                && body.get("y").and_then(|v| v.as_f64()).is_some();
            let target_xy = if has_explicit_xy {
                let raw_x = body.get("x").and_then(|v| v.as_f64()).unwrap_or(500.0);
                let raw_y = body.get("y").and_then(|v| v.as_f64()).unwrap_or(500.0);
                let normalized = body
                    .get("normalized")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true);
                Some(if normalized {
                    input::resolve_normalized_primary_xy(raw_x, raw_y)
                } else {
                    (raw_x.round() as i32, raw_y.round() as i32)
                })
            } else {
                None
            };

            let res = if let Some(direction) = body.get("direction").and_then(|v| v.as_str()) {
                let mag = body
                    .get("magnitude")
                    .or_else(|| body.get("magnitude_in_wheel_clicks"))
                    .and_then(|v| v.as_i64())
                    .unwrap_or(5) as i32;
                input::drive_scroll_at(app, target_xy, direction, mag, rect)
            } else {
                let delta = body.get("deltaY").and_then(|v| v.as_i64()).unwrap_or(-480) as i32;
                let dir = if delta <= 0 { "down" } else { "up" };
                let mag = (delta.abs() / 120).clamp(3, 8);
                input::drive_scroll_at(app, target_xy, dir, mag, rect)
            };
            ("200 OK", json!(res))
        }
        ("POST", "/drive/paste") => {
            let text = body.get("text").and_then(|v| v.as_str()).unwrap_or("");
            let press_enter = body
                .get("pressEnter")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let restore = body
                .get("restoreClipboard")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let target_hwnd = body
                .get("targetHwnd")
                .and_then(|v| v.as_i64())
                .map(|n| n as isize);
            let target_title = body.get("targetTitle").and_then(|v| v.as_str());
            if uia::ensure_target_window_focused(target_hwnd, target_title).is_some() {
                std::thread::sleep(Duration::from_millis(12));
            }
            let res = input::drive_paste_text(text, press_enter, restore);
            ("200 OK", json!(res))
        }
        ("POST", "/drive/drag") => {
            let normalized = body
                .get("normalized")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let raw_x1 = body.get("x1").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let raw_y1 = body.get("y1").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let raw_x2 = body.get("x2").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let raw_y2 = body.get("y2").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let (x1, y1) = if normalized {
                input::resolve_normalized_primary_xy(raw_x1, raw_y1)
            } else {
                (raw_x1.round() as i32, raw_y1.round() as i32)
            };
            let (x2, y2) = if normalized {
                input::resolve_normalized_primary_xy(raw_x2, raw_y2)
            } else {
                (raw_x2.round() as i32, raw_y2.round() as i32)
            };
            let label = body.get("label").and_then(|v| v.as_str());
            let target_hwnd = body
                .get("targetHwnd")
                .and_then(|v| v.as_i64())
                .map(|n| n as isize);
            let target_title = body.get("targetTitle").and_then(|v| v.as_str());
            if uia::ensure_target_window_focused(target_hwnd, target_title).is_some() {
                std::thread::sleep(Duration::from_millis(12));
            }
            let res = input::drive_drag(app, x1, y1, x2, y2, label);
            ("200 OK", json!(res))
        }
        ("POST", "/drive/batch") => {
            let target_hwnd = body
                .get("targetHwnd")
                .and_then(|v| v.as_i64())
                .map(|n| n as isize);
            let target_title = body.get("targetTitle").and_then(|v| v.as_str());
            let ops: Vec<input::BatchDriveOp> = body
                .get("actions")
                .cloned()
                .and_then(|v| serde_json::from_value(v).ok())
                .unwrap_or_default();
            if ops.is_empty() {
                (
                    "400 Bad Request",
                    json!({ "ok": false, "error": "actions array is required." }),
                )
            } else {
                if uia::ensure_target_window_focused(target_hwnd, target_title).is_some() {
                    std::thread::sleep(Duration::from_millis(12));
                }
                let res = input::drive_execute_batch(app, &ops);
                ("200 OK", json!(res))
            }
        }
        ("POST", "/capture") => {
            let max_w = body
                .get("maxWidth")
                .and_then(|v| v.as_u64())
                .unwrap_or(capture::DEFAULT_CAPTURE_MAX_WIDTH as u64) as u32;
            let force = body.get("force").and_then(|v| v.as_bool()).unwrap_or(false);
            let quality = body
                .get("quality")
                .and_then(|v| v.as_u64())
                .map(|q| q.clamp(50, 95) as u8);
            let as_png = body
                .get("format")
                .and_then(|v| v.as_str())
                .map(|f| f.eq_ignore_ascii_case("png"))
                .unwrap_or(false);
            let res = capture::capture_screen_with_options(max_w, force, quality, as_png);
            ("200 OK", json!(res))
        }
        ("POST", "/capture/ring") => {
            let max_w = body
                .get("maxWidth")
                .and_then(|v| v.as_u64())
                .unwrap_or(capture::DEFAULT_RING_MAX_WIDTH as u64) as u32;
            let force = body.get("force").and_then(|v| v.as_bool()).unwrap_or(true);
            let quality = body
                .get("quality")
                .and_then(|v| v.as_u64())
                .map(|q| q.clamp(50, 95) as u8);
            let res = capture::capture_ring_latest(max_w, force, quality);
            ("200 OK", json!(res))
        }
        ("POST", "/capture/roi") => {
            let normalized = body
                .get("normalized")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let raw_x = body.get("x").and_then(|v| v.as_f64()).unwrap_or(500.0);
            let raw_y = body.get("y").and_then(|v| v.as_f64()).unwrap_or(500.0);
            let (nx, ny) = to_normalized_xy(raw_x, raw_y, normalized);
            let box_size = body
                .get("boxSize")
                .and_then(|v| v.as_u64())
                .unwrap_or(capture::DEFAULT_ROI_BOX_SIZE as u64) as u32;
            let source_frame_seq = body.get("sourceFrameSeq").and_then(|v| v.as_u64());
            let expected_roi_hash = body
                .get("expectedRoiHash")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let max_diff = body
                .get("maxDiffPct")
                .and_then(|v| v.as_f64())
                .unwrap_or(capture::DEFAULT_ROI_DRIFT_THRESHOLD_PCT as f64)
                as f32;
            let res = capture::check_pre_click_roi(
                nx,
                ny,
                box_size,
                source_frame_seq,
                expected_roi_hash,
                max_diff,
            );
            ("200 OK", json!(res))
        }
        ("POST", "/capture/settle") => {
            let prev_hash = body.get("prevHash").and_then(|v| v.as_str());
            let min_wait_ms = body
                .get("minWaitMs")
                .and_then(|v| v.as_u64())
                .unwrap_or(20);
            let max_wait_ms = body
                .get("maxWaitMs")
                .and_then(|v| v.as_u64())
                .unwrap_or(320);
            let settle_ms = body
                .get("settleMs")
                .and_then(|v| v.as_u64())
                .unwrap_or(40);
            let res = capture::wait_for_screen_settle(prev_hash, min_wait_ms, max_wait_ms, settle_ms);
            ("200 OK", json!(res))
        }
        ("POST", "/capture/zoom") => {
            let ymin = body.get("ymin").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let xmin = body.get("xmin").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let ymax = body.get("ymax").and_then(|v| v.as_f64()).unwrap_or(1000.0);
            let xmax = body.get("xmax").and_then(|v| v.as_f64()).unwrap_or(1000.0);
            let max_w = body
                .get("maxWidth")
                .and_then(|v| v.as_u64())
                .unwrap_or(1440) as u32;
            let res = capture::capture_screen_zoom(ymin, xmin, ymax, xmax, max_w);
            ("200 OK", json!(res))
        }
        ("POST", "/speed") => {
            let speed_raw = body.get("speed").and_then(|v| v.as_str()).unwrap_or("fast");
            let parsed = safety::CursorSpeed::parse_loose(speed_raw);
            safety::set_cursor_speed(parsed);
            (
                "200 OK",
                json!({ "ok": true, "cursorSpeed": parsed.as_str() }),
            )
        }
        ("POST", "/stop") => {
            safety::trigger_emergency_stop(app, "API Stop");
            ("200 OK", json!({ "ok": true, "emergencyStopped": true }))
        }
        ("POST", "/resume") => {
            safety::clear_emergency_stop();
            ("200 OK", json!({ "ok": true, "emergencyStopped": false }))
        }
        ("GET", "/overlay/status") => (
            "200 OK",
            json!({
                "ok": true,
                "visible": overlay::is_overlay_visible(app),
                "excludedFromCapture": overlay::is_overlay_excluded_from_capture(),
            }),
        ),
        ("POST", "/overlay/capture-visibility") => {
            let excluded = body
                .get("excluded")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let applied = overlay::set_overlay_capture_excluded(app, excluded);
            (
                "200 OK",
                json!({ "ok": true, "excludedFromCapture": applied }),
            )
        }
        ("POST", "/overlay/show") => match overlay::show_overlay(app) {
            Ok(()) => ("200 OK", json!({ "ok": true, "visible": true })),
            Err(e) => (
                "500 Internal Server Error",
                json!({ "ok": false, "error": e.to_string() }),
            ),
        },
        ("POST", "/overlay/hide") => {
            overlay::hide_overlay(app);
            ("200 OK", json!({ "ok": true, "visible": false }))
        }
        ("POST", "/overlay/toggle") => {
            let visible = overlay::toggle_overlay(app);
            ("200 OK", json!({ "ok": true, "visible": visible }))
        }
        ("POST", "/overlay/draw") => match overlay::emit_draw_generic(app, body) {
            Ok(()) => ("200 OK", json!({ "ok": true })),
            Err(e) => (
                "500 Internal Server Error",
                json!({ "ok": false, "error": e }),
            ),
        },
        _ => (
            "404 Not Found",
            json!({ "ok": false, "error": format!("Unknown endpoint {method} {path}") }),
        ),
    }
}

fn is_websocket_upgrade(peek_bytes: &[u8]) -> bool {
    let head = String::from_utf8_lossy(peek_bytes).to_ascii_lowercase();
    head.starts_with("get /ws ")
        || head.starts_with("get /ws?")
        || (head.contains("upgrade: websocket") && head.contains("sec-websocket-key:"))
}

fn parse_status_code(status: &str) -> u16 {
    status
        .split_whitespace()
        .next()
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(200)
}

fn handle_websocket_client<R: Runtime>(app: &AppHandle<R>, stream: TcpStream) {
    let _ = stream.set_read_timeout(None);
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let Ok(mut ws) = tungstenite::accept(stream) else {
        return;
    };

    // Keep the continuous 1024px DXGI frame ring warm while a persistent WS client is connected!
    let _ring_guard = capture::RingSubscriberGuard::enter();

    let ready_msg = json!({
        "event": "ready",
        "port": OS_BRIDGE_PORT,
        "frameRing": capture::get_frame_ring_stats(),
    });
    if ws.send(Message::Text(ready_msg.to_string().into())).is_err() {
        return;
    }

    while let Ok(msg) = ws.read() {
        match msg {
            Message::Text(text) => {
                let parsed: Value = match serde_json::from_str(&text) {
                    Ok(v) => v,
                    Err(_) => continue,
                };
                let id = parsed
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();

                if parsed.get("type").and_then(|v| v.as_str()) == Some("ping") {
                    let pong = json!({
                        "id": id,
                        "type": "pong",
                        "ok": true,
                        "frameRing": capture::get_frame_ring_stats(),
                    });
                    if ws.send(Message::Text(pong.to_string().into())).is_err() {
                        break;
                    }
                    continue;
                }

                let method = parsed
                    .get("method")
                    .and_then(|v| v.as_str())
                    .unwrap_or("POST");
                let path = parsed
                    .get("path")
                    .and_then(|v| v.as_str())
                    .unwrap_or("/health");
                let body = parsed.get("body").cloned().unwrap_or_else(|| json!({}));

                let (status, data) = dispatch_bridge_request(app, method, path, body);
                let code = parse_status_code(status);
                let reply = json!({
                    "id": id,
                    "ok": code < 400,
                    "status": code,
                    "data": data,
                });
                if ws.send(Message::Text(reply.to_string().into())).is_err() {
                    break;
                }
            }
            Message::Ping(payload) => {
                if ws.send(Message::Pong(payload)).is_err() {
                    break;
                }
            }
            Message::Close(_) => {
                let _ = ws.close(None);
                break;
            }
            _ => {}
        }
    }
}

fn handle_client<R: Runtime>(app: &AppHandle<R>, mut stream: TcpStream) {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));

    let mut peek_buf = [0u8; 1024];
    if let Ok(n) = stream.peek(&mut peek_buf) {
        if n > 0 && is_websocket_upgrade(&peek_buf[..n]) {
            handle_websocket_client(app, stream);
            return;
        }
    }

    let Some((method, path, body)) = read_http_request(&mut stream) else {
        return;
    };

    if method == "OPTIONS" {
        write_json_response(&mut stream, "204 No Content", &json!({}));
        return;
    }

    let (status, resp) = dispatch_bridge_request(app, method.as_str(), path.as_str(), body);
    write_json_response(&mut stream, status, &resp);
}

/// Starts Rico's strictly loopback-only (`127.0.0.1:3011`) Whole-PC OS Engine bridge
/// supporting BOTH persistent WebSocket RPC (`ws://127.0.0.1:3011/ws`) and legacy HTTP REST.
pub fn start_loopback_bridge<R: Runtime + 'static>(app: AppHandle<R>) {
    if BRIDGE_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }

    std::thread::Builder::new()
        .name("rico-os-bridge".into())
        .spawn(move || {
            let addr = format!("127.0.0.1:{OS_BRIDGE_PORT}");
            let listener = match TcpListener::bind(&addr) {
                Ok(l) => l,
                Err(err) => {
                    eprintln!("[rico-os] Could not bind loopback bridge {addr}: {err}");
                    return;
                }
            };

            for incoming in listener.incoming() {
                if let Ok(stream) = incoming {
                    let app_clone = app.clone();
                    std::thread::spawn(move || {
                        handle_client(&app_clone, stream);
                    });
                }
            }
        })
        .ok();
}
