use std::net::TcpListener;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use crate::client::LoopbackDaemonClient;
use crate::config::DEFAULT_DAEMON_HOST;

const GRACEFUL_SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(2500);
const SIGTERM_GRACE_TIMEOUT: Duration = Duration::from_millis(1200);
const FALLBACK_RELEASE_TIMEOUT: Duration = Duration::from_secs(4);
const POLL_INTERVAL: Duration = Duration::from_millis(40);
const DAEMON_LOCK_FILENAME: &str = "daemon.lock.sqlite";

pub(crate) fn is_loopback_port_free(port: u16) -> bool {
    TcpListener::bind((DEFAULT_DAEMON_HOST, port)).is_ok()
}

pub(crate) fn build_hidden_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let cmd = Command::new(program);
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

/// Shuts down an older daemon verified to own `data_dir` on `127.0.0.1:<port>` and waits until
/// both the loopback TCP listener and `<data_dir>/daemon.lock.sqlite` exclusive lock are released.
pub fn stop_stale_daemon_and_await_release(
    data_dir: &Path,
    port: u16,
    stale_version: &str,
    bearer_token: &str,
    node_binary: Option<&Path>,
) -> Result<(), String> {
    let client = LoopbackDaemonClient::new(port)
        .with_timeouts(Duration::from_millis(400), Duration::from_millis(1200));

    // Step A & B: Attempt authenticated loopback POST /api/system/shutdown first (v2.0.0-alpha.4+),
    // waiting up to 2.5s for clean TCP + SQLite lock release.
    let shutdown_res = client.request_shutdown(bearer_token);
    if !matches!(shutdown_res, Ok(false)) {
        if wait_for_port_and_lock_release(data_dir, port, node_binary, GRACEFUL_SHUTDOWN_TIMEOUT) {
            return Ok(());
        }
    } else if is_loopback_port_free(port) && is_daemon_sqlite_lock_free(data_dir, node_binary) {
        return Ok(());
    }

    // Step C: Fallback for legacy alpha.2/alpha.3 daemons lacking /api/system/shutdown (or hung exit):
    // find the local PID owning 127.0.0.1:<port> (and/or holding daemon.lock.sqlite), terminate it,
    // and wait up to 4s until both port and BEGIN EXCLUSIVE lock are confirmed released.
    let candidate_pids = collect_stale_daemon_pids(data_dir, port);
    if !candidate_pids.is_empty() {
        terminate_local_pids(&candidate_pids, data_dir, port, node_binary);
    }

    if wait_for_port_and_lock_release(data_dir, port, node_binary, FALLBACK_RELEASE_TIMEOUT) {
        return Ok(());
    }

    // One final PID sweep in case the listener socket transitioned during initial scan.
    let retry_pids = collect_stale_daemon_pids(data_dir, port);
    if !retry_pids.is_empty() {
        force_kill_local_pids(&retry_pids);
        if wait_for_port_and_lock_release(
            data_dir,
            port,
            node_binary,
            Duration::from_millis(1000),
        ) {
            return Ok(());
        }
    }

    Err(format!(
        "StaleDaemonHandoverFailed: stale daemon v{stale_version} on 127.0.0.1:{port} did not release port or {DAEMON_LOCK_FILENAME}"
    ))
}

fn wait_for_port_and_lock_release(
    data_dir: &Path,
    port: u16,
    node_binary: Option<&Path>,
    timeout: Duration,
) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if is_loopback_port_free(port) && is_daemon_sqlite_lock_free(data_dir, node_binary) {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(POLL_INTERVAL);
    }
}

