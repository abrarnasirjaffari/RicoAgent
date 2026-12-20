use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use crate::os_control::safety;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DesktopWindowInfo {
    pub hwnd: isize,
    pub title: String,
    pub process_name: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub is_foreground: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UiRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UiaElementNode {
    pub ref_id: String,
    pub name: String,
    pub control_type: String,
    pub automation_id: String,
    pub rect: UiRect,
    pub value: Option<String>,
    pub is_enabled: bool,
    pub is_offscreen: bool,
    pub is_sensitive: bool,
    pub supports_invoke: bool,
    pub supports_value: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UiaTreeSnapshot {
    pub ok: bool,
    pub window_hwnd: isize,
    pub window_title: String,
    pub process_name: String,
    pub elements: Vec<UiaElementNode>,
    pub captured_ms: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackgroundActionResult {
    pub ok: bool,
    pub mode: String,
    pub action: String,
    pub target: String,
    pub window_title: String,
    pub fallback_rect: Option<UiRect>,
    pub message: String,
}

#[derive(Debug, Clone)]
struct CachedUiaEntry {
    hwnd: isize,
    name: String,
    automation_id: String,
    rect: UiRect,
    is_sensitive: bool,
}

static REF_CACHE: OnceLock<Mutex<HashMap<(isize, String), CachedUiaEntry>>> = OnceLock::new();
static LAST_TARGET_WINDOW: OnceLock<Mutex<Option<DesktopWindowInfo>>> = OnceLock::new();

fn ref_cache() -> &'static Mutex<HashMap<(isize, String), CachedUiaEntry>> {
    REF_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn normalize_uia_ref(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(num) = trimmed.strip_prefix('#') {
        if !num.is_empty() && num.chars().all(|c| c.is_ascii_digit()) {
            return format!("@u{num}");
        }
    }
    if let Some(num) = trimmed.strip_prefix('u') {
        if !num.is_empty() && num.chars().all(|c| c.is_ascii_digit()) {
            return format!("@u{num}");
        }
    }
    trimmed.to_string()
}

fn last_target_window_store() -> &'static Mutex<Option<DesktopWindowInfo>> {
    LAST_TARGET_WINDOW.get_or_init(|| Mutex::new(None))
}

fn is_rico_own_window(title: &str, process_name: &str) -> bool {
    let t = title.trim();
    if t == "Rico Screen Overlay" || t == "Rico Live Pill" {
        return true;
    }
    let p = process_name.to_ascii_lowercase();
    p == "rico-desktop.exe" || p == "rico-desktop"
}

/// Pure cross-platform foreground-target verifier used before OS `SendInput` / clipboard `Ctrl+V`
/// so a task NEVER types or pastes into the wrong application (e.g. OpenCode) when focus changed!
pub fn validate_foreground_window_match(
    actual_hwnd: isize,
    actual_title: &str,
    actual_proc: &str,
    expected_hwnd: Option<isize>,
    expected_title: Option<&str>,
    strict_target: bool,
    forbidden_processes: &[String],
) -> Result<(), String> {
    if is_rico_own_window(actual_title, actual_proc) {
        return Err(format!(
            "Refused OS input — foreground window is Rico's own overlay ('{}').",
            actual_title
        ));
    }

    let title_lower = actual_title.to_ascii_lowercase();
    let proc_lower = actual_proc.to_ascii_lowercase();

    for raw_forbid in forbidden_processes {
        let f = raw_forbid.trim().to_ascii_lowercase();
        if f.is_empty() {
            continue;
        }
        if proc_lower.contains(&f) || title_lower.contains(&f) {
            let expected_desc = expected_title
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or("the task window");
            return Err(format!(
                "Refused OS input — foreground window '{}' ({}) is unrelated while target is '{}'.",
                actual_title, actual_proc, expected_desc
            ));
        }
    }

    if !strict_target {
        return Ok(());
    }

    if let Some(exp_h) = expected_hwnd {
        if exp_h != 0 && actual_hwnd == exp_h {
            return Ok(());
        }
        if let Some(exp_t) = expected_title.map(|s| s.trim()).filter(|s| !s.is_empty()) {
            let exp_l = exp_t.to_ascii_lowercase();
            let same_browser = (exp_l.contains("chrome") && proc_lower.contains("chrome"))
                || (exp_l.contains("edge") && proc_lower.contains("msedge"))
                || (exp_l.contains("brave") && proc_lower.contains("brave"));
            if same_browser || title_lower.contains(&exp_l) || proc_lower.contains(&exp_l) {
                return Ok(());
            }
        }
        return Err(format!(
            "Refused OS input — foreground window is '{}' ({}), not bound target window '{}'.",
            actual_title,
            actual_proc,
            expected_title.unwrap_or("target")
        ));
    }

    if let Some(exp_t) = expected_title.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let exp_l = exp_t.to_ascii_lowercase();
        let same_browser = (exp_l.contains("chrome") && proc_lower.contains("chrome"))
            || (exp_l.contains("edge") && proc_lower.contains("msedge"))
            || (exp_l.contains("brave") && proc_lower.contains("brave"));
        if same_browser || title_lower.contains(&exp_l) || proc_lower.contains(&exp_l) {
            return Ok(());
        }
        return Err(format!(
            "Refused OS input — foreground window is '{}' ({}), not target '{}'.",
            actual_title, actual_proc, exp_t
        ));
    }

    Ok(())
}

#[cfg(target_os = "windows")]
mod win_impl {
    use super::*;
    use std::time::Instant;
    use windows::core::{Interface, BOOL, BSTR, PWSTR};
    use windows::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Threading::{
        AttachThreadInput, GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW,
        PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::System::Variant::VARIANT;
    use windows::Win32::UI::Accessibility::*;
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, EnumWindows, GetForegroundWindow, GetWindowRect, GetWindowTextLengthW,
        GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible,
        SetForegroundWindow, ShowWindow, SW_MAXIMIZE, SW_MINIMIZE, SW_RESTORE,
    };

    fn ensure_com() {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
    }

    fn process_name_for_hwnd(hwnd: HWND) -> String {
        let mut pid: u32 = 0;
        unsafe {
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
        }
        if pid == 0 {
            return String::new();
        }
        unsafe {
            if let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
                let mut buf = vec![0u16; 512];
                let mut len = buf.len() as u32;
                let ok = QueryFullProcessImageNameW(
                    handle,
                    PROCESS_NAME_WIN32,
                    PWSTR(buf.as_mut_ptr()),
                    &mut len,
                );
                let _ = windows::Win32::Foundation::CloseHandle(handle);
                if ok.is_ok() && len > 0 {
                    let full = String::from_utf16_lossy(&buf[..len as usize]);
                    return full
                        .rsplit('\\')
                        .next()
                        .unwrap_or(&full)
                        .to_string();
                }
            }
        }
        String::new()
    }

    fn window_title(hwnd: HWND) -> String {
        unsafe {
            let len = GetWindowTextLengthW(hwnd);
            if len <= 0 {
                return String::new();
            }
            let mut buf = vec![0u16; (len + 1) as usize];
            let copied = GetWindowTextW(hwnd, &mut buf);
            if copied <= 0 {
                return String::new();
            }
            String::from_utf16_lossy(&buf[..copied as usize])
        }
    }

    fn inspect_hwnd(hwnd: HWND, is_foreground: bool) -> Option<DesktopWindowInfo> {
        if hwnd.0.is_null() {
            return None;
        }
        unsafe {
            if !IsWindow(Some(hwnd)).as_bool() || !IsWindowVisible(hwnd).as_bool() {
                return None;
            }
        }
        let title = window_title(hwnd);
        if title.trim().is_empty() {
            return None;
        }
        let process_name = process_name_for_hwnd(hwnd);
        if is_rico_own_window(&title, &process_name) {
            return None;
        }

        let mut rect = RECT::default();
        if unsafe { GetWindowRect(hwnd, &mut rect) }.is_err() {
            return None;
        }
        let w = rect.right - rect.left;
        let h = rect.bottom - rect.top;
        if w < 40 || h < 40 {
            return None;
        }

        Some(DesktopWindowInfo {
            hwnd: hwnd.0 as isize,
            title,
            process_name,
            x: rect.left,
            y: rect.top,
            width: w,
            height: h,
            is_foreground,
        })
    }

    /// Captures and stores the current non-Rico foreground window right BEFORE
    /// Rico's floating pill takes focus on `Ctrl+Space`, so OS hotkeys (`Ctrl+T`,
    /// `Ctrl+W`, `Alt+Left`, typing, etc.) target the user's exact active Chrome
    /// profile or desktop app without ever spawning a duplicate window!
    pub fn remember_foreground_target_window() -> Option<DesktopWindowInfo> {
        let fg = unsafe { GetForegroundWindow() };
        if let Some(info) = inspect_hwnd(fg, true) {
            if let Ok(mut guard) = last_target_window_store().lock() {
                *guard = Some(info.clone());
            }
            return Some(info);
        }
        get_active_target_window()
    }

    /// Returns the user's active desktop window (live foreground window if it's not
    /// Rico's own pill, otherwise the remembered window active when `Ctrl+Space` ran).
    pub fn get_active_target_window() -> Option<DesktopWindowInfo> {
        let fg = unsafe { GetForegroundWindow() };
        if let Some(info) = inspect_hwnd(fg, true) {
            if let Ok(mut guard) = last_target_window_store().lock() {
                *guard = Some(info.clone());
            }
            return Some(info);
        }

        let saved = last_target_window_store()
            .lock()
            .ok()
            .and_then(|g| g.clone());
        if let Some(prev) = saved {
            let hwnd = HWND(prev.hwnd as *mut core::ffi::c_void);
            if let Some(refreshed) = inspect_hwnd(hwnd, true) {
                if let Ok(mut guard) = last_target_window_store().lock() {
                    *guard = Some(refreshed.clone());
                }
                return Some(refreshed);
            }
        }

        list_windows().into_iter().next()
    }

    /// Ensures a real non-Rico target window is focused before sending OS mouse/keyboard input.
    ///
    /// Priority (prevents stale React `activeWindow` handles from stealing focus away from
    /// whatever window the user is currently looking at!):
    /// 1. If the live foreground window is ALREADY a real non-Rico window and `target_hwnd`
    ///    isn't forcing a switch to a different named app, keep the live foreground window!
    /// 2. If the foreground window IS Rico (e.g. Floating Pill), focus the explicit `target_hwnd`
    ///    or `last_target_window_store()` (the exact window active before `Ctrl+Space`).
    /// 3. If an explicit `target_title` was requested and doesn't match foreground, focus it.
    pub fn ensure_target_window_focused(
        target_hwnd: Option<isize>,
        target_title: Option<&str>,
    ) -> Option<DesktopWindowInfo> {
        let fg = unsafe { GetForegroundWindow() };
        let fg_title = window_title(fg);
        let fg_proc = process_name_for_hwnd(fg);
        let fg_is_rico = is_rico_own_window(&fg_title, &fg_proc);

        if !fg_is_rico {
            if let Some(live_fg) = inspect_hwnd(fg, true) {
                if let Ok(mut guard) = last_target_window_store().lock() {
                    *guard = Some(live_fg.clone());
                }
                // Only switch away from a real live foreground window if caller explicitly
                // asked for a DIFFERENT window by title (e.g. "focus WhatsApp")
                let requested_title = target_title.map(|s| s.trim()).filter(|s| !s.is_empty());
                if let Some(q) = requested_title {
                    let ql = q.to_ascii_lowercase();
                    let matches_live = live_fg.title.to_ascii_lowercase().contains(&ql)
                        || live_fg.process_name.to_ascii_lowercase().contains(&ql);
                    if !matches_live && target_hwnd.is_none() {
                        if let Ok(win) = focus_window_by_title(q) {
                            return Some(win);
                        }
                    }
                }
                return Some(live_fg);
            }
        }

        // Foreground IS Rico (or desktop/taskbar): restore the user's real active window!
        if let Some(target) = get_active_target_window() {
            if let Some(h) = target_hwnd {
                if h == target.hwnd {
                    let _ = focus_window_by_hwnd(h);
                    return inspect_hwnd(HWND(h as *mut core::ffi::c_void), true).or(Some(target));
                }
            }
            if let Some(q) = target_title.map(|s| s.trim()).filter(|s| !s.is_empty()) {
                let ql = q.to_ascii_lowercase();
                if target.title.to_ascii_lowercase().contains(&ql)
                    || target.process_name.to_ascii_lowercase().contains(&ql)
                {
                    let _ = focus_window_by_hwnd(target.hwnd);
                    return Some(target);
                }
                if let Ok(win) = focus_window_by_title(q) {
                    return Some(win);
                }
            }
            let _ = focus_window_by_hwnd(target.hwnd);
            return Some(target);
        }

        if let Some(h) = target_hwnd {
            let _ = focus_window_by_hwnd(h);
            return inspect_hwnd(HWND(h as *mut core::ffi::c_void), true);
        }
        if let Some(q) = target_title.map(|s| s.trim()).filter(|s| !s.is_empty()) {
            if let Ok(win) = focus_window_by_title(q) {
                return Some(win);
            }
        }
        None
    }

    /// Strict target-window guard for `SendInput` / clipboard `Ctrl+V`:
    /// - If foreground is Rico's own overlay pill, focuses the bound target window first.
    /// - If foreground is an unrelated or forbidden window (e.g. OpenCode while a game task runs)
    ///   when `strict_target` is true or `forbidden_processes` matches, **refuses the input**
    ///   instead of hijacking focus or pasting into the wrong app!
    pub fn verify_or_focus_target_window(
        target_hwnd: Option<isize>,
        target_title: Option<&str>,
        strict_target: bool,
        forbidden_processes: &[String],
    ) -> Result<Option<DesktopWindowInfo>, String> {
        let fg = unsafe { GetForegroundWindow() };
        let fg_title = window_title(fg);
        let fg_proc = process_name_for_hwnd(fg);
        let fg_is_rico = is_rico_own_window(&fg_title, &fg_proc);

        if !fg_is_rico {
            if let Some(live_fg) = inspect_hwnd(fg, true) {
                validate_foreground_window_match(
                    live_fg.hwnd,
                    &live_fg.title,
                    &live_fg.process_name,
                    target_hwnd,
                    target_title,
                    strict_target,
                    forbidden_processes,
                )?;
                if let Ok(mut guard) = last_target_window_store().lock() {
                    *guard = Some(live_fg.clone());
                }
                return Ok(Some(live_fg));
            }
        }

        // Foreground IS Rico (e.g. Floating Pill): restore the bound target window and re-verify!
        let focused = ensure_target_window_focused(target_hwnd, target_title);
        std::thread::sleep(std::time::Duration::from_millis(12));
        let fg_after = unsafe { GetForegroundWindow() };
        let after_title = window_title(fg_after);
        let after_proc = process_name_for_hwnd(fg_after);
        validate_foreground_window_match(
            fg_after.0 as isize,
            &after_title,
            &after_proc,
            target_hwnd,
            target_title,
            strict_target,
            forbidden_processes,
        )?;
        Ok(focused.or_else(|| inspect_hwnd(fg_after, true)))
    }

    struct EnumCollector {
        effective_foreground_hwnd: isize,
        items: Vec<DesktopWindowInfo>,
    }

    unsafe extern "system" fn enum_windows_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let collector = &mut *(lparam.0 as *mut EnumCollector);
        let is_fg = (hwnd.0 as isize) == collector.effective_foreground_hwnd;
        if let Some(info) = inspect_hwnd(hwnd, is_fg) {
            collector.items.push(info);
        }
        BOOL(1)
    }

    pub fn list_windows() -> Vec<DesktopWindowInfo> {
        let raw_fg = unsafe { GetForegroundWindow() };
        let fg_title = window_title(raw_fg);
        let fg_proc = process_name_for_hwnd(raw_fg);
        let effective_fg_hwnd = if is_rico_own_window(&fg_title, &fg_proc) {
            last_target_window_store()
                .lock()
                .ok()
                .and_then(|g| g.as_ref().map(|w| w.hwnd))
                .unwrap_or(0)
        } else {
            let raw_id = raw_fg.0 as isize;
            if let Some(info) = inspect_hwnd(raw_fg, true) {
                if let Ok(mut guard) = last_target_window_store().lock() {
                    *guard = Some(info);
                }
            }
            raw_id
        };

        let mut collector = EnumCollector {
            effective_foreground_hwnd: effective_fg_hwnd,
            items: Vec::new(),
        };
        unsafe {
            let _ = EnumWindows(
                Some(enum_windows_proc),
                LPARAM((&mut collector as *mut EnumCollector) as isize),
            );
        }
        collector
            .items
            .sort_by(|a, b| b.is_foreground.cmp(&a.is_foreground));
        collector.items
    }

    pub fn resolve_target_window(
        window_hwnd: Option<isize>,
        window_title_query: Option<&str>,
    ) -> Result<DesktopWindowInfo, String> {
        let windows = list_windows();
        if let Some(target_hwnd) = window_hwnd {
            if let Some(found) = windows.iter().find(|w| w.hwnd == target_hwnd) {
                return Ok(found.clone());
            }
        }
        if let Some(query) = window_title_query.map(|s| s.trim()).filter(|s| !s.is_empty()) {
            let q = query.to_ascii_lowercase();
            if let Some(found) = windows.iter().find(|w| {
                w.title.to_ascii_lowercase().contains(&q)
                    || w.process_name.to_ascii_lowercase().contains(&q)
            }) {
                return Ok(found.clone());
            }
            return Err(format!("No open window matching '{query}' was found."));
        }
        windows
            .iter()
            .find(|w| w.is_foreground)
            .cloned()
            .or_else(|| windows.into_iter().next())
            .ok_or_else(|| "No active foreground desktop window found.".to_string())
    }

    pub fn focus_window_by_hwnd(hwnd_raw: isize) -> Result<(), String> {
        let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
        unsafe {
            if !IsWindow(Some(hwnd)).as_bool() {
                return Err("Target window handle is no longer valid.".into());
            }
            if IsIconic(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_RESTORE);
            }
            if !SetForegroundWindow(hwnd).as_bool() {
                // Windows Foreground Lock bypass: attach briefly to the current foreground
                // thread so SetForegroundWindow + BringWindowToTop succeed reliably even
                // when invoked from Rico's background loopback bridge!
                let fg = GetForegroundWindow();
                let fg_tid = GetWindowThreadProcessId(fg, None);
                let target_tid = GetWindowThreadProcessId(hwnd, None);
                let cur_tid = GetCurrentThreadId();
                let attached_fg = fg_tid != 0 && fg_tid != cur_tid
                    && AttachThreadInput(cur_tid, fg_tid, true).as_bool();
                let attached_target = target_tid != 0 && target_tid != cur_tid && target_tid != fg_tid
                    && AttachThreadInput(cur_tid, target_tid, true).as_bool();

                let _ = BringWindowToTop(hwnd);
                let _ = SetForegroundWindow(hwnd);

                if attached_target {
                    let _ = AttachThreadInput(cur_tid, target_tid, false);
                }
                if attached_fg {
                    let _ = AttachThreadInput(cur_tid, fg_tid, false);
                }
            }
        }
        if let Some(info) = inspect_hwnd(hwnd, true) {
            if let Ok(mut guard) = last_target_window_store().lock() {
                *guard = Some(info);
            }
        }
        Ok(())
    }

    pub fn focus_window_by_title(query: &str) -> Result<DesktopWindowInfo, String> {
        let win = resolve_target_window(None, Some(query))?;
        focus_window_by_hwnd(win.hwnd)?;
        Ok(win)
    }

    /// Native Win32 window state control (`minimize` / `maximize` / `restore`).
    /// Runs in < 2 ms without ever moving the mouse or hunting for tiny titlebar buttons!
    pub fn window_state_action(
        window_hwnd: Option<isize>,
        window_title_query: Option<&str>,
        action: &str,
    ) -> Result<DesktopWindowInfo, String> {
        let win = if window_hwnd.is_none()
            && window_title_query.map(|s| s.trim().is_empty()).unwrap_or(true)
        {
            get_active_target_window()
                .ok_or_else(|| "No active target window to change.".to_string())?
        } else {
            resolve_target_window(window_hwnd, window_title_query)?
        };
        let hwnd = HWND(win.hwnd as *mut core::ffi::c_void);
        let cmd = match action.trim().to_ascii_lowercase().as_str() {
            "minimize" | "minimise" | "hide" => SW_MINIMIZE,
            "maximize" | "maximise" | "fullscreen" => SW_MAXIMIZE,
            "restore" | "unminimize" | "unminimise" | "normal" => SW_RESTORE,
            other => return Err(format!("Unknown window action '{other}'")),
        };
        unsafe {
            let _ = ShowWindow(hwnd, cmd);
            if cmd != SW_MINIMIZE {
                let _ = SetForegroundWindow(hwnd);
            }
        }
        Ok(win)
    }

    #[allow(non_upper_case_globals)]
    fn control_type_label(ct: UIA_CONTROLTYPE_ID) -> &'static str {
        match ct {
            UIA_ButtonControlTypeId => "Button",
            UIA_EditControlTypeId => "Edit",
            UIA_DocumentControlTypeId => "Document",
            UIA_HyperlinkControlTypeId => "Link",
            UIA_CheckBoxControlTypeId => "CheckBox",
            UIA_RadioButtonControlTypeId => "RadioButton",
            UIA_ComboBoxControlTypeId => "ComboBox",
            UIA_ListItemControlTypeId => "ListItem",
            UIA_MenuItemControlTypeId => "MenuItem",
            UIA_TabItemControlTypeId => "TabItem",
            UIA_TreeItemControlTypeId => "TreeItem",
            UIA_TextControlTypeId => "Text",
            UIA_ImageControlTypeId => "Image",
            UIA_WindowControlTypeId => "Window",
            UIA_PaneControlTypeId => "Pane",
            UIA_GroupControlTypeId => "Group",
            UIA_ToolBarControlTypeId => "ToolBar",
            UIA_DataItemControlTypeId => "DataItem",
            _ => "Control",
        }
    }

    fn create_uia() -> Result<IUIAutomation, String> {
        ensure_com();
        unsafe {
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
                .map_err(|e| format!("Failed to initialize Windows UI Automation: {e}"))
        }
    }

    /// Builds a single batched `IUIAutomationCacheRequest` so `FindAllBuildCache`
    /// fetches all properties in ONE cross-process COM call instead of 8–10 IPC calls
    /// per element (~20x speedup on Chrome, Electron, and Win32 apps!).
    fn build_tree_cache_request(uia: &IUIAutomation) -> Result<IUIAutomationCacheRequest, String> {
        unsafe {
            let req = uia
                .CreateCacheRequest()
                .map_err(|e| format!("CreateCacheRequest failed: {e}"))?;
            let props = [
                UIA_ControlTypePropertyId,
                UIA_NamePropertyId,
                UIA_AutomationIdPropertyId,
                UIA_BoundingRectanglePropertyId,
                UIA_IsEnabledPropertyId,
                UIA_IsOffscreenPropertyId,
                UIA_IsPasswordPropertyId,
                UIA_IsInvokePatternAvailablePropertyId,
                UIA_IsTogglePatternAvailablePropertyId,
                UIA_IsSelectionItemPatternAvailablePropertyId,
                UIA_IsExpandCollapsePatternAvailablePropertyId,
                UIA_IsValuePatternAvailablePropertyId,
                UIA_ValueValuePropertyId,
            ];
            for prop in props {
                let _ = req.AddProperty(prop);
            }
            let _ = req.SetTreeScope(TreeScope_Element);
            Ok(req)
        }
    }

    /// Builds an OR PropertyCondition matching only visible interactive control types
    /// (filtering out thousands of static Group/Pane/Text wrappers inside Chrome/Electron
    /// on the provider side before marshaling across COM).
    fn build_interactive_condition(uia: &IUIAutomation) -> Result<IUIAutomationCondition, String> {
        unsafe {
            let control_types = [
                UIA_ButtonControlTypeId,
                UIA_EditControlTypeId,
                UIA_DocumentControlTypeId,
                UIA_HyperlinkControlTypeId,
                UIA_CheckBoxControlTypeId,
                UIA_RadioButtonControlTypeId,
                UIA_ComboBoxControlTypeId,
                UIA_ListItemControlTypeId,
                UIA_MenuItemControlTypeId,
                UIA_TabItemControlTypeId,
                UIA_TreeItemControlTypeId,
                UIA_DataItemControlTypeId,
            ];

            let mut combined: Option<IUIAutomationCondition> = None;
            for ct in control_types {
                let c = uia
                    .CreatePropertyCondition(UIA_ControlTypePropertyId, &VARIANT::from(ct.0))
                    .map_err(|e| format!("CreatePropertyCondition failed: {e}"))?;
                combined = Some(match combined {
                    None => c,
                    Some(acc) => uia
                        .CreateOrCondition(&acc, &c)
                        .map_err(|e| format!("CreateOrCondition failed: {e}"))?,
                });
            }

            let interactive = combined.ok_or("No control types")?;
            let onscreen = uia
                .CreatePropertyCondition(UIA_IsOffscreenPropertyId, &VARIANT::from(false))
                .map_err(|e| format!("IsOffscreen condition failed: {e}"))?;
            uia.CreateAndCondition(&interactive, &onscreen)
                .map_err(|e| format!("CreateAndCondition failed: {e}"))
        }
    }

    fn cached_bool_prop(el: &IUIAutomationElement, prop: UIA_PROPERTY_ID) -> bool {
        unsafe {
            el.GetCachedPropertyValue(prop)
                .ok()
                .and_then(|v| bool::try_from(&v).ok())
                .unwrap_or(false)
        }
    }

    fn cached_string_prop(el: &IUIAutomationElement, prop: UIA_PROPERTY_ID) -> Option<String> {
        unsafe {
            let v = el.GetCachedPropertyValue(prop).ok()?;
            let bstr = BSTR::try_from(&v).ok()?;
            let s = bstr.to_string();
            if s.is_empty() {
                None
            } else {
                Some(s)
            }
        }
    }

    /// Bounded cached BFS over `TreeScope_Children` using `FindAllBuildCache`.
    /// Prunes offscreen subtrees immediately and stops the exact moment `limit`
    /// interactive controls are collected or `budget_ms` elapses — preventing
    /// 3,500+ ms stalls on huge virtualized Electron/Chrome/WhatsApp DOM trees!
    fn collect_interactive_bfs(
        uia: &IUIAutomation,
        root: &IUIAutomationElement,
        cache_req: &IUIAutomationCacheRequest,
        target_hwnd: isize,
        limit: usize,
        budget_ms: u64,
        start: Instant,
    ) -> Result<(Vec<UiaElementNode>, HashMap<String, CachedUiaEntry>), String> {
        let child_cond = unsafe { uia.ControlViewCondition() }
            .map_err(|e| format!("ControlViewCondition failed: {e}"))?;

        let mut queue: std::collections::VecDeque<(IUIAutomationElement, u8)> =
            std::collections::VecDeque::with_capacity(64);
        queue.push_back((root.clone(), 0));

        let mut nodes = Vec::with_capacity(limit);
        let mut new_cache = HashMap::with_capacity(limit);
        let mut expanded_containers: usize = 0;
        const MAX_DEPTH: u8 = 10;
        const MAX_CONTAINERS: usize = 95;

        while let Some((current, depth)) = queue.pop_front() {
            if nodes.len() >= limit
                || expanded_containers >= MAX_CONTAINERS
                || start.elapsed().as_millis() as u64 >= budget_ms
            {
                break;
            }
            if depth >= MAX_DEPTH {
                continue;
            }
            expanded_containers += 1;

            let children = match unsafe {
                current.FindAllBuildCache(TreeScope_Children, &child_cond, cache_req)
            } {
                Ok(arr) => arr,
                Err(_) => continue,
            };
            let len = unsafe { children.Length().unwrap_or(0) }.max(0) as usize;
            let cap_children = len.min(80);

            for i in 0..cap_children {
                if nodes.len() >= limit || start.elapsed().as_millis() as u64 >= budget_ms {
                    break;
                }
                let el = match unsafe { children.GetElement(i as i32) } {
                    Ok(e) => e,
                    Err(_) => continue,
                };

                let is_offscreen =
                    unsafe { el.CachedIsOffscreen().map(|b| b.as_bool()).unwrap_or(false) };
                if is_offscreen {
                    continue;
                }

                let rect_raw = unsafe { el.CachedBoundingRectangle().unwrap_or_default() };
                let rw = rect_raw.right - rect_raw.left;
                let rh = rect_raw.bottom - rect_raw.top;
                let ct = unsafe { el.CachedControlType().unwrap_or(UIA_CustomControlTypeId) };

                #[allow(non_upper_case_globals)]
                let is_interactive = matches!(
                    ct,
                    UIA_ButtonControlTypeId
                        | UIA_EditControlTypeId
                        | UIA_DocumentControlTypeId
                        | UIA_HyperlinkControlTypeId
                        | UIA_CheckBoxControlTypeId
                        | UIA_RadioButtonControlTypeId
                        | UIA_ComboBoxControlTypeId
                        | UIA_ListItemControlTypeId
                        | UIA_MenuItemControlTypeId
                        | UIA_TabItemControlTypeId
                        | UIA_TreeItemControlTypeId
                        | UIA_DataItemControlTypeId
                );

                if is_interactive && rw >= 4 && rh >= 4 {
                    let name =
                        unsafe { el.CachedName().map(|b| b.to_string()).unwrap_or_default() }
                            .trim()
                            .to_string();
                    let automation_id = unsafe {
                        el.CachedAutomationId()
                            .map(|b| b.to_string())
                            .unwrap_or_default()
                    }
                    .trim()
                    .to_string();
                    let is_enabled =
                        unsafe { el.CachedIsEnabled().map(|b| b.as_bool()).unwrap_or(true) };
                    let is_password =
                        unsafe { el.CachedIsPassword().map(|b| b.as_bool()).unwrap_or(false) };
                    let is_sensitive =
                        safety::is_sensitive_field(&name, &automation_id, is_password);
                    let supports_invoke =
                        cached_bool_prop(&el, UIA_IsInvokePatternAvailablePropertyId)
                            || cached_bool_prop(&el, UIA_IsTogglePatternAvailablePropertyId)
                            || cached_bool_prop(&el, UIA_IsSelectionItemPatternAvailablePropertyId)
                            || cached_bool_prop(
                                &el,
                                UIA_IsExpandCollapsePatternAvailablePropertyId,
                            );
                    let supports_value =
                        cached_bool_prop(&el, UIA_IsValuePatternAvailablePropertyId);
                    let value = if supports_value {
                        if is_sensitive {
                            Some("[REDACTED]".to_string())
                        } else {
                            cached_string_prop(&el, UIA_ValueValuePropertyId)
                                .map(|s| s.chars().take(120).collect::<String>())
                        }
                    } else {
                        None
                    };

                    if !name.is_empty()
                        || !automation_id.is_empty()
                        || supports_value
                        || supports_invoke
                    {
                        let ref_id = format!("@u{}", nodes.len() + 1);
                        let rect = UiRect {
                            x: rect_raw.left,
                            y: rect_raw.top,
                            width: rw,
                            height: rh,
                        };
                        let ct_label = control_type_label(ct).to_string();
                        new_cache.insert(
                            ref_id.clone(),
                            CachedUiaEntry {
                                hwnd: target_hwnd,
                                name: name.clone(),
                                automation_id: automation_id.clone(),
                                rect: rect.clone(),
                                is_sensitive,
                            },
                        );
                        nodes.push(UiaElementNode {
                            ref_id,
                            name,
                            control_type: ct_label,
                            automation_id,
                            rect,
                            value,
                            is_enabled,
                            is_offscreen,
                            is_sensitive,
                            supports_invoke,
                            supports_value,
                        });
                    }
                }

                // Descend into container types (Pane, Group, ToolBar, List, Tab, Window, Document, Custom, Menu, DataGrid, Tree)
                #[allow(non_upper_case_globals)]
                let may_have_children = matches!(
                    ct,
                    UIA_WindowControlTypeId
                        | UIA_PaneControlTypeId
                        | UIA_GroupControlTypeId
                        | UIA_ToolBarControlTypeId
                        | UIA_ListControlTypeId
                        | UIA_TabControlTypeId
                        | UIA_MenuControlTypeId
                        | UIA_MenuBarControlTypeId
                        | UIA_TreeControlTypeId
                        | UIA_DataGridControlTypeId
                        | UIA_TableControlTypeId
                        | UIA_DocumentControlTypeId
                        | UIA_CustomControlTypeId
                        | UIA_ListItemControlTypeId
                );
                if may_have_children && depth + 1 < MAX_DEPTH {
                    queue.push_back((el, depth + 1));
                }
            }
        }

        Ok((nodes, new_cache))
    }

    pub fn read_ui_tree(
        window_hwnd: Option<isize>,
        window_title_query: Option<&str>,
        max_elements: usize,
    ) -> UiaTreeSnapshot {
        let start = Instant::now();
        let target = match resolve_target_window(window_hwnd, window_title_query) {
            Ok(w) => w,
            Err(err) => {
                return UiaTreeSnapshot {
                    ok: false,
                    window_hwnd: 0,
                    window_title: String::new(),
                    process_name: String::new(),
                    elements: Vec::new(),
                    captured_ms: start.elapsed().as_millis() as u64,
                    error: Some(err),
                };
            }
        };

        let uia = match create_uia() {
            Ok(u) => u,
            Err(err) => {
                return UiaTreeSnapshot {
                    ok: false,
                    window_hwnd: target.hwnd,
                    window_title: target.title,
                    process_name: target.process_name,
                    elements: Vec::new(),
                    captured_ms: start.elapsed().as_millis() as u64,
                    error: Some(err),
                };
            }
        };

        let hwnd = HWND(target.hwnd as *mut core::ffi::c_void);
        let root = match unsafe { uia.ElementFromHandle(hwnd) } {
            Ok(el) => el,
            Err(err) => {
                return UiaTreeSnapshot {
                    ok: false,
                    window_hwnd: target.hwnd,
                    window_title: target.title,
                    process_name: target.process_name,
                    elements: Vec::new(),
                    captured_ms: start.elapsed().as_millis() as u64,
                    error: Some(format!("ElementFromHandle failed: {err}")),
                };
            }
        };

        let cache_req = match build_tree_cache_request(&uia) {
            Ok(r) => r,
            Err(err) => {
                return UiaTreeSnapshot {
                    ok: false,
                    window_hwnd: target.hwnd,
                    window_title: target.title,
                    process_name: target.process_name,
                    elements: Vec::new(),
                    captured_ms: start.elapsed().as_millis() as u64,
                    error: Some(err),
                };
            }
        };

        let limit = max_elements.clamp(10, 220);
        let (nodes, new_cache) =
            match collect_interactive_bfs(&uia, &root, &cache_req, target.hwnd, limit, 220, start) {
                Ok(v) => v,
                Err(err) => {
                    return UiaTreeSnapshot {
                        ok: false,
                        window_hwnd: target.hwnd,
                        window_title: target.title,
                        process_name: target.process_name,
                        elements: Vec::new(),
                        captured_ms: start.elapsed().as_millis() as u64,
                        error: Some(err),
                    };
                }
            };

        if let Ok(mut guard) = ref_cache().lock() {
            // Keep per-window UIA entries isolated so parallel background tasks on Window A
            // and Window B never overwrite each other's `#1..#N` / `@u1..@uN` refs!
            guard.retain(|(h, _), _| *h != target.hwnd);
            if guard.len() > 800 {
                guard.clear();
            }
            for (k, v) in new_cache {
                guard.insert((target.hwnd, k), v);
            }
        }

        UiaTreeSnapshot {
            ok: true,
            window_hwnd: target.hwnd,
            window_title: target.title,
            process_name: target.process_name,
            elements: nodes,
            captured_ms: start.elapsed().as_millis() as u64,
            error: None,
        }
    }

    fn locate_uia_element(
        uia: &IUIAutomation,
        hwnd_raw: isize,
        target_ref_or_name: &str,
    ) -> Result<(IUIAutomationElement, UiRect, bool), String> {
        let normalized = normalize_uia_ref(target_ref_or_name);
        let clean = normalized.as_str();
        let cached = ref_cache().lock().ok().and_then(|g| {
            g.get(&(hwnd_raw, clean.to_string())).cloned().or_else(|| {
                g.iter()
                    .find(|((_, k), _)| k == clean)
                    .map(|(_, v)| v.clone())
            })
        });

        let effective_hwnd = cached.as_ref().map(|c| c.hwnd).unwrap_or(hwnd_raw);
        let hwnd = HWND(effective_hwnd as *mut core::ffi::c_void);
        let root = unsafe { uia.ElementFromHandle(hwnd) }
            .map_err(|e| format!("Could not open target window handle: {e}"))?;

        let cache_req = build_tree_cache_request(uia)?;

        // Fast-path: direct FindFirstBuildCache by exact AutomationId when known
        if let Some(ref c) = cached {
            if !c.automation_id.is_empty() {
                if let Ok(cond) = unsafe {
                    uia.CreatePropertyCondition(
                        UIA_AutomationIdPropertyId,
                        &VARIANT::from(BSTR::from(c.automation_id.as_str())),
                    )
                } {
                    if let Ok(el) =
                        unsafe { root.FindFirstBuildCache(TreeScope_Subtree, &cond, &cache_req) }
                    {
                        let rect_raw = unsafe { el.CachedBoundingRectangle().unwrap_or_default() };
                        let rect = UiRect {
                            x: rect_raw.left,
                            y: rect_raw.top,
                            width: (rect_raw.right - rect_raw.left).max(0),
                            height: (rect_raw.bottom - rect_raw.top).max(0),
                        };
                        let name = unsafe { el.CachedName().map(|b| b.to_string()).unwrap_or_default() };
                        let is_pw = unsafe { el.CachedIsPassword().map(|b| b.as_bool()).unwrap_or(false) };
                        let sensitive = safety::is_sensitive_field(&name, &c.automation_id, is_pw);
                        return Ok((el, rect, sensitive || c.is_sensitive));
                    }
                }
            }
        }

        let cond = build_interactive_condition(uia)?;
        let found = unsafe { root.FindAllBuildCache(TreeScope_Subtree, &cond, &cache_req) }
            .map_err(|e| format!("UIA FindAllBuildCache failed: {e}"))?;

        let len = unsafe { found.Length().unwrap_or(0) }.max(0) as usize;
        let query_lower = clean.to_ascii_lowercase();

        for i in 0..len {
            let el = match unsafe { found.GetElement(i as i32) } {
                Ok(e) => e,
                Err(_) => continue,
            };
            let name = unsafe { el.CachedName().map(|b| b.to_string()).unwrap_or_default() }
                .trim()
                .to_string();
            let auto_id =
                unsafe { el.CachedAutomationId().map(|b| b.to_string()).unwrap_or_default() }
                    .trim()
                    .to_string();
            let rect_raw = unsafe { el.CachedBoundingRectangle().unwrap_or_default() };
            let rect = UiRect {
                x: rect_raw.left,
                y: rect_raw.top,
                width: (rect_raw.right - rect_raw.left).max(0),
                height: (rect_raw.bottom - rect_raw.top).max(0),
            };
            let is_password =
                unsafe { el.CachedIsPassword().map(|b| b.as_bool()).unwrap_or(false) };
            let sensitive = safety::is_sensitive_field(&name, &auto_id, is_password);

            if let Some(ref c) = cached {
                let id_match = !c.automation_id.is_empty() && auto_id == c.automation_id;
                let name_match = !c.name.is_empty() && name == c.name;
                let rect_near = (rect.x - c.rect.x).abs() <= 16 && (rect.y - c.rect.y).abs() <= 16;
                if (id_match && rect_near) || (name_match && rect_near) || (id_match && name_match) {
                    return Ok((el, rect, sensitive || c.is_sensitive));
                }
            } else {
                let name_l = name.to_ascii_lowercase();
                let auto_l = auto_id.to_ascii_lowercase();
                if (!name_l.is_empty() && (name_l == query_lower || name_l.contains(&query_lower)))
                    || (!auto_l.is_empty() && auto_l == query_lower)
                {
                    return Ok((el, rect, sensitive));
                }
            }
        }

        Err(format!(
            "Could not find UIA control matching '{clean}' in target window."
        ))
    }

    pub fn background_invoke(
        window_hwnd: Option<isize>,
        window_title_query: Option<&str>,
        target_ref_or_name: &str,
    ) -> BackgroundActionResult {
        if safety::is_emergency_stopped() {
            return BackgroundActionResult {
                ok: false,
                mode: "background_uia".into(),
                action: "invoke".into(),
                target: target_ref_or_name.to_string(),
                window_title: String::new(),
                fallback_rect: None,
                message: "Blocked — Emergency Stop is active.".into(),
            };
        }

        let target_win = match resolve_target_window(window_hwnd, window_title_query) {
            Ok(w) => w,
            Err(err) => {
                return BackgroundActionResult {
                    ok: false,
                    mode: "background_uia".into(),
                    action: "invoke".into(),
                    target: target_ref_or_name.to_string(),
                    window_title: String::new(),
                    fallback_rect: None,
                    message: err,
                };
            }
        };

        let uia = match create_uia() {
            Ok(u) => u,
            Err(err) => {
                return BackgroundActionResult {
                    ok: false,
                    mode: "background_uia".into(),
                    action: "invoke".into(),
                    target: target_ref_or_name.to_string(),
                    window_title: target_win.title,
                    fallback_rect: None,
                    message: err,
                };
            }
        };

        let (el, rect, _sensitive) =
            match locate_uia_element(&uia, target_win.hwnd, target_ref_or_name) {
                Ok(v) => v,
                Err(err) => {
                    return BackgroundActionResult {
                        ok: false,
                        mode: "background_uia".into(),
                        action: "invoke".into(),
                        target: target_ref_or_name.to_string(),
                        window_title: target_win.title,
                        fallback_rect: None,
                        message: err,
                    };
                }
            };

        if let Ok(pat) = unsafe { el.GetCurrentPattern(UIA_InvokePatternId) } {
            if let Ok(inv) = pat.cast::<IUIAutomationInvokePattern>() {
                if unsafe { inv.Invoke() }.is_ok() {
                    return BackgroundActionResult {
                        ok: true,
                        mode: "background_uia".into(),
                        action: "invoke".into(),
                        target: target_ref_or_name.to_string(),
                        window_title: target_win.title,
                        fallback_rect: Some(rect),
                        message: format!("Invoked '{target_ref_or_name}' in background (mouse untouched)."),
                    };
                }
            }
        }

        if let Ok(pat) = unsafe { el.GetCurrentPattern(UIA_TogglePatternId) } {
            if let Ok(tog) = pat.cast::<IUIAutomationTogglePattern>() {
                if unsafe { tog.Toggle() }.is_ok() {
                    return BackgroundActionResult {
                        ok: true,
                        mode: "background_uia".into(),
                        action: "toggle".into(),
                        target: target_ref_or_name.to_string(),
                        window_title: target_win.title,
                        fallback_rect: Some(rect),
                        message: format!("Toggled '{target_ref_or_name}' in background (mouse untouched)."),
                    };
                }
            }
        }

        if let Ok(pat) = unsafe { el.GetCurrentPattern(UIA_SelectionItemPatternId) } {
            if let Ok(sel) = pat.cast::<IUIAutomationSelectionItemPattern>() {
                if unsafe { sel.Select() }.is_ok() {
                    return BackgroundActionResult {
                        ok: true,
                        mode: "background_uia".into(),
                        action: "select".into(),
                        target: target_ref_or_name.to_string(),
                        window_title: target_win.title,
                        fallback_rect: Some(rect),
                        message: format!("Selected '{target_ref_or_name}' in background (mouse untouched)."),
                    };
                }
            }
        }

        if let Ok(pat) = unsafe { el.GetCurrentPattern(UIA_ExpandCollapsePatternId) } {
            if let Ok(exp) = pat.cast::<IUIAutomationExpandCollapsePattern>() {
                if unsafe { exp.Expand() }.is_ok() {
                    return BackgroundActionResult {
                        ok: true,
                        mode: "background_uia".into(),
                        action: "expand".into(),
                        target: target_ref_or_name.to_string(),
                        window_title: target_win.title,
                        fallback_rect: Some(rect),
                        message: format!("Expanded '{target_ref_or_name}' in background (mouse untouched)."),
                    };
                }
            }
        }

        BackgroundActionResult {
            ok: false,
            mode: "background_uia".into(),
            action: "invoke".into(),
            target: target_ref_or_name.to_string(),
            window_title: target_win.title,
            fallback_rect: Some(rect),
            message: format!(
                "Control '{target_ref_or_name}' does not expose Invoke/Toggle/SelectionItem; use fallback_rect with Drive Mode."
            ),
        }
    }

    pub fn background_set_value(
        window_hwnd: Option<isize>,
        window_title_query: Option<&str>,
        target_ref_or_name: &str,
        text: &str,
    ) -> BackgroundActionResult {
        if safety::is_emergency_stopped() {
            return BackgroundActionResult {
                ok: false,
                mode: "background_uia".into(),
                action: "set_value".into(),
                target: target_ref_or_name.to_string(),
                window_title: String::new(),
                fallback_rect: None,
                message: "Blocked — Emergency Stop is active.".into(),
            };
        }

        let target_win = match resolve_target_window(window_hwnd, window_title_query) {
            Ok(w) => w,
            Err(err) => {
                return BackgroundActionResult {
                    ok: false,
                    mode: "background_uia".into(),
                    action: "set_value".into(),
                    target: target_ref_or_name.to_string(),
                    window_title: String::new(),
                    fallback_rect: None,
                    message: err,
                };
            }
        };

        let uia = match create_uia() {
            Ok(u) => u,
            Err(err) => {
                return BackgroundActionResult {
                    ok: false,
                    mode: "background_uia".into(),
                    action: "set_value".into(),
                    target: target_ref_or_name.to_string(),
                    window_title: target_win.title,
                    fallback_rect: None,
                    message: err,
                };
            }
        };

        let (el, rect, sensitive) =
            match locate_uia_element(&uia, target_win.hwnd, target_ref_or_name) {
                Ok(v) => v,
                Err(err) => {
                    return BackgroundActionResult {
                        ok: false,
                        mode: "background_uia".into(),
                        action: "set_value".into(),
                        target: target_ref_or_name.to_string(),
                        window_title: target_win.title,
                        fallback_rect: None,
                        message: err,
                    };
                }
            };

        // TEMPORARY FULL-CONTROL POLICY (Dec 20, 2026): allow direct UIA typing without
        // blocking sensitive-named fields (e.g. "The Password Game") while physical Esc Esc
        // and mouse takeover remain always active.
        const LIVE_UIA_SENSITIVE_BLOCK_ENABLED: bool = false;
        if LIVE_UIA_SENSITIVE_BLOCK_ENABLED && sensitive {
            return BackgroundActionResult {
                ok: false,
                mode: "background_uia".into(),
                action: "set_value".into(),
                target: target_ref_or_name.to_string(),
                window_title: target_win.title,
                fallback_rect: Some(rect),
                message: "Blocked by 0 ms Agent-Blind Firewall — sensitive password/card field requires explicit vault fill.".into(),
            };
        }

        if let Ok(pat) = unsafe { el.GetCurrentPattern(UIA_ValuePatternId) } {
            if let Ok(vp) = pat.cast::<IUIAutomationValuePattern>() {
                let bstr = BSTR::from(text);
                if unsafe { vp.SetValue(&bstr) }.is_ok() {
                    return BackgroundActionResult {
                        ok: true,
                        mode: "background_uia".into(),
                        action: "set_value".into(),
                        target: target_ref_or_name.to_string(),
                        window_title: target_win.title,
                        fallback_rect: Some(rect),
                        message: format!(
                            "Set value on '{target_ref_or_name}' in background (keyboard focus untouched)."
                        ),
                    };
                }
            }
        }

        BackgroundActionResult {
            ok: false,
            mode: "background_uia".into(),
            action: "set_value".into(),
            target: target_ref_or_name.to_string(),
            window_title: target_win.title,
            fallback_rect: Some(rect),
            message: format!(
                "Control '{target_ref_or_name}' does not support UIA ValuePattern; use fallback_rect with Drive Mode."
            ),
        }
    }

    pub fn background_focus(
        window_hwnd: Option<isize>,
        window_title_query: Option<&str>,
        target_ref_or_name: &str,
    ) -> BackgroundActionResult {
        if safety::is_emergency_stopped() {
            return BackgroundActionResult {
                ok: false,
                mode: "background_uia".into(),
                action: "focus".into(),
                target: target_ref_or_name.to_string(),
                window_title: String::new(),
                fallback_rect: None,
                message: "Blocked — Emergency Stop is active.".into(),
            };
        }

        let target_win = match resolve_target_window(window_hwnd, window_title_query) {
            Ok(w) => w,
            Err(err) => {
                return BackgroundActionResult {
                    ok: false,
                    mode: "background_uia".into(),
                    action: "focus".into(),
                    target: target_ref_or_name.to_string(),
                    window_title: String::new(),
                    fallback_rect: None,
                    message: err,
                };
            }
        };

        let uia = match create_uia() {
            Ok(u) => u,
            Err(err) => {
                return BackgroundActionResult {
                    ok: false,
                    mode: "background_uia".into(),
                    action: "focus".into(),
                    target: target_ref_or_name.to_string(),
                    window_title: target_win.title,
                    fallback_rect: None,
                    message: err,
                };
            }
        };

        let (el, rect, _sensitive) =
            match locate_uia_element(&uia, target_win.hwnd, target_ref_or_name) {
                Ok(v) => v,
                Err(err) => {
                    return BackgroundActionResult {
                        ok: false,
                        mode: "background_uia".into(),
                        action: "focus".into(),
                        target: target_ref_or_name.to_string(),
                        window_title: target_win.title,
                        fallback_rect: None,
                        message: err,
                    };
                }
            };

        if unsafe { el.SetFocus() }.is_ok() {
            return BackgroundActionResult {
                ok: true,
                mode: "background_uia".into(),
                action: "focus".into(),
                target: target_ref_or_name.to_string(),
                window_title: target_win.title,
                fallback_rect: Some(rect),
                message: format!("Focused '{target_ref_or_name}' via Windows UIA."),
            };
        }

        BackgroundActionResult {
            ok: false,
            mode: "background_uia".into(),
            action: "focus".into(),
            target: target_ref_or_name.to_string(),
            window_title: target_win.title,
            fallback_rect: Some(rect),
            message: format!("Could not SetFocus on '{target_ref_or_name}'."),
        }
    }
}

