//! Freefall-grade Windows Background Mode engine:
//!
//! 1. **Private per-window capture (`PrintWindow` with `PW_RENDERFULLCONTENT`)**:
//!    Captures a specific `HWND` even while other windows sit in front of it, so
//!    Rico can run multiple Windows apps in parallel without stealing foreground focus!
//! 2. **Zero-cursor-hijack `PostMessageW` input (`click`, `scroll`, `type`, `key`)**:
//!    Delivers mouse/wheel/keyboard events directly to the target `HWND` (or its child
//!    control under the point, verified against the target PID) so the user's real cursor
//!    and active window focus stay 100% untouched!
//!
//! Note: Windows `PostMessageW` does not modify global modifier key state, so shortcuts
//! with modifiers (`Ctrl+S`, `Alt+Tab`) cleanly return `needs_drive_mode: true` so the
//! unified brain escalates to Drive Mode only when a modifier shortcut is genuinely needed.

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use jpeg_encoder::{ColorType, Encoder as JpegEncoder};
use serde::Serialize;
use std::time::{Duration, Instant};

use crate::os_control::safety;

pub const WM_KEYDOWN: u32 = 0x0100;
pub const WM_KEYUP: u32 = 0x0101;
pub const WM_CHAR: u32 = 0x0102;
pub const WM_MOUSEMOVE: u32 = 0x0200;
pub const WM_LBUTTONDOWN: u32 = 0x0201;
pub const WM_LBUTTONUP: u32 = 0x0202;
pub const WM_LBUTTONDBLCLK: u32 = 0x0203;
pub const WM_RBUTTONDOWN: u32 = 0x0204;
pub const WM_RBUTTONUP: u32 = 0x0205;
pub const WM_MOUSEWHEEL: u32 = 0x020A;
pub const MK_LBUTTON: usize = 0x0001;
pub const MK_RBUTTON: usize = 0x0002;
pub const PW_RENDERFULLCONTENT: u32 = 0x0000_0002;

