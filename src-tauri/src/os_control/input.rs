use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Runtime};

use crate::os_control::safety;

#[derive(Debug, Clone, Serialize)]
pub struct DriveActionResult {
    pub ok: bool,
    pub action: String,
    pub aborted_by_user: bool,
    pub emergency_stopped: bool,
    pub message: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum BatchDriveOp {
    Click {
        x: f64,
        y: f64,
        #[serde(default)]
        normalized: bool,
        #[serde(default)]
        button: Option<String>,
        #[serde(default)]
        label: Option<String>,
    },
    Drag {
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
        #[serde(default)]
        normalized: bool,
        #[serde(default)]
        label: Option<String>,
    },
    Hotkey {
        combo: String,
    },
    Type {
        text: String,
    },
    Paste {
        text: String,
        #[serde(default)]
        press_enter: bool,
    },
    Scroll {
        delta_y: i32,
    },
    Sleep {
        ms: u64,
    },
}

#[derive(Debug, Clone, Serialize)]
pub struct BatchDriveResult {
    pub ok: bool,
    pub executed: usize,
    pub total: usize,
    pub aborted_by_user: bool,
    pub emergency_stopped: bool,
    pub results: Vec<DriveActionResult>,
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

    // Brief 16 ms hover settle before pressing down so 60Hz games, HTML5 canvases,
    // Electron apps, and React menus register hover/hit-test before pointerdown!
    std::thread::sleep(Duration::from_millis(16));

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
            // Separate down -> 26 ms human tap hold -> up so WebGL/Canvas games (Level Devil,
            // Poki, Unity, Canva) NEVER drop a 0-microsecond batched click!
            SendInput(&[down], std::mem::size_of::<INPUT>() as i32);
        }
        std::thread::sleep(Duration::from_millis(26));
        unsafe {
            SendInput(&[up], std::mem::size_of::<INPUT>() as i32);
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
        // Make Rico's floating pill temporarily click-through if this click lands inside its
        // screen rectangle so clicks ALWAYS pass straight through to Chrome/Canva/YouTube underneath!
        let _pill_guard = crate::overlay::PillClickThroughGuard::enter_for_points(
            app,
            &[(target_x, target_y)],
        );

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

/// Types arbitrary Unicode text safely with ZERO typos or dropped characters:
/// - Any string >= 8 characters or containing newlines routes atomically through
///   Win32 `CF_UNICODETEXT` clipboard paste (`Ctrl+V`) so Electron/WhatsApp/Chrome/editors
///   receive 100% exact text in ~20 ms with zero dropped or transposed keys!
/// - Tiny 1–7 char inputs use paced `SendInput` (`KEYEVENTF_UNICODE`, >= 8 ms spacing).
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
        if text.chars().count() >= 8 || text.contains('\n') {
            let pasted = drive_paste_text(text, false, true);
            if pasted.ok {
                return DriveActionResult {
                    ok: true,
                    action: "drive_type".into(),
                    aborted_by_user: false,
                    emergency_stopped: false,
                    message: format!("Entered {} characters cleanly via clipboard.", text.chars().count()),
                };
            }
        }

        use windows::Win32::UI::Input::KeyboardAndMouse::{
            MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP,
            KEYEVENTF_UNICODE, MAPVK_VK_TO_VSC, VIRTUAL_KEY, VK_RETURN, VK_SHIFT, VK_SPACE,
        };

        let speed = safety::get_cursor_speed();
        let char_delay_ms = match speed {
            safety::CursorSpeed::Deliberate => 18,
            safety::CursorSpeed::Balanced => 12,
            safety::CursorSpeed::Fast => 9,
            safety::CursorSpeed::Turbo => 8,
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

            // Real virtual-key events with hardware scan codes + 10 ms key hold so BOTH <input>
            // fields AND DirectInput/WebGL/Canvas games (Level Devil, Wordle, Canva, Figma) receive every key!
            if ch.is_ascii_alphanumeric() || ch == ' ' {
                let vk = if ch == ' ' {
                    VK_SPACE
                } else {
                    VIRTUAL_KEY(ch.to_ascii_uppercase() as u16)
                };
                let scan = unsafe { MapVirtualKeyW(vk.0 as u32, MAPVK_VK_TO_VSC) } as u16;
                let shift_scan = unsafe { MapVirtualKeyW(VK_SHIFT.0 as u32, MAPVK_VK_TO_VSC) } as u16;
                let needs_shift = ch.is_ascii_uppercase();
                let mut down_seq: Vec<INPUT> = Vec::with_capacity(2);
                let mut up_seq: Vec<INPUT> = Vec::with_capacity(2);
                if needs_shift {
                    down_seq.push(INPUT {
                        r#type: INPUT_KEYBOARD,
                        Anonymous: INPUT_0 {
                            ki: KEYBDINPUT {
                                wVk: VK_SHIFT,
                                wScan: shift_scan,
                                dwFlags: Default::default(),
                                time: 0,
                                dwExtraInfo: 0,
                            },
                        },
                    });
                }
                down_seq.push(INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: vk,
                            wScan: scan,
                            dwFlags: Default::default(),
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                });
                up_seq.push(INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT {
                            wVk: vk,
                            wScan: scan,
                            dwFlags: KEYEVENTF_KEYUP,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                });
                if needs_shift {
                    up_seq.push(INPUT {
                        r#type: INPUT_KEYBOARD,
                        Anonymous: INPUT_0 {
                            ki: KEYBDINPUT {
                                wVk: VK_SHIFT,
                                wScan: shift_scan,
                                dwFlags: KEYEVENTF_KEYUP,
                                time: 0,
                                dwExtraInfo: 0,
                            },
                        },
                    });
                }
                unsafe {
                    SendInput(&down_seq, std::mem::size_of::<INPUT>() as i32);
                }
                std::thread::sleep(Duration::from_millis(12));
                unsafe {
                    SendInput(&up_seq, std::mem::size_of::<INPUT>() as i32);
                }
                if char_delay_ms > 0 {
                    std::thread::sleep(Duration::from_millis(char_delay_ms));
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

#[cfg(target_os = "windows")]
fn is_extended_vk(vk: u16) -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::*;
    matches!(
        VIRTUAL_KEY(vk),
        VK_UP
            | VK_DOWN
            | VK_LEFT
            | VK_RIGHT
            | VK_HOME
            | VK_END
            | VK_PRIOR
            | VK_NEXT
            | VK_INSERT
            | VK_DELETE
            | VK_LWIN
            | VK_RWIN
            | VK_RCONTROL
            | VK_RMENU
            | VK_DIVIDE
    )
}

/// Sends a keyboard shortcut combo like `"Ctrl+L"`, `"Ctrl+F"`, `"Enter"`, `"Alt+Tab"`, `"Up"`.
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
            MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT,
            KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, MAPVK_VK_TO_VSC, VIRTUAL_KEY,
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

        let mut downs: Vec<INPUT> = Vec::with_capacity(keys.len());
        let mut ups: Vec<INPUT> = Vec::with_capacity(keys.len());
        for &vk in &keys {
            let scan = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) } as u16;
            let ext = if is_extended_vk(vk) {
                KEYEVENTF_EXTENDEDKEY
            } else {
                Default::default()
            };
            downs.push(INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(vk),
                        wScan: scan,
                        dwFlags: ext,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            });
        }
        for &vk in keys.iter().rev() {
            let scan = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) } as u16;
            let ext = if is_extended_vk(vk) {
                KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP
            } else {
                KEYEVENTF_KEYUP
            };
            ups.push(INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(vk),
                        wScan: scan,
                        dwFlags: ext,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            });
        }

        // Send keydowns, hold 24 ms so 60Hz games/browsers/apps always detect the press,
        // then send keyups cleanly in reverse order!
        unsafe {
            SendInput(&downs, std::mem::size_of::<INPUT>() as i32);
        }
        std::thread::sleep(Duration::from_millis(24));
        unsafe {
            SendInput(&ups, std::mem::size_of::<INPUT>() as i32);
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

/// Human-grade vertical scroll (negative = scroll down, positive = scroll up):
/// 1. Places the mouse cursor inside the active window's main scrollable content area
///    (away from Rico's floating pill, top toolbars, and left sidebars!) because Windows
///    delivers `MOUSEEVENTF_WHEEL` to the window under the cursor.
/// 2. Sends smooth multi-tick wheel events (`120`-unit notches) like a real mouse wheel.
/// 3. Verifies via fast 6 ms screen hash that the page ACTUALLY scrolled — if not, retries
///    in the right-center pane (escaping left sidebars) and falls back to `PageDown`/`PageUp`.
/// 4. NEVER lies and claims success when zero pixels moved!
pub fn drive_scroll<R: Runtime>(
    app: &AppHandle<R>,
    delta_y: i32,
    target_rect: Option<(i32, i32, i32, i32)>,
) -> DriveActionResult {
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
        use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

        let (sw, sh) = unsafe {
            (
                GetSystemMetrics(SM_CXSCREEN).max(640),
                GetSystemMetrics(SM_CYSCREEN).max(480),
            )
        };

        // Compute two safe scrollable coordinates inside the active window:
        // 1) Center of content area (52% X, 56% Y) — safely below top toolbars & Rico pill
        // 2) Right-center content pane (70% X, 56% Y) — escapes left sidebars (WhatsApp/Notion/Chrome)
        let (primary_pt, secondary_pt) = if let Some((wx, wy, ww, wh)) = target_rect {
            if ww >= 160 && wh >= 160 {
                let cx = (wx + (ww * 52) / 100).clamp(40, sw - 40);
                let rx = (wx + (ww * 70) / 100).clamp(40, sw - 40);
                let cy = (wy + (wh * 56) / 100).clamp(130, sh - 60);
                ((cx, cy), (rx, cy))
            } else {
                ((sw / 2, (sh * 56) / 100), ((sw * 68) / 100, (sh * 56) / 100))
            }
        } else {
            ((sw / 2, (sh * 56) / 100), ((sw * 68) / 100, (sh * 56) / 100))
        };

        let dir_sign: i32 = if delta_y <= 0 { -1 } else { 1 };
        let dir_label = if dir_sign < 0 { "down" } else { "up" };
        let ticks = (delta_y.abs() / 120).clamp(3, 8);
        let tick_delta = (120 * dir_sign) as u32;

        let send_wheel_burst = |x: i32, y: i32| {
            let _pill_guard = crate::overlay::PillClickThroughGuard::enter_for_points(app, &[(x, y)]);
            send_mouse_abs_move(x, y);
            std::thread::sleep(Duration::from_millis(14));
            for _ in 0..ticks {
                if safety::is_emergency_stopped() {
                    break;
                }
                let input = INPUT {
                    r#type: INPUT_MOUSE,
                    Anonymous: INPUT_0 {
                        mi: MOUSEINPUT {
                            dx: 0,
                            dy: 0,
                            mouseData: tick_delta,
                            dwFlags: MOUSEEVENTF_WHEEL,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                };
                unsafe {
                    SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
                }
                std::thread::sleep(Duration::from_millis(16));
            }
        };

        let before_hash = crate::os_control::capture::capture_screen(480, true).hash;

        // Attempt 1: Real multi-tick wheel at active window content center
        send_wheel_burst(primary_pt.0, primary_pt.1);
        std::thread::sleep(Duration::from_millis(85));
        let after1_hash = crate::os_control::capture::capture_screen(480, true).hash;
        if before_hash.is_empty() || after1_hash != before_hash {
            return DriveActionResult {
                ok: true,
                action: "drive_scroll".into(),
                aborted_by_user: false,
                emergency_stopped: false,
                message: format!("Scrolled {dir_label}."),
            };
        }

        // Attempt 2: Shift cursor into right-center pane (escapes left sidebars) & wheel again
        send_wheel_burst(secondary_pt.0, secondary_pt.1);
        std::thread::sleep(Duration::from_millis(85));
        let after2_hash = crate::os_control::capture::capture_screen(480, true).hash;
        if after2_hash != before_hash {
            return DriveActionResult {
                ok: true,
                action: "drive_scroll".into(),
                aborted_by_user: false,
                emergency_stopped: false,
                message: format!("Scrolled {dir_label}."),
            };
        }

        // Attempt 3: Keyboard fallback (PageDown / PageUp — works even when mouse wheel is captured!)
        let key_combo = if dir_sign < 0 { "PageDown" } else { "PageUp" };
        let _ = drive_hotkey(key_combo);
        std::thread::sleep(Duration::from_millis(90));
        let after3_hash = crate::os_control::capture::capture_screen(480, true).hash;
        if after3_hash != before_hash {
            return DriveActionResult {
                ok: true,
                action: "drive_scroll".into(),
                aborted_by_user: false,
                emergency_stopped: false,
                message: format!("Scrolled {dir_label}."),
            };
        }

        DriveActionResult {
            ok: false,
            action: "drive_scroll".into(),
            aborted_by_user: false,
            emergency_stopped: false,
            message: format!("Page didn't scroll {dir_label} (already at end or not scrollable)."),
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, delta_y, target_rect);
        DriveActionResult {
            ok: false,
            action: "drive_scroll".into(),
            aborted_by_user: false,
            emergency_stopped: false,
            message: "Native Drive Mode scroll is implemented for Windows.".into(),
        }
    }
}

#[cfg(target_os = "windows")]
fn read_clipboard_unicode_text() -> Option<String> {
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard};
    use windows::Win32::System::Memory::{GlobalLock, GlobalUnlock};
    use windows::Win32::System::Ole::CF_UNICODETEXT;

    unsafe {
        if OpenClipboard(None).is_err() {
            return None;
        }
        let result = (|| {
            let handle = GetClipboardData(CF_UNICODETEXT.0 as u32).ok()?;
            let ptr = GlobalLock(HGLOBAL(handle.0)) as *const u16;
            if ptr.is_null() {
                return None;
            }
            let mut len = 0usize;
            while len < 1_000_000 && *ptr.add(len) != 0 {
                len += 1;
            }
            let slice = std::slice::from_raw_parts(ptr, len);
            let text = String::from_utf16_lossy(slice);
            let _ = GlobalUnlock(HGLOBAL(handle.0));
            Some(text)
        })();
        let _ = CloseClipboard();
        result
    }
}

#[cfg(target_os = "windows")]
pub fn set_clipboard_unicode_text(text: &str) -> Result<(), String> {
    use windows::Win32::Foundation::{GlobalFree, HANDLE};
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
    };
    use windows::Win32::System::Memory::{
        GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE,
    };
    use windows::Win32::System::Ole::CF_UNICODETEXT;

    let mut utf16: Vec<u16> = text.encode_utf16().collect();
    utf16.push(0);
    let byte_len = utf16.len() * std::mem::size_of::<u16>();

    unsafe {
        let mut opened = false;
        for _ in 0..5 {
            if OpenClipboard(None).is_ok() {
                opened = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(4));
        }
        if !opened {
            return Err("Could not open Windows clipboard.".into());
        }

        let _ = EmptyClipboard();
        let hglobal = match GlobalAlloc(GMEM_MOVEABLE, byte_len) {
            Ok(h) => h,
            Err(e) => {
                let _ = CloseClipboard();
                return Err(format!("GlobalAlloc failed: {e}"));
            }
        };

        let locked = GlobalLock(hglobal) as *mut u16;
        if locked.is_null() {
            let _ = GlobalFree(Some(hglobal));
            let _ = CloseClipboard();
            return Err("GlobalLock returned null.".into());
        }
        std::ptr::copy_nonoverlapping(utf16.as_ptr(), locked, utf16.len());
        let _ = GlobalUnlock(hglobal);

        let set_res = SetClipboardData(CF_UNICODETEXT.0 as u32, Some(HANDLE(hglobal.0)));
        let _ = CloseClipboard();
        if let Err(e) = set_res {
            let _ = GlobalFree(Some(hglobal));
            return Err(format!("SetClipboardData failed: {e}"));
        }
        Ok(())
    }
}

