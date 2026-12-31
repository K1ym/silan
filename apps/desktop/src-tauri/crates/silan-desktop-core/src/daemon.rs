use std::fs;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use crate::client::LoopbackDaemonClient;
use crate::config::{
    read_runtime_version_marker, write_runtime_version_marker, ResolvedRuntime,
    DEFAULT_DAEMON_HOST, DEFAULT_DAEMON_PORT, PORT_FALLBACK_SCAN_SPAN,
};
use crate::security::read_local_daemon_token;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DaemonPortPlan {
    /// An already-running Silan daemon for the same `data_dir` was verified on `port`.
    AttachExisting { port: u16, version: String },
    /// Safe free loopback port selected for launching the managed daemon.
    SpawnManaged { port: u16 },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreUpgradeSnapshotRecord {
    pub snapshot_id: String,
    pub from_version: String,
    pub to_version: String,
}

#[derive(Debug, Clone)]
pub struct DaemonLaunchOptions {
    pub data_dir: PathBuf,
    pub preferred_port: u16,
    pub runtime: ResolvedRuntime,
    pub health_timeout: Duration,
    pub health_poll_interval: Duration,
}

impl DaemonLaunchOptions {
    pub fn new(data_dir: PathBuf, runtime: ResolvedRuntime) -> Self {
        Self {
            data_dir,
            preferred_port: DEFAULT_DAEMON_PORT,
            runtime,
            health_timeout: Duration::from_secs(30),
            health_poll_interval: Duration::from_millis(150),
        }
    }
}

/// Checks whether a Silan daemon owning `data_dir` is already live on `preferred_port`,
/// otherwise picks `preferred_port` if free or safely falls back to the next free loopback port.
pub fn select_daemon_target(data_dir: &Path, preferred_port: u16) -> Result<DaemonPortPlan, String> {
    let client = LoopbackDaemonClient::new(preferred_port)
        .with_timeouts(Duration::from_millis(400), Duration::from_millis(800));

    // 1. Probe if an existing Silan daemon for THIS dataDir is already listening on preferred_port.
    if let Ok(health) = client.health() {
        if health.ok && health.status == "ready" && health.chain_valid.is_some() {
            if let Ok(Some(token)) = read_local_daemon_token(data_dir) {
                if client.tray_summary(&token).is_ok() {
                    return Ok(DaemonPortPlan::AttachExisting {
                        port: preferred_port,
                        version: health.version,
                    });
                }
            }
        }
    }

    // 2. Try binding preferred_port directly.
    if is_loopback_port_free(preferred_port) {
        return Ok(DaemonPortPlan::SpawnManaged {
            port: preferred_port,
        });
    }

    // 3. Scan safe fallback span (`preferred_port+1..=preferred_port+20`).
    for offset in 1..=PORT_FALLBACK_SCAN_SPAN {
        if let Some(candidate) = preferred_port.checked_add(offset) {
            if is_loopback_port_free(candidate) {
                return Ok(DaemonPortPlan::SpawnManaged { port: candidate });
            }
        }
    }

    // 4. Final OS-assigned ephemeral loopback port fallback.
    let ephemeral = TcpListener::bind((DEFAULT_DAEMON_HOST, 0))
        .map_err(|e| format!("NoFreeLoopbackPort: {e}"))?;
    let port = ephemeral
        .local_addr()
        .map_err(|e| format!("EphemeralPortLookupFailed: {e}"))?
        .port();
    drop(ephemeral);
    Ok(DaemonPortPlan::SpawnManaged { port })
}

fn is_loopback_port_free(port: u16) -> bool {
    TcpListener::bind((DEFAULT_DAEMON_HOST, port)).is_ok()
}

fn data_dir_has_existing_state(data_dir: &Path) -> bool {
    let entries = match fs::read_dir(data_dir) {
        Ok(it) => it,
        Err(_) => return false,
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let lower = name.to_string_lossy().to_ascii_lowercase();
        if lower.ends_with(".sqlite") && lower != "daemon.lock.sqlite" {
            return true;
        }
        if lower == "secrets" && entry.path().is_dir() {
            return true;
        }
    }
    false
}

/// Runs the bundled pre-upgrade snapshot helper BEFORE starting a new runtime version against an
/// existing dataDir (`F-09.03`). Preserves existing data untouched and fails closed on snapshot error.
pub fn maybe_create_pre_upgrade_snapshot(
    data_dir: &Path,
    runtime: &ResolvedRuntime,
) -> Result<Option<PreUpgradeSnapshotRecord>, String> {
    if !data_dir_has_existing_state(data_dir) {
        return Ok(None);
    }
    let prev_version = match read_runtime_version_marker(data_dir) {
        Some(marker) if marker.runtime_version == runtime.runtime_version => return Ok(None),
        Some(marker) => marker.runtime_version,
        None => "pre-desktop-managed".to_string(),
    };
    let helper = match &runtime.pre_upgrade_helper {
        Some(path) if path.is_file() => path,
        _ => {
            return Err(
                "MissingPreUpgradeHelper: cannot safely upgrade existing dataDir without snapshot helper"
                    .into(),
            )
        }
    };

    let output = build_hidden_node_command(&runtime.node_binary)
        .arg(helper)
        .arg("create")
        .arg("--data-dir")
        .arg(data_dir)
        .arg("--from-version")
        .arg(&prev_version)
        .arg("--to-version")
        .arg(&runtime.runtime_version)
        .arg("--runtime-root")
        .arg(&runtime.runtime_root)
        .output()
        .map_err(|e| format!("PreUpgradeSnapshotExecFailed: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "PreUpgradeSnapshotFailed (status={}): {}",
            output.status,
            stderr.trim()
        ));
    }
    let parsed: serde_json::Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("PreUpgradeSnapshotParseError: {e}"))?;
    let snapshot_id = parsed
        .get("snapshotId")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "PreUpgradeSnapshotMissingId".to_string())?
        .to_string();

    Ok(Some(PreUpgradeSnapshotRecord {
        snapshot_id,
        from_version: prev_version,
        to_version: runtime.runtime_version.clone(),
    }))
}

