use serde::Serialize;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::os_control::safety;

#[derive(Debug, Clone, Serialize)]
pub struct DriveActionResult {
    pub ok: bool,
    pub action: String,
    pub aborted_by_user: bool,
    pub emergency_stopped: bool,
    pub message: String,
}

#[cfg(target_os = "windows")]
fn get_cursor_xy() -> (i32, i32) {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
    let mut pt = POINT::default();
    unsafe {
        let _ = GetCursorPos(&mut pt);
    }
    (pt.x, pt.y)
}

#[cfg(target_os = "windows")]
fn screen_virtual_metrics() -> (i32, i32, i32, i32) {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
        SM_YVIRTUALSCREEN,
    };
    unsafe {
        let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1);
        let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1);
        (vx, vy, vw, vh)
    }
}

#[cfg(target_os = "windows")]
pub fn resolve_normalized_primary_xy(norm_x: f64, norm_y: f64) -> (i32, i32) {
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};
    unsafe {
        let sw = GetSystemMetrics(SM_CXSCREEN).max(1) as f64;
        let sh = GetSystemMetrics(SM_CYSCREEN).max(1) as f64;
        let cx = ((norm_x.clamp(0.0, 1000.0) / 1000.0) * sw).round() as i32;
        let cy = ((norm_y.clamp(0.0, 1000.0) / 1000.0) * sh).round() as i32;
        (cx, cy)
    }
}

#[cfg(not(target_os = "windows"))]
pub fn resolve_normalized_primary_xy(norm_x: f64, norm_y: f64) -> (i32, i32) {
    (norm_x.round() as i32, norm_y.round() as i32)
}

#[cfg(target_os = "windows")]
fn send_mouse_abs_move(x: i32, y: i32) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_MOVE,
        MOUSEEVENTF_VIRTUALDESK, MOUSEINPUT,
    };

    let (vx, vy, vw, vh) = screen_virtual_metrics();
    let nx = (((x - vx) as f64 / (vw - 1).max(1) as f64) * 65535.0)
        .clamp(0.0, 65535.0)
        .round() as i32;
    let ny = (((y - vy) as f64 / (vh - 1).max(1) as f64) * 65535.0)
        .clamp(0.0, 65535.0)
        .round() as i32;

    let input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: nx,
                dy: ny,
                mouseData: 0,
                dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    unsafe {
        SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
    }
}

#[cfg(target_os = "windows")]
fn send_mouse_button(button: &str) {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
        MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEINPUT,
    };

    let (down_flag, up_flag, repeat) = match button {
        "right" => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, 1),
        "double" => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, 2),
        _ => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, 1),
    };

    for i in 0..repeat {
        let down = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    mouseData: 0,
                    dwFlags: down_flag,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        let up = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    mouseData: 0,
                    dwFlags: up_flag,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        unsafe {
            SendInput(&[down, up], std::mem::size_of::<INPUT>() as i32);
        }
        if i + 1 < repeat {
            std::thread::sleep(Duration::from_millis(45));
        }
    }
}

