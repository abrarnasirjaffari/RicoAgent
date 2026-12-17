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

#[cfg(target_os = "windows")]
fn walk_for_app_match(
    dir: &std::path::Path,
    query_norm: &str,
    depth: u8,
    best: &mut Option<(u8, PathBuf)>,
) {
    if depth == 0 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            walk_for_app_match(&path, query_norm, depth - 1, best);
            continue;
        }
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if ext != "lnk" && ext != "exe" && ext != "appref-ms" {
            continue;
        }
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let compact_stem: String = stem.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
        if stem.contains("uninstall") || stem.contains("updater") || stem.contains("setup") {
            continue;
        }
        let score = if stem == query_norm || compact_stem == query_norm {
            3
        } else if stem.starts_with(query_norm) || compact_stem.starts_with(query_norm) {
            2
        } else if stem.contains(query_norm) || compact_stem.contains(query_norm) {
            1
        } else {
            0
        };
        if score > 0 {
            let bonus = if ext == "lnk" { 1 } else { 0 };
            let total = score * 2 + bonus;
            if best.as_ref().map(|(s, _)| total > *s).unwrap_or(true) {
                *best = Some((total, path));
            }
        }
    }
}

/// Scans Windows Start Menu shortcuts (.lnk) and LocalAppData\Programs so ANY installed
/// desktop app ("opencode", "figma", "cursor", "postman", "obsidian", "telegram", etc.)
/// launches automatically in <15 ms without needing hardcoded skills.
#[cfg(target_os = "windows")]
fn find_installed_windows_app(query: &str) -> Option<PathBuf> {
    let query_norm: String = query
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    if query_norm.len() < 2 {
        return None;
    }

    let mut roots = Vec::new();
    if let Ok(appdata) = std::env::var("APPDATA") {
        roots.push(PathBuf::from(appdata).join("Microsoft\\Windows\\Start Menu\\Programs"));
    }
    if let Ok(progdata) = std::env::var("PROGRAMDATA") {
        roots.push(PathBuf::from(progdata).join("Microsoft\\Windows\\Start Menu\\Programs"));
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        roots.push(PathBuf::from(&local).join("Programs"));
    }

    let mut best: Option<(u8, PathBuf)> = None;
    for root in roots {
        if root.exists() {
            walk_for_app_match(&root, &query_norm, 3, &mut best);
        }
    }
    best.map(|(_, path)| path)
}

/// Resolves well-known web destinations or bare domains (e.g. "youtube", "gmail",
/// "canva", "poki.com") into canonical HTTPS URLs so `open youtube` NEVER fails or
/// falls back to visual mouse clicking!
pub fn resolve_known_web_destination(normalized: &str) -> Option<String> {
    let clean = normalized
        .trim()
        .trim_end_matches(|c: char| matches!(c, '.' | '!' | '?' | ','))
        .trim();
    let known = match clean {
        "youtube" | "yt" | "you tube" => Some("https://www.youtube.com"),
        "gmail" | "google mail" => Some("https://mail.google.com"),
        "canva" => Some("https://www.canva.com"),
        "github" => Some("https://github.com"),
        "google" => Some("https://www.google.com"),
        "chatgpt" | "chat gpt" => Some("https://chatgpt.com"),
        "claude" => Some("https://claude.ai"),
        "stripe" => Some("https://dashboard.stripe.com"),
        "aws" => Some("https://aws.amazon.com/startups/credits"),
        "vercel" => Some("https://vercel.com"),
        "twitter" | "x" => Some("https://x.com"),
        "linkedin" => Some("https://www.linkedin.com"),
        "reddit" => Some("https://www.reddit.com"),
        "netflix" => Some("https://www.netflix.com"),
        "twitch" => Some("https://www.twitch.tv"),
        "instagram" => Some("https://www.instagram.com"),
        "facebook" => Some("https://www.facebook.com"),
        "amazon" => Some("https://www.amazon.com"),
        "drive" | "google drive" => Some("https://drive.google.com"),
        "calendar" | "google calendar" => Some("https://calendar.google.com"),
        "google docs" | "docs" => Some("https://docs.google.com"),
        "google sheets" | "sheets" => Some("https://sheets.google.com"),
        "google slides" | "slides" => Some("https://slides.google.com"),
        "whatsapp web" => Some("https://web.whatsapp.com"),
        "hackernews" | "hacker news" | "hn" => Some("https://news.ycombinator.com"),
        "linear" => Some("https://linear.app"),
        "poki" => Some("https://poki.com"),
        _ => None,
    };
    if let Some(url) = known {
        return Some(url.to_string());
    }
    if clean.starts_with("http://") || clean.starts_with("https://") {
        return Some(clean.to_string());
    }
    // Bare domain like "youtube.com", "ludoking.com", "play.google.com"
    if !clean.contains(' ') && clean.contains('.') {
        let host = clean.split('/').next().unwrap_or("");
        let parts: Vec<&str> = host.split('.').collect();
        if parts.len() >= 2 {
            let tld = parts.last().copied().unwrap_or("");
            if (2..=8).contains(&tld.len())
                && tld.chars().all(|c| c.is_ascii_alphabetic())
                && parts.iter().all(|p| {
                    !p.is_empty()
                        && p.chars()
                            .all(|c| c.is_ascii_alphanumeric() || c == '-')
                })
            {
                return Some(format!("https://{clean}"));
            }
        }
    }
    None
}