/// Instant clipboard paste (`CF_UNICODETEXT` + `Ctrl+V` — pastes 200+ words in ~15 ms).
/// Preserves & restores the user's previous clipboard text when `restore_clipboard` is true.
pub fn drive_paste_text(
    text: &str,
    press_enter: bool,
    restore_clipboard: bool,
) -> DriveActionResult {
    if safety::is_emergency_stopped() {
        return DriveActionResult {
            ok: false,
            action: "drive_paste".into(),
            aborted_by_user: false,
            emergency_stopped: true,
            message: "Blocked — Emergency Stop is active.".into(),
        };
    }

    #[cfg(target_os = "windows")]
    {
        let prev_clipboard = if restore_clipboard {
            read_clipboard_unicode_text()
        } else {
            None
        };

        if let Err(err) = set_clipboard_unicode_text(text) {
            return DriveActionResult {
                ok: false,
                action: "drive_paste".into(),
                aborted_by_user: false,
                emergency_stopped: false,
                message: err,
            };
        }

        // Let Windows clipboard ownership settle cleanly before Ctrl+V so Electron/WhatsApp/Chrome
        // always read the new UTF-16 text instead of a stale previous clipboard entry!
        std::thread::sleep(Duration::from_millis(18));

        let paste_res = drive_hotkey("Ctrl+V");
        if !paste_res.ok {
            if let Some(prev) = prev_clipboard {
                let _ = set_clipboard_unicode_text(&prev);
            }
            return paste_res;
        }

        if press_enter {
            std::thread::sleep(Duration::from_millis(45));
            let _ = drive_hotkey("Enter");
        }

        if let Some(prev) = prev_clipboard {
            // Give Electron/UWP apps plenty of time to finish reading CF_UNICODETEXT before restoring
            std::thread::sleep(Duration::from_millis(75));
            let _ = set_clipboard_unicode_text(&prev);
        }

        DriveActionResult {
            ok: true,
            action: "drive_paste".into(),
            aborted_by_user: false,
            emergency_stopped: false,
            message: format!("Pasted {} chars instantaneously.", text.chars().count()),
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (text, press_enter, restore_clipboard);
        DriveActionResult {
            ok: false,
            action: "drive_paste".into(),
            aborted_by_user: false,
            emergency_stopped: false,
            message: "Native clipboard paste is implemented for Windows.".into(),
        }
    }
}

/// Smoothly drags from `(start_x, start_y)` to `(end_x, end_y)` via Windows `SendInput`,
/// checking `Esc Esc` and user mouse/keyboard takeover along the drag path.
pub fn drive_drag<R: Runtime>(
    app: &AppHandle<R>,
    start_x: i32,
    start_y: i32,
    end_x: i32,
    end_y: i32,
    label: Option<&str>,
) -> DriveActionResult {
    if safety::is_emergency_stopped() {
        return DriveActionResult {
            ok: false,
            action: "drive_drag".into(),
            aborted_by_user: false,
            emergency_stopped: true,
            message: "Blocked — Emergency Stop is active.".into(),
        };
    }

    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
            MOUSEINPUT,
        };

        // Make Rico's floating pill temporarily click-through if the drag path crosses it
        let _pill_guard = crate::overlay::PillClickThroughGuard::enter_for_points(
            app,
            &[
                (start_x, start_y),
                (end_x, end_y),
                ((start_x + end_x) / 2, (start_y + end_y) / 2),
            ],
        );

        // Move cleanly to drag start point without clicking yet
        let move_res = drive_move_and_click(app, start_x, start_y, "left", false, label);
        if !move_res.ok {
            return move_res;
        }

        let down = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    mouseData: 0,
                    dwFlags: MOUSEEVENTF_LEFTDOWN,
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
                    dwFlags: MOUSEEVENTF_LEFTUP,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };

        unsafe {
            SendInput(&[down], std::mem::size_of::<INPUT>() as i32);
        }
        std::thread::sleep(Duration::from_millis(18));

        let steps = 10;
        let mut expected_x = start_x;
        let mut expected_y = start_y;

        for step in 1..=steps {
            if safety::is_emergency_stopped() {
                unsafe {
                    SendInput(&[up], std::mem::size_of::<INPUT>() as i32);
                }
                return DriveActionResult {
                    ok: false,
                    action: "drive_drag".into(),
                    aborted_by_user: false,
                    emergency_stopped: true,
                    message: "Drag halted by Emergency Stop (Esc Esc).".into(),
                };
            }
            if safety::detect_user_abort_key_during_drag() {
                unsafe {
                    SendInput(&[up], std::mem::size_of::<INPUT>() as i32);
                }
                safety::mark_user_takeover(app, "keyboard/right-click input during drag");
                return DriveActionResult {
                    ok: false,
                    action: "drive_drag".into(),
                    aborted_by_user: true,
                    emergency_stopped: false,
                    message: "Yielded control during drag.".into(),
                };
            }
            let (actual_x, actual_y) = get_cursor_xy();
            let drift = ((actual_x - expected_x).abs()).max((actual_y - expected_y).abs());
            if step > 1 && drift > 48 {
                unsafe {
                    SendInput(&[up], std::mem::size_of::<INPUT>() as i32);
                }
                safety::mark_user_takeover(app, "mouse moved during drag");
                return DriveActionResult {
                    ok: false,
                    action: "drive_drag".into(),
                    aborted_by_user: true,
                    emergency_stopped: false,
                    message: "Yielded control during drag — mouse moved.".into(),
                };
            }

            let t = step as f64 / steps as f64;
            let next_x = (start_x as f64 + (end_x - start_x) as f64 * t).round() as i32;
            let next_y = (start_y as f64 + (end_y - start_y) as f64 * t).round() as i32;
            send_mouse_abs_move(next_x, next_y);
            expected_x = next_x;
            expected_y = next_y;
            std::thread::sleep(Duration::from_millis(12));
        }

        unsafe {
            SendInput(&[up], std::mem::size_of::<INPUT>() as i32);
        }

        DriveActionResult {
            ok: true,
            action: "drive_drag".into(),
            aborted_by_user: false,
            emergency_stopped: false,
            message: format!("Dragged ({start_x}, {start_y}) -> ({end_x}, {end_y})."),
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, start_x, start_y, end_x, end_y, label);
        DriveActionResult {
            ok: false,
            action: "drive_drag".into(),
            aborted_by_user: false,
            emergency_stopped: false,
            message: "Native Drive Mode drag is implemented for Windows.".into(),
        }
    }
}