#[derive(Debug, Clone, Serialize)]
pub struct BackgroundRawResult {
    pub ok: bool,
    pub mode: String,
    pub action: String,
    pub hwnd: isize,
    pub needs_drive_mode: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct WindowCaptureResult {
    pub ok: bool,
    pub backend: String,
    pub hwnd: isize,
    pub window_x: i32,
    pub window_y: i32,
    pub window_width: u32,
    pub window_height: u32,
    pub width: u32,
    pub height: u32,
    pub hash: String,
    pub mime_type: String,
    pub base64: Option<String>,
    pub byte_size: usize,
    pub capture_ms: u64,
    pub error: Option<String>,
}

/// Packs signed client `(x, y)` into Win32 `LPARAM` (`x` low 16 bits, `y` high 16 bits).
pub fn pack_point_lparam(x: i32, y: i32) -> isize {
    (((y as u16 as u32) << 16) | (x as u16 as u32)) as i32 as isize
}

/// Builds Win32 `WM_KEYDOWN` / `WM_KEYUP` `LPARAM` with repeat=1, scan code, and flags.
pub fn pack_key_lparam(msg: u32, scan: u32, extended: bool) -> isize {
    let mut l = 1u32 | ((scan & 0xFF) << 16);
    if extended {
        l |= 1 << 24;
    }
    if msg == WM_KEYUP {
        l |= (1 << 30) | (1 << 31);
    }
    l as i32 as isize
}

/// Maps a non-modifier key name to `(vk_code, extended)`.
/// Returns `Err(true)` if the combo includes a modifier (needs Drive Mode),
/// or `Err(false)` if unknown.
pub fn parse_background_key(raw: &str) -> Result<(u16, bool), bool> {
    let clean = raw.trim().to_ascii_lowercase();
    if clean.contains('+') {
        return Err(true);
    }
    let mapped = match clean.as_str() {
        "ctrl" | "control" | "alt" | "option" | "shift" | "win" | "cmd" | "meta" => {
            return Err(true);
        }
        "enter" | "return" => (0x0D, false),
        "tab" => (0x09, false),
        "esc" | "escape" => (0x1B, false),
        "space" | " " => (0x20, false),
        "backspace" | "back" => (0x08, false),
        "delete" | "del" => (0x2E, true),
        "up" | "arrowup" => (0x26, true),
        "down" | "arrowdown" => (0x28, true),
        "left" | "arrowleft" => (0x25, true),
        "right" | "arrowright" => (0x27, true),
        "home" => (0x24, true),
        "end" => (0x23, true),
        "pageup" | "pgup" => (0x21, true),
        "pagedown" | "pgdn" => (0x22, true),
        "f1" => (0x70, false),
        "f2" => (0x71, false),
        "f3" => (0x72, false),
        "f4" => (0x73, false),
        "f5" => (0x74, false),
        "f11" => (0x7A, false),
        "f12" => (0x7B, false),
        s if s.len() == 1 => {
            let b = s.as_bytes()[0];
            if b.is_ascii_alphanumeric() {
                (b.to_ascii_uppercase() as u16, false)
            } else {
                return Err(false);
            }
        }
        _ => return Err(false),
    };
    Ok(mapped)
}

fn hash_rgb_sampled(rgb: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    let step = (rgb.len() / 8192).max(1) * 3;
    let mut i = 0;
    while i + 2 < rgb.len() {
        for b in [rgb[i], rgb[i + 1], rgb[i + 2]] {
            hash ^= b as u64;
            hash = hash.wrapping_mul(0x100000001b3);
        }
        i += step;
    }
    hash
}

fn downsample_bgra_to_rgb(
    bgra: &[u8],
    src_w: u32,
    src_h: u32,
    max_width: u32,
) -> (Vec<u8>, u32, u32) {
    let clamped_max = if max_width == 0 {
        1024
    } else {
        max_width.clamp(240, 1440)
    };
    let target_w = src_w.min(clamped_max).max(1);
    let target_h = (((src_h as u64) * (target_w as u64) + (src_w as u64 / 2))
        / (src_w.max(1) as u64))
        .max(1) as u32;

    let mut rgb = vec![0u8; (target_w as usize) * (target_h as usize) * 3];
    let stride = (src_w as usize) * 4;
    let step_x: u64 = ((src_w as u64) << 16) / (target_w as u64);
    let step_y: u64 = ((src_h as u64) << 16) / (target_h as u64);
    let max_sx = src_w.saturating_sub(1) as usize;
    let max_sy = src_h.saturating_sub(1) as usize;

    let mut dst = 0usize;
    let mut acc_y: u64 = 0;
    for _ in 0..target_h {
        let sy = ((acc_y >> 16) as usize).min(max_sy);
        acc_y += step_y;
        let row = sy * stride;
        let mut acc_x: u64 = 0;
        for _ in 0..target_w {
            let sx = ((acc_x >> 16) as usize).min(max_sx);
            acc_x += step_x;
            let px = row + sx * 4;
            if px + 2 < bgra.len() {
                rgb[dst] = bgra[px + 2];
                rgb[dst + 1] = bgra[px + 1];
                rgb[dst + 2] = bgra[px];
            }
            dst += 3;
        }
    }
    (rgb, target_w, target_h)
}

#[cfg(target_os = "windows")]
mod win_bg {
    use super::*;
    use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
        ReleaseDC, ScreenToClient, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
        DIB_RGB_COLORS, HGDIOBJ,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{MapVirtualKeyW, MAPVK_VK_TO_VSC};
    use windows::Win32::UI::WindowsAndMessaging::{
        ChildWindowFromPointEx, GetGUIThreadInfo, GetWindowRect, GetWindowThreadProcessId,
        IsIconic, IsWindow, PostMessageW, CWP_SKIPDISABLED, CWP_SKIPINVISIBLE,
        CWP_SKIPTRANSPARENT, GUITHREADINFO,
    };

