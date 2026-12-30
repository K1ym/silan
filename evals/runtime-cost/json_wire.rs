// Minimal strict JSON/NDJSON parser, serializer & envelope reader (std-only, zero external crates, zero unsafe).

use std::fs::{self, File};
use std::io::{BufRead, BufReader};

use crate::crypto_aes_gcm::{decode_hex, decrypt_artifact_envelope};
use crate::redactor::SecretSpec;
use crate::{PathologyCase, PersistedTraceMessage, PersistedTrajectory, QuerySpec, SearchHit, SovereignHit, TraceFileEntry, Turn};

pub struct JsonCursor<'a> {
    pub bytes: &'a [u8],
    pub pos: usize,
}

impl<'a> JsonCursor<'a> {
    pub fn new(s: &'a str) -> Self {
        Self { bytes: s.as_bytes(), pos: 0 }
    }

    pub fn skip_ws(&mut self) {
        while self.pos < self.bytes.len() && matches!(self.bytes[self.pos], b' ' | b'\t' | b'\r' | b'\n') {
            self.pos += 1;
        }
    }

    pub fn expect_byte(&mut self, expected: u8) -> Result<(), String> {
        self.skip_ws();
        if self.pos < self.bytes.len() && self.bytes[self.pos] == expected {
            self.pos += 1;
            Ok(())
        } else {
            Err(format!("expected '{}' at byte {}", expected as char, self.pos))
        }
    }

    fn parse_hex4(&mut self) -> Result<u16, String> {
        if self.pos + 4 > self.bytes.len() {
            return Err("truncated \\uXXXX escape".to_string());
        }
        let s = std::str::from_utf8(&self.bytes[self.pos..self.pos + 4]).map_err(|e| e.to_string())?;
        self.pos += 4;
        u16::from_str_radix(s, 16).map_err(|e| e.to_string())
    }

    pub fn parse_string(&mut self) -> Result<String, String> {
        self.expect_byte(b'"')?;
        let mut out = String::new();
        let mut chunk_start = self.pos;
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            if b == b'"' {
                if self.pos > chunk_start {
                    out.push_str(std::str::from_utf8(&self.bytes[chunk_start..self.pos]).map_err(|e| e.to_string())?);
                }
                self.pos += 1;
                return Ok(out);
            }
            if b == b'\\' {
                if self.pos > chunk_start {
                    out.push_str(std::str::from_utf8(&self.bytes[chunk_start..self.pos]).map_err(|e| e.to_string())?);
                }
                self.pos += 1;
                if self.pos >= self.bytes.len() {
                    return Err("truncated escape".to_string());
                }
                let esc = self.bytes[self.pos];
                self.pos += 1;
                match esc {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'b' => out.push('\u{0008}'),
                    b'f' => out.push('\u{000C}'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' => {
                        let code = self.parse_hex4()?;
                        if (0xD800..=0xDBFF).contains(&code)
                            && self.pos + 2 <= self.bytes.len()
                            && self.bytes[self.pos] == b'\\'
                            && self.bytes[self.pos + 1] == b'u'
                        {
                            self.pos += 2;
                            let low = self.parse_hex4()?;
                            let cp = 0x10000 + (((code as u32 - 0xD800) << 10) | (low as u32 - 0xDC00));
                            if let Some(ch) = char::from_u32(cp) {
                                out.push(ch);
                            }
                        } else if let Some(ch) = char::from_u32(code as u32) {
                            out.push(ch);
                        }
                    }
                    other => return Err(format!("unknown escape \\{}", other as char)),
                }
                chunk_start = self.pos;
            } else {
                self.pos += 1;
            }
        }
        Err("unterminated JSON string".to_string())
    }

    pub fn parse_i64(&mut self) -> Result<i64, String> {
        self.skip_ws();
        let start = self.pos;
        if self.pos < self.bytes.len() && self.bytes[self.pos] == b'-' {
            self.pos += 1;
        }
        while self.pos < self.bytes.len() && self.bytes[self.pos].is_ascii_digit() {
            self.pos += 1;
        }
        let s = std::str::from_utf8(&self.bytes[start..self.pos]).map_err(|e| e.to_string())?;
        s.parse::<i64>().map_err(|e| e.to_string())
    }

    pub fn parse_bool(&mut self) -> Result<bool, String> {
        self.skip_ws();
        if self.bytes[self.pos..].starts_with(b"true") {
            self.pos += 4;
            Ok(true)
        } else if self.bytes[self.pos..].starts_with(b"false") {
            self.pos += 5;
            Ok(false)
        } else {
            Err(format!("expected bool at byte {}", self.pos))
        }
    }

    pub fn parse_string_array(&mut self) -> Result<Vec<String>, String> {
        self.expect_byte(b'[')?;
        let mut out = Vec::new();
        loop {
            self.skip_ws();
            if self.pos < self.bytes.len() && self.bytes[self.pos] == b']' {
                self.pos += 1;
                break;
            }
            out.push(self.parse_string()?);
            self.skip_ws();
            if self.pos < self.bytes.len() && self.bytes[self.pos] == b',' {
                self.pos += 1;
            }
        }
        Ok(out)
    }

    pub fn skip_any_value(&mut self) -> Result<(), String> {
        self.skip_ws();
        if self.pos >= self.bytes.len() {
            return Err("unexpected EOF".to_string());
        }
        match self.bytes[self.pos] {
            b'"' => { let _ = self.parse_string()?; Ok(()) }
            b't' | b'f' => { let _ = self.parse_bool()?; Ok(()) }
            b'n' => {
                if self.bytes[self.pos..].starts_with(b"null") {
                    self.pos += 4;
                    Ok(())
                } else {
                    Err("expected null".to_string())
                }
            }
            b'-' | b'0'..=b'9' => { let _ = self.parse_i64()?; Ok(()) }
            _ => Err("unsupported skipped JSON token".to_string()),
        }
    }
}

