use std::sync::OnceLock;
use tauri::{App, Runtime};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::{overlay, tray};

static ACTIVE_SUMMON_SHORTCUT: OnceLock<String> = OnceLock::new();
static ACTIVE_WORKSPACE_SHORTCUT: OnceLock<String> = OnceLock::new();

pub fn active_summon_shortcut_label() -> String {
    ACTIVE_SUMMON_SHORTCUT
        .get()
        .cloned()
        .unwrap_or_else(|| "Ctrl+Space".to_string())
}

pub fn active_workspace_shortcut_label() -> String {
    ACTIVE_WORKSPACE_SHORTCUT
        .get()
        .cloned()
        .unwrap_or_else(|| "Ctrl+Shift+R".to_string())
}

pub fn init_plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    let pill_primary = Shortcut::new(Some(Modifiers::CONTROL), Code::Space);
    let pill_fallback = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Space);
    let workspace_primary = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyR);

    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(move |app, shortcut, event| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            if shortcut == &pill_primary || shortcut == &pill_fallback {
                overlay::toggle_overlay(app);
            } else if shortcut == &workspace_primary {
                tray::toggle_main_window(app);
            }
        })
        .build()
}

pub fn register_default_shortcuts(app: &App) -> tauri::Result<()> {
    let pill_primary = Shortcut::new(Some(Modifiers::CONTROL), Code::Space);
    match app.global_shortcut().register(pill_primary) {
        Ok(()) => {
            let _ = ACTIVE_SUMMON_SHORTCUT.set("Ctrl+Space".to_string());
        }
        Err(primary_err) => {
            eprintln!(
                "[rico] Ctrl+Space is already in use ({primary_err}); falling back to Ctrl+Shift+Space"
            );
            let pill_fallback =
                Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Space);
            match app.global_shortcut().register(pill_fallback) {
                Ok(()) => {
                    let _ = ACTIVE_SUMMON_SHORTCUT.set("Ctrl+Shift+Space".to_string());
                }
                Err(fallback_err) => {
                    eprintln!(
                        "[rico] Could not register fallback pill summon shortcut ({fallback_err})"
                    );
                    let _ = ACTIVE_SUMMON_SHORTCUT.set("Unavailable".to_string());
                }
            }
        }
    }

    let workspace_primary = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyR);
    match app.global_shortcut().register(workspace_primary) {
        Ok(()) => {
            let _ = ACTIVE_WORKSPACE_SHORTCUT.set("Ctrl+Shift+R".to_string());
        }
        Err(err) => {
            eprintln!("[rico] Could not register Ctrl+Shift+R workspace shortcut ({err})");
            let _ = ACTIVE_WORKSPACE_SHORTCUT.set("Tray Click".to_string());
        }
    }

    Ok(())
}
