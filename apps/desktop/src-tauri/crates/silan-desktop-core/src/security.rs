use std::fs;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const DEFAULT_QUICK_SUMMON_SHORTCUT: &str = "CmdOrCtrl+Shift+Space";
const MIN_LOCAL_TOKEN_LEN: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LockTriggerReason {
    OsScreenLock,
    OsSleep,
    ManualTray,
}

impl LockTriggerReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::OsScreenLock => "os_screen_lock",
            Self::OsSleep => "os_sleep",
            Self::ManualTray => "manual_tray",
        }
    }
}

/// Returns true strictly for loopback hosts (`127.0.0.1`, `localhost`, `::1`).
pub fn is_loopback_host(host: &str) -> bool {
    matches!(
        host.trim().to_ascii_lowercase().as_str(),
        "127.0.0.1" | "localhost" | "::1" | "[::1]"
    )
}

/// Validates that a URL targets an HTTP loopback daemon origin (`http://127.0.0.1:<port>...` or `http://localhost:<port>...`).
/// Rejects credentials (`@`), non-http schemes, control characters, and non-loopback hosts.
pub fn validate_loopback_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b <= 0x20 || b == 0x7f) {
        return Err("InvalidLoopbackUrl: empty or contains control/whitespace chars".into());
    }
    let rest = trimmed
        .strip_prefix("http://")
        .ok_or_else(|| "InvalidLoopbackUrl: scheme must be http:// for local daemon".to_string())?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') || authority.contains('\\') {
        return Err("InvalidLoopbackUrl: malformed authority".into());
    }
    let (host, port_str) = if let Some(after_bracket) = authority.strip_prefix('[') {
        let end = after_bracket
            .find(']')
            .ok_or_else(|| "InvalidLoopbackUrl: unclosed IPv6 bracket".to_string())?;
        let host = &after_bracket[..end];
        let tail = &after_bracket[end + 1..];
        let port = tail
            .strip_prefix(':')
            .ok_or_else(|| "InvalidLoopbackUrl: explicit port is required".to_string())?;
        (host, port)
    } else {
        let mut parts = authority.splitn(2, ':');
        let host = parts.next().unwrap_or("");
        let port = parts
            .next()
            .ok_or_else(|| "InvalidLoopbackUrl: explicit port is required".to_string())?;
        (host, port)
    };

    if !is_loopback_host(host) {
        return Err(format!(
            "NonLoopbackUrlRejected: refusing non-loopback host '{host}'"
        ));
    }
    let port: u16 = port_str
        .parse()
        .map_err(|_| "InvalidLoopbackUrl: invalid port".to_string())?;
    if port == 0 {
        return Err("InvalidLoopbackUrl: port must be > 0".into());
    }
    Ok(trimmed.to_string())
}

/// Validates a single-use desktop loopback bootstrap token (`slnd_<base64url>`).
pub fn is_valid_desktop_bootstrap_token(token: &str) -> bool {
    let Some(rest) = token.strip_prefix("slnd_") else {
        return false;
    };
    (16..=160).contains(&rest.len())
        && rest
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
}

/// Builds the loopback workspace ready URL, attaching `#desktopBootstrap=slnd_...` when a valid
/// single-use bootstrap token was minted, or falling back cleanly to the bare loopback origin.
pub fn build_ready_workspace_url(
    base_url: &str,
    bootstrap_token: Option<&str>,
) -> Result<String, String> {
    let safe_base = validate_loopback_url(base_url)?;
    let Some(tok) = bootstrap_token.filter(|t| is_valid_desktop_bootstrap_token(t)) else {
        return Ok(safe_base);
    };
    let normalized_base = safe_base.trim_end_matches('/');
    let with_hash = format!("{normalized_base}/#desktopBootstrap={tok}");
    validate_loopback_url(&with_hash)
}