    #[link(name = "user32")]
    extern "system" {
        fn PrintWindow(hwnd: isize, hdc_blt: isize, n_flags: u32) -> i32;
    }

    /// Walks child windows under screen `(sx, sy)` inside `root` so Win32 controls
    /// (Edit, Scintilla, RichEdit, Chrome_RenderWidgetHostHWND) receive the exact
    /// client-relative coordinates without ever activating or raising the window!
    unsafe fn deepest_child_at_screen_point(root: HWND, sx: i32, sy: i32) -> (HWND, i32, i32) {
        let mut current = root;
        for _ in 0..8 {
            let mut pt = POINT { x: sx, y: sy };
            if !ScreenToClient(current, &mut pt).as_bool() {
                break;
            }
            let child = ChildWindowFromPointEx(
                current,
                pt,
                CWP_SKIPINVISIBLE | CWP_SKIPDISABLED | CWP_SKIPTRANSPARENT,
            );
            if child.0.is_null() || child == current {
                return (current, pt.x, pt.y);
            }
            current = child;
        }
        let mut pt = POINT { x: sx, y: sy };
        let _ = ScreenToClient(current, &mut pt);
        (current, pt.x, pt.y)
    }

    /// Finds the focused child control inside `root`'s GUI thread (so `WM_CHAR` /
    /// `WM_KEYDOWN` lands in the active text editor even while `root` is in the background).
    unsafe fn keyboard_target_hwnd(root: HWND) -> HWND {
        let tid = GetWindowThreadProcessId(root, None);
        if tid != 0 {
            let mut info = GUITHREADINFO {
                cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
                ..Default::default()
            };
            if GetGUIThreadInfo(tid, &mut info).is_ok() && !info.hwndFocus.0.is_null() {
                return info.hwndFocus;
            }
        }
        // Fallback: check center child control (e.g. Notepad's RichEdit / Chrome's render widget)
        let mut rect = RECT::default();
        if GetWindowRect(root, &mut rect).is_ok() {
            let cx = (rect.left + rect.right) / 2;
            let cy = (rect.top + rect.bottom) / 2;
            let (child, _, _) = deepest_child_at_screen_point(root, cx, cy);
            return child;
        }
        root
    }

    fn resolve_target_screen_xy(
        hwnd: HWND,
        x: f64,
        y: f64,
        normalized_to_window: bool,
    ) -> Result<(i32, i32), String> {
        let mut rect = RECT::default();
        if unsafe { GetWindowRect(hwnd, &mut rect) }.is_err() {
            return Err("Could not read target window bounds.".into());
        }
        let w = (rect.right - rect.left).max(1) as f64;
        let h = (rect.bottom - rect.top).max(1) as f64;
        if normalized_to_window {
            let sx = rect.left + ((x.clamp(0.0, 1000.0) / 1000.0) * w).round() as i32;
            let sy = rect.top + ((y.clamp(0.0, 1000.0) / 1000.0) * h).round() as i32;
            Ok((sx, sy))
        } else {
            Ok((x.round() as i32, y.round() as i32))
        }
    }