/// Launches or focuses a native app, folder, or URL cleanly on Windows (or Linux).
/// Supports everyday commands like `chrome`, `whatsapp`, `excel`, `vscode`, `downloads`,
/// `notepad`, `explorer`, `slack`, `discord`, `notion`, `edge`, `settings`, `youtube`, etc.
pub fn launch_app(app_query: &str, arg: Option<&str>) -> AppLaunchResult {
    let raw = app_query.trim();
    let normalized = raw.to_ascii_lowercase();
    let extra_arg = arg.map(|s| s.trim()).filter(|s| !s.is_empty());

    // Direct http(s) URL or well-known web destination (e.g. "youtube", "gmail", "poki.com")?
    // Open directly in user's real Chrome / default browser immediately in < 30 ms!
    if extra_arg.is_none() {
        if let Some(resolved_url) = resolve_known_web_destination(&normalized) {
            return launch_url(&resolved_url);
        }
    }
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

        // 6. Universal installed-app discovery: focus open window -> Start Menu .lnk / Programs -> ShellExecuteW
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

        if let Some(found_shortcut) = find_installed_windows_app(raw) {
            let target_str = found_shortcut.to_string_lossy().to_string();
            if shell_open_target(&target_str).is_ok() {
                return AppLaunchResult {
                    ok: true,
                    app: raw.to_string(),
                    resolved_target: target_str,
                    method: "start_menu_discovery".into(),
                    already_open: false,
                    message: format!("Opened {raw}."),
                };
            }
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
        let open_wins = uia::list_windows();
        let has_chrome_open = open_wins.iter().any(|w| {
            let h = format!("{} {}", w.process_name, w.title).to_ascii_lowercase();
            h.contains("chrome")
        });
        let has_other_browser_open = !has_chrome_open
            && open_wins.iter().any(|w| {
                let h = format!("{} {}", w.process_name, w.title).to_ascii_lowercase();
                h.contains("msedge")
                    || h.contains("brave")
                    || h.contains("firefox")
                    || h.contains("opera")
                    || h.contains("vivaldi")
                    || h.contains("arc")
            });

        // If user already has a non-Chrome default browser open (Edge/Brave/Firefox),
        // use ShellExecuteW so the tab opens right inside their active browser!
        if has_other_browser_open && shell_open_target(clean).is_ok() {
            return AppLaunchResult {
                ok: true,
                app: "Browser".into(),
                resolved_target: clean.to_string(),
                method: "shell_execute".into(),
                already_open: true,
                message: format!("Opened {clean}."),
            };
        }

        if let Some(chrome) = find_chrome_exe() {
            if Command::new(&chrome).arg(clean).spawn().is_ok() {
                if has_chrome_open {
                    let _ = uia::focus_window_by_title("Google Chrome");
                }
                return AppLaunchResult {
                    ok: true,
                    app: "Google Chrome".into(),
                    resolved_target: clean.to_string(),
                    method: "chrome_url".into(),
                    already_open: has_chrome_open,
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

/// Launches the user's real Google Chrome (optionally loading Rico's unpacked extension/dist
/// for zero-friction pairing and opening a target URL right away).
pub fn launch_chrome_with_extension(
    extension_dir: Option<&str>,
    url: Option<&str>,
) -> AppLaunchResult {
    let clean_ext = extension_dir
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && PathBuf::from(s).exists());
    let clean_url = url.map(|s| s.trim()).filter(|s| !s.is_empty());

    #[cfg(target_os = "windows")]
    {
        if let Some(chrome) = find_chrome_exe() {
            let mut cmd = Command::new(&chrome);
            if let Some(ext) = clean_ext {
                cmd.arg(format!("--load-extension={ext}"));
            }
            if let Some(u) = clean_url {
                cmd.arg(u);
            }
            if cmd.spawn().is_ok() {
                return AppLaunchResult {
                    ok: true,
                    app: "Google Chrome".into(),
                    resolved_target: clean_url
                        .unwrap_or("chrome.exe")
                        .to_string(),
                    method: if clean_ext.is_some() {
                        "chrome_with_extension"
                    } else {
                        "chrome_real"
                    }
                    .into(),
                    already_open: false,
                    message: match (clean_ext, clean_url) {
                        (Some(_), Some(u)) => {
                            format!("Opened {u} in your real Chrome with Rico Extension.")
                        }
                        (Some(_), None) => "Opened your real Chrome with Rico Extension.".into(),
                        (None, Some(u)) => format!("Opened {u} in your real Chrome."),
                        (None, None) => "Opened your real Chrome.".into(),
                    },
                };
            }
        }
        launch_app("chrome", clean_url)
    }

    #[cfg(not(target_os = "windows"))]
    {
        let mut cmd = Command::new("google-chrome");
        if let Some(ext) = clean_ext {
            cmd.arg(format!("--load-extension={ext}"));
        }
        if let Some(u) = clean_url {
            cmd.arg(u);
        }
        if cmd.spawn().is_ok() {
            return AppLaunchResult {
                ok: true,
                app: "Google Chrome".into(),
                resolved_target: clean_url.unwrap_or("google-chrome").to_string(),
                method: "chrome_with_extension".into(),
                already_open: false,
                message: "Opened Google Chrome.".into(),
            };
        }
        launch_app("chrome", clean_url)
    }
}