/// Validates a global shortcut accelerator string (e.g. `CmdOrCtrl+Shift+Space`).
pub fn validate_shortcut_accelerator(raw: &str) -> Result<String, String> {
    if raw.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return Err("InvalidShortcut: control characters are not allowed".into());
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err("InvalidShortcut: must be 1..=64 characters".into());
    }
    let parts: Vec<&str> = trimmed.split('+').map(str::trim).collect();
    if parts.len() < 2 || parts.iter().any(|p| p.is_empty()) {
        return Err("InvalidShortcut: must combine at least one modifier and a key".into());
    }
    let valid_modifiers = [
        "cmdorctrl",
        "commandorcontrol",
        "ctrl",
        "control",
        "alt",
        "option",
        "shift",
        "super",
        "meta",
        "cmd",
        "command",
    ];
    let mut has_modifier = false;
    for modifier in &parts[..parts.len() - 1] {
        let lower = modifier.to_ascii_lowercase();
        if !valid_modifiers.contains(&lower.as_str()) {
            return Err(format!("InvalidShortcut: unrecognized modifier '{modifier}'"));
        }
        has_modifier = true;
    }
    if !has_modifier {
        return Err("InvalidShortcut: at least one modifier is required".into());
    }
    let key = parts[parts.len() - 1];
    if !key
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
    {
        return Err(format!("InvalidShortcut: invalid key token '{key}'"));
    }
    Ok(parts.join("+"))
}

/// Reads `<dataDir>/secrets/daemon.token` fail-closed (rejects symlinks, short/corrupt tokens, and newlines).
/// Never includes the token value in returned error strings.
pub fn read_local_daemon_token(data_dir: &Path) -> Result<Option<String>, String> {
    let token_path = data_dir.join("secrets").join("daemon.token");
    let meta = match fs::symlink_metadata(&token_path) {
        Ok(m) => m,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("DaemonTokenStatFailed: {err}")),
    };
    if meta.file_type().is_symlink() || !meta.file_type().is_file() {
        return Err("InsecureDaemonToken: daemon.token must be a regular non-symlink file".into());
    }
    let raw = fs::read_to_string(&token_path)
        .map_err(|err| format!("DaemonTokenReadFailed: {err}"))?;
    let trimmed = raw.trim();
    if trimmed.len() < MIN_LOCAL_TOKEN_LEN {
        return Err("CorruptDaemonToken: token length below minimum threshold".into());
    }
    if trimmed.contains('\r') || trimmed.contains('\n') {
        return Err("CorruptDaemonToken: token contains illegal newline".into());
    }
    Ok(Some(trimmed.to_string()))
}

/// Deduplicates bursty OS lock/sleep signals (e.g. screensaver + logind firing simultaneously)
/// while always honoring explicit manual tray locks immediately.
pub struct LockTriggerCoordinator {
    cooldown: Duration,
    last_os_trigger: Mutex<Option<Instant>>,
}

impl LockTriggerCoordinator {
    pub fn new(cooldown: Duration) -> Self {
        Self {
            cooldown,
            last_os_trigger: Mutex::new(None),
        }
    }

    pub fn should_dispatch(&self, reason: LockTriggerReason) -> bool {
        self.should_dispatch_at(reason, Instant::now())
    }

    pub fn should_dispatch_at(&self, reason: LockTriggerReason, now: Instant) -> bool {
        if reason == LockTriggerReason::ManualTray {
            return true;
        }
        let mut guard = self
            .last_os_trigger
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(prev) = *guard {
            if now.saturating_duration_since(prev) < self.cooldown {
                return false;
            }
        }
        *guard = Some(now);
        true
    }
}

/// Stateful parser for `dbus-monitor` output streams on Linux desktops (systemd-logind & ScreenSaver).
#[derive(Debug, Default)]
pub struct LinuxDbusLockParser {
    pending: Option<PendingDbusSignal>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PendingDbusSignal {
    PrepareForSleep,
    ScreenSaverActiveChanged,
}

impl LinuxDbusLockParser {
    pub fn new() -> Self {
        Self::default()
    }

