use serde::Serialize;
use std::path::PathBuf;
use std::process::Command;

use crate::os_control::uia;

#[derive(Debug, Clone, Serialize)]
pub struct AppLaunchResult {
    pub ok: bool,
    pub app: String,
    pub resolved_target: String,
    pub method: String,
    pub already_open: bool,
    pub message: String,
}

fn find_first_existing(candidates: &[PathBuf]) -> Option<PathBuf> {
    candidates.iter().find(|p| p.exists()).cloned()
}

#[cfg(target_os = "windows")]
fn find_chrome_exe() -> Option<PathBuf> {
    let mut paths = Vec::new();
    if let Ok(pf) = std::env::var("PROGRAMFILES") {
        paths.push(PathBuf::from(&pf).join("Google\\Chrome\\Application\\chrome.exe"));
    }
    if let Ok(pf86) = std::env::var("PROGRAMFILES(X86)") {
        paths.push(PathBuf::from(&pf86).join("Google\\Chrome\\Application\\chrome.exe"));
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        paths.push(PathBuf::from(&local).join("Google\\Chrome\\Application\\chrome.exe"));
    }
    find_first_existing(&paths)
}

#[cfg(target_os = "windows")]
fn find_vscode_exe() -> Option<PathBuf> {
    let mut paths = Vec::new();
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        paths.push(PathBuf::from(&local).join("Programs\\Microsoft VS Code\\Code.exe"));
    }
    if let Ok(pf) = std::env::var("PROGRAMFILES") {
        paths.push(PathBuf::from(&pf).join("Microsoft VS Code\\Code.exe"));
    }
    find_first_existing(&paths)
}

