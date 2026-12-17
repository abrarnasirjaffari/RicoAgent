use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Emitter, Manager, Runtime,
};

use crate::overlay;

pub const TRAY_ID: &str = "rico-tray";

pub fn summon_or_focus_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = app.emit("rico://summon", ());
    }
}

pub fn hide_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
}

pub fn toggle_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let is_visible = window.is_visible().unwrap_or(false);
        let is_minimized = window.is_minimized().unwrap_or(false);
        let is_focused = window.is_focused().unwrap_or(false);

        if is_visible && !is_minimized && is_focused {
            let _ = window.hide();
        } else {
            summon_or_focus_main(app);
        }
    }
}

pub fn setup_tray(app: &App) -> tauri::Result<()> {
    let pill_item = MenuItem::with_id(
        app,
        "toggle_pill",
        "Floating Live Pill (Ctrl+Space)",
        true,
        None::<&str>,
    )?;
    let show_item = MenuItem::with_id(
        app,
        "show_rico",
        "Open Rico Workspace (Ctrl+Shift+R)",
        true,
        None::<&str>,
    )?;
    let live_item = MenuItem::with_id(app, "open_live", "Open Live Control", true, None::<&str>)?;
    let stop_item = MenuItem::with_id(
        app,
        "emergency_stop",
        "Emergency Stop (Esc Esc)",
        true,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit_rico", "Quit Rico", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &pill_item,
            &show_item,
            &live_item,
            &stop_item,
            &separator,
            &quit_item,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Rico — Local AI CFO & Live Co-Pilot")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "toggle_pill" => {
                overlay::toggle_overlay(app);
            }
            "show_rico" => {
                summon_or_focus_main(app);
            }
            "open_live" => {
                summon_or_focus_main(app);
                let _ = overlay::show_overlay(app);
                let _ = app.emit("rico://tray-live-mode", ());
            }
            "emergency_stop" => {
                overlay::clear_canvas_ink(app);
                let _ = app.emit("rico://emergency-stop", ());
            }
            "quit_rico" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder.build(app)?;
    Ok(())
}
