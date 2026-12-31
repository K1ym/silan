use serde::{Deserialize, Serialize};

use crate::client::TraySummaryResponse;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TrayVisualState {
    Starting,
    Running(TraySummaryResponse),
    Locked,
    Unauthenticated,
    Offline(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrayPresentation {
    pub status_line: String,
    pub detail_line: Option<String>,
    pub tooltip: String,
    pub lock_enabled: bool,
    pub quick_summon_enabled: bool,
}

/// Projects live daemon state into calm, factual, fail-closed tray copy (BRAND_GUIDELINES.md §5).
pub fn project_tray_presentation(state: &TrayVisualState) -> TrayPresentation {
    match state {
        TrayVisualState::Starting => TrayPresentation {
            status_line: "Silan · Starting…".to_string(),
            detail_line: Some("Preparing local service".to_string()),
            tooltip: "Silan — Starting local service".to_string(),
            lock_enabled: false,
            quick_summon_enabled: false,
        },
        TrayVisualState::Locked => TrayPresentation {
            status_line: "Silan · Locked".to_string(),
            detail_line: Some("Keys cleared from memory".to_string()),
            tooltip: "Silan — Locked (keys cleared from memory)".to_string(),
            lock_enabled: false,
            quick_summon_enabled: false,
        },
        TrayVisualState::Unauthenticated => TrayPresentation {
            status_line: "Silan · Sign in required".to_string(),
            detail_line: Some("Open Silan to authenticate".to_string()),
            tooltip: "Silan — Sign in required".to_string(),
            lock_enabled: false,
            quick_summon_enabled: false,
        },
        TrayVisualState::Offline(reason) => {
            let short = reason.trim();
            let detail = if short.is_empty() {
                "Local service unavailable".to_string()
            } else {
                short.chars().take(64).collect()
            };
            TrayPresentation {
                status_line: "Silan · Offline".to_string(),
                detail_line: Some(detail),
                tooltip: "Silan — Local service offline".to_string(),
                lock_enabled: false,
                quick_summon_enabled: false,
            }
        }
        TrayVisualState::Running(summary) => {
            if summary.locked {
                return project_tray_presentation(&TrayVisualState::Locked);
            }
            let mut segments: Vec<String> = Vec::new();
            if summary.pending_approvals_count > 0 {
                segments.push(format!("{} needs confirmation", summary.pending_approvals_count));
            }
            if summary.active_background_runs_count > 0 {
                segments.push(format!("{} running", summary.active_background_runs_count));
            }
            if summary.today_pending_count > 0 {
                segments.push(format!("{} today", summary.today_pending_count));
            }
            let detail = if segments.is_empty() {
                "Ready · Local".to_string()
            } else {
                segments.join(" · ")
            };
            TrayPresentation {
                status_line: "Silan · Running".to_string(),
                tooltip: format!("Silan — {detail}"),
                detail_line: Some(detail),
                lock_enabled: true,
                quick_summon_enabled: true,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_summary(locked: bool, approvals: u64, active: u64, today: u64) -> TraySummaryResponse {
        TraySummaryResponse {
            ok: true,
            status: "running".into(),
            locked,
            authorization_mode: "explicit_default_b".into(),
            enable_detached_runs: true,
            pending_approvals_count: approvals,
            active_background_runs_count: active,
            today_pending_count: today,
            timestamp_ms: 1_700_000_000,
        }
    }

    #[test]
    fn tray_projects_locked_and_unauthenticated_fail_closed() {
        let locked = project_tray_presentation(&TrayVisualState::Running(sample_summary(true, 3, 2, 1)));
        assert_eq!(locked.status_line, "Silan · Locked");
        assert!(!locked.lock_enabled);
        assert!(!locked.quick_summon_enabled);

        let unauth = project_tray_presentation(&TrayVisualState::Unauthenticated);
        assert!(!unauth.lock_enabled);
        assert!(!unauth.quick_summon_enabled);
    }

    #[test]
    fn tray_projects_running_counts_calmly() {
        let active = project_tray_presentation(&TrayVisualState::Running(sample_summary(false, 2, 1, 4)));
        assert_eq!(active.status_line, "Silan · Running");
        assert_eq!(
            active.detail_line.as_deref(),
            Some("2 needs confirmation · 1 running · 4 today")
        );
        assert!(active.lock_enabled);
        assert!(active.quick_summon_enabled);

        let idle = project_tray_presentation(&TrayVisualState::Running(sample_summary(false, 0, 0, 0)));
        assert_eq!(idle.detail_line.as_deref(), Some("Ready · Local"));
    }
}
