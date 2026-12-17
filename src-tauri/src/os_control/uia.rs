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

static REF_CACHE: OnceLock<Mutex<HashMap<String, CachedUiaEntry>>> = OnceLock::new();

fn ref_cache() -> &'static Mutex<HashMap<String, CachedUiaEntry>> {
    REF_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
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
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::Accessibility::*;
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetForegroundWindow, GetWindowRect, GetWindowTextLengthW, GetWindowTextW,
        GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetForegroundWindow, ShowWindow,
        SW_RESTORE,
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

    struct EnumCollector {
        foreground: HWND,
        items: Vec<DesktopWindowInfo>,
    }

    unsafe extern "system" fn enum_windows_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let collector = &mut *(lparam.0 as *mut EnumCollector);
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        let title = window_title(hwnd);
        if title.trim().is_empty() {
            return BOOL(1);
        }
        // Skip Rico's own transparent overlay windows from OS target lists
        if title == "Rico Screen Overlay" || title == "Rico Live Pill" {
            return BOOL(1);
        }

        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_err() {
            return BOOL(1);
        }
        let w = rect.right - rect.left;
        let h = rect.bottom - rect.top;
        if w < 40 || h < 40 {
            return BOOL(1);
        }

        collector.items.push(DesktopWindowInfo {
            hwnd: hwnd.0 as isize,
            title,
            process_name: process_name_for_hwnd(hwnd),
            x: rect.left,
            y: rect.top,
            width: w,
            height: h,
            is_foreground: hwnd == collector.foreground,
        });
        BOOL(1)
    }

    pub fn list_windows() -> Vec<DesktopWindowInfo> {
        let mut collector = EnumCollector {
            foreground: unsafe { GetForegroundWindow() },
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
            .into_iter()
            .find(|w| w.is_foreground)
            .ok_or_else(|| "No active foreground desktop window found.".to_string())
    }

    pub fn focus_window_by_hwnd(hwnd_raw: isize) -> Result<(), String> {
        let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
        unsafe {
            if IsIconic(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_RESTORE);
            }
            if !SetForegroundWindow(hwnd).as_bool() {
                // Retry once after SW_RESTORE
                let _ = ShowWindow(hwnd, SW_RESTORE);
                let _ = SetForegroundWindow(hwnd);
            }
        }
        Ok(())
    }

    pub fn focus_window_by_title(query: &str) -> Result<DesktopWindowInfo, String> {
        let win = resolve_target_window(None, Some(query))?;
        focus_window_by_hwnd(win.hwnd)?;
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

    #[allow(non_upper_case_globals)]
    fn is_interactive_control_type(ct: UIA_CONTROLTYPE_ID) -> bool {
        matches!(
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
        )
    }

    fn create_uia() -> Result<IUIAutomation, String> {
        ensure_com();
        unsafe {
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
                .map_err(|e| format!("Failed to initialize Windows UI Automation: {e}"))
        }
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

        let cond = match unsafe { uia.ControlViewCondition() } {
            Ok(c) => c,
            Err(err) => {
                return UiaTreeSnapshot {
                    ok: false,
                    window_hwnd: target.hwnd,
                    window_title: target.title,
                    process_name: target.process_name,
                    elements: Vec::new(),
                    captured_ms: start.elapsed().as_millis() as u64,
                    error: Some(format!("ControlViewCondition failed: {err}")),
                };
            }
        };

        let found = match unsafe { root.FindAll(TreeScope_Subtree, &cond) } {
            Ok(arr) => arr,
            Err(err) => {
                return UiaTreeSnapshot {
                    ok: false,
                    window_hwnd: target.hwnd,
                    window_title: target.title,
                    process_name: target.process_name,
                    elements: Vec::new(),
                    captured_ms: start.elapsed().as_millis() as u64,
                    error: Some(format!("UIA FindAll failed: {err}")),
                };
            }
        };

        let total_len = unsafe { found.Length().unwrap_or(0) }.max(0) as usize;
        let limit = max_elements.clamp(10, 220);
        let mut nodes = Vec::with_capacity(limit.min(total_len));
        let mut new_cache = HashMap::new();

        for i in 0..total_len {
            if nodes.len() >= limit {
                break;
            }
            let el = match unsafe { found.GetElement(i as i32) } {
                Ok(e) => e,
                Err(_) => continue,
            };

            let ct = unsafe { el.CurrentControlType().unwrap_or(UIA_CustomControlTypeId) };
            let name = unsafe { el.CurrentName().map(|b| b.to_string()).unwrap_or_default() }
                .trim()
                .to_string();
            let automation_id =
                unsafe { el.CurrentAutomationId().map(|b| b.to_string()).unwrap_or_default() }
                    .trim()
                    .to_string();

            if !is_interactive_control_type(ct) && name.is_empty() {
                continue;
            }

            let is_offscreen = unsafe { el.CurrentIsOffscreen().map(|b| b.as_bool()).unwrap_or(false) };
            if is_offscreen {
                continue;
            }

            let rect_raw = unsafe { el.CurrentBoundingRectangle().unwrap_or_default() };
            let rw = rect_raw.right - rect_raw.left;
            let rh = rect_raw.bottom - rect_raw.top;
            if rw < 4 || rh < 4 {
                continue;
            }

            let is_enabled = unsafe { el.CurrentIsEnabled().map(|b| b.as_bool()).unwrap_or(true) };
            let is_password = unsafe { el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(false) };
            let is_sensitive = safety::is_sensitive_field(&name, &automation_id, is_password);

            let supports_invoke = unsafe {
                el.GetCurrentPattern(UIA_InvokePatternId).is_ok()
                    || el.GetCurrentPattern(UIA_TogglePatternId).is_ok()
                    || el.GetCurrentPattern(UIA_SelectionItemPatternId).is_ok()
                    || el.GetCurrentPattern(UIA_ExpandCollapsePatternId).is_ok()
            };

            let (supports_value, value) = match unsafe { el.GetCurrentPattern(UIA_ValuePatternId) } {
                Ok(pat_unk) => {
                    if is_sensitive {
                        (true, Some("[REDACTED]".to_string()))
                    } else if let Ok(vp) = pat_unk.cast::<IUIAutomationValuePattern>() {
                        let v = unsafe { vp.CurrentValue().map(|b| b.to_string()).ok() }
                            .map(|s| s.chars().take(120).collect::<String>());
                        (true, v)
                    } else {
                        (true, None)
                    }
                }
                Err(_) => (false, None),
            };

            if !supports_invoke && !supports_value && !is_interactive_control_type(ct) {
                continue;
            }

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
                    hwnd: target.hwnd,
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

        if let Ok(mut guard) = ref_cache().lock() {
            *guard = new_cache;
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
        let clean = target_ref_or_name.trim();
        let cached = ref_cache()
            .lock()
            .ok()
            .and_then(|g| g.get(clean).cloned());

        let effective_hwnd = cached.as_ref().map(|c| c.hwnd).unwrap_or(hwnd_raw);
        let hwnd = HWND(effective_hwnd as *mut core::ffi::c_void);
        let root = unsafe { uia.ElementFromHandle(hwnd) }
            .map_err(|e| format!("Could not open target window handle: {e}"))?;
        let cond = unsafe { uia.ControlViewCondition() }
            .map_err(|e| format!("ControlViewCondition failed: {e}"))?;
        let found = unsafe { root.FindAll(TreeScope_Subtree, &cond) }
            .map_err(|e| format!("UIA FindAll failed: {e}"))?;

        let len = unsafe { found.Length().unwrap_or(0) }.max(0) as usize;
        let query_lower = clean.to_ascii_lowercase();

        for i in 0..len {
            let el = match unsafe { found.GetElement(i as i32) } {
                Ok(e) => e,
                Err(_) => continue,
            };
            let name = unsafe { el.CurrentName().map(|b| b.to_string()).unwrap_or_default() }
                .trim()
                .to_string();
            let auto_id =
                unsafe { el.CurrentAutomationId().map(|b| b.to_string()).unwrap_or_default() }
                    .trim()
                    .to_string();
            let rect_raw = unsafe { el.CurrentBoundingRectangle().unwrap_or_default() };
            let rect = UiRect {
                x: rect_raw.left,
                y: rect_raw.top,
                width: (rect_raw.right - rect_raw.left).max(0),
                height: (rect_raw.bottom - rect_raw.top).max(0),
            };
            let is_password =
                unsafe { el.CurrentIsPassword().map(|b| b.as_bool()).unwrap_or(false) };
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

        // 1. InvokePattern (Buttons, MenuItems, Links) — true background, zero mouse hijack!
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

        // 2. TogglePattern (Checkboxes, Switches)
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

        // 3. SelectionItemPattern (Tabs, List items, WhatsApp chat rows)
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

        // 4. ExpandCollapsePattern (Dropdowns, Tree nodes)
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

        if sensitive {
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
}

#[cfg(target_os = "windows")]
pub use win_impl::{
    background_invoke, background_set_value, focus_window_by_hwnd, focus_window_by_title,
    list_windows, read_ui_tree,
};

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