/// Stages an offline pre-upgrade rollback marker (`pending-rollback.json`) if an upgraded daemon
/// fails startup health checks, preserving user data cleanly.
pub fn stage_rollback_on_upgrade_failure(
    data_dir: &Path,
    runtime: &ResolvedRuntime,
    snapshot_id: &str,
) -> Result<(), String> {
    let helper = runtime
        .pre_upgrade_helper
        .as_ref()
        .ok_or_else(|| "MissingPreUpgradeHelper".to_string())?;
    let output = build_hidden_node_command(&runtime.node_binary)
        .arg(helper)
        .arg("stage-rollback")
        .arg("--data-dir")
        .arg(data_dir)
        .arg("--snapshot-id")
        .arg(snapshot_id)
        .arg("--runtime-root")
        .arg(&runtime.runtime_root)
        .output()
        .map_err(|e| format!("StageRollbackExecFailed: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("StageRollbackFailed: {}", stderr.trim()));
    }
    Ok(())
}

fn build_hidden_node_command(node_bin: &Path) -> Command {
    let cmd = Command::new(node_bin);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = cmd;
        cmd.creation_flags(CREATE_NO_WINDOW);
        return cmd;
    }
    #[allow(unreachable_code)]
    cmd
}

#[cfg(windows)]
struct WindowsJobGuard {
    handle: windows_sys::Win32::Foundation::HANDLE,
}

#[cfg(windows)]
unsafe impl Send for WindowsJobGuard {}

#[cfg(windows)]
impl WindowsJobGuard {
    fn attach(child: &Child) -> Option<Self> {
        use std::mem::size_of;
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
            SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };

        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let set_ok = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const _,
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if set_ok == 0 {
                CloseHandle(job);
                return None;
            }
            let proc_handle = child.as_raw_handle() as windows_sys::Win32::Foundation::HANDLE;
            if AssignProcessToJobObject(job, proc_handle) == 0 {
                CloseHandle(job);
                return None;
            }
            Some(Self { handle: job })
        }
    }
}