pub fn parse_turn_line(line: &str) -> Result<Turn, String> {
    let mut cur = JsonCursor::new(line);
    cur.expect_byte(b'{')?;
    let (mut id, mut user_prompt, mut assistant_reply) = (String::new(), String::new(), String::new());
    let mut created_at_ms = 0i64;
    loop {
        cur.skip_ws();
        if cur.pos < cur.bytes.len() && cur.bytes[cur.pos] == b'}' {
            break;
        }
        let key = cur.parse_string()?;
        cur.expect_byte(b':')?;
        match key.as_str() {
            "id" => id = cur.parse_string()?,
            "createdAtMs" => created_at_ms = cur.parse_i64()?,
            "userPrompt" => user_prompt = cur.parse_string()?,
            "assistantReply" => assistant_reply = cur.parse_string()?,
            _ => cur.skip_any_value()?,
        }
        cur.skip_ws();
        if cur.pos < cur.bytes.len() && cur.bytes[cur.pos] == b',' {
            cur.pos += 1;
        }
    }
    Ok(Turn { id, created_at_ms, user_prompt, assistant_reply })
}

pub fn parse_query_line(line: &str) -> Result<QuerySpec, String> {
    let mut cur = JsonCursor::new(line);
    cur.expect_byte(b'{')?;
    let (mut name, mut query) = (String::new(), String::new());
    let mut mode = String::from("literal");
    let mut ignore_case = true;
    let mut limit = 20usize;
    loop {
        cur.skip_ws();
        if cur.pos < cur.bytes.len() && cur.bytes[cur.pos] == b'}' {
            break;
        }
        let key = cur.parse_string()?;
        cur.expect_byte(b':')?;
        match key.as_str() {
            "name" => name = cur.parse_string()?,
            "query" => query = cur.parse_string()?,
            "mode" => mode = cur.parse_string()?,
            "ignoreCase" => ignore_case = cur.parse_bool()?,
            "limit" => limit = cur.parse_i64()?.max(1) as usize,
            _ => cur.skip_any_value()?,
        }
        cur.skip_ws();
        if cur.pos < cur.bytes.len() && cur.bytes[cur.pos] == b',' {
            cur.pos += 1;
        }
    }
    Ok(QuerySpec { name, query, mode, ignore_case, limit })
}