#[cfg(target_os = "windows")]
pub use win_impl::{
    background_focus, background_invoke, background_set_value, ensure_target_window_focused,
    focus_window_by_hwnd, focus_window_by_title, get_active_target_window, list_windows,
    read_ui_tree, remember_foreground_target_window, verify_or_focus_target_window,
    window_state_action,
};

#[cfg(not(target_os = "windows"))]
pub fn window_state_action(
    _window_hwnd: Option<isize>,
    _window_title_query: Option<&str>,
    _action: &str,
) -> Result<DesktopWindowInfo, String> {
    Err("Native window minimize/maximize is Windows-only.".into())
}

#[cfg(not(target_os = "windows"))]
pub fn remember_foreground_target_window() -> Option<DesktopWindowInfo> {
    None
}

#[cfg(not(target_os = "windows"))]
pub fn get_active_target_window() -> Option<DesktopWindowInfo> {
    None
}

#[cfg(not(target_os = "windows"))]
pub fn ensure_target_window_focused(
    _target_hwnd: Option<isize>,
    _target_title: Option<&str>,
) -> Option<DesktopWindowInfo> {
    None
}

#[cfg(not(target_os = "windows"))]
pub fn verify_or_focus_target_window(
    _target_hwnd: Option<isize>,
    _target_title: Option<&str>,
    _strict_target: bool,
    _forbidden_processes: &[String],
) -> Result<Option<DesktopWindowInfo>, String> {
    Ok(None)
}

