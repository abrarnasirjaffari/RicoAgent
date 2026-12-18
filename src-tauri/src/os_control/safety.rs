use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Runtime};

use crate::overlay;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CursorSpeed {
    Deliberate,
    Balanced,
    Fast,
    Turbo,
}

impl CursorSpeed {
    pub fn from_u8(v: u8) -> Self {
        match v {
            0 => Self::Deliberate,
            1 => Self::Balanced,
            2 => Self::Fast,
            _ => Self::Turbo,
        }
    }

    pub fn to_u8(self) -> u8 {
        match self {
            Self::Deliberate => 0,
            Self::Balanced => 1,
            Self::Fast => 2,
            Self::Turbo => 3,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Deliberate => "deliberate",
            Self::Balanced => "balanced",
            Self::Fast => "fast",
            Self::Turbo => "turbo",
        }
    }

    pub fn parse_loose(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "deliberate" | "slow" => Self::Deliberate,
            "balanced" | "normal" | "medium" => Self::Balanced,
            "turbo" | "instant" | "max" => Self::Turbo,
            _ => Self::Fast,
        }
    }

    /// Total duration of a Drive Mode cursor glide in milliseconds.
    pub fn move_duration_ms(self) -> u64 {
        match self {
            Self::Deliberate => 520,
            Self::Balanced => 240,
            Self::Fast => 110,
            Self::Turbo => 24,
        }
    }

    /// Number of interpolation steps during Drive Mode cursor glide.
    pub fn move_steps(self) -> u32 {
        match self {
            Self::Deliberate => 28,
            Self::Balanced => 16,
            Self::Fast => 9,
            Self::Turbo => 2,
        }
    }
}

static EMERGENCY_STOPPED: AtomicBool = AtomicBool::new(false);
static USER_TOOK_OVER: AtomicBool = AtomicBool::new(false);
static CURSOR_SPEED: AtomicU8 = AtomicU8::new(3); // Default: Turbo (24 ms — matches Skydive speed)
static KILL_WATCHER_STARTED: AtomicBool = AtomicBool::new(false);

pub fn is_emergency_stopped() -> bool {
    EMERGENCY_STOPPED.load(Ordering::SeqCst)
}

pub fn trigger_emergency_stop<R: Runtime>(app: &AppHandle<R>, reason: &str) {
    EMERGENCY_STOPPED.store(true, Ordering::SeqCst);
    overlay::clear_canvas_ink(app);
    let _ = app.emit("rico://emergency-stop", serde_json::json!({ "reason": reason }));
    let _ = app.emit(
        "rico://overlay-state",
        serde_json::json!({
            "status": "idle",
            "answerText": format!("Emergency Stop ({reason}) — all OS & browser actions halted."),
            "stepSummary": null
        }),
    );
}

pub fn clear_emergency_stop() {
    EMERGENCY_STOPPED.store(false, Ordering::SeqCst);
    USER_TOOK_OVER.store(false, Ordering::SeqCst);
}

pub fn is_user_taken_over() -> bool {
    USER_TOOK_OVER.load(Ordering::SeqCst)
}

pub fn mark_user_takeover<R: Runtime>(app: &AppHandle<R>, detail: &str) {
    USER_TOOK_OVER.store(true, Ordering::SeqCst);
    let _ = app.emit(
        "rico://overlay-draw",
        serde_json::json!({ "type": "drive_status", "active": false }),
    );
    let _ = app.emit("rico://user-takeover", serde_json::json!({ "detail": detail }));
    let _ = app.emit(
        "rico://overlay-state",
        serde_json::json!({
            "status": "idle",
            "answerText": format!("Paused — you took control ({detail})."),
            "stepSummary": null
        }),
    );
}

pub fn get_cursor_speed() -> CursorSpeed {
    CursorSpeed::from_u8(CURSOR_SPEED.load(Ordering::SeqCst))
}

pub fn set_cursor_speed(speed: CursorSpeed) {
    CURSOR_SPEED.store(speed.to_u8(), Ordering::SeqCst);
}

