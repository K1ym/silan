use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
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
use crate::upgrade::{is_loopback_port_free, stop_stale_daemon_and_await_release};

pub const DAEMON_STDERR_LOG_REL_PATH: &str = "logs/daemon-stderr.log";
pub const MAX_DAEMON_STDERR_LOG_BYTES: u64 = 512 * 1024;
const MAX_STDERR_LINE_CHUNK_BYTES: usize = 16 * 1024;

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
    select_daemon_target_for_version(data_dir, preferred_port, None)
}

/// Version-aware daemon target selector:
/// - Attaches to an existing daemon on `preferred_port` ONLY when it cryptographically proves
///   ownership of `data_dir` (`tray_summary` with `daemon.token`) AND matches `expected_version`
///   (when `Some`).
/// - If the existing daemon owns `data_dir` with a mismatched version (e.g. upgrading from
///   `alpha.2`/`alpha.3` to `alpha.4`), cleanly shuts it down (falling back to local PID termination
///   for legacy daemons), waits until `preferred_port` and `<data_dir>/daemon.lock.sqlite` are free,
///   and returns `DaemonPortPlan::SpawnManaged { port: preferred_port }`.
pub fn select_daemon_target_for_version(
    data_dir: &Path,
    preferred_port: u16,
    expected_version: Option<&str>,
) -> Result<DaemonPortPlan, String> {
    select_daemon_target_with_runtime(data_dir, preferred_port, expected_version, None)
}