pub fn parse_secret_line(line: &str) -> Result<SecretSpec, String> {
    let mut cur = JsonCursor::new(line);
    cur.expect_byte(b'{')?;
    let (mut name, mut value) = (String::new(), String::new());
    loop {
        cur.skip_ws();
        if cur.pos < cur.bytes.len() && cur.bytes[cur.pos] == b'}' {
            break;
        }
        let key = cur.parse_string()?;
        cur.expect_byte(b':')?;
        match key.as_str() {
            "name" => name = cur.parse_string()?,
            "value" => value = cur.parse_string()?,
            _ => cur.skip_any_value()?,
        }
        cur.skip_ws();
        if cur.pos < cur.bytes.len() && cur.bytes[cur.pos] == b',' {
            cur.pos += 1;
        }
    }
    Ok(SecretSpec { name, value })
}

pub fn parse_trace_file_entry(line: &str) -> Result<TraceFileEntry, String> {
    let mut cur = JsonCursor::new(line);
    cur.expect_byte(b'{')?;
    let (mut artifact_id, mut compartment_id, mut file_path) = (String::new(), String::new(), String::new());
    loop {
        cur.skip_ws();
        if cur.pos < cur.bytes.len() && cur.bytes[cur.pos] == b'}' {
            break;
        }
        let key = cur.parse_string()?;
        cur.expect_byte(b':')?;
        match key.as_str() {
            "artifactId" => artifact_id = cur.parse_string()?,
            "compartmentId" => compartment_id = cur.parse_string()?,
            "filePath" => file_path = cur.parse_string()?,
            _ => cur.skip_any_value()?,
        }
        cur.skip_ws();
        if cur.pos < cur.bytes.len() && cur.bytes[cur.pos] == b',' {
            cur.pos += 1;
        }
    }
    Ok(TraceFileEntry { artifact_id, compartment_id, file_path })
}

pub fn parse_pathology_line(line: &str) -> Result<PathologyCase, String> {
    let mut cur = JsonCursor::new(line);
    cur.expect_byte(b'{')?;
    let (mut id, mut pattern) = (String::new(), String::new());
    let mut ignore_case = true;
    let mut texts = Vec::new();
    loop {
        cur.skip_ws();
        if cur.pos < cur.bytes.len() && cur.bytes[cur.pos] == b'}' {
            break;
        }
        let key = cur.parse_string()?;
        cur.expect_byte(b':')?;
        match key.as_str() {
            "id" => id = cur.parse_string()?,
            "pattern" => pattern = cur.parse_string()?,
            "ignoreCase" => ignore_case = cur.parse_bool()?,
            "texts" => texts = cur.parse_string_array()?,
            _ => cur.skip_any_value()?,
        }
        cur.skip_ws();
        if cur.pos < cur.bytes.len() && cur.bytes[cur.pos] == b',' {
            cur.pos += 1;
        }
    }
    Ok(PathologyCase { id, pattern, ignore_case, texts })
}