/// Returns true if a control's name/automationId/type looks like a secret field
/// (password, CVV, OTP, card number) so Rico's Agent-Blind Redaction Firewall masks its value.
pub fn is_sensitive_field(name: &str, automation_id: &str, is_password: bool) -> bool {
    if is_password {
        return true;
    }
    let hay = format!("{} {}", name, automation_id).to_ascii_lowercase();
    const SENSITIVE_KEYWORDS: &[&str] = &[
        "password",
        "passcode",
        "pin code",
        "cvv",
        "cvc",
        "security code",
        "card number",
        "credit card",
        "debit card",
        "otp",
        "verification code",
        "2fa",
        "secret key",
        "api key",
        "private key",
        "seed phrase",
    ];
    SENSITIVE_KEYWORDS.iter().any(|kw| hay.contains(kw))
}

/// Spawns a lightweight OS-wide background watcher for double-tap `Esc Esc` (within 450ms).
/// Uses non-intrusive `GetAsyncKeyState(VK_ESCAPE)` polling on Windows so normal Escape keys
/// inside Chrome, VS Code, or games are NEVER blocked or intercepted.
pub fn start_global_escape_kill_watcher<R: Runtime + 'static>(app: AppHandle<R>) {
    if KILL_WATCHER_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }

    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE};

        std::thread::Builder::new()
            .name("rico-esc-kill-watcher".into())
            .spawn(move || {
                let mut was_down = false;
                let mut last_press: Option<Instant> = None;

                loop {
                    let down = unsafe { (GetAsyncKeyState(VK_ESCAPE.0 as i32) as u16 & 0x8000) != 0 };
                    if down && !was_down {
                        let now = Instant::now();
                        if let Some(prev) = last_press {
                            if now.duration_since(prev) <= Duration::from_millis(450) {
                                last_press = None;
                                trigger_emergency_stop(&app, "Esc Esc");
                            } else {
                                last_press = Some(now);
                            }
                        } else {
                            last_press = Some(now);
                        }
                    }
                    was_down = down;
                    std::thread::sleep(Duration::from_millis(22));
                }
            })
            .ok();
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
    }
}

#[cfg(target_os = "windows")]
fn is_foreground_rico_pill() -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowTextLengthW, GetWindowTextW,
    };
    unsafe {
        let fg = GetForegroundWindow();
        if fg.0.is_null() {
            return false;
        }
        let len = GetWindowTextLengthW(fg);
        if len <= 0 {
            return false;
        }
        let mut buf = vec![0u16; (len + 1) as usize];
        let copied = GetWindowTextW(fg, &mut buf);
        if copied <= 0 {
            return false;
        }
        let title = String::from_utf16_lossy(&buf[..copied as usize]);
        title.trim() == "Rico Live Pill"
    }
}

/// Checks if the user physically pressed a non-modifier keyboard key (or mouse button) while
/// Rico is moving the cursor in Drive Mode.
/// Allows typing a second task or steering note inside `Rico Live Pill` without killing Task 1!
#[cfg(target_os = "windows")]
pub fn detect_user_abort_key() -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_BACK, VK_ESCAPE, VK_LBUTTON, VK_RBUTTON,
    };
    unsafe {
        if (GetAsyncKeyState(VK_ESCAPE.0 as i32) as u16 & 0x8000) != 0 {
            return true;
        }
        if is_foreground_rico_pill() {
            return false;
        }
        for vk in [VK_LBUTTON.0, VK_RBUTTON.0, VK_BACK.0] {
            if (GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0 {
                return true;
            }
        }
    }
    false
}

/// Same as `detect_user_abort_key`, except `VK_LBUTTON` is excluded because Rico itself
/// intentionally holds the left mouse button down during `drive_drag`!
#[cfg(target_os = "windows")]
pub fn detect_user_abort_key_during_drag() -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, VK_BACK, VK_ESCAPE, VK_RBUTTON,
    };
    unsafe {
        for vk in [VK_ESCAPE.0, VK_RBUTTON.0, VK_BACK.0] {
            if (GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0 {
                return true;
            }
        }
    }
    false
}

#[cfg(not(target_os = "windows"))]
pub fn detect_user_abort_key() -> bool {
    false
}

#[cfg(not(target_os = "windows"))]
pub fn detect_user_abort_key_during_drag() -> bool {
    false
}
