pub mod client;
pub mod config;
pub mod daemon;
pub mod security;
pub mod tray;
pub mod upgrade;

pub use client::{
    ClientError, DesktopBootstrapResponse, HealthStatus, LoopbackDaemonClient, QuickSummonRequest,
    QuickSummonSseEvent, SystemLockResponse, SystemShutdownResponse, TraySummaryResponse,
};
pub use config::{
    resolve_default_data_dir, resolve_runtime_paths, BundledRuntimeManifest, DesktopSettings,
    ResolvedRuntime, RuntimeSource, RuntimeVersionMarker, DEFAULT_DAEMON_HOST,
    DEFAULT_DAEMON_PORT, PORT_FALLBACK_SCAN_SPAN,
};
pub use daemon::{
    drain_stderr_to_rotating_log, scrub_stderr_line, select_daemon_target,
    select_daemon_target_for_version, DaemonLaunchOptions, DaemonPortPlan, ManagedDaemonHandle,
    PreUpgradeSnapshotRecord, DAEMON_STDERR_LOG_REL_PATH, MAX_DAEMON_STDERR_LOG_BYTES,
};
pub use security::{
    build_ready_workspace_url, is_loopback_host, is_valid_desktop_bootstrap_token,
    read_local_daemon_token, validate_loopback_url, validate_shortcut_accelerator,
    LinuxDbusLockParser, LockTriggerCoordinator, LockTriggerReason,
    DEFAULT_QUICK_SUMMON_SHORTCUT,
};
pub use tray::{project_tray_presentation, TrayPresentation, TrayVisualState};