/// Smoothly moves the OS cursor to `(target_x, target_y)` using Rico's configured speed
/// (`Deliberate / Balanced / Fast / Turbo`), syncing Rico's branded virtual cursor on
/// `overlay-canvas`, and immediately yielding if the user physically moves their mouse
/// (> 26 px deviation) or triggers `Esc Esc`.
pub fn drive_move_and_click<R: Runtime>(
    app: &AppHandle<R>,
    target_x: i32,
    target_y: i32,
    button: &str,
    click: bool,
    label: Option<&str>,
) -> DriveActionResult {
    if safety::is_emergency_stopped() {
        return DriveActionResult {
            ok: false,
            action: "drive_click".into(),
            aborted_by_user: false,
            emergency_stopped: true,
            message: "Blocked — Emergency Stop is active.".into(),
        };
    }

    #[cfg(target_os = "windows")]
    {
        let speed = safety::get_cursor_speed();
        let steps = speed.move_steps().max(1);
        let total_ms = speed.move_duration_ms();
        let step_ms = (total_ms / steps as u64).max(6);
        let overlay_scale = app
            .primary_monitor()
            .ok()
            .flatten()
            .map(|m| m.scale_factor().max(0.5))
            .unwrap_or(1.0);

        let _ = app.emit(
            "rico://overlay-draw",
            serde_json::json!({
                "type": "drive_status",
                "active": true,
                "mode": "drive",
                "label": label.unwrap_or("Rico Drive Mode · Move mouse to take over · Esc Esc to stop")
            }),
        );

        let (start_x, start_y) = get_cursor_xy();
        let mut expected_x = start_x;
        let mut expected_y = start_y;

        for step in 1..=steps {
            if safety::is_emergency_stopped() {
                return DriveActionResult {
                    ok: false,
                    action: "drive_click".into(),
                    aborted_by_user: false,
                    emergency_stopped: true,
                    message: "Halted by Emergency Stop (Esc Esc).".into(),
                };
            }
            if safety::detect_user_abort_key() {
                safety::mark_user_takeover(app, "keyboard/mouse input");
                return DriveActionResult {
                    ok: false,
                    action: "drive_click".into(),
                    aborted_by_user: true,
                    emergency_stopped: false,
                    message: "Yielded control — user pressed a key or mouse button.".into(),
                };
            }

            let (actual_x, actual_y) = get_cursor_xy();
            let drift = ((actual_x - expected_x).abs()).max((actual_y - expected_y).abs());
            if step > 1 && drift > 28 {
                safety::mark_user_takeover(app, "mouse moved");
                return DriveActionResult {
                    ok: false,
                    action: "drive_click".into(),
                    aborted_by_user: true,
                    emergency_stopped: false,
                    message: "Yielded control immediately — you moved your mouse.".into(),
                };
            }

            // Smooth cubic ease-out
            let t = step as f64 / steps as f64;
            let ease = 1.0 - (1.0 - t).powi(3);
            let next_x = (start_x as f64 + (target_x - start_x) as f64 * ease).round() as i32;
            let next_y = (start_y as f64 + (target_y - start_y) as f64 * ease).round() as i32;

            send_mouse_abs_move(next_x, next_y);
            expected_x = next_x;
            expected_y = next_y;

            let _ = app.emit(
                "rico://overlay-draw",
                serde_json::json!({
                    "type": "cursor_move",
                    "x": (next_x as f64 / overlay_scale).round() as i32,
                    "y": (next_y as f64 / overlay_scale).round() as i32,
                    "label": label.unwrap_or("Rico"),
                    "state": "moving",
                    "speedMs": step_ms + 30
                }),
            );

            std::thread::sleep(Duration::from_millis(step_ms));
        }

        if click {
            if safety::is_emergency_stopped() {
                return DriveActionResult {
                    ok: false,
                    action: "drive_click".into(),
                    aborted_by_user: false,
                    emergency_stopped: true,
                    message: "Halted before click by Emergency Stop.".into(),
                };
            }
            let _ = app.emit(
                "rico://overlay-draw",
                serde_json::json!({
                    "type": "click_ripple",
                    "x": (target_x as f64 / overlay_scale).round() as i32,
                    "y": (target_y as f64 / overlay_scale).round() as i32,
                    "button": button,
                    "color": "blue"
                }),
            );
            send_mouse_button(button);
        }

        let _ = app.emit(
            "rico://overlay-draw",
            serde_json::json!({ "type": "drive_status", "active": false }),
        );

        DriveActionResult {
            ok: true,
            action: if click { "drive_click" } else { "drive_move" }.into(),
            aborted_by_user: false,
            emergency_stopped: false,
            message: format!(
                "{} at ({target_x}, {target_y}) [{}]",
                if click { "Clicked" } else { "Moved" },
                speed.as_str()
            ),
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, target_x, target_y, button, click, label);
        DriveActionResult {
            ok: false,
            action: "drive_click".into(),
            aborted_by_user: false,
            emergency_stopped: false,
            message: "Native Drive Mode SendInput is implemented for Windows; Linux X11/Wayland support is next.".into(),
        }
    }
}

