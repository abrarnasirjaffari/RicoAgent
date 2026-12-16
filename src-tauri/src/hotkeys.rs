use std::sync::OnceLock;
use tauri::{App, Runtime};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::tray;

static ACTIVE_SUMMON_SHORTCUT: OnceLock<String> = OnceLock::new();

pub fn active_summon_shortcut_label() -> String {
    ACTIVE_SUMMON_SHORTCUT
        .get()
        .cloned()
        .unwrap_or_else(|| "Ctrl+Space".to_string())
}

pub fn init_plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    let primary = Shortcut::new(Some(Modifiers::CONTROL), Code::Space);
    let fallback = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Space);

    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(move |app, shortcut, event| {
            if event.state() != ShortcutState::Pressed {
                return;
            }
            if shortcut == &primary || shortcut == &fallback {
                tray::toggle_main_window(app);
            }
        })
        .build()
}

pub fn register_default_shortcuts(app: &App) -> tauri::Result<()> {
    let primary = Shortcut::new(Some(Modifiers::CONTROL), Code::Space);
    match app.global_shortcut().register(primary) {
        Ok(()) => {
            let _ = ACTIVE_SUMMON_SHORTCUT.set("Ctrl+Space".to_string());
        }
        Err(primary_err) => {
            eprintln!(
                "[rico] Ctrl+Space is already in use ({primary_err}); falling back to Ctrl+Shift+Space"
            );
            let fallback = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::Space);
            match app.global_shortcut().register(fallback) {
                Ok(()) => {
                    let _ = ACTIVE_SUMMON_SHORTCUT.set("Ctrl+Shift+Space".to_string());
                }
                Err(fallback_err) => {
                    eprintln!(
                        "[rico] Could not register fallback summon shortcut ({fallback_err})"
                    );
                    let _ = ACTIVE_SUMMON_SHORTCUT.set("Unavailable".to_string());
                }
            }
        }
    }

    Ok(())
}
