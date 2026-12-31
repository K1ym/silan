use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream};
use std::time::Duration;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthStatus {
    pub ok: bool,
    pub status: String,
    pub version: String,
    #[serde(default)]
    pub chain_valid: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraySummaryResponse {
    pub ok: bool,
    pub status: String,
    pub locked: bool,
    pub authorization_mode: String,
    pub enable_detached_runs: bool,
    pub pending_approvals_count: u64,
    pub active_background_runs_count: u64,
    pub today_pending_count: u64,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemLockResponse {
    pub ok: bool,
    pub locked: bool,
    pub lock_epoch: u64,
    pub locked_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopBootstrapResponse {
    pub ok: bool,
    pub token: String,
    #[serde(default)]
    pub expires_at_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemShutdownResponse {
    pub ok: bool,
    #[serde(default)]
    pub shutting_down: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickSummonRequest {
    pub mode: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instruction: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub space_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub locale: Option<String>,
    pub stream: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickSummonSseEvent {
    pub event: String,
    pub data: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClientError {
    Unreachable(String),
    Unauthorized(u16),
    HttpStatus(u16, String),
    InvalidResponse(String),
}

impl std::fmt::Display for ClientError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unreachable(msg) => write!(f, "daemon unreachable: {msg}"),
            Self::Unauthorized(code) => write!(f, "unauthorized (HTTP {code})"),
            Self::HttpStatus(code, body) => write!(f, "HTTP {code}: {body}"),
            Self::InvalidResponse(msg) => write!(f, "invalid daemon response: {msg}"),
        }
    }
}

impl std::error::Error for ClientError {}

/// Strict loopback-only (`127.0.0.1:<port>`) HTTP/1.1 client for talking to the local Silan daemon.
/// By construction, this client can never transmit the local bearer token to a non-loopback host.
#[derive(Debug, Clone)]
pub struct LoopbackDaemonClient {
    port: u16,
    connect_timeout: Duration,
    read_timeout: Duration,
}

impl LoopbackDaemonClient {
    pub fn new(port: u16) -> Self {
        Self {
            port,
            connect_timeout: Duration::from_secs(2),
            read_timeout: Duration::from_secs(10),
        }
    }

    pub fn with_timeouts(mut self, connect_timeout: Duration, read_timeout: Duration) -> Self {
        self.connect_timeout = connect_timeout;
        self.read_timeout = read_timeout;
        self
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    fn connect(&self) -> Result<TcpStream, ClientError> {
        let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), self.port);
        let stream = TcpStream::connect_timeout(&addr, self.connect_timeout)
            .map_err(|e| ClientError::Unreachable(e.to_string()))?;
        let _ = stream.set_read_timeout(Some(self.read_timeout));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
        Ok(stream)
    }

    fn request_raw(
        &self,
        method: &str,
        path: &str,
        bearer_token: Option<&str>,
        json_body: Option<&[u8]>,
    ) -> Result<(u16, HashMap<String, String>, Vec<u8>), ClientError> {
        let mut stream = self.connect()?;
        write_http_request(&mut stream, self.port, method, path, bearer_token, json_body)?;
        let mut reader = BufReader::new(stream);
        let (status, headers) = read_http_head(&mut reader)?;
        let body = read_http_body(&mut reader, &headers)?;
        Ok((status, headers, body))
    }

    /// Calls unauthenticated `GET /health`.
    pub fn health(&self) -> Result<HealthStatus, ClientError> {
        let (status, _, body) = self.request_raw("GET", "/health", None, None)?;
        if status != 200 {
            return Err(ClientError::HttpStatus(
                status,
                String::from_utf8_lossy(&body).into_owned(),
            ));
        }
        serde_json::from_slice(&body).map_err(|e| ClientError::InvalidResponse(e.to_string()))
    }

    /// Calls authenticated `GET /api/system/tray-summary`.
    pub fn tray_summary(&self, token: &str) -> Result<TraySummaryResponse, ClientError> {
        let (status, _, body) =
            self.request_raw("GET", "/api/system/tray-summary", Some(token), None)?;
        if status == 401 || status == 403 {
            return Err(ClientError::Unauthorized(status));
        }
        if status != 200 {
            return Err(ClientError::HttpStatus(
                status,
                String::from_utf8_lossy(&body).into_owned(),
            ));
        }
        serde_json::from_slice(&body).map_err(|e| ClientError::InvalidResponse(e.to_string()))
    }

    /// Calls authenticated `POST /api/system/lock` to zero RAM KEKs immediately.
    pub fn lock_system(&self, token: &str) -> Result<SystemLockResponse, ClientError> {
        let (status, _, body) =
            self.request_raw("POST", "/api/system/lock", Some(token), Some(b"{}"))?;
        if status == 401 || status == 403 {
            return Err(ClientError::Unauthorized(status));
        }
        if status != 200 {
            return Err(ClientError::HttpStatus(
                status,
                String::from_utf8_lossy(&body).into_owned(),
            ));
        }
        serde_json::from_slice(&body).map_err(|e| ClientError::InvalidResponse(e.to_string()))
    }

    /// Requests controlled daemon shutdown via loopback `POST /api/system/shutdown`.
    /// Returns `Ok(true)` on `200 OK`, or `Ok(false)` on `404`/`405` from older `alpha.2`/`alpha.3` daemons.
    pub fn request_shutdown(&self, bearer_token: &str) -> Result<bool, String> {
        let (status, _, body) = self
            .request_raw(
                "POST",
                "/api/system/shutdown",
                Some(bearer_token),
                Some(b"{}"),
            )
            .map_err(|e| e.to_string())?;
        if status == 404 || status == 405 {
            return Ok(false);
        }
        if status == 401 || status == 403 {
            return Err(ClientError::Unauthorized(status).to_string());
        }
        if !(200..300).contains(&status) {
            return Err(ClientError::HttpStatus(
                status,
                String::from_utf8_lossy(&body).into_owned(),
            )
            .to_string());
        }
        if !body.is_empty() {
            let parsed: SystemShutdownResponse = serde_json::from_slice(&body)
                .map_err(|e| ClientError::InvalidResponse(e.to_string()).to_string())?;
            if !parsed.ok {
                return Err("daemon rejected shutdown request".into());
            }
        }
        Ok(true)
    }

    /// Calls authenticated loopback `POST /api/system/desktop-bootstrap` to mint a short-lived
    /// single-use `slnd_<base64url>` WebView session handoff token without exposing `daemon.token`.
    pub fn mint_desktop_bootstrap(&self, daemon_token: &str) -> Result<String, ClientError> {
        let (status, _, body) = self.request_raw(
            "POST",
            "/api/system/desktop-bootstrap",
            Some(daemon_token),
            Some(b"{}"),
        )?;
        if status == 401 || status == 403 {
            return Err(ClientError::Unauthorized(status));
        }
        if !(200..300).contains(&status) {
            return Err(ClientError::HttpStatus(
                status,
                String::from_utf8_lossy(&body).into_owned(),
            ));
        }
        let parsed: DesktopBootstrapResponse = serde_json::from_slice(&body)
            .map_err(|e| ClientError::InvalidResponse(e.to_string()))?;
        if !parsed.ok || !crate::security::is_valid_desktop_bootstrap_token(&parsed.token) {
            return Err(ClientError::InvalidResponse(
                "daemon returned malformed slnd_ desktop bootstrap token".into(),
            ));
        }
        Ok(parsed.token)
    }

    /// Streams `POST /api/quick-summon` (`stream: true`) and invokes `on_event` per SSE frame.
    /// Falls back cleanly to emitting a single `done` event if the server returns JSON.
    pub fn quick_summon_stream<F>(
        &self,
        token: &str,
        req: &QuickSummonRequest,
        mut on_event: F,
    ) -> Result<(), ClientError>
    where
        F: FnMut(QuickSummonSseEvent),
    {
        let body_bytes =
            serde_json::to_vec(req).map_err(|e| ClientError::InvalidResponse(e.to_string()))?;
        let mut stream = self.connect()?;
        let _ = stream.set_read_timeout(Some(Duration::from_secs(90)));
        write_http_request(
            &mut stream,
            self.port,
            "POST",
            "/api/quick-summon",
            Some(token),
            Some(&body_bytes),
        )?;

        let mut reader = BufReader::new(stream);
        let (status, headers) = read_http_head(&mut reader)?;
        if status == 401 || status == 403 {
            return Err(ClientError::Unauthorized(status));
        }
        if !(200..300).contains(&status) {
            let body = read_http_body(&mut reader, &headers).unwrap_or_default();
            return Err(ClientError::HttpStatus(
                status,
                String::from_utf8_lossy(&body).into_owned(),
            ));
        }

        let content_type = headers
            .get("content-type")
            .map(String::as_str)
            .unwrap_or("");
        if !content_type.contains("text/event-stream") {
            let body = read_http_body(&mut reader, &headers)?;
            on_event(QuickSummonSseEvent {
                event: "done".to_string(),
                data: String::from_utf8_lossy(&body).into_owned(),
            });
            return Ok(());
        }

        let is_chunked = headers
            .get("transfer-encoding")
            .map(|v| v.to_ascii_lowercase().contains("chunked"))
            .unwrap_or(false);

        if is_chunked {
            stream_chunked_sse(&mut reader, &mut on_event)
        } else {
            stream_plain_sse(&mut reader, &mut on_event)
        }
    }
}

fn write_http_request(
    stream: &mut TcpStream,
    port: u16,
    method: &str,
    path: &str,
    bearer_token: Option<&str>,
    json_body: Option<&[u8]>,
) -> Result<(), ClientError> {
    if path.contains('\r') || path.contains('\n') || !path.starts_with('/') {
        return Err(ClientError::InvalidResponse("invalid HTTP request path".into()));
    }
    let mut head = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nAccept: application/json, text/event-stream\r\n"
    );
    if let Some(tok) = bearer_token {
        if tok.contains('\r') || tok.contains('\n') {
            return Err(ClientError::Unauthorized(401));
        }
        head.push_str(&format!("Authorization: Bearer {tok}\r\n"));
    }
    if let Some(body) = json_body {
        head.push_str("Content-Type: application/json\r\n");
        head.push_str(&format!("Content-Length: {}\r\n", body.len()));
    }
    head.push_str("\r\n");

    stream
        .write_all(head.as_bytes())
        .map_err(|e| ClientError::Unreachable(e.to_string()))?;
    if let Some(body) = json_body {
        stream
            .write_all(body)
            .map_err(|e| ClientError::Unreachable(e.to_string()))?;
    }
    stream
        .flush()
        .map_err(|e| ClientError::Unreachable(e.to_string()))
}

fn read_http_head<R: BufRead>(
    reader: &mut R,
) -> Result<(u16, HashMap<String, String>), ClientError> {
    let mut status_line = String::new();
    let n = reader
        .read_line(&mut status_line)
        .map_err(|e| ClientError::Unreachable(e.to_string()))?;
    if n == 0 {
        return Err(ClientError::InvalidResponse("empty HTTP response".into()));
    }
    let mut parts = status_line.split_whitespace();
    let _version = parts.next();
    let status_code: u16 = parts
        .next()
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| ClientError::InvalidResponse(format!("bad status line: {status_line}")))?;

    let mut headers = HashMap::new();
    loop {
        let mut line = String::new();
        let bytes = reader
            .read_line(&mut line)
            .map_err(|e| ClientError::Unreachable(e.to_string()))?;
        if bytes == 0 {
            break;
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    Ok((status_code, headers))
}

fn read_http_body<R: BufRead>(
    reader: &mut R,
    headers: &HashMap<String, String>,
) -> Result<Vec<u8>, ClientError> {
    let is_chunked = headers
        .get("transfer-encoding")
        .map(|v| v.to_ascii_lowercase().contains("chunked"))
        .unwrap_or(false);
    if is_chunked {
        let mut out = Vec::new();
        loop {
            let mut size_line = String::new();
            if reader
                .read_line(&mut size_line)
                .map_err(|e| ClientError::Unreachable(e.to_string()))?
                == 0
            {
                break;
            }
            let hex = size_line.trim().split(';').next().unwrap_or("");
            let size = usize::from_str_radix(hex, 16)
                .map_err(|_| ClientError::InvalidResponse(format!("bad chunk size: {hex}")))?;
            if size == 0 {
                break;
            }
            let mut buf = vec![0u8; size];
            reader
                .read_exact(&mut buf)
                .map_err(|e| ClientError::Unreachable(e.to_string()))?;
            out.extend_from_slice(&buf);
            let mut crlf = String::new();
            let _ = reader.read_line(&mut crlf);
        }
        return Ok(out);
    }

    if let Some(len) = headers
        .get("content-length")
        .and_then(|s| s.parse::<usize>().ok())
    {
        let mut buf = vec![0u8; len];
        reader
            .read_exact(&mut buf)
            .map_err(|e| ClientError::Unreachable(e.to_string()))?;
        return Ok(buf);
    }

    let mut out = Vec::new();
    reader
        .read_to_end(&mut out)
        .map_err(|e| ClientError::Unreachable(e.to_string()))?;
    Ok(out)
}

#[derive(Default)]
struct SseFrameAccumulator {
    event: Option<String>,
    data_lines: Vec<String>,
}

impl SseFrameAccumulator {
    fn feed_line<F: FnMut(QuickSummonSseEvent)>(&mut self, raw_line: &str, on_event: &mut F) {
        let line = raw_line.trim_end_matches(['\r', '\n']);
        if line.is_empty() {
            if !self.data_lines.is_empty() || self.event.is_some() {
                let ev = self.event.take().unwrap_or_else(|| "message".to_string());
                let data = self.data_lines.join("\n");
                self.data_lines.clear();
                on_event(QuickSummonSseEvent { event: ev, data });
            }
            return;
        }
        if line.starts_with(':') {
            return;
        }
        if let Some(rest) = line.strip_prefix("event:") {
            self.event = Some(rest.trim().to_string());
        } else if let Some(rest) = line.strip_prefix("data:") {
            self.data_lines.push(rest.strip_prefix(' ').unwrap_or(rest).to_string());
        }
    }

    fn flush<F: FnMut(QuickSummonSseEvent)>(&mut self, on_event: &mut F) {
        if !self.data_lines.is_empty() || self.event.is_some() {
            let ev = self.event.take().unwrap_or_else(|| "message".to_string());
            let data = self.data_lines.join("\n");
            self.data_lines.clear();
            on_event(QuickSummonSseEvent { event: ev, data });
        }
    }
}

fn stream_plain_sse<R: BufRead, F: FnMut(QuickSummonSseEvent)>(
    reader: &mut R,
    on_event: &mut F,
) -> Result<(), ClientError> {
    let mut acc = SseFrameAccumulator::default();
    loop {
        let mut line = String::new();
        let n = reader
            .read_line(&mut line)
            .map_err(|e| ClientError::Unreachable(e.to_string()))?;
        if n == 0 {
            break;
        }
        acc.feed_line(&line, on_event);
    }
    acc.flush(on_event);
    Ok(())
}

fn stream_chunked_sse<R: BufRead, F: FnMut(QuickSummonSseEvent)>(
    reader: &mut R,
    on_event: &mut F,
) -> Result<(), ClientError> {
    let mut acc = SseFrameAccumulator::default();
    let mut pending = String::new();
    loop {
        let mut size_line = String::new();
        if reader
            .read_line(&mut size_line)
            .map_err(|e| ClientError::Unreachable(e.to_string()))?
            == 0
        {
            break;
        }
        let hex = size_line.trim().split(';').next().unwrap_or("");
        let size = usize::from_str_radix(hex, 16)
            .map_err(|_| ClientError::InvalidResponse(format!("bad SSE chunk size: {hex}")))?;
        if size == 0 {
            break;
        }
        let mut buf = vec![0u8; size];
        reader
            .read_exact(&mut buf)
            .map_err(|e| ClientError::Unreachable(e.to_string()))?;
        let mut crlf = String::new();
        let _ = reader.read_line(&mut crlf);

        pending.push_str(&String::from_utf8_lossy(&buf));
        while let Some(pos) = pending.find('\n') {
            let line = pending[..=pos].to_string();
            pending.drain(..=pos);
            acc.feed_line(&line, on_event);
        }
    }
    if !pending.is_empty() {
        acc.feed_line(&pending, on_event);
    }
    acc.flush(on_event);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::net::TcpListener;
    use std::thread;

    fn spawn_mock_server(response: String) -> (u16, thread::JoinHandle<String>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 4096];
            let n = stream.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]).into_owned();
            stream.write_all(response.as_bytes()).unwrap();
            let _ = stream.flush();
            req
        });
        (port, handle)
    }

    #[test]
    fn health_tray_summary_and_lock_parse_correctly() {
        let body = r#"{"ok":true,"status":"ready","version":"2.0.0-alpha.1","chainValid":true}"#;
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            body.len(),
            body
        );
        let (port, handle) = spawn_mock_server(resp);
        let client = LoopbackDaemonClient::new(port);
        let health = client.health().unwrap();
        assert!(health.ok);
        assert_eq!(health.version, "2.0.0-alpha.1");
        assert!(handle.join().unwrap().starts_with("GET /health HTTP/1.1"));

        let lock_body = r#"{"ok":true,"locked":true,"lockEpoch":3,"lockedAtMs":1700000000}"#;
        let lock_resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            lock_body.len(),
            lock_body
        );
        let (port2, handle2) = spawn_mock_server(lock_resp);
        let lock = LoopbackDaemonClient::new(port2)
            .lock_system("test_token_1234567890")
            .unwrap();
        assert!(lock.locked);
        assert_eq!(lock.lock_epoch, 3);
        let raw_req = handle2.join().unwrap();
        assert!(raw_req.contains("POST /api/system/lock HTTP/1.1"));
        assert!(raw_req.contains("Authorization: Bearer test_token_1234567890"));
    }

    #[test]
    fn tray_summary_fails_closed_on_401() {
        let resp = "HTTP/1.1 401 Unauthorized\r\nContent-Length: 24\r\n\r\n{\"error\":\"Unauthorized\"}".to_string();
        let (port, _handle) = spawn_mock_server(resp);
        let err = LoopbackDaemonClient::new(port)
            .tray_summary("bad_token_00000000")
            .unwrap_err();
        assert_eq!(err, ClientError::Unauthorized(401));
    }

    #[test]
    fn quick_summon_parses_chunked_sse_frames() {
        let c1 = "event: meta\ndata: {\"mode\":\"ask\"}\n\n";
        let c2 = "event: text_delta\ndata: {\"delta\":\"Hello \"}\n\nevent: done\ndata: {\"replyText\":\"Hello \"}\n\n";
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nTransfer-Encoding: chunked\r\n\r\n{:x}\r\n{}\r\n{:x}\r\n{}\r\n0\r\n\r\n",
            c1.len(),
            c1,
            c2.len(),
            c2
        );
        let (port, _handle) = spawn_mock_server(resp);
        let mut events = Vec::new();
        LoopbackDaemonClient::new(port)
            .quick_summon_stream(
                "tok_0123456789abcdef",
                &QuickSummonRequest {
                    mode: "ask".into(),
                    text: "Summarize today".into(),
                    instruction: None,
                    space_id: None,
                    title: None,
                    locale: Some("en".into()),
                    stream: true,
                },
                |ev| events.push(ev),
            )
            .unwrap();

        assert_eq!(events.len(), 3);
        assert_eq!(events[0].event, "meta");
        assert_eq!(events[1].event, "text_delta");
        assert_eq!(events[2].event, "done");
    }

    #[test]
    fn mint_desktop_bootstrap_validates_slnd_token_and_auth() {
        let body = r#"{"ok":true,"token":"slnd_0123456789abcdefABCDEF_-xyz9876543210","expiresAtMs":1700000060000}"#;
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            body.len(),
            body
        );
        let (port, handle) = spawn_mock_server(resp);
        let tok = LoopbackDaemonClient::new(port)
            .mint_desktop_bootstrap("admin_daemon_token_0123456789")
            .unwrap();
        assert_eq!(tok, "slnd_0123456789abcdefABCDEF_-xyz9876543210");
        let raw_req = handle.join().unwrap();
        assert!(raw_req.contains("POST /api/system/desktop-bootstrap HTTP/1.1"));
        assert!(raw_req.contains("Authorization: Bearer admin_daemon_token_0123456789"));

        let bad_body = r#"{"ok":true,"token":"raw_not_slnd_token"}"#;
        let bad_resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            bad_body.len(),
            bad_body
        );
        let (port2, _h2) = spawn_mock_server(bad_resp);
        assert!(matches!(
            LoopbackDaemonClient::new(port2).mint_desktop_bootstrap("admin_daemon_token_0123456789"),
            Err(ClientError::InvalidResponse(_))
        ));
    }

    #[test]
    fn request_shutdown_returns_true_on_200_and_false_on_legacy_404() {
        let body = r#"{"ok":true,"shuttingDown":true}"#;
        let ok_resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            body.len(),
            body
        );
        let (port, handle) = spawn_mock_server(ok_resp);
        let accepted = LoopbackDaemonClient::new(port)
            .request_shutdown("daemon_admin_token_0123456789")
            .unwrap();
        assert!(accepted);
        let raw_req = handle.join().unwrap();
        assert!(raw_req.contains("POST /api/system/shutdown HTTP/1.1"));
        assert!(raw_req.contains("Authorization: Bearer daemon_admin_token_0123456789"));

        let legacy_resp =
            "HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: 20\r\n\r\n{\"error\":\"NotFound\"}"
                .to_string();
        let (port404, _h404) = spawn_mock_server(legacy_resp);
        let legacy = LoopbackDaemonClient::new(port404)
            .request_shutdown("daemon_admin_token_0123456789")
            .unwrap();
        assert!(!legacy);
    }
}
