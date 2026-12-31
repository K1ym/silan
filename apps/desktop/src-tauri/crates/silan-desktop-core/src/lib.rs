pub mod client;
pub mod config;
pub mod daemon;
pub mod security;
pub mod tray;

pub use client::{
    ClientError, HealthStatus, LoopbackDaemonClient, QuickSummonRequest, QuickSummonSseEvent,
    SystemLockResponse, TraySummaryResponse,
};
pub use config::{
    resolve_default_data_dir, resolve_runtime_paths, BundledRuntimeManifest, DesktopSettings,
    ResolvedRuntime, RuntimeSource, RuntimeVersionMarker, DEFAULT_DAEMON_HOST,
    DEFAULT_DAEMON_PORT, PORT_FALLBACK_SCAN_SPAN,
};
pub use daemon::{
    select_daemon_target, DaemonLaunchOptions, DaemonPortPlan, ManagedDaemonHandle,
    PreUpgradeSnapshotRecord,
};
pub use security::{
    is_loopback_host, read_local_daemon_token, validate_loopback_url,
    validate_shortcut_accelerator, LinuxDbusLockParser, LockTriggerCoordinator, LockTriggerReason,
    DEFAULT_QUICK_SUMMON_SHORTCUT,
};
pub use tray::{project_tray_presentation, TrayPresentation, TrayVisualState};