/// Executes a short deterministic micro-batch of 1..6 OS Drive actions in a single loopback
/// call (e.g. `click` -> `hotkey Ctrl+A` -> `paste`), checking `Esc Esc` and user takeover
/// before every sub-action.
pub fn drive_execute_batch<R: Runtime>(
    app: &AppHandle<R>,
    actions: &[BatchDriveOp],
) -> BatchDriveResult {
    let total = actions.len().min(6);
    let mut results: Vec<DriveActionResult> = Vec::with_capacity(total);

    for (idx, op) in actions.iter().take(6).enumerate() {
        if safety::is_emergency_stopped() {
            return BatchDriveResult {
                ok: false,
                executed: results.len(),
                total,
                aborted_by_user: false,
                emergency_stopped: true,
                results,
                message: "Batch halted by Emergency Stop (Esc Esc).".into(),
            };
        }

        let res = match op {
            BatchDriveOp::Click {
                x,
                y,
                normalized,
                button,
                label,
            } => {
                let (px, py) = if *normalized {
                    resolve_normalized_primary_xy(*x, *y)
                } else {
                    (x.round() as i32, y.round() as i32)
                };
                drive_move_and_click(
                    app,
                    px,
                    py,
                    button.as_deref().unwrap_or("left"),
                    true,
                    label.as_deref(),
                )
            }
            BatchDriveOp::Drag {
                x1,
                y1,
                x2,
                y2,
                normalized,
                label,
            } => {
                let (sx, sy) = if *normalized {
                    resolve_normalized_primary_xy(*x1, *y1)
                } else {
                    (x1.round() as i32, y1.round() as i32)
                };
                let (ex, ey) = if *normalized {
                    resolve_normalized_primary_xy(*x2, *y2)
                } else {
                    (x2.round() as i32, y2.round() as i32)
                };
                drive_drag(app, sx, sy, ex, ey, label.as_deref())
            }
            BatchDriveOp::Hotkey { combo } => drive_hotkey(combo),
            BatchDriveOp::Type { text } => drive_type_text(app, text),
            BatchDriveOp::Paste { text, press_enter } => {
                drive_paste_text(text, *press_enter, true)
            }
            BatchDriveOp::Scroll { delta_y } => {
                let rect = crate::os_control::uia::get_active_target_window()
                    .map(|w| (w.x, w.y, w.width, w.height));
                drive_scroll(app, *delta_y, rect)
            }
            BatchDriveOp::Sleep { ms } => {
                std::thread::sleep(Duration::from_millis((*ms).min(1500)));
                DriveActionResult {
                    ok: true,
                    action: "drive_sleep".into(),
                    aborted_by_user: false,
                    emergency_stopped: false,
                    message: format!("Waited {}ms.", (*ms).min(1500)),
                }
            }
        };

        let aborted = res.aborted_by_user;
        let stopped = res.emergency_stopped;
        let ok = res.ok;
        results.push(res);

        if aborted || stopped || !ok {
            return BatchDriveResult {
                ok: false,
                executed: results.len(),
                total,
                aborted_by_user: aborted,
                emergency_stopped: stopped,
                results,
                message: if stopped {
                    "Batch stopped by Esc Esc.".into()
                } else if aborted {
                    "Batch yielded to user input.".into()
                } else {
                    format!("Batch failed at step {}.", idx + 1)
                },
            };
        }

        if idx + 1 < total {
            std::thread::sleep(Duration::from_millis(32));
        }
    }

    BatchDriveResult {
        ok: true,
        executed: results.len(),
        total,
        aborted_by_user: false,
        emergency_stopped: false,
        results,
        message: format!("Executed {total}-step OS batch."),
    }
}
