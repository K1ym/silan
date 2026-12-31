mod os_lock;
mod quick_summon;
mod tray_ui;

use serde::Serialize;
use silan_desktop_core::{
    build_ready_workspace_url, read_local_daemon_token, resolve_default_data_dir,
    resolve_runtime_paths, validate_loopback_url, DaemonLaunchOptions, DesktopSettings,
    LockTriggerCoordinator, LockTriggerReason, ManagedDaemonHandle, QuickSummonRequest,
    TrayVisualState,
};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub static EXIT_REQUESTED_BY_USER: AtomicBool = AtomicBool::new(false);

pub fn has_quit_cli_flag<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter()
        .any(|arg| matches!(arg.as_ref(), "--quit" | "--shutdown"))
}

pub fn shutdown_managed_daemon(app: &AppHandle) {
    if let Some(state) = app.try_state::<Arc<DesktopAppState>>() {
        state.shutdown_daemon();
    }
}

pub fn request_graceful_app_exit(app: &AppHandle) {
    EXIT_REQUESTED_BY_USER.store(true, Ordering::SeqCst);
    shutdown_managed_daemon(app);
    app.exit(0);
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootStatusPayload {
    pub state: String,
    pub url: Option<String>,
    pub detail: Option<String>,
    pub error: Option<String>,
    pub managed: bool,
    pub runtime_version: Option<String>,
}

impl BootStatusPayload {
    fn starting(detail: impl Into<String>) -> Self {
        Self {
            state: "starting".into(),
            url: None,
            detail: Some(detail.into()),
            error: None,
            managed: false,
            runtime_version: None,
        }
    }

    fn ready(url: String, managed: bool, runtime_version: String) -> Self {
        Self {
            state: "ready".into(),
            url: Some(url),
            detail: None,
            error: None,
            managed,
            runtime_version: Some(runtime_version),
        }
    }

    fn error(err: impl Into<String>) -> Self {
        Self {
            state: "error".into(),
            url: None,
            detail: None,
            error: Some(err.into()),
            managed: false,
            runtime_version: None,
        }
    }
}

pub struct DesktopAppState {
    pub data_dir: PathBuf,
    pub settings: DesktopSettings,
    pub boot_status: Mutex<BootStatusPayload>,
    pub daemon: Mutex<Option<ManagedDaemonHandle>>,
    pub lock_coordinator: LockTriggerCoordinator,
    pub tray_handles: Mutex<Option<tray_ui::TrayMenuHandles>>,
}

impl DesktopAppState {
    fn new(data_dir: PathBuf, settings: DesktopSettings) -> Self {
        Self {
            data_dir,
            settings,
            boot_status: Mutex::new(BootStatusPayload::starting("Starting local service…")),
            daemon: Mutex::new(None),
            lock_coordinator: LockTriggerCoordinator::new(Duration::from_millis(1500)),
            tray_handles: Mutex::new(None),
        }
    }

    pub fn active_port(&self) -> Option<u16> {
        self.daemon
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .as_ref()
            .map(|h| h.port)
    }

    pub fn set_boot_status(&self, app: &AppHandle, next: BootStatusPayload) {
        {
            let mut guard = self.boot_status.lock().unwrap_or_else(|p| p.into_inner());
            *guard = next.clone();
        }
        let _ = app.emit_to("main", "desktop-boot-status", next);
    }

    pub fn shutdown_daemon(&self) {
        if let Some(mut handle) = self.daemon.lock().unwrap_or_else(|p| p.into_inner()).take() {
            handle.shutdown();
        }
    }
}

pub fn focus_main_window_internal(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

pub fn trigger_system_lock(app: &AppHandle, reason: LockTriggerReason) -> Result<(), String> {
    let state = app.state::<Arc<DesktopAppState>>();
    if !state.lock_coordinator.should_dispatch(reason) {
        return Ok(());
    }
    let port = match state.active_port() {
        Some(p) => p,
        None => return Err("Local daemon is not running".into()),
    };
    let token = match read_local_daemon_token(&state.data_dir)? {
        Some(t) => t,
        None => {
            tray_ui::apply_tray_state(app, &TrayVisualState::Unauthenticated);
            return Err("Authentication token unavailable".into());
        }
    };

    let client = silan_desktop_core::LoopbackDaemonClient::new(port);
    match client.lock_system(&token) {
        Ok(_) => {
            tray_ui::apply_tray_state(app, &TrayVisualState::Locked);
            quick_summon::hide_quick_summon_window(app);
            Ok(())
        }
        Err(silan_desktop_core::ClientError::Unauthorized(_)) => {
            tray_ui::apply_tray_state(app, &TrayVisualState::Unauthenticated);
            Err("Lock rejected: authentication required".into())
        }
        Err(err) => Err(format!("Lock failed ({}): {err}", reason.as_str())),
    }
}

fn spawn_daemon_boot(app: AppHandle) {
    std::thread::spawn(move || {
        let state = app.state::<Arc<DesktopAppState>>().inner().clone();
        state.set_boot_status(&app, BootStatusPayload::starting("Preparing local runtime…"));
        tray_ui::apply_tray_state(&app, &TrayVisualState::Starting);

        // Shut down any previous managed daemon instance before retrying.
        state.shutdown_daemon();

        let resource_dir = app.path().resource_dir().ok();
        let dev_repo_root = detect_dev_repo_root();
        let runtime = match resolve_runtime_paths(resource_dir.as_deref(), dev_repo_root.as_deref())
        {
            Ok(rt) => rt,
            Err(err) => {
                state.set_boot_status(&app, BootStatusPayload::error(&err));
                tray_ui::apply_tray_state(&app, &TrayVisualState::Offline(err));
                return;
            }
        };

        state.set_boot_status(&app, BootStatusPayload::starting("Starting Silan daemon…"));

        let mut opts = DaemonLaunchOptions::new(state.data_dir.clone(), runtime);
        opts.preferred_port = state.settings.preferred_port;

        match ManagedDaemonHandle::start_or_attach(opts) {
            Ok(handle) => {
                let safe_url = match validate_loopback_url(&handle.url) {
                    Ok(u) => u,
                    Err(err) => {
                        state.set_boot_status(&app, BootStatusPayload::error(&err));
                        tray_ui::apply_tray_state(&app, &TrayVisualState::Offline(err));
                        return;
                    }
                };
                // Mint a short-lived single-use loopback bootstrap token (`slnd_...`) so WebView
                // establishes an HttpOnly `silan_session` cookie automatically without ever
                // exposing persistent `daemon.token` to WebView JS.
                let bootstrap_token = match read_local_daemon_token(&state.data_dir) {
                    Ok(Some(daemon_token)) => {
                        handle.client().mint_desktop_bootstrap(&daemon_token).ok()
                    }
                    _ => None,
                };
                let ready_url =
                    build_ready_workspace_url(&safe_url, bootstrap_token.as_deref())
                        .unwrap_or(safe_url);
                let managed = handle.managed_by_desktop;
                let runtime_version = handle.runtime_version.clone();
                {
                    let mut guard = state.daemon.lock().unwrap_or_else(|p| p.into_inner());
                    *guard = Some(handle);
                }
                state.set_boot_status(
                    &app,
                    BootStatusPayload::ready(ready_url, managed, runtime_version),
                );
                tray_ui::refresh_tray_once(&app);
            }
            Err(err) => {
                state.set_boot_status(&app, BootStatusPayload::error(&err));
                tray_ui::apply_tray_state(&app, &TrayVisualState::Offline(err));
            }
        }
    });
}

fn detect_dev_repo_root() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("SILAN_DEV_REPO_ROOT") {
        let p = PathBuf::from(explicit);
        if p.join("apps/cli/src/bin.ts").is_file() {
            return Some(p);
        }
    }
    if let Ok(mut cur) = std::env::current_dir() {
        for _ in 0..5 {
            if cur.join("apps/cli/src/bin.ts").is_file() {
                return Some(cur);
            }
            if !cur.pop() {
                break;
            }
        }
    }
    None
}

#[tauri::command]
fn get_boot_status(state: State<'_, Arc<DesktopAppState>>) -> BootStatusPayload {
    state
        .boot_status
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .clone()
}

#[tauri::command]
fn retry_boot(app: AppHandle) {
    spawn_daemon_boot(app);
}

#[tauri::command]
fn focus_main_window(app: AppHandle) {
    focus_main_window_internal(&app);
}

#[tauri::command]
fn hide_quick_summon(app: AppHandle) {
    quick_summon::hide_quick_summon_window(&app);
}

#[tauri::command]
fn lock_now(app: AppHandle) -> Result<(), String> {
    trigger_system_lock(&app, LockTriggerReason::ManualTray)
}

#[tauri::command]
fn quick_summon_submit(app: AppHandle, request: QuickSummonRequest) -> Result<(), String> {
    quick_summon::stream_quick_summon(app, request)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let data_dir = resolve_default_data_dir().unwrap_or_else(|_| PathBuf::from(".silan-data"));
    let settings = DesktopSettings::load(&data_dir);
    let shared_state = Arc::new(DesktopAppState::new(data_dir, settings));

    let app = tauri::Builder::default()
        .manage(shared_state.clone())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if has_quit_cli_flag(&argv) {
                request_graceful_app_exit(app);
                return;
            }
            focus_main_window_internal(app);
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        quick_summon::toggle_quick_summon_window(app);
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            get_boot_status,
            retry_boot,
            focus_main_window,
            hide_quick_summon,
            lock_now,
            quick_summon_submit,
        ])
        .setup(move |app| {
            if has_quit_cli_flag(std::env::args()) {
                request_graceful_app_exit(app.handle());
                return Ok(());
            }
            let handle = app.handle().clone();
            if let Err(err) = tray_ui::setup_tray(&handle) {
                eprintln!("[silan-desktop] tray setup warning: {err}");
            }

            let shortcut_str = shared_state.settings.quick_summon_shortcut.clone();
            if let Err(err) = handle.global_shortcut().register(shortcut_str.as_str()) {
                eprintln!(
                    "[silan-desktop] global shortcut '{shortcut_str}' unavailable: {err}"
                );
            }

            os_lock::start_os_lock_watcher(handle.clone());
            spawn_daemon_boot(handle.clone());
            tray_ui::spawn_tray_poller(handle);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if !EXIT_REQUESTED_BY_USER.load(Ordering::SeqCst) {
                    let label = window.label();
                    if label == "main" || label == "quick-summon" {
                        // Minimize to tray instead of killing the local daemon; explicit Quit exits cleanly.
                        api.prevent_close();
                        let _ = window.hide();
                    }
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to build Silan desktop shell");

    // If `--quit` / `--shutdown` was invoked when no primary instance was running, exit 0 cleanly
    // before entering `app.run` (zero window creation, zero daemon spawn).
    if has_quit_cli_flag(std::env::args()) {
        EXIT_REQUESTED_BY_USER.store(true, Ordering::SeqCst);
        tauri_plugin_single_instance::destroy(app.handle());
        app.cleanup_before_exit();
        std::process::exit(0);
    }

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { api, code, .. } => {
            if code.is_none() && !EXIT_REQUESTED_BY_USER.load(Ordering::SeqCst) {
                api.prevent_exit();
            } else {
                shutdown_managed_daemon(app_handle);
            }
        }
        RunEvent::Exit => {
            shutdown_managed_daemon(app_handle);
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::has_quit_cli_flag;

    #[test]
    fn detects_quit_and_shutdown_cli_flags() {
        assert!(has_quit_cli_flag(["Silan.exe", "--quit"]));
        assert!(has_quit_cli_flag(["Silan.exe", "--shutdown"]));
        assert!(!has_quit_cli_flag(["Silan.exe", "--open"]));
        assert!(!has_quit_cli_flag(["Silan.exe"]));
    }
}