pub fn parse_trajectory_json(s: &str) -> Result<PersistedTrajectory, String> {
    let mut cur = JsonCursor::new(s);
    cur.expect_byte(b'{')?;
    let mut turn_id = String::new();
    let mut created_at_ms = 0i64;
    let mut messages: Vec<PersistedTraceMessage> = Vec::new();
    loop {
        cur.skip_ws();
        if cur.pos < cur.bytes.len() && cur.bytes[cur.pos] == b'}' {
            break;
        }
        let key = cur.parse_string()?;
        cur.expect_byte(b':')?;
        match key.as_str() {
            "turnId" => turn_id = cur.parse_string()?,
            "createdAtMs" => created_at_ms = cur.parse_i64()?,
            "messages" => {
                cur.expect_byte(b'[')?;
                loop {
                    cur.skip_ws();
                    if cur.pos < cur.bytes.len() && cur.bytes[cur.pos] == b']' {
                        cur.pos += 1;
                        break;
                    }
                    cur.expect_byte(b'{')?;
                    let (mut role, mut tool_name, mut content, mut call_name, mut call_args_json) =
                        (String::new(), String::new(), String::new(), String::new(), String::new());
                    let mut timestamp_ms = 0i64;
                    loop {
                        cur.skip_ws();
                        if cur.pos < cur.bytes.len() && cur.bytes[cur.pos] == b'}' {
                            cur.pos += 1;
                            break;
                        }
                        let mkey = cur.parse_string()?;
                        cur.expect_byte(b':')?;
                        match mkey.as_str() {
                            "role" => role = cur.parse_string()?,
                            "timestampMs" => timestamp_ms = cur.parse_i64()?,
                            "toolName" => tool_name = cur.parse_string()?,
                            "content" => content = cur.parse_string()?,
                            "callName" => call_name = cur.parse_string()?,
                            "callArgsJson" => call_args_json = cur.parse_string()?,
                            _ => cur.skip_any_value()?,
                        }
                        cur.skip_ws();
                        if cur.pos < cur.bytes.len() && cur.bytes[cur.pos] == b',' {
                            cur.pos += 1;
                        }
                    }
                    messages.push(PersistedTraceMessage {
                        role, timestamp_ms, tool_name, content, call_name, call_args_json,
                    });
                    cur.skip_ws();
                    if cur.pos < cur.bytes.len() && cur.bytes[cur.pos] == b',' {
                        cur.pos += 1;
                    }
                }
            }
            _ => cur.skip_any_value()?,
        }
        cur.skip_ws();
        if cur.pos < cur.bytes.len() && cur.bytes[cur.pos] == b',' {
            cur.pos += 1;
        }
    }
    Ok(PersistedTrajectory { turn_id, created_at_ms, messages })
}

fn slice_to_16(v: &[u8], label: &str) -> Result<[u8; 16], String> {
    if v.len() != 16 { return Err(format!("invalid {} length", label)); }
    let mut arr = [0u8; 16];
    arr.copy_from_slice(v);
    Ok(arr)
}

fn slice_to_12(v: &[u8], label: &str) -> Result<[u8; 12], String> {
    if v.len() != 12 { return Err(format!("invalid {} length", label)); }
    let mut arr = [0u8; 12];
    arr.copy_from_slice(v);
    Ok(arr)
}

pub fn slice_to_32(v: &[u8], label: &str) -> Result<[u8; 32], String> {
    if v.len() != 32 { return Err(format!("invalid {} length", label)); }
    let mut arr = [0u8; 32];
    arr.copy_from_slice(v);
    Ok(arr)
}

pub fn load_and_decrypt_envelope(entry: &TraceFileEntry, kek: &[u8; 32]) -> Result<PersistedTrajectory, String> {
    let raw = fs::read_to_string(&entry.file_path).map_err(|e| e.to_string())?;
    let mut cur = JsonCursor::new(&raw);
    cur.expect_byte(b'{')?;
    let (mut alg, mut kdf, mut cmp_id, mut salt_hex, mut iv_hex, mut tag_hex, mut ct_hex) = (
        String::new(), String::new(), String::new(), String::new(), String::new(), String::new(), String::new(),
    );
    let mut version = 0i64;
    loop {
        cur.skip_ws();
        if cur.pos < cur.bytes.len() && cur.bytes[cur.pos] == b'}' {
            break;
        }
        let key = cur.parse_string()?;
        cur.expect_byte(b':')?;
        match key.as_str() {
            "version" => version = cur.parse_i64()?,
            "alg" => alg = cur.parse_string()?,
            "kdf" => kdf = cur.parse_string()?,
            "compartmentId" => cmp_id = cur.parse_string()?,
            "saltHex" => salt_hex = cur.parse_string()?,
            "ivHex" => iv_hex = cur.parse_string()?,
            "tagHex" => tag_hex = cur.parse_string()?,
            "ctHex" => ct_hex = cur.parse_string()?,
            _ => cur.skip_any_value()?,
        }
        cur.skip_ws();
        if cur.pos < cur.bytes.len() && cur.bytes[cur.pos] == b',' {
            cur.pos += 1;
        }
    }
    if version != 1 || alg != "aes-256-gcm" || kdf != "hkdf-sha256" || cmp_id != entry.compartment_id {
        return Err("CorruptArtifactEnvelope: header mismatch".to_string());
    }
    let salt = slice_to_16(&decode_hex(&salt_hex)?, "salt")?;
    let iv = slice_to_12(&decode_hex(&iv_hex)?, "iv")?;
    let tag = slice_to_16(&decode_hex(&tag_hex)?, "tag")?;
    let ct_v = decode_hex(&ct_hex)?;
    let aad = format!("{}:sessions:{}", entry.compartment_id, entry.artifact_id);
    let plain_bytes = decrypt_artifact_envelope(kek, &salt, &iv, &tag, aad.as_bytes(), &ct_v)?;
    let plain_str = String::from_utf8(plain_bytes).map_err(|e| e.to_string())?;
    parse_trajectory_json(&plain_str)
}