#[cfg(not(target_os = "windows"))]
pub fn list_windows() -> Vec<DesktopWindowInfo> {
    Vec::new()
}

#[cfg(not(target_os = "windows"))]
pub fn focus_window_by_hwnd(_hwnd_raw: isize) -> Result<(), String> {
    Err("Window focus via HWND is Windows-only.".into())
}

#[cfg(not(target_os = "windows"))]
pub fn focus_window_by_title(_query: &str) -> Result<DesktopWindowInfo, String> {
    Err("Window focus by title is Windows-only.".into())
}

#[cfg(not(target_os = "windows"))]
pub fn read_ui_tree(
    _window_hwnd: Option<isize>,
    _window_title_query: Option<&str>,
    _max_elements: usize,
) -> UiaTreeSnapshot {
    UiaTreeSnapshot {
        ok: false,
        window_hwnd: 0,
        window_title: String::new(),
        process_name: String::new(),
        elements: Vec::new(),
        captured_ms: 0,
        error: Some("Windows UI Automation is available on Windows; AT-SPI Linux support coming next.".into()),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn background_invoke(
    _window_hwnd: Option<isize>,
    _window_title_query: Option<&str>,
    target_ref_or_name: &str,
) -> BackgroundActionResult {
    BackgroundActionResult {
        ok: false,
        mode: "background_uia".into(),
        action: "invoke".into(),
        target: target_ref_or_name.to_string(),
        window_title: String::new(),
        fallback_rect: None,
        message: "Windows UIA background invoke is available on Windows.".into(),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn background_set_value(
    _window_hwnd: Option<isize>,
    _window_title_query: Option<&str>,
    target_ref_or_name: &str,
    _text: &str,
) -> BackgroundActionResult {
    BackgroundActionResult {
        ok: false,
        mode: "background_uia".into(),
        action: "set_value".into(),
        target: target_ref_or_name.to_string(),
        window_title: String::new(),
        fallback_rect: None,
        message: "Windows UIA background set_value is available on Windows.".into(),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn background_focus(
    _window_hwnd: Option<isize>,
    _window_title_query: Option<&str>,
    target_ref_or_name: &str,
) -> BackgroundActionResult {
    BackgroundActionResult {
        ok: false,
        mode: "background_uia".into(),
        action: "focus".into(),
        target: target_ref_or_name.to_string(),
        window_title: String::new(),
        fallback_rect: None,
        message: "Windows UIA background focus is available on Windows.".into(),
    }
}

#[cfg(test)]
mod target_guard_tests {
    use super::validate_foreground_window_match;

    #[test]
    fn refuses_paste_into_opencode_when_game_or_chrome_is_target() {
        let forbidden = vec!["opencode".to_string()];
        let res = validate_foreground_window_match(
            999,
            "OpenCode — RicoAgent",
            "opencode.exe",
            Some(1234),
            Some("The Password Game - Google Chrome"),
            true,
            &forbidden,
        );
        assert!(res.is_err(), "Must refuse OS input when OpenCode is in foreground");
        assert!(res.unwrap_err().to_ascii_lowercase().contains("opencode"));
    }

    #[test]
    fn refuses_wrong_foreground_window_under_strict_target() {
        let res = validate_foreground_window_match(
            555,
            "Visual Studio Code",
            "Code.exe",
            Some(1234),
            Some("Google Chrome"),
            true,
            &[],
        );
        assert!(res.is_err(), "Must refuse mismatched foreground window under strict_target");
    }

    #[test]
    fn allows_matching_bound_hwnd_or_same_browser_process() {
        let forbidden = vec!["opencode".to_string()];
        assert!(validate_foreground_window_match(
            1234,
            "The Password Game - Google Chrome",
            "chrome.exe",
            Some(1234),
            Some("Google Chrome"),
            true,
            &forbidden,
        )
        .is_ok());

        // Same Chrome process even if tab title changed
        assert!(validate_foreground_window_match(
            5678,
            "New Tab - Google Chrome",
            "chrome.exe",
            Some(1234),
            Some("Google Chrome"),
            true,
            &forbidden,
        )
        .is_ok());
    }

    #[test]
    fn refuses_rico_own_overlay_window() {
        let res = validate_foreground_window_match(
            777,
            "Rico Live Pill",
            "rico-desktop.exe",
            None,
            None,
            false,
            &[],
        );
        assert!(res.is_err());
    }
}