fn select_daemon_target_with_runtime(
    data_dir: &Path,
    preferred_port: u16,
    expected_version: Option<&str>,
    node_binary: Option<&Path>,
) -> Result<DaemonPortPlan, String> {
    let client = LoopbackDaemonClient::new(preferred_port)
        .with_timeouts(Duration::from_millis(400), Duration::from_millis(800));

    // 1. Probe if an existing Silan daemon for THIS dataDir is already listening on preferred_port.
    if let Ok(health) = client.health() {
        if health.ok && health.status == "ready" && health.chain_valid.is_some() {
            if let Ok(Some(token)) = read_local_daemon_token(data_dir) {
                if client.tray_summary(&token).is_ok() {
                    if expected_version.is_none()
                        || expected_version == Some(health.version.as_str())
                    {
                        return Ok(DaemonPortPlan::AttachExisting {
                            port: preferred_port,
                            version: health.version,
                        });
                    }

                    // Version mismatch on the same data_dir: never fall back to 4732 while the
                    // stale daemon holds BEGIN EXCLUSIVE on <data_dir>/daemon.lock.sqlite.
                    stop_stale_daemon_and_await_release(
                        data_dir,
                        preferred_port,
                        &health.version,
                        &token,
                        node_binary,
                    )?;
                    if is_loopback_port_free(preferred_port) {
                        return Ok(DaemonPortPlan::SpawnManaged {
                            port: preferred_port,
                        });
                    }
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

fn is_token_body_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~' | b'+' | b'/' | b'=')
}

/// Best-effort linear-time secret scrubber for managed daemon stderr log lines.
/// Redacts `Bearer <token>`, `sk-*`, `slnd_*`, `slnc_*`, `ghp_*`, `github_pat_*`, `AIza*`, `AKIA*`,
/// `xox[baprs]-*`, and `x-silan-token:` headers while preserving UTF-8 prose and stack traces.
pub fn scrub_stderr_line(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    let bytes = raw.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len);
    let mut cursor = 0usize;
    let mut i = 0usize;

    while i < len {
        // Case-insensitive "Bearer <token>"
        if i + 7 < len
            && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric())
            && bytes[i..i + 6].eq_ignore_ascii_case(b"bearer")
            && bytes[i + 6].is_ascii_whitespace()
        {
            let mut ws_end = i + 6;
            while ws_end < len && (bytes[ws_end] == b' ' || bytes[ws_end] == b'\t') {
                ws_end += 1;
            }
            let mut tok_end = ws_end;
            while tok_end < len && is_token_body_byte(bytes[tok_end]) {
                tok_end += 1;
            }
            if tok_end - ws_end >= 8 && !bytes[ws_end..tok_end].starts_with(b"[REDACTED") {
                out.push_str(&raw[cursor..ws_end]);
                out.push_str("[REDACTED]");
                i = tok_end;
                cursor = i;
                continue;
            }
        }

        // Case-insensitive "x-silan-token: <token>" or "x-api-key: <token>"
        let mut header_matched = false;
        for hdr in [b"x-silan-token".as_slice(), b"x-api-key".as_slice()] {
            if i + hdr.len() + 2 < len
                && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric())
                && bytes[i..i + hdr.len()].eq_ignore_ascii_case(hdr)
                && (bytes[i + hdr.len()] == b':' || bytes[i + hdr.len()] == b'=')
            {
                let mut val_start = i + hdr.len() + 1;
                while val_start < len
                    && (bytes[val_start] == b' '
                        || bytes[val_start] == b'\t'
                        || bytes[val_start] == b'"'
                        || bytes[val_start] == b'\'')
                {
                    val_start += 1;
                }
                let mut val_end = val_start;
                while val_end < len && is_token_body_byte(bytes[val_end]) {
                    val_end += 1;
                }
                if val_end - val_start >= 8 && !bytes[val_start..val_end].starts_with(b"[REDACTED")
                {
                    out.push_str(&raw[cursor..val_start]);
                    out.push_str("[REDACTED]");
                    i = val_end;
                    cursor = i;
                    header_matched = true;
                    break;
                }
            }
        }
        if header_matched {
            continue;
        }

        // Prefixed secret tokens (`sk-`, `slnd_`, `slnc_`, `ghp_`, `github_pat_`, `AIza`, `AKIA`, `xox*-`)
        let at_word_start =
            i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_');
        if at_word_start {
            let matched_prefix: Option<(&[u8], usize, &str)> =
                if bytes[i..].starts_with(b"slnd_") || bytes[i..].starts_with(b"slnc_") {
                    Some((&bytes[i..i + 5], 8, "[REDACTED:bootstrap]"))
                } else if bytes[i..].starts_with(b"sk-") || bytes[i..].starts_with(b"sk_live_") || bytes[i..].starts_with(b"rk_live_") {
                    let p_len = if bytes[i..].starts_with(b"sk-") { 3 } else { 8 };
                    Some((&bytes[i..i + p_len], 8, "[REDACTED:sk]"))
                } else if bytes[i..].starts_with(b"github_pat_") {
                    Some((b"github_pat_", 12, "[REDACTED:key]"))
                } else if bytes[i..].starts_with(b"ghp_")
                    || bytes[i..].starts_with(b"gho_")
                    || bytes[i..].starts_with(b"ghu_")
                    || bytes[i..].starts_with(b"ghs_")
                    || bytes[i..].starts_with(b"ghr_")
                    || bytes[i..].starts_with(b"AIza")
                    || bytes[i..].starts_with(b"AKIA")
                    || bytes[i..].starts_with(b"ASIA")
                {
                    Some((&bytes[i..i + 4], 12, "[REDACTED:key]"))
                } else if bytes[i..].starts_with(b"xoxb-")
                    || bytes[i..].starts_with(b"xoxp-")
                    || bytes[i..].starts_with(b"xoxa-")
                    || bytes[i..].starts_with(b"xoxr-")
                    || bytes[i..].starts_with(b"xoxs-")
                {
                    Some((&bytes[i..i + 5], 10, "[REDACTED:key]"))
                } else {
                    None
                };

            if let Some((prefix, min_body_len, replacement)) = matched_prefix {
                let body_start = i + prefix.len();
                let mut tok_end = body_start;
                while tok_end < len
                    && (bytes[tok_end].is_ascii_alphanumeric()
                        || matches!(bytes[tok_end], b'-' | b'_'))
                {
                    tok_end += 1;
                }
                if tok_end - body_start >= min_body_len {
                    out.push_str(&raw[cursor..i]);
                    out.push_str(replacement);
                    i = tok_end;
                    cursor = i;
                    continue;
                }
            }
        }

        i += 1;
    }

    if cursor == 0 {
        return raw.to_string();
    }
    if cursor < len {
        out.push_str(&raw[cursor..]);
    }
    out
}

fn open_stderr_log_file(path: &Path, truncate: bool) -> std::io::Result<File> {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "refusing symlinked daemon-stderr.log",
            ));
        }
    }
    let mut opts = OpenOptions::new();
    opts.create(true).write(true);
    if truncate {
        opts.truncate(true);
    } else {
        opts.append(true);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)
}

