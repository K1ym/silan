use silan_desktop_core::{
    project_tray_presentation, read_local_daemon_token, ClientError, LockTriggerReason,
    LoopbackDaemonClient, TrayVisualState,
};
use std::sync::Arc;
use std::time::Duration;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};

use crate::{focus_main_window_internal, quick_summon, trigger_system_lock, DesktopAppState};

const MENU_STATUS_ID: &str = "status";
const MENU_DETAIL_ID: &str = "detail";
const MENU_OPEN_ID: &str = "open";
const MENU_QUICK_SUMMON_ID: &str = "quick-summon";
const MENU_LOCK_ID: &str = "lock-now";
const MENU_QUIT_ID: &str = "quit";

pub struct TrayMenuHandles {
    pub tray: TrayIcon<Wry>,
    pub status_item: MenuItem<Wry>,
    pub detail_item: MenuItem<Wry>,
    pub quick_summon_item: MenuItem<Wry>,
    pub lock_item: MenuItem<Wry>,
}

pub fn setup_tray(app: &AppHandle) -> Result<(), String> {
    let initial = project_tray_presentation(&TrayVisualState::Starting);

    let status_item = MenuItem::with_id(app, MENU_STATUS_ID, &initial.status_line, false, None::<&str>)
        .map_err(|e| format!("TrayMenuStatusError: {e}"))?;
    let detail_item = MenuItem::with_id(
        app,
        MENU_DETAIL_ID,
        initial.detail_line.as_deref().unwrap_or("Starting…"),
        false,
        None::<&str>,
    )
    .map_err(|e| format!("TrayMenuDetailError: {e}"))?;
    let sep_top = PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?;
    let open_item = MenuItem::with_id(app, MENU_OPEN_ID, "Open Silan", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let quick_summon_item = MenuItem::with_id(
        app,
        MENU_QUICK_SUMMON_ID,
        "Quick Summon",
        initial.quick_summon_enabled,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let lock_item = MenuItem::with_id(
        app,
        MENU_LOCK_ID,
        "Lock Now",
        initial.lock_enabled,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let sep_bottom = PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT_ID, "Quit Silan", true, None::<&str>)
        .map_err(|e| e.to_string())?;

    let menu = Menu::with_items(
        app,
        &[
            &status_item,
            &detail_item,
            &sep_top,
            &open_item,
            &quick_summon_item,
            &lock_item,
            &sep_bottom,
            &quit_item,
        ],
    )
    .map_err(|e| format!("TrayMenuBuildError: {e}"))?;

    #[cfg(target_os = "macos")]
    let icon_bytes: &[u8] = include_bytes!("../icons/tray-icon-template.png");
    #[cfg(not(target_os = "macos"))]
    let icon_bytes: &[u8] = include_bytes!("../icons/tray-icon.png");

    let icon = Image::from_bytes(icon_bytes).map_err(|e| format!("TrayIconDecodeError: {e}"))?;

    let mut builder = TrayIconBuilder::with_id("silan-tray")
        .icon(icon)
        .tooltip(&initial.tooltip)
        .menu(&menu)
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_OPEN_ID => focus_main_window_internal(app),
            MENU_QUICK_SUMMON_ID => quick_summon::toggle_quick_summon_window(app),
            MENU_LOCK_ID => {
                let app_clone = app.clone();
                std::thread::spawn(move || {
                    if let Err(err) = trigger_system_lock(&app_clone, LockTriggerReason::ManualTray)
                    {
                        eprintln!("[silan-desktop] manual lock warning: {err}");
                    }
                });
            }
            MENU_QUIT_ID => {
                app.state::<Arc<DesktopAppState>>().shutdown_daemon();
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
                #[cfg(not(target_os = "macos"))]
                focus_main_window_internal(tray.app_handle());
                #[cfg(target_os = "macos")]
                let _ = tray;
            }
        });

    #[cfg(target_os = "macos")]
    {
        builder = builder.icon_as_template(true);
    }

    let tray = builder.build(app).map_err(|e| format!("TrayBuildError: {e}"))?;

    let state = app.state::<Arc<DesktopAppState>>();
    let mut guard = state.tray_handles.lock().unwrap_or_else(|p| p.into_inner());
    *guard = Some(TrayMenuHandles {
        tray,
        status_item,
        detail_item,
        quick_summon_item,
        lock_item,
    });
    Ok(())
}

pub fn apply_tray_state(app: &AppHandle, visual: &TrayVisualState) {
    let presentation = project_tray_presentation(visual);
    let state = app.state::<Arc<DesktopAppState>>();
    let guard = state.tray_handles.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(handles) = guard.as_ref() {
        let _ = handles.status_item.set_text(&presentation.status_line);
        let _ = handles
            .detail_item
            .set_text(presentation.detail_line.as_deref().unwrap_or(""));
        let _ = handles.lock_item.set_enabled(presentation.lock_enabled);
        let _ = handles
            .quick_summon_item
            .set_enabled(presentation.quick_summon_enabled);
        let _ = handles.tray.set_tooltip(Some(&presentation.tooltip));
    }
}

pub fn refresh_tray_once(app: &AppHandle) {
    let state = app.state::<Arc<DesktopAppState>>();
    let port = match state.active_port() {
        Some(p) => p,
        None => return,
    };

    let token = match read_local_daemon_token(&state.data_dir) {
        Ok(Some(t)) => t,
        Ok(None) | Err(_) => {
            apply_tray_state(app, &TrayVisualState::Unauthenticated);
            return;
        }
    };

    let client = LoopbackDaemonClient::new(port)
        .with_timeouts(Duration::from_millis(800), Duration::from_secs(2));
    match client.tray_summary(&token) {
        Ok(summary) => apply_tray_state(app, &TrayVisualState::Running(summary)),
        Err(ClientError::Unauthorized(_)) => {
            apply_tray_state(app, &TrayVisualState::Unauthenticated);
        }
        Err(ClientError::Unreachable(msg)) => {
            apply_tray_state(app, &TrayVisualState::Offline(msg));
        }
        Err(err) => {
            apply_tray_state(app, &TrayVisualState::Offline(err.to_string()));
        }
    }
}

pub fn spawn_tray_poller(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(5));
        refresh_tray_once(&app);
    });
}