#[cfg(target_os = "windows")]
fn shell_open_target(target: &str) -> Result<(), String> {
    use windows::core::HSTRING;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let op = HSTRING::from("open");
    let file = HSTRING::from(target);
    let result = unsafe { ShellExecuteW(None, &op, &file, None, None, SW_SHOWNORMAL) };
    if (result.0 as isize) <= 32 {
        return Err(format!("ShellExecuteW failed for '{target}' (code={})", result.0 as isize));
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn user_folder(subfolder: &str) -> Option<String> {
    std::env::var("USERPROFILE")
        .ok()
        .map(|home| PathBuf::from(home).join(subfolder).to_string_lossy().to_string())
}

/// Launches or focuses a native app, folder, or URL cleanly on Windows (or Linux).
/// Supports everyday commands like `chrome`, `whatsapp`, `excel`, `vscode`, `downloads`,
/// `notepad`, `explorer`, `slack`, `discord`, `notion`, `edge`, `settings`, etc.
pub fn launch_app(app_query: &str, arg: Option<&str>) -> AppLaunchResult {
    let raw = app_query.trim();
    let normalized = raw.to_ascii_lowercase();
    let extra_arg = arg.map(|s| s.trim()).filter(|s| !s.is_empty());

    // Direct http(s) URL? Open directly in user's real Chrome (or default browser).
    if normalized.starts_with("http://") || normalized.starts_with("https://") {
        return launch_url(raw);
    }

    #[cfg(target_os = "windows")]
    {
        // 1. Folder shortcuts (Downloads, Documents, Desktop)
        if matches!(normalized.as_str(), "downloads" | "download" | "downloads folder") {
            if let Some(dir) = user_folder("Downloads") {
                return match Command::new("explorer.exe").arg(&dir).spawn() {
                    Ok(_) => AppLaunchResult {
                        ok: true,
                        app: raw.to_string(),
                        resolved_target: dir,
                        method: "explorer".into(),
                        already_open: false,
                        message: "Opened Downloads folder.".into(),
                    },
                    Err(e) => AppLaunchResult {
                        ok: false,
                        app: raw.to_string(),
                        resolved_target: dir,
                        method: "explorer".into(),
                        already_open: false,
                        message: format!("Failed to open Downloads: {e}"),
                    },
                };
            }
        }

        if matches!(normalized.as_str(), "documents" | "docs folder") {
            if let Some(dir) = user_folder("Documents") {
                if Command::new("explorer.exe").arg(&dir).spawn().is_ok() {
                    return AppLaunchResult {
                        ok: true,
                        app: raw.to_string(),
                        resolved_target: dir,
                        method: "explorer".into(),
                        already_open: false,
                        message: "Opened Documents folder.".into(),
                    };
                }
            }
        }

        if matches!(normalized.as_str(), "desktop" | "desktop folder") {
            if let Some(dir) = user_folder("Desktop") {
                if Command::new("explorer.exe").arg(&dir).spawn().is_ok() {
                    return AppLaunchResult {
                        ok: true,
                        app: raw.to_string(),
                        resolved_target: dir,
                        method: "explorer".into(),
                        already_open: false,
                        message: "Opened Desktop folder.".into(),
                    };
                }
            }
        }

        // 2. Chrome — launch real Chrome (with optional URL) or focus existing Chrome window
        if matches!(normalized.as_str(), "chrome" | "google chrome" | "browser") {
            if extra_arg.is_none() && uia::focus_window_by_title("Google Chrome").is_ok() {
                return AppLaunchResult {
                    ok: true,
                    app: "Google Chrome".into(),
                    resolved_target: "chrome.exe".into(),
                    method: "focus_existing".into(),
                    already_open: true,
                    message: "Focused your open Google Chrome window.".into(),
                };
            }

            if let Some(chrome_path) = find_chrome_exe() {
                let mut cmd = Command::new(&chrome_path);
                if let Some(u) = extra_arg {
                    cmd.arg(u);
                }
                if cmd.spawn().is_ok() {
                    return AppLaunchResult {
                        ok: true,
                        app: "Google Chrome".into(),
                        resolved_target: chrome_path.to_string_lossy().to_string(),
                        method: "spawn_exe".into(),
                        already_open: false,
                        message: match extra_arg {
                            Some(u) => format!("Opened {u} in your Google Chrome."),
                            None => "Opened Google Chrome.".into(),
                        },
                    };
                }
            }
            if shell_open_target(extra_arg.unwrap_or("chrome")).is_ok() {
                return AppLaunchResult {
                    ok: true,
                    app: "Google Chrome".into(),
                    resolved_target: "chrome".into(),
                    method: "shell_execute".into(),
                    already_open: false,
                    message: "Opened Google Chrome.".into(),
                };
            }
        }

        // 3. WhatsApp — focus existing Desktop window, else launch Store/URI WhatsApp, else Chrome WhatsApp Web
        if matches!(normalized.as_str(), "whatsapp" | "whats app" | "whatsapp desktop") {
            if uia::focus_window_by_title("WhatsApp").is_ok() {
                return AppLaunchResult {
                    ok: true,
                    app: "WhatsApp".into(),
                    resolved_target: "WhatsApp".into(),
                    method: "focus_existing".into(),
                    already_open: true,
                    message: "Focused your open WhatsApp window.".into(),
                };
            }

            if shell_open_target("whatsapp:").is_ok() {
                return AppLaunchResult {
                    ok: true,
                    app: "WhatsApp".into(),
                    resolved_target: "whatsapp:".into(),
                    method: "uri_protocol".into(),
                    already_open: false,
                    message: "Launched WhatsApp Desktop.".into(),
                };
            }

            if Command::new("explorer.exe")
                .arg("shell:AppsFolder\\5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App")
                .spawn()
                .is_ok()
            {
                return AppLaunchResult {
                    ok: true,
                    app: "WhatsApp".into(),
                    resolved_target: "AppsFolder\\WhatsAppDesktop".into(),
                    method: "uwp_appsfolder".into(),
                    already_open: false,
                    message: "Launched WhatsApp Desktop.".into(),
                };
            }

            // Fallback: open WhatsApp Web in the user's real Chrome
            return launch_url("https://web.whatsapp.com");
        }

        // 4. Known productivity & developer apps
        let known_spec: Option<(&str, &str, &str)> = match normalized.as_str() {
            "excel" | "microsoft excel" => Some(("Microsoft Excel", "Excel", "excel")),
            "word" | "microsoft word" => Some(("Microsoft Word", "Word", "winword")),
            "powerpoint" | "ppt" => Some(("PowerPoint", "PowerPoint", "powerpnt")),
            "notepad" => Some(("Notepad", "Notepad", "notepad.exe")),
            "calculator" | "calc" => Some(("Calculator", "Calculator", "calc.exe")),
            "explorer" | "file explorer" | "files" => {
                Some(("File Explorer", "File Explorer", "explorer.exe"))
            }
            "slack" => Some(("Slack", "Slack", "slack:")),
            "discord" => Some(("Discord", "Discord", "discord:")),
            "notion" => Some(("Notion", "Notion", "notion:")),
            "spotify" => Some(("Spotify", "Spotify", "spotify:")),
            "edge" | "microsoft edge" => Some(("Microsoft Edge", "Edge", "msedge")),
            "brave" => Some(("Brave", "Brave", "brave")),
            "firefox" => Some(("Firefox", "Firefox", "firefox")),
            "terminal" | "windows terminal" => Some(("Terminal", "Terminal", "wt.exe")),
            "powershell" => Some(("PowerShell", "PowerShell", "powershell.exe")),
            "settings" | "windows settings" => Some(("Settings", "Settings", "ms-settings:")),
            _ => None,
        };

        if let Some((display_name, window_hint, target)) = known_spec {
            if extra_arg.is_none() && uia::focus_window_by_title(window_hint).is_ok() {
                return AppLaunchResult {
                    ok: true,
                    app: display_name.into(),
                    resolved_target: target.into(),
                    method: "focus_existing".into(),
                    already_open: true,
                    message: format!("Focused open {display_name} window."),
                };
            }
            if shell_open_target(target).is_ok() {
                return AppLaunchResult {
                    ok: true,
                    app: display_name.into(),
                    resolved_target: target.into(),
                    method: "shell_execute".into(),
                    already_open: false,
                    message: format!("Opened {display_name}."),
                };
            }
        }

        // 5. VS Code
        if matches!(normalized.as_str(), "vscode" | "vs code" | "code" | "visual studio code") {
            if extra_arg.is_none() && uia::focus_window_by_title("Visual Studio Code").is_ok() {
                return AppLaunchResult {
                    ok: true,
                    app: "VS Code".into(),
                    resolved_target: "Code.exe".into(),
                    method: "focus_existing".into(),
                    already_open: true,
                    message: "Focused Visual Studio Code.".into(),
                };
            }
            if let Some(code_exe) = find_vscode_exe() {
                let mut cmd = Command::new(&code_exe);
                if let Some(a) = extra_arg {
                    cmd.arg(a);
                }
                if cmd.spawn().is_ok() {
                    return AppLaunchResult {
                        ok: true,
                        app: "VS Code".into(),
                        resolved_target: code_exe.to_string_lossy().to_string(),
                        method: "spawn_exe".into(),
                        already_open: false,
                        message: "Opened Visual Studio Code.".into(),
                    };
                }
            }
        }

        // 6. Generic: try focusing any open window matching query first, then ShellExecuteW
        if !raw.is_empty() && uia::focus_window_by_title(raw).is_ok() {
            return AppLaunchResult {
                ok: true,
                app: raw.to_string(),
                resolved_target: raw.to_string(),
                method: "focus_existing".into(),
                already_open: true,
                message: format!("Focused open window matching '{raw}'."),
            };
        }

        match shell_open_target(raw) {
            Ok(()) => AppLaunchResult {
                ok: true,
                app: raw.to_string(),
                resolved_target: raw.to_string(),
                method: "shell_execute".into(),
                already_open: false,
                message: format!("Opened {raw}."),
            },
            Err(err) => AppLaunchResult {
                ok: false,
                app: raw.to_string(),
                resolved_target: raw.to_string(),
                method: "shell_execute".into(),
                already_open: false,
                message: format!("Could not open '{raw}': {err}"),
            },
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let target = match normalized.as_str() {
            "chrome" | "google chrome" => "google-chrome",
            "vscode" | "vs code" => "code",
            "downloads" => "~/Downloads",
            _ => raw,
        };
        let spawned = if let Some(u) = extra_arg {
            Command::new(target).arg(u).spawn()
        } else {
            Command::new("xdg-open").arg(target).spawn().or_else(|_| Command::new(target).spawn())
        };
        match spawned {
            Ok(_) => AppLaunchResult {
                ok: true,
                app: raw.to_string(),
                resolved_target: target.to_string(),
                method: "xdg_open".into(),
                already_open: false,
                message: format!("Opened {raw}."),
            },
            Err(err) => AppLaunchResult {
                ok: false,
                app: raw.to_string(),
                resolved_target: target.to_string(),
                method: "xdg_open".into(),
                already_open: false,
                message: format!("Could not open '{raw}': {err}"),
            },
        }
    }
}

pub fn launch_url(url: &str) -> AppLaunchResult {
    let clean = url.trim();

    #[cfg(target_os = "windows")]
    {
        if let Some(chrome) = find_chrome_exe() {
            if Command::new(&chrome).arg(clean).spawn().is_ok() {
                return AppLaunchResult {
                    ok: true,
                    app: "Google Chrome".into(),
                    resolved_target: clean.to_string(),
                    method: "chrome_url".into(),
                    already_open: false,
                    message: format!("Opened {clean} in your Chrome."),
                };
            }
        }
        match shell_open_target(clean) {
            Ok(()) => AppLaunchResult {
                ok: true,
                app: "Browser".into(),
                resolved_target: clean.to_string(),
                method: "shell_execute".into(),
                already_open: false,
                message: format!("Opened {clean}."),
            },
            Err(err) => AppLaunchResult {
                ok: false,
                app: "Browser".into(),
                resolved_target: clean.to_string(),
                method: "shell_execute".into(),
                already_open: false,
                message: err,
            },
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        match Command::new("xdg-open").arg(clean).spawn() {
            Ok(_) => AppLaunchResult {
                ok: true,
                app: "Browser".into(),
                resolved_target: clean.to_string(),
                method: "xdg_open".into(),
                already_open: false,
                message: format!("Opened {clean}."),
            },
            Err(err) => AppLaunchResult {
                ok: false,
                app: "Browser".into(),
                resolved_target: clean.to_string(),
                method: "xdg_open".into(),
                already_open: false,
                message: err.to_string(),
            },
        }
    }
}
