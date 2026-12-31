use silan_desktop_core::{
    read_local_daemon_token, ClientError, LoopbackDaemonClient, QuickSummonRequest,
    QuickSummonSseEvent,
};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::DesktopAppState;

pub const QUICK_SUMMON_LABEL: &str = "quick-summon";

pub fn toggle_quick_summon_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(QUICK_SUMMON_LABEL) {
        if win.is_visible().unwrap_or(false) {
            let _ = win.hide();
        } else {
            let _ = win.center();
            let _ = win.show();
            let _ = win.set_focus();
            let _ = app.emit_to(QUICK_SUMMON_LABEL, "quick-summon-focus", ());
        }
        return;
    }

    let created = WebviewWindowBuilder::new(
        app,
        QUICK_SUMMON_LABEL,
        WebviewUrl::App("quick-summon.html".into()),
    )
    .title("Quick Summon — Silan")
    .inner_size(620.0, 420.0)
    .resizable(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .center()
    .visible(true)
    .build();

    if let Ok(win) = created {
        let _ = win.set_focus();
        let _ = app.emit_to(QUICK_SUMMON_LABEL, "quick-summon-focus", ());
    }
}

pub fn hide_quick_summon_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(QUICK_SUMMON_LABEL) {
        let _ = win.hide();
    }
}

/// Proxies Quick Summon requests over strict loopback `127.0.0.1:<port>/api/quick-summon` (SSE)
/// so the local `daemon.token` never enters WebView JS memory.
pub fn stream_quick_summon(app: AppHandle, mut request: QuickSummonRequest) -> Result<(), String> {
    if !matches!(request.mode.as_str(), "ask" | "rewrite" | "clip_to_space") {
        return Err("Invalid Quick Summon mode".into());
    }
    if request.text.trim().is_empty() {
        return Err("Input text is required".into());
    }
    request.stream = true;

    let state = app.state::<Arc<DesktopAppState>>().inner().clone();
    let port = state
        .active_port()
        .ok_or_else(|| "Local Silan service is not ready yet".to_string())?;
    let token = read_local_daemon_token(&state.data_dir)?
        .ok_or_else(|| "Sign in to Silan first to enable Quick Summon".to_string())?;

    std::thread::spawn(move || {
        let client = LoopbackDaemonClient::new(port);
        let res = client.quick_summon_stream(&token, &request, |ev| {
            let _ = app.emit_to(QUICK_SUMMON_LABEL, "quick-summon-event", ev);
        });
        if let Err(err) = res {
            let message = match err {
                ClientError::Unauthorized(_) => {
                    "Authentication required. Open Silan to unlock your local session.".to_string()
                }
                other => other.to_string(),
            };
            let _ = app.emit_to(
                QUICK_SUMMON_LABEL,
                "quick-summon-event",
                QuickSummonSseEvent {
                    event: "error".into(),
                    data: serde_json::json!({ "error": message }).to_string(),
                },
            );
        }
    });

    Ok(())
}