fn truncate_utf8_prefix(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

/// Continuously drains a child process `stderr` stream into `<data_dir>/logs/daemon-stderr.log`,
/// rotating to `daemon-stderr.log.1` when `max_bytes` is reached.
/// Always drains `reader` until EOF even if filesystem writes fail, preventing 4 KiB Windows pipe deadlocks.
pub fn drain_stderr_to_rotating_log<R: Read>(reader: R, data_dir: &Path, max_bytes: u64) {
    let cap = max_bytes.max(1024);
    let logs_dir = data_dir.join("logs");
    let dir_ok = fs::create_dir_all(&logs_dir).is_ok()
        && fs::symlink_metadata(&logs_dir)
            .map(|m| m.is_dir() && !m.file_type().is_symlink())
            .unwrap_or(false);
    #[cfg(unix)]
    if dir_ok {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&logs_dir, fs::Permissions::from_mode(0o700));
    }

    let log_path = logs_dir.join("daemon-stderr.log");
    let backup_path = logs_dir.join("daemon-stderr.log.1");

    let mut file: Option<File> = if dir_ok {
        open_stderr_log_file(&log_path, false).ok()
    } else {
        None
    };
    let mut current_bytes: u64 = file
        .as_ref()
        .and_then(|f| f.metadata().ok())
        .map(|m| m.len())
        .unwrap_or(0);

    let mut buf_reader = BufReader::with_capacity(8192, reader);
    let mut line_buf: Vec<u8> = Vec::with_capacity(1024);

    loop {
        line_buf.clear();
        let mut eof = false;
        while line_buf.len() < MAX_STDERR_LINE_CHUNK_BYTES {
            let available = match buf_reader.fill_buf() {
                Ok([]) => {
                    eof = true;
                    break;
                }
                Ok(b) => b,
                Err(ref e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => {
                    eof = true;
                    break;
                }
            };
            if let Some(nl_pos) = available.iter().position(|&b| b == b'\n') {
                let take = (nl_pos + 1).min(MAX_STDERR_LINE_CHUNK_BYTES - line_buf.len());
                line_buf.extend_from_slice(&available[..take]);
                let hit_nl = take == nl_pos + 1;
                buf_reader.consume(take);
                if hit_nl {
                    break;
                }
            } else {
                let take = available.len().min(MAX_STDERR_LINE_CHUNK_BYTES - line_buf.len());
                line_buf.extend_from_slice(&available[..take]);
                buf_reader.consume(take);
            }
        }

        if line_buf.is_empty() && eof {
            break;
        }

        if file.is_some() {
            let raw_str = String::from_utf8_lossy(&line_buf);
            let trimmed = raw_str.trim_end_matches(['\r', '\n']);
            let scrubbed = scrub_stderr_line(trimmed);
            let max_entry_body = (cap as usize).saturating_sub(1);
            let bounded = truncate_utf8_prefix(&scrubbed, max_entry_body);
            let entry_len = (bounded.len() + 1) as u64;

            if current_bytes > 0 && current_bytes + entry_len > cap {
                if let Some(mut f) = file.take() {
                    let _ = f.flush();
                }
                let _ = fs::remove_file(&backup_path);
                let _ = fs::rename(&log_path, &backup_path);
                file = open_stderr_log_file(&log_path, true).ok();
                current_bytes = 0;
            }

            if let Some(f) = file.as_mut() {
                if f.write_all(bounded.as_bytes()).is_ok() && f.write_all(b"\n").is_ok() {
                    let _ = f.flush();
                    current_bytes += entry_len;
                } else {
                    file = None;
                }
            }
        }

        if eof {
            break;
        }
    }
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

        match select_daemon_target_with_runtime(
            &opts.data_dir,
            opts.preferred_port,
            Some(&opts.runtime.runtime_version),
            Some(&opts.runtime.node_binary),
        )? {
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

                if let Some(child_stderr) = child.stderr.take() {
                    let log_data_dir = opts.data_dir.clone();
                    let _ = thread::Builder::new()
                        .name("silan-daemon-stderr-drain".into())
                        .spawn(move || {
                            drain_stderr_to_rotating_log(
                                child_stderr,
                                &log_data_dir,
                                MAX_DAEMON_STDERR_LOG_BYTES,
                            );
                        });
                }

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
            if let Ok(Some(token)) = read_local_daemon_token(&self.data_dir) {
                let _ = self
                    .client()
                    .with_timeouts(Duration::from_millis(250), Duration::from_millis(500))
                    .request_shutdown(&token);
                let deadline = Instant::now() + Duration::from_millis(600);
                while Instant::now() < deadline {
                    if let Ok(Some(_)) = child.try_wait() {
                        break;
                    }
                    thread::sleep(Duration::from_millis(30));
                }
            }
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

    #[test]
    fn scrubs_secrets_from_stderr_lines_preserving_utf8_and_stacks() {
        let raw = "Error in 空间: Authorization: Bearer secret_daemon_tok_1234567890 key=sk-proj-1234567890abcdefghij boot=slnd_0123456789abcdef and slnc_abcdef0123456789";
        let scrubbed = scrub_stderr_line(raw);
        assert!(!scrubbed.contains("secret_daemon_tok"));
        assert!(!scrubbed.contains("sk-proj-1234567890"));
        assert!(!scrubbed.contains("slnd_0123456789"));
        assert!(!scrubbed.contains("slnc_abcdef0123"));
        assert!(scrubbed.contains("Error in 空间:"));
        assert!(scrubbed.contains("Bearer [REDACTED]"));
        assert!(scrubbed.contains("[REDACTED:sk]"));
        assert!(scrubbed.contains("[REDACTED:bootstrap]"));
    }

    #[test]
    fn drains_large_piped_stderr_without_pipe_deadlock_and_rotates_bounded_logs() {
        let nonce = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("silan-stderr-drain-{nonce}"));
        fs::create_dir_all(&dir).unwrap();

        // Spawn a real child emitting >200 KiB of stderr (50x Windows 4 KiB pipe buffer, >3x Linux 64 KiB pipe buffer).
        #[cfg(unix)]
        let mut cmd = {
            let mut c = Command::new("sh");
            c.arg("-c").arg(
                "i=0; while [ $i -lt 2500 ]; do echo \"[daemon] warn $i Bearer super_secret_token_9876543210 sk-testSecretKey12345678\" >&2; i=$((i+1)); done",
            );
            c
        };
        #[cfg(windows)]
        let mut cmd = {
            let mut c = Command::new("cmd");
            c.arg("/C").arg(
                "for /L %i in (1,1,2500) do @echo [daemon] warn %i Bearer super_secret_token_9876543210 sk-testSecretKey12345678 1>&2",
            );
            c
        };

        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        let mut child = cmd.spawn().unwrap();
        let child_stderr = child.stderr.take().unwrap();
        let drain_dir = dir.clone();
        let cap: u64 = 32 * 1024; // 32 KiB cap to exercise multiple rotations deterministically
        let drain_handle = thread::spawn(move || {
            drain_stderr_to_rotating_log(child_stderr, &drain_dir, cap);
        });

        let status = child.wait().unwrap();
        assert!(status.success());
        drain_handle.join().unwrap();

        let primary = dir.join("logs").join("daemon-stderr.log");
        let backup = dir.join("logs").join("daemon-stderr.log.1");
        assert!(primary.is_file(), "primary daemon-stderr.log must exist");
        assert!(backup.is_file(), "rotated daemon-stderr.log.1 backup must exist");
        assert!(fs::metadata(&primary).unwrap().len() <= cap);
        assert!(fs::metadata(&backup).unwrap().len() <= cap);

        let combined = format!(
            "{}\n{}",
            fs::read_to_string(&backup).unwrap(),
            fs::read_to_string(&primary).unwrap()
        );
        assert!(!combined.contains("super_secret_token_9876543210"));
        assert!(!combined.contains("sk-testSecretKey12345678"));
        assert!(combined.contains("Bearer [REDACTED]"));
        assert!(combined.contains("[REDACTED:sk]"));

        let _ = fs::remove_dir_all(&dir);
    }
}