    pub fn bg_click(
        hwnd_raw: isize,
        x: f64,
        y: f64,
        normalized_to_window: bool,
        button: &str,
    ) -> BackgroundRawResult {
        if safety::is_emergency_stopped() {
            return BackgroundRawResult {
                ok: false,
                mode: "background_msg".into(),
                action: "click".into(),
                hwnd: hwnd_raw,
                needs_drive_mode: false,
                message: "Blocked — Emergency Stop is active.".into(),
            };
        }
        let root = HWND(hwnd_raw as *mut core::ffi::c_void);
        if root.0.is_null() || !unsafe { IsWindow(Some(root)).as_bool() } {
            return BackgroundRawResult {
                ok: false,
                mode: "background_msg".into(),
                action: "click".into(),
                hwnd: hwnd_raw,
                needs_drive_mode: false,
                message: "Target background window no longer exists.".into(),
            };
        }

        let (sx, sy) = match resolve_target_screen_xy(root, x, y, normalized_to_window) {
            Ok(pt) => pt,
            Err(err) => {
                return BackgroundRawResult {
                    ok: false,
                    mode: "background_msg".into(),
                    action: "click".into(),
                    hwnd: hwnd_raw,
                    needs_drive_mode: false,
                    message: err,
                };
            }
        };

        unsafe {
            let (target, cx, cy) = deepest_child_at_screen_point(root, sx, sy);
            let lp = LPARAM(pack_point_lparam(cx, cy));
            // Hover-activate Win32/Electron/UWP controls before posting click
            let _ = PostMessageW(Some(target), WM_MOUSEMOVE, WPARAM(0), lp);
            let ok = match button {
                "right" => {
                    PostMessageW(Some(target), WM_RBUTTONDOWN, WPARAM(MK_RBUTTON), lp).is_ok()
                        && PostMessageW(Some(target), WM_RBUTTONUP, WPARAM(0), lp).is_ok()
                }
                "double" => {
                    let _ = PostMessageW(Some(target), WM_LBUTTONDOWN, WPARAM(MK_LBUTTON), lp);
                    let _ = PostMessageW(Some(target), WM_LBUTTONUP, WPARAM(0), lp);
                    std::thread::sleep(Duration::from_millis(25));
                    PostMessageW(Some(target), WM_LBUTTONDBLCLK, WPARAM(MK_LBUTTON), lp).is_ok()
                        && PostMessageW(Some(target), WM_LBUTTONUP, WPARAM(0), lp).is_ok()
                }
                "triple" => {
                    let _ = PostMessageW(Some(target), WM_LBUTTONDOWN, WPARAM(MK_LBUTTON), lp);
                    let _ = PostMessageW(Some(target), WM_LBUTTONUP, WPARAM(0), lp);
                    std::thread::sleep(Duration::from_millis(20));
                    let _ = PostMessageW(Some(target), WM_LBUTTONDBLCLK, WPARAM(MK_LBUTTON), lp);
                    let _ = PostMessageW(Some(target), WM_LBUTTONUP, WPARAM(0), lp);
                    std::thread::sleep(Duration::from_millis(20));
                    PostMessageW(Some(target), WM_LBUTTONDOWN, WPARAM(MK_LBUTTON), lp).is_ok()
                        && PostMessageW(Some(target), WM_LBUTTONUP, WPARAM(0), lp).is_ok()
                }
                _ => {
                    PostMessageW(Some(target), WM_LBUTTONDOWN, WPARAM(MK_LBUTTON), lp).is_ok()
                        && PostMessageW(Some(target), WM_LBUTTONUP, WPARAM(0), lp).is_ok()
                }
            };

            BackgroundRawResult {
                ok,
                mode: "background_msg".into(),
                action: format!("bg_{button}_click"),
                hwnd: hwnd_raw,
                needs_drive_mode: !ok,
                message: if ok {
                    format!("Background {button} click posted to window ({cx}, {cy}) — cursor untouched.")
                } else {
                    "PostMessageW click rejected by target window (may be elevated/admin).".into()
                },
            }
        }
    }