/// Verifies `<data_dir>/daemon.lock.sqlite` is not exclusively locked and can execute
/// `BEGIN EXCLUSIVE; ROLLBACK;` cleanly.
pub fn is_daemon_sqlite_lock_free(data_dir: &Path, node_binary: Option<&Path>) -> bool {
    let lock_path = data_dir.join(DAEMON_LOCK_FILENAME);
    if !lock_path.exists() {
        return true;
    }

    // Fast non-blocking POSIX byte-range lock pre-check on Unix before spawning Node verification.
    #[cfg(unix)]
    {
        if posix_sqlite_lock_holder_pid(&lock_path).is_some() {
            return false;
        }
    }

    let default_node = Path::new(if cfg!(windows) { "node.exe" } else { "node" });
    let node = node_binary.unwrap_or(default_node);
    let script = "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1]);try{db.exec('PRAGMA busy_timeout=0;BEGIN EXCLUSIVE;ROLLBACK;');}finally{db.close();}";

    match build_hidden_command(node)
        .arg("-e")
        .arg(script)
        .arg(&lock_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
    {
        Ok(status) => status.success(),
        Err(_) => {
            #[cfg(unix)]
            {
                posix_sqlite_lock_holder_pid(&lock_path).is_none()
            }
            #[cfg(windows)]
            {
                windows_sqlite_lock_available(&lock_path)
            }
        }
    }
}

fn collect_stale_daemon_pids(data_dir: &Path, port: u16) -> Vec<u32> {
    let self_pid = std::process::id();
    let mut pids = find_loopback_listener_pids(port);

    #[cfg(unix)]
    {
        let lock_path = data_dir.join(DAEMON_LOCK_FILENAME);
        if let Some(Some(holder_pid)) = posix_sqlite_lock_holder_pid(&lock_path) {
            if !pids.contains(&holder_pid) {
                pids.push(holder_pid);
            }
        }
    }
    #[cfg(not(unix))]
    let _ = data_dir;

    pids.retain(|&pid| pid > 1 && pid != self_pid);
    pids.sort_unstable();
    pids.dedup();
    pids
}

fn terminate_local_pids(pids: &[u32], data_dir: &Path, port: u16, node_binary: Option<&Path>) {
    #[cfg(unix)]
    {
        for &pid in pids {
            unsafe {
                libc::kill(pid as libc::pid_t, libc::SIGTERM);
            }
        }
        let deadline = Instant::now() + SIGTERM_GRACE_TIMEOUT;
        while Instant::now() < deadline {
            let any_alive = pids
                .iter()
                .any(|&pid| unsafe { libc::kill(pid as libc::pid_t, 0) == 0 });
            if !any_alive
                && is_loopback_port_free(port)
                && is_daemon_sqlite_lock_free(data_dir, node_binary)
            {
                return;
            }
            thread::sleep(POLL_INTERVAL);
        }
        force_kill_local_pids(pids);
    }

    #[cfg(windows)]
    {
        let _ = (data_dir, port, node_binary);
        force_kill_local_pids(pids);
    }
}

fn force_kill_local_pids(pids: &[u32]) {
    let self_pid = std::process::id();
    for &pid in pids {
        if pid <= 1 || pid == self_pid {
            continue;
        }
        #[cfg(unix)]
        unsafe {
            libc::kill(pid as libc::pid_t, libc::SIGKILL);
        }

        #[cfg(windows)]
        {
            if pid > 4 {
                let _ = build_hidden_command("taskkill")
                    .args(["/PID", &pid.to_string(), "/T", "/F"])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
        }
    }
}

/// Checks POSIX byte-range locks over the SQLite lock page (`0x4000_0000..0x4000_0200`).
/// Returns `None` when unlocked, `Some(Some(pid))` when held by a known PID, or `Some(None)` when held.
#[cfg(unix)]
fn posix_sqlite_lock_holder_pid(lock_path: &Path) -> Option<Option<u32>> {
    use std::fs::File;
    use std::os::unix::io::AsRawFd;

    let file = File::open(lock_path).ok()?;
    let mut fl: libc::flock = unsafe { std::mem::zeroed() };
    fl.l_type = libc::F_WRLCK as _;
    fl.l_whence = libc::SEEK_SET as _;
    fl.l_start = 0x4000_0000;
    fl.l_len = 512;
    fl.l_pid = 0;

    let rc = unsafe { libc::fcntl(file.as_raw_fd(), libc::F_GETLK, &mut fl) };
    if rc != 0 {
        return None;
    }
    if fl.l_type as i32 == libc::F_UNLCK as i32 {
        None
    } else if fl.l_pid > 1 {
        Some(Some(fl.l_pid as u32))
    } else {
        Some(None)
    }
}

#[cfg(windows)]
fn windows_sqlite_lock_available(lock_path: &Path) -> bool {
    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(lock_path)
        .is_ok()
}

#[cfg(unix)]
fn find_loopback_listener_pids(port: u16) -> Vec<u32> {
    let mut pids = find_proc_net_tcp_listener_pids(port);
    if !pids.is_empty() {
        return pids;
    }

    // macOS / BSD / restricted-/proc fallback via `lsof`.
    if let Ok(out) = build_hidden_command("lsof")
        .args([
            "-nP",
            &format!("-iTCP:{port}"),
            "-sTCP:LISTEN",
            "-t",
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    {
        if out.status.success() {
            for tok in String::from_utf8_lossy(&out.stdout).split_whitespace() {
                if let Ok(pid) = tok.trim().parse::<u32>() {
                    if pid > 1 && !pids.contains(&pid) {
                        pids.push(pid);
                    }
                }
            }
        }
    }
    if !pids.is_empty() {
        return pids;
    }

    // Secondary Linux fallback via `fuser <port>/tcp`.
    if let Ok(out) = build_hidden_command("fuser")
        .arg(format!("{port}/tcp"))
        .stdin(Stdio::null())
        .output()
    {
        let combined = format!(
            "{} {}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        for tok in combined.split_whitespace() {
            if let Ok(pid) = tok.trim().parse::<u32>() {
                if pid > 1 && !pids.contains(&pid) {
                    pids.push(pid);
                }
            }
        }
    }

    pids
}

#[cfg(unix)]
fn find_proc_net_tcp_listener_pids(port: u16) -> Vec<u32> {
    let mut target_inodes: Vec<String> = Vec::new();
    let loopback_v4 = format!("{:08X}:{port:04X}", u32::from_ne_bytes([127, 0, 0, 1]));
    let any_v4 = format!("00000000:{port:04X}");
    let v6_port_suffix = format!(":{port:04X}");

    if let Ok(raw_v4) = std::fs::read_to_string("/proc/net/tcp") {
        for line in raw_v4.lines().skip(1) {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() <= 9 {
                continue;
            }
            let local_addr = cols[1];
            let state = cols[3];
            let inode = cols[9];
            if state.eq_ignore_ascii_case("0A")
                && inode != "0"
                && (local_addr.eq_ignore_ascii_case(&loopback_v4)
                    || local_addr.eq_ignore_ascii_case(&any_v4))
            {
                let owned = inode.to_string();
                if !target_inodes.contains(&owned) {
                    target_inodes.push(owned);
                }
            }
        }
    }

    if let Ok(raw_v6) = std::fs::read_to_string("/proc/net/tcp6") {
        for line in raw_v6.lines().skip(1) {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() <= 9 {
                continue;
            }
            let local_addr = cols[1].to_ascii_uppercase();
            let state = cols[3];
            let inode = cols[9];
            if state.eq_ignore_ascii_case("0A")
                && inode != "0"
                && local_addr.ends_with(&v6_port_suffix)
            {
                let owned = inode.to_string();
                if !target_inodes.contains(&owned) {
                    target_inodes.push(owned);
                }
            }
        }
    }

    if target_inodes.is_empty() {
        return Vec::new();
    }

    let mut pids = Vec::new();
    let proc_entries = match std::fs::read_dir("/proc") {
        Ok(entries) => entries,
        Err(_) => return pids,
    };

    for entry in proc_entries.flatten() {
        let pid_str = entry.file_name();
        let pid: u32 = match pid_str.to_string_lossy().parse() {
            Ok(p) if p > 1 => p,
            _ => continue,
        };
        let fd_dir = entry.path().join("fd");
        let fds = match std::fs::read_dir(&fd_dir) {
            Ok(it) => it,
            Err(_) => continue,
        };
        for fd_entry in fds.flatten() {
            if let Ok(target) = std::fs::read_link(fd_entry.path()) {
                let target_str = target.to_string_lossy();
                if let Some(inode) = target_str
                    .strip_prefix("socket:[")
                    .and_then(|s| s.strip_suffix(']'))
                {
                    if target_inodes.iter().any(|want| want == inode) {
                        if !pids.contains(&pid) {
                            pids.push(pid);
                        }
                        break;
                    }
                }
            }
        }
    }

    pids
}

#[cfg(windows)]
fn find_loopback_listener_pids(port: u16) -> Vec<u32> {
    let mut pids = Vec::new();
    let ps_cmd = format!(
        "Get-NetTCPConnection -LocalPort {port} -State Listen -ErrorAction SilentlyContinue | Where-Object {{ $_.LocalAddress -eq '127.0.0.1' -or $_.LocalAddress -eq '0.0.0.0' -or $_.LocalAddress -eq '::1' -or $_.LocalAddress -eq '::' }} | Select-Object -ExpandProperty OwningProcess"
    );
    if let Ok(out) = build_hidden_command("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            &ps_cmd,
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    {
        if out.status.success() {
            for tok in String::from_utf8_lossy(&out.stdout).split_whitespace() {
                if let Ok(pid) = tok.trim().parse::<u32>() {
                    if pid > 4 && !pids.contains(&pid) {
                        pids.push(pid);
                    }
                }
            }
        }
    }
    if !pids.is_empty() {
        return pids;
    }

    if let Ok(out) = build_hidden_command("netstat")
        .args(["-ano", "-p", "tcp"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    {
        parse_netstat_listening_pids(&String::from_utf8_lossy(&out.stdout), port, &mut pids);
    }
    pids
}

#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn parse_netstat_listening_pids(raw: &str, port: u16, out: &mut Vec<u32>) {
    let suffix = format!(":{port}");
    for line in raw.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 5 || !cols[0].eq_ignore_ascii_case("TCP") {
            continue;
        }
        let local_addr = cols[1];
        let state = cols[3];
        if !state.eq_ignore_ascii_case("LISTENING") || !local_addr.ends_with(&suffix) {
            continue;
        }
        let host_part = &local_addr[..local_addr.len() - suffix.len()];
        if matches!(host_part, "127.0.0.1" | "0.0.0.0" | "[::1]" | "[::]") {
            if let Ok(pid) = cols[4].parse::<u32>() {
                if pid > 4 && !out.contains(&pid) {
                    out.push(pid);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{ResolvedRuntime, RuntimeSource, write_runtime_version_marker};
    use crate::daemon::{
        select_daemon_target_for_version, DaemonLaunchOptions, DaemonPortPlan, ManagedDaemonHandle,
    };
    use std::fs;
    use std::io::BufRead;
    use std::io::BufReader;
    use std::path::PathBuf;
    use std::process::{Child, Stdio};
    use std::time::SystemTime;

    fn make_temp_dir(prefix: &str) -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("{prefix}-{}-{nonce}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn spawn_fake_node_daemon(
        data_dir: &Path,
        version: &str,
        token: &str,
        support_shutdown_endpoint: bool,
    ) -> (Child, u16) {
        let secrets = data_dir.join("secrets");
        fs::create_dir_all(&secrets).unwrap();
        fs::write(secrets.join("daemon.token"), token).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&secrets, fs::Permissions::from_mode(0o700));
            let _ = fs::set_permissions(
                secrets.join("daemon.token"),
                fs::Permissions::from_mode(0o600),
            );
        }

        let script = r#"
const http = require("node:http");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const [dataDir, version, expectedToken, supportShutdownRaw] = process.argv.slice(1);
const supportShutdown = supportShutdownRaw === "1";

const lockDb = new DatabaseSync(path.join(dataDir, "daemon.lock.sqlite"));
lockDb.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE;");
lockDb.exec("CREATE TABLE IF NOT EXISTS lock_holder (id INTEGER PRIMARY KEY, pid INTEGER);");
lockDb.prepare("INSERT OR REPLACE INTO lock_holder(id, pid) VALUES (1, ?)").run(process.pid);

let closed = false;
function releaseAndExit() {
  if (closed) return;
  closed = true;
  try { lockDb.exec("ROLLBACK;"); } catch {}
  try { lockDb.close(); } catch {}
  process.exit(0);
}

process.on("SIGTERM", () => {
  srv.close(() => releaseAndExit());
  setTimeout(releaseAndExit, 100).unref();
});

const srv = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    const body = JSON.stringify({ ok: true, status: "ready", version, chainValid: true });
    res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
    res.end(body);
    return;
  }
  const auth = req.headers["authorization"] || "";
  if (req.method === "GET" && req.url === "/api/system/tray-summary") {
    if (auth !== `Bearer ${expectedToken}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    const body = JSON.stringify({
      ok: true,
      status: "running",
      locked: false,
      authorizationMode: "legacy_trust_cell",
      enableDetachedRuns: false,
      pendingApprovalsCount: 0,
      activeBackgroundRunsCount: 0,
      todayPendingCount: 0,
      timestampMs: Date.now(),
    });
    res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
    res.end(body);
    return;
  }
  if (req.method === "POST" && req.url === "/api/system/shutdown") {
    if (!supportShutdown) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "NotFound" }));
      return;
    }
    if (auth !== `Bearer ${expectedToken}`) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Forbidden" }));
      return;
    }
    const body = JSON.stringify({ ok: true, shuttingDown: true });
    res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
    res.end(body, () => {
      setTimeout(() => {
        srv.close(() => releaseAndExit());
        setTimeout(releaseAndExit, 60).unref();
      }, 25);
    });
    return;
  }
  res.writeHead(404);
  res.end();
});

srv.listen(0, "127.0.0.1", () => {
  process.stdout.write(`${srv.address().port}\n`);
});
"#;

        let node_bin = if cfg!(windows) { "node.exe" } else { "node" };
        let mut child = build_hidden_command(node_bin)
            .arg("-e")
            .arg(script)
            .arg(data_dir)
            .arg(version)
            .arg(token)
            .arg(if support_shutdown_endpoint { "1" } else { "0" })
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("failed to spawn real node test daemon");

        let stdout = child.stdout.take().unwrap();
        let mut line = String::new();
        BufReader::new(stdout).read_line(&mut line).unwrap();
        let port: u16 = line.trim().parse().expect("expected bound port from fake node daemon");
        (child, port)
    }

    #[test]
    fn parses_windows_netstat_listener_pids_accurately() {
        let sample = "\
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       980
  TCP    127.0.0.1:4731         0.0.0.0:0              LISTENING       18452
  TCP    127.0.0.1:4731         127.0.0.1:55120        ESTABLISHED     18452
  TCP    192.168.1.10:4731      0.0.0.0:0              LISTENING       99999
  TCP    [::1]:4731             [::]:0                 LISTENING       18452
";
        let mut pids = Vec::new();
        parse_netstat_listening_pids(sample, 4731, &mut pids);
        assert_eq!(pids, vec![18452]);
    }

    #[test]
    fn same_version_subprocess_daemon_attaches_without_stopping_existing_instance() {
        let dir = make_temp_dir("silan-upg-same");
        let token = "silan_same_ver_token_0123456789abcdef";
        let (mut child, port) = spawn_fake_node_daemon(&dir, "2.0.0-alpha.4", token, true);

        assert!(!is_daemon_sqlite_lock_free(&dir, None));

        let plan = select_daemon_target_for_version(&dir, port, Some("2.0.0-alpha.4")).unwrap();
        assert_eq!(
            plan,
            DaemonPortPlan::AttachExisting {
                port,
                version: "2.0.0-alpha.4".into(),
            }
        );

        // Subprocess must still be alive and serving /health.
        let health = LoopbackDaemonClient::new(port).health().unwrap();
        assert_eq!(health.version, "2.0.0-alpha.4");
        assert!(child.try_wait().unwrap().is_none());

        let _ = child.kill();
        let _ = child.wait();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn mismatched_version_subprocess_shuts_down_via_endpoint_and_releases_port_and_lock() {
        let dir = make_temp_dir("silan-upg-graceful");
        let token = "silan_graceful_upg_token_0123456789abcdef";
        let (mut child, port) = spawn_fake_node_daemon(&dir, "2.0.0-alpha.3", token, true);

        assert!(!is_daemon_sqlite_lock_free(&dir, None));

        let plan = select_daemon_target_for_version(&dir, port, Some("2.0.0-alpha.4")).unwrap();
        assert_eq!(plan, DaemonPortPlan::SpawnManaged { port });

        let _ = child.wait();
        assert!(is_loopback_port_free(port));
        assert!(is_daemon_sqlite_lock_free(&dir, None));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn mismatched_legacy_404_subprocess_terminates_by_pid_and_releases_sqlite_lock() {
        let dir = make_temp_dir("silan-upg-legacy404");
        let token = "silan_legacy_404_token_0123456789abcdef";
        let (mut child, port) = spawn_fake_node_daemon(&dir, "2.0.0-alpha.2", token, false);

        assert!(!is_daemon_sqlite_lock_free(&dir, None));

        let plan = select_daemon_target_for_version(&dir, port, Some("2.0.0-alpha.4")).unwrap();
        assert_eq!(plan, DaemonPortPlan::SpawnManaged { port });

        let _ = child.wait();
        assert!(is_loopback_port_free(port));
        assert!(is_daemon_sqlite_lock_free(&dir, None));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn start_or_attach_replaces_stale_daemon_runs_snapshot_and_boots_new_version_on_preferred_port() {
        let dir = make_temp_dir("silan-upg-e2e");
        let rt_dir = make_temp_dir("silan-upg-rt");
        let token = "silan_e2e_upgrade_token_0123456789abcdef";

        // Seed existing user database + alpha.3 version marker + live alpha.3 daemon holding lock.
        write_runtime_version_marker(&dir, "2.0.0-alpha.3").unwrap();
        fs::write(dir.join("workspace.sqlite"), b"").unwrap();
        let seed_script = "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1]);db.exec(\"CREATE TABLE t(x TEXT); INSERT INTO t VALUES ('v3');\");db.close();";
        let node_name = if cfg!(windows) { "node.exe" } else { "node" };
        assert!(build_hidden_command(node_name)
            .args(["-e", seed_script])
            .arg(dir.join("workspace.sqlite"))
            .status()
            .unwrap()
            .success());

        let (mut stale_child, preferred_port) =
            spawn_fake_node_daemon(&dir, "2.0.0-alpha.2", token, false);

        // Stage a minimal alpha.4 runtime with snapshot helper + CLI entry that acquires BEGIN EXCLUSIVE on daemon.lock.sqlite.
        let cli_entry = rt_dir.join("bin.cjs");
        let snapshot_helper = rt_dir.join("snapshot-helper.cjs");
        fs::write(
            &snapshot_helper,
            r#"
const idx = process.argv.indexOf("--to-version");
const toVer = idx !== -1 ? process.argv[idx + 1] : "unknown";
process.stdout.write(JSON.stringify({ ok: true, snapshotId: `upsnap_test_${toVer}` }) + "\n");
"#,
        )
        .unwrap();
        fs::write(
            &cli_entry,
            r#"
const http = require("node:http");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const args = process.argv.slice(2);
const dataDir = args[args.indexOf("--data-dir") + 1];
const port = Number(args[args.indexOf("--port") + 1]);

const lockDb = new DatabaseSync(path.join(dataDir, "daemon.lock.sqlite"));
lockDb.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE;");

const srv = http.createServer((req, res) => {
  if (req.url === "/health") {
    const body = JSON.stringify({ ok: true, status: "ready", version: "2.0.0-alpha.4", chainValid: true });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(body);
    return;
  }
  if (req.method === "POST" && req.url === "/api/system/shutdown") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, shuttingDown: true }), () => {
      setTimeout(() => {
        srv.close(() => {
          try { lockDb.exec("ROLLBACK;"); lockDb.close(); } catch {}
          process.exit(0);
        });
      }, 15);
    });
    return;
  }
  res.writeHead(404);
  res.end();
});
srv.listen(port, "127.0.0.1");
"#,
        )
        .unwrap();

        let runtime = ResolvedRuntime {
            source: RuntimeSource::BundledResource,
            runtime_version: "2.0.0-alpha.4".into(),
            node_binary: PathBuf::from(node_name),
            runtime_root: rt_dir.clone(),
            cli_entry,
            web_dist_dir: None,
            pre_upgrade_helper: Some(snapshot_helper),
        };
        let mut opts = DaemonLaunchOptions::new(dir.clone(), runtime);
        opts.preferred_port = preferred_port;
        opts.health_timeout = Duration::from_secs(10);
        opts.health_poll_interval = Duration::from_millis(50);

        let mut handle = ManagedDaemonHandle::start_or_attach(opts).unwrap();
        let _ = stale_child.wait();

        assert!(handle.managed_by_desktop);
        assert_eq!(handle.port, preferred_port);
        assert_eq!(handle.runtime_version, "2.0.0-alpha.4");
        let snap = handle
            .pre_upgrade_snapshot
            .as_ref()
            .expect("expected pre-upgrade snapshot to run after stale daemon shutdown");
        assert_eq!(snap.from_version, "2.0.0-alpha.3");
        assert_eq!(snap.to_version, "2.0.0-alpha.4");

        let live_health = handle.client().health().unwrap();
        assert_eq!(live_health.version, "2.0.0-alpha.4");

        handle.shutdown();
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&rt_dir);
    }
}