#[cfg(windows)]
impl Drop for WindowsJobGuard {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.handle);
        }
    }
}

pub struct ManagedDaemonHandle {
    pub port: u16,
    pub url: String,
    pub data_dir: PathBuf,
    pub runtime_version: String,
    pub managed_by_desktop: bool,
    pub pre_upgrade_snapshot: Option<PreUpgradeSnapshotRecord>,
    child: Option<Child>,
    #[cfg(windows)]
    _job_guard: Option<WindowsJobGuard>,
}

impl ManagedDaemonHandle {
    /// Attaches to an already-running local Silan daemon for `data_dir`, or spawns the bundled
    /// Node 24 + `silan-runtime` daemon with pre-upgrade consistency snapshot & health polling.
    pub fn start_or_attach(opts: DaemonLaunchOptions) -> Result<Self, String> {
        fs::create_dir_all(&opts.data_dir)
            .map_err(|e| format!("DataDirCreateFailed ({}): {e}", opts.data_dir.display()))?;

        match select_daemon_target(&opts.data_dir, opts.preferred_port)? {
            DaemonPortPlan::AttachExisting { port, version } => {
                let url = format!("http://{DEFAULT_DAEMON_HOST}:{port}");
                return Ok(Self {
                    port,
                    url,
                    data_dir: opts.data_dir,
                    runtime_version: version,
                    managed_by_desktop: false,
                    pre_upgrade_snapshot: None,
                    child: None,
                    #[cfg(windows)]
                    _job_guard: None,
                });
            }
            DaemonPortPlan::SpawnManaged { port } => {
                let snapshot = maybe_create_pre_upgrade_snapshot(&opts.data_dir, &opts.runtime)?;

                let mut cmd = build_hidden_node_command(&opts.runtime.node_binary);
                cmd.arg(&opts.runtime.cli_entry)
                    .arg("daemon")
                    .arg("start")
                    .arg("--data-dir")
                    .arg(&opts.data_dir)
                    .arg("--host")
                    .arg(DEFAULT_DAEMON_HOST)
                    .arg("--port")
                    .arg(port.to_string())
                    .arg("--json")
                    .current_dir(&opts.runtime.runtime_root)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::piped());

                if let Some(web_dist) = &opts.runtime.web_dist_dir {
                    cmd.arg("--web-dist").arg(web_dist);
                }

                let mut child = cmd.spawn().map_err(|e| {
                    format!(
                        "DaemonSpawnFailed ({} {}): {e}",
                        opts.runtime.node_binary.display(),
                        opts.runtime.cli_entry.display()
                    )
                })?;

                #[cfg(windows)]
                let job_guard = WindowsJobGuard::attach(&child);

                let client = LoopbackDaemonClient::new(port)
                    .with_timeouts(Duration::from_millis(500), Duration::from_millis(1000));
                let deadline = Instant::now() + opts.health_timeout;
                let mut healthy = false;
                let mut startup_err: Option<String> = None;

                while Instant::now() < deadline {
                    if let Ok(Some(exit_status)) = child.try_wait() {
                        startup_err = Some(format!(
                            "Managed daemon exited prematurely with status {exit_status}"
                        ));
                        break;
                    }
                    if let Ok(h) = client.health() {
                        if h.ok && h.status == "ready" {
                            healthy = true;
                            break;
                        }
                    }
                    thread::sleep(opts.health_poll_interval);
                }

                if !healthy {
                    terminate_child_gracefully(&mut child);
                    #[cfg(windows)]
                    drop(job_guard);

                    let reason = startup_err.unwrap_or_else(|| {
                        format!(
                            "Timed out waiting {}s for local daemon health on 127.0.0.1:{port}",
                            opts.health_timeout.as_secs()
                        )
                    });

                    if let Some(snap) = &snapshot {
                        let rollback_note = match stage_rollback_on_upgrade_failure(
                            &opts.data_dir,
                            &opts.runtime,
                            &snap.snapshot_id,
                        ) {
                            Ok(()) => format!(
                                " Pre-upgrade snapshot '{}' staged for offline rollback.",
                                snap.snapshot_id
                            ),
                            Err(rb_err) => format!(
                                " Pre-upgrade snapshot '{}' preserved on disk (rollback staging note: {rb_err}).",
                                snap.snapshot_id
                            ),
                        };
                        return Err(format!("{reason}.{rollback_note}"));
                    }
                    return Err(reason);
                }

                let _ = write_runtime_version_marker(&opts.data_dir, &opts.runtime.runtime_version);

                Ok(Self {
                    port,
                    url: format!("http://{DEFAULT_DAEMON_HOST}:{port}"),
                    data_dir: opts.data_dir,
                    runtime_version: opts.runtime.runtime_version,
                    managed_by_desktop: true,
                    pre_upgrade_snapshot: snapshot,
                    child: Some(child),
                    #[cfg(windows)]
                    _job_guard: job_guard,
                })
            }
        }
    }

    pub fn client(&self) -> LoopbackDaemonClient {
        LoopbackDaemonClient::new(self.port)
    }

    /// Gracefully terminates the managed daemon child (does NOT stop an externally attached daemon).
    pub fn shutdown(&mut self) {
        if let Some(mut child) = self.child.take() {
            terminate_child_gracefully(&mut child);
        }
        #[cfg(windows)]
        {
            self._job_guard = None;
        }
    }
}