pub fn write_json_str(out: &mut String, s: &str) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{0008}' => out.push_str("\\b"),
            '\u{000C}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

fn format_js_score(score: f64) -> String {
    let s = format!("{:.6}", score);
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

pub fn serialize_query_result(spec: &QuerySpec, hits: &[SearchHit]) -> String {
    let mut out = String::with_capacity(256 + hits.len() * 180);
    out.push_str("{\"name\":");
    write_json_str(&mut out, &spec.name);
    out.push_str(",\"query\":");
    write_json_str(&mut out, &spec.query);
    out.push_str(",\"hitCount\":");
    out.push_str(&hits.len().to_string());
    out.push_str(",\"hits\":[");
    for (idx, h) in hits.iter().enumerate() {
        if idx > 0 { out.push(','); }
        out.push_str("{\"turnId\":");
        write_json_str(&mut out, &h.turn_id);
        out.push_str(",\"createdAtMs\":");
        out.push_str(&h.created_at_ms.to_string());
        out.push_str(",\"matchedField\":");
        write_json_str(&mut out, h.matched_field);
        out.push_str(",\"score\":");
        out.push_str(&format_js_score(h.score));
        out.push_str(",\"snippet\":");
        write_json_str(&mut out, &h.snippet);
        out.push('}');
    }
    out.push_str("]}");
    out
}

pub fn serialize_sovereign_result(spec: &QuerySpec, hits: &[SovereignHit]) -> String {
    let mut out = String::with_capacity(256 + hits.len() * 220);
    out.push_str("{\"name\":");
    write_json_str(&mut out, &spec.name);
    out.push_str(",\"mode\":");
    write_json_str(&mut out, &spec.mode);
    out.push_str(",\"query\":");
    write_json_str(&mut out, &spec.query);
    out.push_str(",\"hitCount\":");
    out.push_str(&hits.len().to_string());
    out.push_str(",\"hits\":[");
    for (idx, h) in hits.iter().enumerate() {
        if idx > 0 { out.push(','); }
        out.push_str("{\"kind\":");
        write_json_str(&mut out, h.kind);
        out.push_str(",\"turnId\":");
        write_json_str(&mut out, &h.turn_id);
        out.push_str(",\"timestampMs\":");
        out.push_str(&h.timestamp_ms.to_string());
        out.push_str(",\"role\":");
        write_json_str(&mut out, h.role);
        out.push_str(",\"toolName\":");
        match &h.tool_name {
            Some(tn) => write_json_str(&mut out, tn),
            None => out.push_str("null"),
        }
        out.push_str(",\"matchSource\":");
        write_json_str(&mut out, h.match_source);
        out.push_str(",\"score\":");
        out.push_str(&format_js_score(h.score));
        out.push_str(",\"snippet\":");
        write_json_str(&mut out, &h.snippet);
        out.push('}');
    }
    out.push_str("]}");
    out
}

pub fn load_ndjson<T, F: Fn(&str) -> Result<T, String>>(path: &str, parse_fn: F) -> Vec<T> {
    let file = File::open(path).expect("failed to open ndjson");
    let reader = BufReader::with_capacity(64 * 1024, file);
    let mut items = Vec::new();
    for line in reader.lines() {
        let line = line.expect("failed to read line");
        if line.trim().is_empty() { continue; }
        items.push(parse_fn(&line).expect("failed to parse ndjson line"));
    }
    items
}