/// Types arbitrary Unicode text via Windows `SendInput` (`KEYEVENTF_UNICODE`), checking
/// `Esc Esc` emergency stop between characters so it halts instantaneously if needed.
pub fn drive_type_text<R: Runtime>(app: &AppHandle<R>, text: &str) -> DriveActionResult {
    if safety::is_emergency_stopped() {
        return DriveActionResult {
            ok: false,
            action: "drive_type".into(),
            aborted_by_user: false,
            emergency_stopped: true,
            message: "Blocked — Emergency Stop is active.".into(),
        };
    }

    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP,
            KEYEVENTF_UNICODE, VIRTUAL_KEY, VK_RETURN,
        };

        let speed = safety::get_cursor_speed();
        let char_delay_ms = match speed {
            safety::CursorSpeed::Deliberate => 16,
            safety::CursorSpeed::Balanced => 6,
            safety::CursorSpeed::Fast => 2,
            safety::CursorSpeed::Turbo => 0,
        };

        for ch in text.chars() {
            if safety::is_emergency_stopped() {
                return DriveActionResult {
                    ok: false,
                    action: "drive_type".into(),
                    aborted_by_user: false,
                    emergency_stopped: true,
                    message: "Typing halted by Emergency Stop (Esc Esc).".into(),
                };
            }

            if ch == '\n' {
                let down = INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: VK_RETURN,
                            wScan: 0,
                            dwFlags: Default::default(),
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                };
                let up = INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: VK_RETURN,
                            wScan: 0,
                            dwFlags: KEYEVENTF_KEYUP,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                };
                unsafe {
                    SendInput(&[down, up], std::mem::size_of::<INPUT>() as i32);
                }
                continue;
            }

            let mut utf16 = [0u16; 2];
            for &unit in ch.encode_utf16(&mut utf16).iter() {
                let down = INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: VIRTUAL_KEY(0),
                            wScan: unit,
                            dwFlags: KEYEVENTF_UNICODE,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                };
                let up = INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: VIRTUAL_KEY(0),
                            wScan: unit,
                            dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                };
                unsafe {
                    SendInput(&[down, up], std::mem::size_of::<INPUT>() as i32);
                }
            }

            if char_delay_ms > 0 {
                std::thread::sleep(Duration::from_millis(char_delay_ms));
            }
        }

        let _ = app;
        DriveActionResult {
            ok: true,
            action: "drive_type".into(),
            aborted_by_user: false,
            emergency_stopped: false,
            message: format!("Typed {} characters.", text.chars().count()),
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, text);
        DriveActionResult {
            ok: false,
            action: "drive_type".into(),
            aborted_by_user: false,
            emergency_stopped: false,
            message: "Native Drive Mode typing is implemented for Windows.".into(),
        }
    }
}