impl Drop for ManagedDaemonHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn terminate_child_gracefully(child: &mut Child) {
    if let Ok(Some(_)) = child.try_wait() {
        return;
    }

    #[cfg(unix)]
    {
        let pid = child.id() as libc::pid_t;
        if pid > 0 {
            unsafe {
                libc::kill(pid, libc::SIGTERM);
            }
        }
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if let Ok(Some(_)) = child.try_wait() {
                return;
            }
            thread::sleep(Duration::from_millis(50));
        }
    }

    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::time::SystemTime;

    #[test]
    fn falls_back_safely_when_preferred_port_occupied_by_other_process() {
        let nonce = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("silan-port-fb-{nonce}"));
        fs::create_dir_all(&dir).unwrap();

        let occupied = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let busy_port = occupied.local_addr().unwrap().port();

        let plan = select_daemon_target(&dir, busy_port).unwrap();
        match plan {
            DaemonPortPlan::SpawnManaged { port } => {
                assert_ne!(port, busy_port);
                assert!(port > 0);
            }
            DaemonPortPlan::AttachExisting { .. } => {
                panic!("must not attach to non-Silan listener");
            }
        }

        drop(occupied);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn attaches_cleanly_when_existing_silan_daemon_matches_data_dir_token() {
        let nonce = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("silan-port-attach-{nonce}"));
        let secrets = dir.join("secrets");
        fs::create_dir_all(&secrets).unwrap();
        let token = "silan_attach_token_0123456789abcdef";
        fs::write(secrets.join("daemon.token"), token).unwrap();

        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();

        let srv = thread::spawn(move || {
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let body = if req.starts_with("GET /health ") {
                    r#"{"ok":true,"status":"ready","version":"2.0.0-alpha.1","chainValid":true}"#
                } else if req.starts_with("GET /api/system/tray-summary ")
                    && req.contains(&format!("Authorization: Bearer {token}"))
                {
                    r#"{"ok":true,"status":"running","locked":false,"authorizationMode":"legacy_trust_cell","enableDetachedRuns":false,"pendingApprovalsCount":0,"activeBackgroundRunsCount":0,"todayPendingCount":0,"timestampMs":1}"#
                } else {
                    ""
                };
                let status = if body.is_empty() { "401 Unauthorized" } else { "200 OK" };
                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });

        let plan = select_daemon_target(&dir, port).unwrap();
        assert_eq!(
            plan,
            DaemonPortPlan::AttachExisting {
                port,
                version: "2.0.0-alpha.1".into()
            }
        );

        srv.join().unwrap();
        let _ = fs::remove_dir_all(&dir);
    }
}