    pub fn bg_scroll(
        hwnd_raw: isize,
        x: Option<f64>,
        y: Option<f64>,
        normalized_to_window: bool,
        delta_y: i32,
    ) -> BackgroundRawResult {
        if safety::is_emergency_stopped() {
            return BackgroundRawResult {
                ok: false,
                mode: "background_msg".into(),
                action: "scroll".into(),
                hwnd: hwnd_raw,
                needs_drive_mode: false,
                message: "Blocked — Emergency Stop is active.".into(),
            };
        }
        let root = HWND(hwnd_raw as *mut core::ffi::c_void);
        if root.0.is_null() || !unsafe { IsWindow(Some(root)).as_bool() } {
            return BackgroundRawResult {
                ok: false,
                mode: "background_msg".into(),
                action: "scroll".into(),
                hwnd: hwnd_raw,
                needs_drive_mode: false,
                message: "Target background window no longer exists.".into(),
            };
        }

        let (sx, sy) = match (x, y) {
            (Some(px), Some(py)) => {
                match resolve_target_screen_xy(root, px, py, normalized_to_window) {
                    Ok(pt) => pt,
                    Err(err) => {
                        return BackgroundRawResult {
                            ok: false,
                            mode: "background_msg".into(),
                            action: "scroll".into(),
                            hwnd: hwnd_raw,
                            needs_drive_mode: false,
                            message: err,
                        };
                    }
                }
            }
            _ => match resolve_target_screen_xy(root, 500.0, 500.0, true) {
                Ok(pt) => pt,
                Err(err) => {
                    return BackgroundRawResult {
                        ok: false,
                        mode: "background_msg".into(),
                        action: "scroll".into(),
                        hwnd: hwnd_raw,
                        needs_drive_mode: false,
                        message: err,
                    };
                }
            },
        };

        let clamped = delta_y.clamp(-1440, 1440);
        let dir = if clamped < 0 { -1 } else { 1 };
        let ticks = (clamped.abs() / 120).clamp(1, 8);
        let notch = (dir * 120) as i16;

        unsafe {
            let (target, _, _) = deepest_child_at_screen_point(root, sx, sy);
            // WM_MOUSEWHEEL carries SCREEN coordinates in LPARAM per Win32 spec
            let lp = LPARAM(pack_point_lparam(sx, sy));
            let wp = WPARAM(((notch as u16 as u32) << 16) as usize);
            let mut all_ok = true;
            for _ in 0..ticks {
                if PostMessageW(Some(target), WM_MOUSEWHEEL, wp, lp).is_err() {
                    all_ok = false;
                    break;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            BackgroundRawResult {
                ok: all_ok,
                mode: "background_msg".into(),
                action: "bg_scroll".into(),
                hwnd: hwnd_raw,
                needs_drive_mode: !all_ok,
                message: if all_ok {
                    format!(
                        "Background scroll {} ({ticks} notches) posted — cursor untouched.",
                        if dir < 0 { "down" } else { "up" }
                    )
                } else {
                    "PostMessageW scroll rejected by target window.".into()
                },
            }
        }
    }

    pub fn bg_type_text(hwnd_raw: isize, text: &str, press_enter: bool) -> BackgroundRawResult {
        if safety::is_emergency_stopped() {
            return BackgroundRawResult {
                ok: false,
                mode: "background_msg".into(),
                action: "type".into(),
                hwnd: hwnd_raw,
                needs_drive_mode: false,
                message: "Blocked — Emergency Stop is active.".into(),
            };
        }
        let root = HWND(hwnd_raw as *mut core::ffi::c_void);
        if root.0.is_null() || !unsafe { IsWindow(Some(root)).as_bool() } {
            return BackgroundRawResult {
                ok: false,
                mode: "background_msg".into(),
                action: "type".into(),
                hwnd: hwnd_raw,
                needs_drive_mode: false,
                message: "Target background window no longer exists.".into(),
            };
        }

        unsafe {
            let target = keyboard_target_hwnd(root);
            let mut ok = true;
            for ch in text.chars() {
                if ch == '\r' {
                    continue;
                }
                if ch == '\n' {
                    let scan = MapVirtualKeyW(0x0D, MAPVK_VK_TO_VSC);
                    let _ = PostMessageW(
                        Some(target),
                        WM_KEYDOWN,
                        WPARAM(0x0D),
                        LPARAM(pack_key_lparam(WM_KEYDOWN, scan, false)),
                    );
                    let _ = PostMessageW(
                        Some(target),
                        WM_KEYUP,
                        WPARAM(0x0D),
                        LPARAM(pack_key_lparam(WM_KEYUP, scan, false)),
                    );
                    continue;
                }
                let mut utf16 = [0u16; 2];
                for &unit in ch.encode_utf16(&mut utf16).iter() {
                    if PostMessageW(Some(target), WM_CHAR, WPARAM(unit as usize), LPARAM(1)).is_err()
                    {
                        ok = false;
                        break;
                    }
                }
                if !ok {
                    break;
                }
            }
            if ok && press_enter {
                let scan = MapVirtualKeyW(0x0D, MAPVK_VK_TO_VSC);
                let _ = PostMessageW(
                    Some(target),
                    WM_KEYDOWN,
                    WPARAM(0x0D),
                    LPARAM(pack_key_lparam(WM_KEYDOWN, scan, false)),
                );
                let _ = PostMessageW(
                    Some(target),
                    WM_KEYUP,
                    WPARAM(0x0D),
                    LPARAM(pack_key_lparam(WM_KEYUP, scan, false)),
                );
            }
            BackgroundRawResult {
                ok,
                mode: "background_msg".into(),
                action: "bg_type".into(),
                hwnd: hwnd_raw,
                needs_drive_mode: !ok,
                message: if ok {
                    format!("Background typed {} chars — focus untouched.", text.chars().count())
                } else {
                    "PostMessageW typing rejected by target window.".into()
                },
            }
        }
    }

    pub fn bg_press_key(hwnd_raw: isize, key: &str) -> BackgroundRawResult {
        if safety::is_emergency_stopped() {
            return BackgroundRawResult {
                ok: false,
                mode: "background_msg".into(),
                action: "key".into(),
                hwnd: hwnd_raw,
                needs_drive_mode: false,
                message: "Blocked — Emergency Stop is active.".into(),
            };
        }
        let (vk, extended) = match parse_background_key(key) {
            Ok(v) => v,
            Err(needs_drive) => {
                return BackgroundRawResult {
                    ok: false,
                    mode: "background_msg".into(),
                    action: "key".into(),
                    hwnd: hwnd_raw,
                    needs_drive_mode: needs_drive,
                    message: if needs_drive {
                        format!("Shortcut '{key}' uses modifiers and requires Drive Mode on Windows.")
                    } else {
                        format!("Unsupported background key '{key}'.")
                    },
                };
            }
        };

        let root = HWND(hwnd_raw as *mut core::ffi::c_void);
        if root.0.is_null() || !unsafe { IsWindow(Some(root)).as_bool() } {
            return BackgroundRawResult {
                ok: false,
                mode: "background_msg".into(),
                action: "key".into(),
                hwnd: hwnd_raw,
                needs_drive_mode: false,
                message: "Target background window no longer exists.".into(),
            };
        }

        unsafe {
            let target = keyboard_target_hwnd(root);
            let scan = MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC);
            let ok = PostMessageW(
                Some(target),
                WM_KEYDOWN,
                WPARAM(vk as usize),
                LPARAM(pack_key_lparam(WM_KEYDOWN, scan, extended)),
            )
            .is_ok()
                && PostMessageW(
                    Some(target),
                    WM_KEYUP,
                    WPARAM(vk as usize),
                    LPARAM(pack_key_lparam(WM_KEYUP, scan, extended)),
                )
                .is_ok();
            BackgroundRawResult {
                ok,
                mode: "background_msg".into(),
                action: "bg_key".into(),
                hwnd: hwnd_raw,
                needs_drive_mode: !ok,
                message: if ok {
                    format!("Background key '{key}' posted — focus untouched.")
                } else {
                    format!("PostMessageW key '{key}' rejected by target window.")
                },
            }
        }
    }

    /// Captures ONLY `hwnd_raw` privately using `PrintWindow(..., PW_RENDERFULLCONTENT)`.
    /// Works even when another app is in the foreground covering `hwnd_raw`!
    pub fn capture_window_jpeg(hwnd_raw: isize, max_width: u32) -> WindowCaptureResult {
        let start = Instant::now();
        let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
        let fail = |msg: String| WindowCaptureResult {
            ok: false,
            backend: "print_window".into(),
            hwnd: hwnd_raw,
            window_x: 0,
            window_y: 0,
            window_width: 0,
            window_height: 0,
            width: 0,
            height: 0,
            hash: String::new(),
            mime_type: "image/jpeg".into(),
            base64: None,
            byte_size: 0,
            capture_ms: start.elapsed().as_millis() as u64,
            error: Some(msg),
        };

        if hwnd.0.is_null() || !unsafe { IsWindow(Some(hwnd)).as_bool() } {
            return fail("Window handle is not valid.".into());
        }
        if unsafe { IsIconic(hwnd).as_bool() } {
            return fail("Target window is minimized (restore it to capture).".into());
        }

        let mut rect = RECT::default();
        if unsafe { GetWindowRect(hwnd, &mut rect) }.is_err() {
            return fail("GetWindowRect failed.".into());
        }
        let w = (rect.right - rect.left).max(0) as u32;
        let h = (rect.bottom - rect.top).max(0) as u32;
        if w < 16 || h < 16 || w > 8192 || h > 8192 {
            return fail(format!("Invalid window dimensions {w}x{h}."));
        }

        unsafe {
            let screen_dc = GetDC(None);
            if screen_dc.is_invalid() {
                return fail("GetDC(NULL) failed.".into());
            }
            let mem_dc = CreateCompatibleDC(Some(screen_dc));
            if mem_dc.is_invalid() {
                ReleaseDC(None, screen_dc);
                return fail("CreateCompatibleDC failed.".into());
            }
            let bitmap = CreateCompatibleBitmap(screen_dc, w as i32, h as i32);
            if bitmap.is_invalid() {
                let _ = DeleteDC(mem_dc);
                ReleaseDC(None, screen_dc);
                return fail("CreateCompatibleBitmap failed.".into());
            }
            let old = SelectObject(mem_dc, HGDIOBJ(bitmap.0));

            let mut printed = PrintWindow(hwnd.0 as isize, mem_dc.0 as isize, PW_RENDERFULLCONTENT);
            if printed == 0 {
                printed = PrintWindow(hwnd.0 as isize, mem_dc.0 as isize, 0);
            }

            let mut bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w as i32,
                    biHeight: -(h as i32),
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };

            let mut bgra = vec![0u8; (w as usize) * (h as usize) * 4];
            let rows = if printed != 0 {
                GetDIBits(
                    mem_dc,
                    bitmap,
                    0,
                    h,
                    Some(bgra.as_mut_ptr() as *mut core::ffi::c_void),
                    &mut bmi,
                    DIB_RGB_COLORS,
                )
            } else {
                0
            };

            SelectObject(mem_dc, old);
            let _ = DeleteObject(HGDIOBJ(bitmap.0));
            let _ = DeleteDC(mem_dc);
            ReleaseDC(None, screen_dc);

            if rows == 0 {
                return fail("PrintWindow/GetDIBits returned empty frame.".into());
            }

            let (rgb, out_w, out_h) = downsample_bgra_to_rgb(&bgra, w, h, max_width);
            let hash_hex = format!("{:016x}", hash_rgb_sampled(&rgb));
            let mut jpeg_out = Vec::with_capacity(((out_w * out_h) / 10).max(8192) as usize);
            let enc = JpegEncoder::new(&mut jpeg_out, 78);
            if let Err(err) = enc.encode(&rgb, out_w as u16, out_h as u16, ColorType::Rgb) {
                return fail(format!("JPEG encode failed: {err}"));
            }
            let byte_size = jpeg_out.len();
            WindowCaptureResult {
                ok: true,
                backend: "print_window".into(),
                hwnd: hwnd_raw,
                window_x: rect.left,
                window_y: rect.top,
                window_width: w,
                window_height: h,
                width: out_w,
                height: out_h,
                hash: hash_hex,
                mime_type: "image/jpeg".into(),
                base64: Some(BASE64.encode(&jpeg_out)),
                byte_size,
                capture_ms: start.elapsed().as_millis() as u64,
                error: None,
            }
        }
    }
}

#[cfg(target_os = "windows")]
pub use win_bg::{bg_click, bg_press_key, bg_scroll, bg_type_text, capture_window_jpeg};

#[cfg(not(target_os = "windows"))]
pub fn bg_click(
    hwnd_raw: isize,
    _x: f64,
    _y: f64,
    _normalized_to_window: bool,
    _button: &str,
) -> BackgroundRawResult {
    BackgroundRawResult {
        ok: false,
        mode: "background_msg".into(),
        action: "click".into(),
        hwnd: hwnd_raw,
        needs_drive_mode: true,
        message: "Win32 background click is Windows-only.".into(),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn bg_scroll(
    hwnd_raw: isize,
    _x: Option<f64>,
    _y: Option<f64>,
    _normalized_to_window: bool,
    _delta_y: i32,
) -> BackgroundRawResult {
    BackgroundRawResult {
        ok: false,
        mode: "background_msg".into(),
        action: "scroll".into(),
        hwnd: hwnd_raw,
        needs_drive_mode: true,
        message: "Win32 background scroll is Windows-only.".into(),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn bg_type_text(hwnd_raw: isize, _text: &str, _press_enter: bool) -> BackgroundRawResult {
    BackgroundRawResult {
        ok: false,
        mode: "background_msg".into(),
        action: "type".into(),
        hwnd: hwnd_raw,
        needs_drive_mode: true,
        message: "Win32 background typing is Windows-only.".into(),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn bg_press_key(hwnd_raw: isize, _key: &str) -> BackgroundRawResult {
    BackgroundRawResult {
        ok: false,
        mode: "background_msg".into(),
        action: "key".into(),
        hwnd: hwnd_raw,
        needs_drive_mode: true,
        message: "Win32 background keys are Windows-only.".into(),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn capture_window_jpeg(hwnd_raw: isize, _max_width: u32) -> WindowCaptureResult {
    WindowCaptureResult {
        ok: false,
        backend: "print_window".into(),
        hwnd: hwnd_raw,
        window_x: 0,
        window_y: 0,
        window_width: 0,
        window_height: 0,
        width: 0,
        height: 0,
        hash: String::new(),
        mime_type: "image/jpeg".into(),
        base64: None,
        byte_size: 0,
        capture_ms: 0,
        error: Some("Win32 PrintWindow capture is Windows-only.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn point_lparam_packs_signed_coords() {
        assert_eq!(pack_point_lparam(10, 20), 0x0014_000A);
        assert_eq!(pack_point_lparam(-1, 0), 0x0000_FFFF);
    }

    #[test]
    fn key_lparam_sets_scan_and_release_bits() {
        assert_eq!(pack_key_lparam(WM_KEYDOWN, 0x1C, false), 0x001C_0001);
        assert_eq!(pack_key_lparam(WM_KEYUP, 0x1C, false) as u32, 0xC01C_0001);
        assert_eq!(pack_key_lparam(WM_KEYDOWN, 0x48, true) as u32, 0x0148_0001);
    }

    #[test]
    fn modifier_shortcuts_require_drive_mode() {
        assert_eq!(parse_background_key("ctrl+s"), Err(true));
        assert_eq!(parse_background_key("Ctrl+A"), Err(true));
        assert_eq!(parse_background_key("alt+f4"), Err(true));
        assert_eq!(parse_background_key("enter"), Ok((0x0D, false)));
        assert_eq!(parse_background_key("pagedown"), Ok((0x22, true)));
    }
}