    /// Feeds a single output line from `dbus-monitor` and returns a lock trigger when a lock or
    /// sleep-entry transition is detected (ignores unlock / wake transitions).
    pub fn feed_line(&mut self, line: &str) -> Option<LockTriggerReason> {
        let trimmed = line.trim();
        if trimmed.starts_with("signal ") {
            self.pending = None;
            if trimmed.contains("interface=org.freedesktop.login1.Session")
                && trimmed.contains("member=Lock")
            {
                return Some(LockTriggerReason::OsScreenLock);
            }
            if trimmed.contains("interface=org.freedesktop.login1.Manager")
                && trimmed.contains("member=PrepareForSleep")
            {
                self.pending = Some(PendingDbusSignal::PrepareForSleep);
                return None;
            }
            if (trimmed.contains("interface=org.freedesktop.ScreenSaver")
                || trimmed.contains("interface=org.gnome.ScreenSaver")
                || trimmed.contains("interface=org.cinnamon.ScreenSaver")
                || trimmed.contains("interface=org.mate.ScreenSaver"))
                && trimmed.contains("member=ActiveChanged")
            {
                self.pending = Some(PendingDbusSignal::ScreenSaverActiveChanged);
                return None;
            }
            return None;
        }

        if let Some(pending) = self.pending {
            if trimmed == "boolean true" {
                self.pending = None;
                return Some(match pending {
                    PendingDbusSignal::PrepareForSleep => LockTriggerReason::OsSleep,
                    PendingDbusSignal::ScreenSaverActiveChanged => LockTriggerReason::OsScreenLock,
                });
            }
            if trimmed == "boolean false" {
                self.pending = None;
                return None;
            }
        }

        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::SystemTime;

    #[test]
    fn validates_loopback_urls_strictly() {
        assert!(validate_loopback_url("http://127.0.0.1:4731").is_ok());
        assert!(validate_loopback_url("http://127.0.0.1:4731/").is_ok());
        assert!(validate_loopback_url("http://127.0.0.1:4731/#desktopBootstrap=slnd_abcdef0123456789").is_ok());
        assert!(validate_loopback_url("http://127.0.0.1:4731#desktopBootstrap=slnd_abcdef0123456789").is_ok());
        assert!(validate_loopback_url("http://localhost:4732/health").is_ok());
        assert!(validate_loopback_url("http://[::1]:4731").is_ok());

        assert_eq!(
            build_ready_workspace_url("http://127.0.0.1:4731", Some("slnd_AbCdEf0123456789_-xy"))
                .unwrap(),
            "http://127.0.0.1:4731/#desktopBootstrap=slnd_AbCdEf0123456789_-xy"
        );
        assert_eq!(
            build_ready_workspace_url("http://127.0.0.1:4731/", None).unwrap(),
            "http://127.0.0.1:4731/"
        );
        assert_eq!(
            build_ready_workspace_url("http://127.0.0.1:4731", Some("not_a_valid_bootstrap"))
                .unwrap(),
            "http://127.0.0.1:4731"
        );

        assert!(validate_loopback_url("https://127.0.0.1:4731").is_err());
        assert!(validate_loopback_url("http://example.com:4731").is_err());
        assert!(validate_loopback_url("http://192.168.1.5:4731").is_err());
        assert!(validate_loopback_url("http://user@127.0.0.1:4731").is_err());
        assert!(validate_loopback_url("http://127.0.0.1:0").is_err());
        assert!(validate_loopback_url("http://127.0.0.1").is_err());
    }

    #[test]
    fn validates_shortcut_accelerators() {
        assert_eq!(
            validate_shortcut_accelerator("CmdOrCtrl+Shift+Space").unwrap(),
            "CmdOrCtrl+Shift+Space"
        );
        assert_eq!(
            validate_shortcut_accelerator("Alt + K").unwrap(),
            "Alt+K"
        );
        assert!(validate_shortcut_accelerator("Space").is_err());
        assert!(validate_shortcut_accelerator("InvalidMod+Space").is_err());
        assert!(validate_shortcut_accelerator("Ctrl+Shift+").is_err());
        assert!(validate_shortcut_accelerator("Ctrl+Space\n").is_err());
    }

    #[test]
    fn parses_linux_dbus_lock_and_sleep_signals() {
        let mut parser = LinuxDbusLockParser::new();

        // logind Lock triggers immediately
        assert_eq!(
            parser.feed_line(
                "signal time=1700000.0 sender=:1.4 -> destination=(null destination) serial=42 path=/org/freedesktop/login1/session/_31; interface=org.freedesktop.login1.Session; member=Lock"
            ),
            Some(LockTriggerReason::OsScreenLock)
        );

        // PrepareForSleep true triggers OsSleep; false (wake) is ignored
        assert_eq!(
            parser.feed_line(
                "signal time=1700001.0 sender=:1.4 path=/org/freedesktop/login1; interface=org.freedesktop.login1.Manager; member=PrepareForSleep"
            ),
            None
        );
        assert_eq!(
            parser.feed_line("   boolean true"),
            Some(LockTriggerReason::OsSleep)
        );

        assert_eq!(
            parser.feed_line(
                "signal time=1700002.0 sender=:1.4 path=/org/freedesktop/login1; interface=org.freedesktop.login1.Manager; member=PrepareForSleep"
            ),
            None
        );
        assert_eq!(parser.feed_line("   boolean false"), None);

        // GNOME ScreenSaver ActiveChanged true triggers OsScreenLock
        assert_eq!(
            parser.feed_line(
                "signal time=1700003.0 sender=:1.90 path=/org/gnome/ScreenSaver; interface=org.gnome.ScreenSaver; member=ActiveChanged"
            ),
            None
        );
        assert_eq!(
            parser.feed_line("   boolean true"),
            Some(LockTriggerReason::OsScreenLock)
        );
    }

    #[test]
    fn deduplicates_os_lock_bursts_but_allows_manual_lock() {
        let coord = LockTriggerCoordinator::new(Duration::from_millis(1500));
        let t0 = Instant::now();
        assert!(coord.should_dispatch_at(LockTriggerReason::OsScreenLock, t0));
        assert!(!coord.should_dispatch_at(
            LockTriggerReason::OsSleep,
            t0 + Duration::from_millis(300)
        ));
        assert!(coord.should_dispatch_at(
            LockTriggerReason::ManualTray,
            t0 + Duration::from_millis(400)
        ));
        assert!(coord.should_dispatch_at(
            LockTriggerReason::OsScreenLock,
            t0 + Duration::from_millis(1600)
        ));
    }

    #[test]
    fn reads_local_daemon_token_and_rejects_short_or_symlink() {
        let nonce = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("silan-sec-tok-{nonce}"));
        let secrets = dir.join("secrets");
        fs::create_dir_all(&secrets).unwrap();

        assert_eq!(read_local_daemon_token(&dir).unwrap(), None);

        let tok_path = secrets.join("daemon.token");
        fs::write(&tok_path, "too-short").unwrap();
        assert!(read_local_daemon_token(&dir).is_err());

        fs::write(&tok_path, "0123456789abcdef0123456789abcdef\n").unwrap();
        assert_eq!(
            read_local_daemon_token(&dir).unwrap().as_deref(),
            Some("0123456789abcdef0123456789abcdef")
        );

        #[cfg(unix)]
        {
            let target = secrets.join("real.token");
            fs::rename(&tok_path, &target).unwrap();
            std::os::unix::fs::symlink(&target, &tok_path).unwrap();
            assert!(read_local_daemon_token(&dir).is_err());
        }

        let _ = fs::remove_dir_all(&dir);
    }
}
