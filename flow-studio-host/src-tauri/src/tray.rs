//! The tray icon and its menu: header (name and status), Run now, Pause or Resume schedule, Open panel,
//! Notifications, last run, Start with Windows, Quit.

use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Wry};

use crate::host::Host;
use crate::i18n::t;
use crate::manifest::PanelMode;

pub struct TrayItems {
    menu: Menu<Wry>,
    header: MenuItem<Wry>,
    pause: MenuItem<Wry>,
    notifications: CheckMenuItem<Wry>,
    last_run: MenuItem<Wry>,
    autostart: CheckMenuItem<Wry>,
}

static ITEMS: Mutex<Option<TrayItems>> = Mutex::new(None);

fn pause_text(host: &Host) -> String {
    if host.status.lock().unwrap()["paused"].as_bool().unwrap_or(false) {
        t("tray.resume", &[])
    } else {
        t("tray.pause", &[])
    }
}

pub fn build(app: &AppHandle, host: &Host) -> tauri::Result<()> {
    let header = MenuItem::with_id(app, "header", host.header_text(), false, None::<&str>)?;
    let run_now = MenuItem::with_id(app, "run-now", t("tray.runNow", &[]), true, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", pause_text(host), true, None::<&str>)?;
    let panel_text = if host.ctx.manifest().options.panel == PanelMode::Follow { t("tray.openPanel", &[]) } else { t("tray.openPanelEdit", &[]) };
    let panel = MenuItem::with_id(app, "open-panel", panel_text, true, None::<&str>)?;
    let notifications = CheckMenuItem::with_id(app, "notifications", t("tray.notifications", &[]), true, host.prefs.lock().unwrap().notifications, None::<&str>)?;
    let last_run = MenuItem::with_id(app, "last-run", host.last_run_text(), false, None::<&str>)?;
    let autostart = CheckMenuItem::with_id(app, "autostart", t("tray.autostart", &[]), true, host.autostart_enabled(), None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", t("tray.quit", &[]), true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &header,
            &PredefinedMenuItem::separator(app)?,
            &run_now,
            &pause,
            &panel,
            &notifications,
            &PredefinedMenuItem::separator(app)?,
            &last_run,
            &autostart,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    if host.ctx.manifest().options.tray {
        let mut builder = TrayIconBuilder::with_id("main").tooltip(host.name()).menu(&menu).show_menu_on_left_click(true).on_menu_event(|_app, event| {
            let id = event.id().as_ref().to_string();
            std::thread::spawn(move || {
                crate::host::host().on_menu(&id);
            });
        });
        if let Some(icon) = app.default_window_icon().cloned() {
            builder = builder.icon(icon);
        }
        builder.build(app)?;
    }
    *ITEMS.lock().unwrap() = Some(TrayItems { menu, header, pause, notifications, last_run, autostart });
    Ok(())
}

/// Brings the menu texts and checks in line with the host's status.
pub fn update(_app: &AppHandle, host: &Host) {
    let guard = ITEMS.lock().unwrap();
    let Some(items) = guard.as_ref() else { return };
    let _ = items.header.set_text(host.header_text());
    let _ = items.pause.set_text(pause_text(host));
    let _ = items.notifications.set_checked(host.prefs.lock().unwrap().notifications);
    let _ = items.last_run.set_text(host.last_run_text());
    let _ = items.autostart.set_checked(host.autostart_enabled());
}

/// The menu as the test hooks report it.
pub fn items_json() -> Value {
    let guard = ITEMS.lock().unwrap();
    let Some(items) = guard.as_ref() else { return json!([]) };
    let list = items.menu.items().unwrap_or_default();
    Value::Array(
        list.iter()
            .filter_map(|item| {
                if let Some(m) = item.as_menuitem() {
                    Some(json!({ "id": m.id().as_ref(), "kind": "item", "text": m.text().unwrap_or_default(), "enabled": m.is_enabled().unwrap_or(false) }))
                } else if let Some(c) = item.as_check_menuitem() {
                    Some(json!({ "id": c.id().as_ref(), "kind": "check", "text": c.text().unwrap_or_default(), "enabled": c.is_enabled().unwrap_or(false), "checked": c.is_checked().unwrap_or(false) }))
                } else {
                    item.as_predefined_menuitem().map(|_| json!({ "kind": "separator" }))
                }
            })
            .collect(),
    )
}