#[cfg(target_os = "windows")]
fn parse_vk(token: &str) -> Option<u16> {
    use windows::Win32::UI::Input::KeyboardAndMouse::*;
    let clean = token.trim().to_ascii_lowercase();
    let vk: u16 = match clean.as_str() {
        "ctrl" | "control" => VK_CONTROL.0,
        "shift" => VK_SHIFT.0,
        "alt" => VK_MENU.0,
        "win" | "meta" | "super" => VK_LWIN.0,
        "enter" | "return" => VK_RETURN.0,
        "tab" => VK_TAB.0,
        "esc" | "escape" => VK_ESCAPE.0,
        "space" => VK_SPACE.0,
        "backspace" | "back" => VK_BACK.0,
        "delete" | "del" => VK_DELETE.0,
        "up" | "arrowup" => VK_UP.0,
        "down" | "arrowdown" => VK_DOWN.0,
        "left" | "arrowleft" => VK_LEFT.0,
        "right" | "arrowright" => VK_RIGHT.0,
        "home" => VK_HOME.0,
        "end" => VK_END.0,
        "pageup" => VK_PRIOR.0,
        "pagedown" => VK_NEXT.0,
        "f1" => VK_F1.0,
        "f2" => VK_F2.0,
        "f3" => VK_F3.0,
        "f4" => VK_F4.0,
        "f5" => VK_F5.0,
        "f6" => VK_F6.0,
        "f7" => VK_F7.0,
        "f8" => VK_F8.0,
        "f9" => VK_F9.0,
        "f10" => VK_F10.0,
        "f11" => VK_F11.0,
        "f12" => VK_F12.0,
        "=" | "+" | "plus" | "equals" => VK_OEM_PLUS.0,
        "-" | "minus" => VK_OEM_MINUS.0,
        "/" | "slash" => VK_OEM_2.0,
        "." | "period" => VK_OEM_PERIOD.0,
        "," | "comma" => VK_OEM_COMMA.0,
        s if s.len() == 1 => {
            let b = s.as_bytes()[0];
            if b.is_ascii_alphanumeric() {
                b.to_ascii_uppercase() as u16
            } else {
                return None;
            }
        }
        _ => return None,
    };
    Some(vk)
}

/// Sends a keyboard shortcut combo like `"Ctrl+L"`, `"Ctrl+F"`, `"Enter"`, `"Alt+Tab"`.
pub fn drive_hotkey(combo: &str) -> DriveActionResult {
    if safety::is_emergency_stopped() {
        return DriveActionResult {
            ok: false,
            action: "drive_hotkey".into(),
            aborted_by_user: false,
            emergency_stopped: true,
            message: "Blocked — Emergency Stop is active.".into(),
        };
    }

    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY,
        };

        let keys: Vec<u16> = combo
            .split('+')
            .filter_map(parse_vk)
            .collect();

        if keys.is_empty() {
            return DriveActionResult {
                ok: false,
                action: "drive_hotkey".into(),
                aborted_by_user: false,
                emergency_stopped: false,
                message: format!("Unrecognized hotkey combo '{combo}'."),
            };
        }

        let mut inputs: Vec<INPUT> = Vec::with_capacity(keys.len() * 2);
        for &vk in &keys {
            inputs.push(INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(vk),
                        wScan: 0,
                        dwFlags: Default::default(),
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            });
        }
        for &vk in keys.iter().rev() {
            inputs.push(INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(vk),
                        wScan: 0,
                        dwFlags: KEYEVENTF_KEYUP,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            });
        }

        unsafe {
            SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
        }

        DriveActionResult {
            ok: true,
            action: "drive_hotkey".into(),
            aborted_by_user: false,
            emergency_stopped: false,
            message: format!("Pressed {combo}."),
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = combo;
        DriveActionResult {
            ok: false,
            action: "drive_hotkey".into(),
            aborted_by_user: false,
            emergency_stopped: false,
            message: "Native Drive Mode hotkeys are implemented for Windows.".into(),
        }
    }
}

/// Scrolls the mouse wheel vertically (negative = scroll down, positive = scroll up).
pub fn drive_scroll(delta_y: i32) -> DriveActionResult {
    if safety::is_emergency_stopped() {
        return DriveActionResult {
            ok: false,
            action: "drive_scroll".into(),
            aborted_by_user: false,
            emergency_stopped: true,
            message: "Blocked — Emergency Stop is active.".into(),
        };
    }

    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_WHEEL, MOUSEINPUT,
        };

        let input = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    mouseData: delta_y as u32,
                    dwFlags: MOUSEEVENTF_WHEEL,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        unsafe {
            SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
        }

        DriveActionResult {
            ok: true,
            action: "drive_scroll".into(),
            aborted_by_user: false,
            emergency_stopped: false,
            message: format!("Scrolled by {delta_y}."),
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = delta_y;
        DriveActionResult {
            ok: false,
            action: "drive_scroll".into(),
            aborted_by_user: false,
            emergency_stopped: false,
            message: "Native Drive Mode scroll is implemented for Windows.".into(),
        }
    }
}
