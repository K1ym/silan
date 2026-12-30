use std::collections::HashSet;
use std::env;
use std::fs;
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::time::Instant;

mod crypto_aes_gcm;
mod json_wire;
mod pikevm;
mod redactor;
mod sovereign;

use crypto_aes_gcm::decode_hex;
use json_wire::{
    load_and_decrypt_envelope, load_ndjson, parse_pathology_line, parse_query_line,
    parse_secret_line, parse_trace_file_entry, parse_trajectory_json, parse_turn_line,
    serialize_query_result, serialize_sovereign_result, slice_to_32, write_json_str,
};
use pikevm::{find_regex_match_in_text, PikeVm, PikeVmScratch};
use redactor::OutputRedactor;
use sovereign::{compute_redacted_digest_hex, redact_corpus, run_sovereign_query};

const MAX_SNIPPET_CHARS: usize = 300;
pub const MAX_REGEX_SCAN_TURNS: usize = 1000;

#[derive(Clone)]
pub struct Turn {
    pub id: String,
    pub created_at_ms: i64,
    pub user_prompt: String,
    pub assistant_reply: String,
}

#[derive(Clone)]
pub struct QuerySpec {
    pub name: String,
    pub query: String,
    pub mode: String,
    pub ignore_case: bool,
    pub limit: usize,
}

#[derive(Clone)]
pub struct TraceFileEntry {
    pub artifact_id: String,
    pub compartment_id: String,
    pub file_path: String,
}

#[derive(Clone)]
pub struct PersistedTraceMessage {
    pub role: String,
    pub timestamp_ms: i64,
    pub tool_name: String,
    pub content: String,
    pub call_name: String,
    pub call_args_json: String,
}

#[derive(Clone)]
pub struct PersistedTrajectory {
    pub turn_id: String,
    #[allow(dead_code)]
    pub created_at_ms: i64,
    pub messages: Vec<PersistedTraceMessage>,
}

#[derive(Clone)]
pub struct RedactedMessage {
    pub role: String,
    pub timestamp_ms: i64,
    pub tool_name: String,
    pub content: String,
    pub call_name: String,
    pub call_text: String,
}

#[derive(Clone)]
pub struct RedactedTrajectory {
    pub turn_id: String,
    pub messages: Vec<RedactedMessage>,
}

pub struct PathologyCase {
    pub id: String,
    pub pattern: String,
    pub ignore_case: bool,
    pub texts: Vec<String>,
}

pub struct ParsedQuery {
    pub raw: String,
    pub all_tokens: Vec<String>,
    pub cjk_trigrams: Vec<String>,
}

pub struct SearchHit {
    pub turn_id: String,
    pub created_at_ms: i64,
    pub matched_field: &'static str,
    pub score: f64,
    pub snippet: String,
}

#[derive(Clone)]
pub struct SovereignHit {
    pub kind: &'static str,
    pub turn_id: String,
    pub timestamp_ms: i64,
    pub role: &'static str,
    pub tool_name: Option<String>,
    pub match_source: &'static str,
    pub score: f64,
    pub snippet: String,
}

fn is_cjk(c: char) -> bool {
    matches!(
        c,
        '\u{4E00}'..='\u{9FFF}' | '\u{3400}'..='\u{4DBF}' | '\u{F900}'..='\u{FAFF}'
            | '\u{3040}'..='\u{309F}' | '\u{30A0}'..='\u{30FF}' | '\u{31F0}'..='\u{31FF}'
            | '\u{AC00}'..='\u{D7AF}' | '\u{1100}'..='\u{11FF}' | '\u{3130}'..='\u{318F}'
            | '\u{20000}'..='\u{2FA1F}'
    )
}

fn has_cjk(s: &str) -> bool {
    s.chars().any(is_cjk)
}

fn is_chunk_delim(c: char) -> bool {
    c.is_whitespace()
        || matches!(
            c,
            ',' | ';' | '!' | '?' | '(' | ')' | '[' | ']' | '{' | '}' | '<' | '>'
                | '"' | '\'' | '`' | '~' | '@' | '#' | '$' | '%' | '^' | '&' | '*'
                | '+' | '=' | '|' | '\\' | '/'
                | '\u{3000}'..='\u{303F}' | '\u{FF01}'..='\u{FF0F}' | '\u{FF1A}'..='\u{FF20}'
                | '\u{FF3B}'..='\u{FF40}' | '\u{FF5B}'..='\u{FF65}' | '·' | '—' | '…'
        )
}

fn split_chunk_into_tokens(chunk: &str, out: &mut Vec<String>) {
    let chars: Vec<char> = chunk.chars().collect();
    let n = chars.len();
    let mut part_start = 0usize;
    let mut parts: Vec<String> = Vec::new();
    let mut i = 0usize;
    while i < n {
        let ch = chars[i];
        let split_here = if ch == '.' {
            !(i > 0 && chars[i - 1].is_ascii_digit() && i + 1 < n && chars[i + 1].is_ascii_digit())
        } else if ch == ':' {
            !(i + 2 < n && chars[i + 1] == '/' && chars[i + 2] == '/')
        } else {
            false
        };
        if split_here {
            let s: String = chars[part_start..i].iter().collect();
            let trimmed = s.trim_matches(|c| matches!(c, '-' | '_' | '.' | ':'));
            if !trimmed.is_empty() {
                parts.push(trimmed.to_string());
            }
            part_start = i + 1;
        }
        i += 1;
    }
    if part_start <= n {
        let s: String = chars[part_start..n].iter().collect();
        let trimmed = s.trim_matches(|c| matches!(c, '-' | '_' | '.' | ':'));
        if !trimmed.is_empty() {
            parts.push(trimmed.to_string());
        }
    }
    for part in parts {
        let mut seg = String::new();
        let mut prev_cjk: Option<bool> = None;
        for ch in part.chars() {
            let cur_cjk = is_cjk(ch);
            if let Some(p) = prev_cjk {
                if p != cur_cjk {
                    let cleaned = seg.trim_matches(|c| matches!(c, '-' | '_'));
                    if !cleaned.is_empty() {
                        out.push(cleaned.to_string());
                    }
                    seg.clear();
                }
            }
            seg.push(ch);
            prev_cjk = Some(cur_cjk);
        }
        if !seg.is_empty() {
            let cleaned = seg.trim_matches(|c| matches!(c, '-' | '_'));
            if !cleaned.is_empty() {
                out.push(cleaned.to_string());
            }
        }
    }
}

pub fn parse_search_query(raw_query: &str) -> ParsedQuery {
    let raw = raw_query.replace('\0', " ").trim().to_string();
    if raw.is_empty() {
        return ParsedQuery { raw, all_tokens: Vec::new(), cjk_trigrams: Vec::new() };
    }
    let mut seen: HashSet<String> = HashSet::new();
    let mut all_tokens: Vec<String> = Vec::new();
    let mut buf: Vec<String> = Vec::new();
    for chunk in raw.split(is_chunk_delim) {
        if chunk.is_empty() { continue; }
        buf.clear();
        split_chunk_into_tokens(chunk, &mut buf);
        for tok in buf.drain(..) {
            if seen.insert(tok.to_lowercase()) {
                all_tokens.push(tok);
            }
        }
    }
    if all_tokens.is_empty() {
        all_tokens.push(raw.clone());
    }
    all_tokens.truncate(16);

    let mut tri_seen: HashSet<String> = HashSet::new();
    let mut cjk_trigrams: Vec<String> = Vec::new();
    for tok in &all_tokens {
        let chars: Vec<char> = tok.chars().collect();
        if has_cjk(tok) && chars.len() >= 4 {
            let mut i = 0usize;
            while i + 3 <= chars.len() && tri_seen.len() < 14 {
                let tri: String = chars[i..i + 3].iter().collect();
                if tri_seen.insert(tri.clone()) {
                    cjk_trigrams.push(tri);
                }
                i += 1;
            }
        }
    }
    ParsedQuery { raw, all_tokens, cjk_trigrams }
}

pub fn classify_matched_field(user_hit: bool, assistant_hit: bool) -> Option<&'static str> {
    match (user_hit, assistant_hit) {
        (true, true) => Some("both"),
        (true, false) => Some("user"),
        (false, true) => Some("assistant"),
        (false, false) => None,
    }
}

pub fn round_to_6(x: f64) -> f64 {
    (x * 1_000_000.0).round() / 1_000_000.0
}

pub fn literal_matched_field(
    user_text: &str,
    assistant_text: &str,
    needle: &str,
    tokens_lower: &[String],
    trigrams_lower: &[String],
    ignore_case: bool,
) -> Option<(&'static str, bool)> {
    let user_exact = user_text.contains(needle);
    let assistant_exact = assistant_text.contains(needle);
    if user_exact || assistant_exact {
        return classify_matched_field(user_exact, assistant_exact).map(|f| (f, true));
    }
    if !ignore_case {
        return None;
    }
    let mut matched_token_count = 0usize;
    let (mut user_tok_hit, mut assistant_tok_hit) = (false, false);
    for low in tokens_lower {
        let u_hit = user_text.contains(low.as_str());
        let a_hit = assistant_text.contains(low.as_str());
        if u_hit || a_hit {
            matched_token_count += 1;
            if u_hit { user_tok_hit = true; }
            if a_hit { assistant_tok_hit = true; }
        }
    }
    let total = tokens_lower.len();
    let all_matched = total > 0 && matched_token_count == total;
    let strong_overlap =
        total >= 2 && matched_token_count >= 2 && (matched_token_count as f64) / (total as f64) >= 0.5;
    if all_matched || strong_overlap {
        return classify_matched_field(user_tok_hit, assistant_tok_hit).map(|f| (f, false));
    }
    if !trigrams_lower.is_empty() {
        let mut combined = String::with_capacity(user_text.len() + assistant_text.len() + 1);
        combined.push_str(user_text);
        combined.push('\n');
        combined.push_str(assistant_text);
        let mut hit_tris = 0usize;
        let (mut u_tri, mut a_tri) = (false, false);
        for low in trigrams_lower {
            if combined.contains(low.as_str()) {
                hit_tris += 1;
                if !u_tri && user_text.contains(low.as_str()) { u_tri = true; }
                if !a_tri && assistant_text.contains(low.as_str()) { a_tri = true; }
            }
        }
        if hit_tris > 0 && (hit_tris as f64) / (trigrams_lower.len() as f64) >= 0.5 {
            return classify_matched_field(u_tri, a_tri).map(|f| (f, false));
        }
    }
    None
}

pub fn lowercase_into(src: &str, dst: &mut String) {
    dst.clear();
    if dst.capacity() < src.len() {
        dst.reserve(src.len() - dst.capacity());
    }
    let bytes = src.as_bytes();
    let mut i = 0usize;
    let mut copy_start = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b < 0x80 {
            if b.is_ascii_uppercase() {
                if copy_start < i { dst.push_str(&src[copy_start..i]); }
                dst.push((b + 32) as char);
                i += 1;
                copy_start = i;
            } else {
                i += 1;
            }
        } else if (0xE3..=0xE9).contains(&b) {
            i += 3;
        } else if b == 0xEF && bytes[i + 1] == 0xBC && bytes[i + 2] <= 0xA0 {
            i += 3;
        } else {
            let ch = src[i..].chars().next().unwrap();
            let clen = ch.len_utf8();
            let mut lower = ch.to_lowercase();
            if lower.next() == Some(ch) && lower.next().is_none() {
                i += clen;
            } else {
                if copy_start < i { dst.push_str(&src[copy_start..i]); }
                for lc in ch.to_lowercase() { dst.push(lc); }
                i += clen;
                copy_start = i;
            }
        }
    }
    if copy_start < bytes.len() {
        dst.push_str(&src[copy_start..]);
    }
}

pub fn score_text_match(
    user_prompt: &str,
    assistant_reply: &str,
    parsed: &ParsedQuery,
    tokens_lower: &[String],
    raw_lower: &str,
    naive_lower: bool,
    body_buf: &mut String,
    combined_buf: &mut String,
) -> f64 {
    if naive_lower {
        body_buf.clear();
        body_buf.push_str(&user_prompt.to_lowercase());
        body_buf.push(' ');
        body_buf.push_str(&assistant_reply.to_lowercase());
    } else {
        lowercase_into(user_prompt, body_buf);
        body_buf.push(' ');
        lowercase_into(assistant_reply, combined_buf);
        body_buf.push_str(combined_buf);
    }
    combined_buf.clear();
    combined_buf.push(' ');
    combined_buf.push_str(body_buf);

    let total_tokens = parsed.all_tokens.len().max(1) as f64;
    let mut matched_units = 0.0f64;
    for (idx, tok) in parsed.all_tokens.iter().enumerate() {
        let low = &tokens_lower[idx];
        if body_buf.contains(low.as_str()) {
            matched_units += 1.0;
        } else if has_cjk(tok) {
            let chars: Vec<char> = tok.chars().collect();
            if chars.len() >= 4 {
                let gram_count = chars.len() - 1;
                let mut hit_grams = 0usize;
                for i in 0..gram_count {
                    let gram: String = chars[i..i + 2].iter().collect();
                    if combined_buf.contains(&gram) { hit_grams += 1; }
                }
                if hit_grams > 0 {
                    matched_units += 0.75 * (hit_grams as f64 / gram_count as f64);
                }
            }
        }
    }
    let coverage = (matched_units / total_tokens).min(1.0);
    let exact_phrase_boost = if combined_buf.contains(raw_lower) { 0.08 } else { 0.0 };
    let base_score = 0.25 + 0.55 * coverage + exact_phrase_boost;
    round_to_6(base_score.clamp(0.01, 1.0))
}

pub fn find_single_field_literal_match(
    redacted_text: &str,
    parsed: &ParsedQuery,
    needle: &str,
    raw_lower: &str,
    tokens_lower: &[String],
    trigrams_lower: &[String],
    ignore_case: bool,
    hay_buf: &mut String,
    body_buf: &mut String,
    combined_buf: &mut String,
) -> Option<(usize, f64)> {
    if redacted_text.is_empty() {
        return None;
    }
    let hay: &str = if ignore_case {
        lowercase_into(redacted_text, hay_buf);
        hay_buf.as_str()
    } else {
        redacted_text
    };
    if let Some(pos) = hay.find(needle) {
        let ci = hay[..pos].chars().map(|c| c.len_utf16()).sum();
        return Some((ci, 0.96));
    }
    if !ignore_case {
        return None;
    }
    let mut first_idx: Option<usize> = None;
    let mut hits = 0usize;
    for low in tokens_lower {
        if let Some(pos) = hay.find(low.as_str()) {
            hits += 1;
            let ci: usize = hay[..pos].chars().map(|c| c.len_utf16()).sum();
            if first_idx.map_or(true, |b| ci < b) { first_idx = Some(ci); }
        }
    }
    let total = tokens_lower.len();
    let all_matched = total > 0 && hits == total;
    let strong_overlap = total >= 2 && hits >= 2 && (hits as f64) / (total as f64) >= 0.5;
    if all_matched || strong_overlap {
        let sc = score_text_match(redacted_text, "", parsed, tokens_lower, raw_lower, false, body_buf, combined_buf);
        return Some((first_idx.unwrap_or(0), sc));
    }
    if !trigrams_lower.is_empty() {
        let mut tri_hits = 0usize;
        let mut tri_idx: Option<usize> = None;
        for low in trigrams_lower {
            if let Some(pos) = hay.find(low.as_str()) {
                tri_hits += 1;
                let ci: usize = hay[..pos].chars().map(|c| c.len_utf16()).sum();
                if tri_idx.map_or(true, |b| ci < b) { tri_idx = Some(ci); }
            }
        }
        if tri_hits > 0 && (tri_hits as f64) / (trigrams_lower.len() as f64) >= 0.5 {
            let sc = score_text_match(redacted_text, "", parsed, tokens_lower, raw_lower, false, body_buf, combined_buf);
            return Some((tri_idx.unwrap_or(0), sc));
        }
    }
    None
}

fn collapse_whitespace(s: &str, trim_end: bool) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_ws = false;
    for ch in s.chars() {
        if ch == '\r' || ch == '\n' || ch.is_whitespace() {
            if !out.is_empty() && !in_ws {
                out.push(' ');
                in_ws = true;
            }
        } else {
            out.push(ch);
            in_ws = false;
        }
    }
    if trim_end && out.ends_with(' ') { out.pop(); }
    out
}

fn find_match_char_index(
    text: &str,
    parsed: &ParsedQuery,
    tokens_lower: &[String],
    trigrams_lower: &[String],
    ignore_case: bool,
) -> usize {
    let hay = if ignore_case { text.to_lowercase() } else { text.to_string() };
    let needle = if ignore_case { parsed.raw.to_lowercase() } else { parsed.raw.clone() };
    if let Some(pos) = hay.find(&needle) {
        return hay[..pos].chars().count();
    }
    if !ignore_case { return 0; }
    let mut best: Option<usize> = None;
    for low in tokens_lower {
        if let Some(pos) = hay.find(low.as_str()) {
            let ci = hay[..pos].chars().count();
            if best.map_or(true, |b| ci < b) { best = Some(ci); }
        }
    }
    if let Some(ci) = best { return ci; }
    for low in trigrams_lower {
        if let Some(pos) = hay.find(low.as_str()) {
            let ci = hay[..pos].chars().count();
            if best.map_or(true, |b| ci < b) { best = Some(ci); }
        }
    }
    best.unwrap_or(0)
}

pub fn extract_centered_snippet(text: &str, match_utf16_idx: usize) -> String {
    let flat_str = collapse_whitespace(text, true);
    let flat: Vec<char> = flat_str.chars().collect();
    if flat.len() <= MAX_SNIPPET_CHARS { return flat_str; }
    let mut prefix = String::new();
    let mut acc_utf16 = 0usize;
    for ch in text.chars() {
        if acc_utf16 >= match_utf16_idx { break; }
        prefix.push(ch);
        acc_utf16 += ch.len_utf16();
    }
    let flat_idx = collapse_whitespace(&prefix, false).chars().count();
    let safe_idx = flat_idx.min(flat.len() - 1);
    let mut start = safe_idx.saturating_sub(MAX_SNIPPET_CHARS / 2);
    let end = (start + MAX_SNIPPET_CHARS).min(flat.len());
    if end - start < MAX_SNIPPET_CHARS { start = end.saturating_sub(MAX_SNIPPET_CHARS); }
    let (has_prefix, has_suffix) = (start > 0, end < flat.len());
    let inner_budget = MAX_SNIPPET_CHARS - if has_prefix { 3 } else { 0 } - if has_suffix { 3 } else { 0 };
    let body: String = flat[start..(start + inner_budget).min(flat.len())].iter().collect();
    format!("{}{}{}", if has_prefix { "..." } else { "" }, body, if has_suffix { "..." } else { "" })
}

fn run_regex_turn_search(turns: &[Turn], spec: &QuerySpec) -> Vec<SearchHit> {
    let raw = spec.query.replace('\0', "").trim().to_string();
    if raw.is_empty() { return Vec::new(); }
    let vm = PikeVm::compile(&raw, spec.ignore_case).expect("PikeVM compile failed");
    let mut scratch = PikeVmScratch::new();

    struct Candidate<'a> { turn: &'a Turn, matched_field: &'static str, score: f64 }
    let mut matched: Vec<Candidate<'_>> = Vec::new();
    for turn in turns {
        let u_hit = vm.is_match(&turn.user_prompt, &mut scratch);
        let a_hit = vm.is_match(&turn.assistant_reply, &mut scratch);
        if let Some(field) = classify_matched_field(u_hit, a_hit) {
            matched.push(Candidate { turn, matched_field: field, score: if field == "both" { 0.95 } else { 0.88 } });
        }
    }
    matched.sort_by(|a, b| {
        b.score.total_cmp(&a.score).then_with(|| b.turn.created_at_ms.cmp(&a.turn.created_at_ms)).then_with(|| a.turn.id.cmp(&b.turn.id))
    });
    matched.truncate(spec.limit);

    matched
        .into_iter()
        .map(|c| {
            let field_text = if c.matched_field == "assistant" { &c.turn.assistant_reply } else { &c.turn.user_prompt };
            let match_idx = find_regex_match_in_text(field_text, &vm, &mut scratch).unwrap_or(0);
            SearchHit {
                turn_id: c.turn.id.clone(),
                created_at_ms: c.turn.created_at_ms,
                matched_field: c.matched_field,
                score: c.score,
                snippet: extract_centered_snippet(field_text, match_idx),
            }
        })
        .collect()
}

fn run_search(turns: &[Turn], spec: &QuerySpec, naive_lower: bool) -> Vec<SearchHit> {
    if spec.mode == "regex" { return run_regex_turn_search(turns, spec); }
    let parsed = parse_search_query(&spec.query);
    if parsed.raw.is_empty() { return Vec::new(); }
    let raw_lower = parsed.raw.to_lowercase();
    let needle = if spec.ignore_case { raw_lower.clone() } else { parsed.raw.clone() };
    let tokens_lower: Vec<String> = parsed.all_tokens.iter().map(|t| t.to_lowercase()).collect();
    let trigrams_lower: Vec<String> = parsed.cjk_trigrams.iter().map(|t| t.to_lowercase()).collect();

    struct Candidate<'a> { turn: &'a Turn, matched_field: &'static str, score: f64 }
    let (mut u_buf, mut a_buf, mut body_buf, mut combined_buf) = (String::new(), String::new(), String::new(), String::new());
    let mut matched: Vec<Candidate<'_>> = Vec::new();
    for turn in turns {
        let field_check = if spec.ignore_case {
            if naive_lower {
                literal_matched_field(&turn.user_prompt.to_lowercase(), &turn.assistant_reply.to_lowercase(), &needle, &tokens_lower, &trigrams_lower, true)
            } else {
                lowercase_into(&turn.user_prompt, &mut u_buf);
                lowercase_into(&turn.assistant_reply, &mut a_buf);
                literal_matched_field(&u_buf, &a_buf, &needle, &tokens_lower, &trigrams_lower, true)
            }
        } else {
            literal_matched_field(&turn.user_prompt, &turn.assistant_reply, &needle, &tokens_lower, &trigrams_lower, false)
        };
        let Some((matched_field, exact_phrase_hit)) = field_check else { continue };
        let base_score = score_text_match(&turn.user_prompt, &turn.assistant_reply, &parsed, &tokens_lower, &raw_lower, naive_lower, &mut body_buf, &mut combined_buf);
        let boosted = if exact_phrase_hit { round_to_6(base_score + 0.2).min(1.0) } else { base_score };
        matched.push(Candidate { turn, matched_field, score: boosted });
    }
    matched.sort_by(|a, b| {
        b.score.total_cmp(&a.score).then_with(|| b.turn.created_at_ms.cmp(&a.turn.created_at_ms)).then_with(|| a.turn.id.cmp(&b.turn.id))
    });
    matched.truncate(spec.limit);

    matched
        .into_iter()
        .map(|c| {
            let field_text = if c.matched_field == "assistant" { &c.turn.assistant_reply } else { &c.turn.user_prompt };
            let match_idx = find_match_char_index(field_text, &parsed, &tokens_lower, &trigrams_lower, spec.ignore_case);
            SearchHit {
                turn_id: c.turn.id.clone(),
                created_at_ms: c.turn.created_at_ms,
                matched_field: c.matched_field,
                score: c.score,
                snippet: extract_centered_snippet(field_text, match_idx),
            }
        })
        .collect()
}

fn read_proc_memory_kb() -> (u64, u64) {
    let (mut vm_hwm, mut vm_rss) = (0u64, 0u64);
    if let Ok(status) = fs::read_to_string("/proc/self/status") {
        for line in status.lines() {
            if let Some(rest) = line.strip_prefix("VmHWM:") {
                if let Some(num) = rest.split_whitespace().next() { vm_hwm = num.parse().unwrap_or(0); }
            } else if let Some(rest) = line.strip_prefix("VmRSS:") {
                if let Some(num) = rest.split_whitespace().next() { vm_rss = num.parse().unwrap_or(0); }
            }
        }
    }
    (vm_hwm, vm_rss)
}

fn run_suite_json(turns: &[Turn], queries: &[QuerySpec], naive_lower: bool) -> (String, Vec<f64>, f64) {
    let mut per_query_ms = Vec::with_capacity(queries.len());
    let suite_t0 = Instant::now();
    let mut out = String::from("[");
    for (idx, q) in queries.iter().enumerate() {
        let qt0 = Instant::now();
        let hits = run_search(turns, q, naive_lower);
        per_query_ms.push(qt0.elapsed().as_secs_f64() * 1000.0);
        if idx > 0 { out.push(','); }
        out.push_str(&serialize_query_result(q, &hits));
    }
    out.push(']');
    (out, per_query_ms, suite_t0.elapsed().as_secs_f64() * 1000.0)
}

fn fmt_f64_vec(vals: &[f64]) -> String {
    vals.iter().map(|v| format!("{:.4}", v)).collect::<Vec<_>>().join(",")
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let mode = args.get(1).map(|s| s.as_str()).unwrap_or("--noop");

    match mode {
        "--noop" => {
            let (hwm, rss) = read_proc_memory_kb();
            println!("{{\"ok\":true,\"vmHwmKb\":{},\"vmRssKb\":{}}}", hwm, rss);
        }
        "--once" => {
            let load_t0 = Instant::now();
            let turns = load_ndjson(&args[2], parse_turn_line);
            let queries = load_ndjson(&args[3], parse_query_line);
            let load_ms = load_t0.elapsed().as_secs_f64() * 1000.0;
            let (results_json, _, compute_ms) = run_suite_json(&turns, &queries, false);
            let (hwm, rss) = read_proc_memory_kb();
            println!(
                "{{\"loadMs\":{:.4},\"computeMs\":{:.4},\"vmHwmKb\":{},\"vmRssKb\":{},\"results\":{}}}",
                load_ms, compute_ms, hwm, rss, results_json
            );
        }
        "--hot" | "--hot-naive" => {
            let naive_lower = mode == "--hot-naive";
            let warmup: usize = args[4].parse().unwrap_or(5);
            let rounds: usize = args[5].parse().unwrap_or(25);
            let load_t0 = Instant::now();
            let turns = load_ndjson(&args[2], parse_turn_line);
            let queries = load_ndjson(&args[3], parse_query_line);
            let load_ms = load_t0.elapsed().as_secs_f64() * 1000.0;
            for _ in 0..warmup { let _ = run_suite_json(&turns, &queries, naive_lower); }
            let mut suite_rounds = Vec::with_capacity(rounds);
            let mut per_query_rounds = vec![Vec::with_capacity(rounds); queries.len()];
            let mut last_results_json = String::new();
            for _ in 0..rounds {
                let (res_json, pq, total_ms) = run_suite_json(&turns, &queries, naive_lower);
                suite_rounds.push(total_ms);
                for (qi, ms) in pq.into_iter().enumerate() { per_query_rounds[qi].push(ms); }
                last_results_json = res_json;
            }
            let (hwm, rss) = read_proc_memory_kb();
            let pq_str: Vec<String> = per_query_rounds.iter().map(|a| format!("[{}]", fmt_f64_vec(a))).collect();
            println!(
                "{{\"loadMs\":{:.4},\"vmHwmKb\":{},\"vmRssKb\":{},\"suiteRoundsMs\":[{}],\"perQueryRoundsMs\":[{}],\"results\":{}}}",
                load_ms, hwm, rss, fmt_f64_vec(&suite_rounds), pq_str.join(","), last_results_json
            );
        }
        "--regex-pathology" => {
            let cases = load_ndjson(&args[2], parse_pathology_line);
            let mut out = String::from("[");
            for (idx, c) in cases.iter().enumerate() {
                if idx > 0 { out.push(','); }
                let t0 = Instant::now();
                let vm = PikeVm::compile(&c.pattern, c.ignore_case).expect("PikeVM pathology compile");
                let mut scratch = PikeVmScratch::new();
                let matched_count = c.texts.iter().filter(|txt| find_regex_match_in_text(txt, &vm, &mut scratch).is_some()).count();
                let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
                out.push_str("{\"id\":");
                write_json_str(&mut out, &c.id);
                out.push_str(&format!(
                    ",\"status\":\"completed_linear_pikevm\",\"elapsedMs\":{:.4},\"matchedCount\":{},\"timedOutOrTruncated\":false}}",
                    elapsed_ms, matched_count
                ));
            }
            out.push(']');
            println!("{{\"cases\":{}}}", out);
        }
        "--sovereign-hot" | "--sovereign-hot-gated" => {
            let gate_percent = mode == "--sovereign-hot-gated";
            let turns = load_ndjson(&args[2], parse_turn_line);
            let trace_entries = load_ndjson(&args[3], parse_trace_file_entry);
            let secrets = load_ndjson(&args[4], parse_secret_line);
            let queries = load_ndjson(&args[5], parse_query_line);
            let kek = slice_to_32(&decode_hex(&args[6]).expect("kek hex"), "kek").expect("32-byte kek");
            let warmup: usize = args[7].parse().unwrap_or(3);
            let rounds: usize = args[8].parse().unwrap_or(15);
            let redactor = OutputRedactor::new(&secrets, gate_percent);

            let run_pass = || {
                let t_dec0 = Instant::now();
                let mut trajectories = Vec::with_capacity(trace_entries.len());
                for entry in &trace_entries {
                    trajectories.push(load_and_decrypt_envelope(entry, &kek).expect("decrypt envelope"));
                }
                let decrypt_ms = t_dec0.elapsed().as_secs_f64() * 1000.0;
                let t_red0 = Instant::now();
                let (redacted_turns, redacted_traces) = redact_corpus(&redactor, &turns, &trajectories);
                let redact_ms = t_red0.elapsed().as_secs_f64() * 1000.0;

                let (mut literal_ms, mut regex_ms) = (0.0f64, 0.0f64);
                let mut out_json = String::from("[");
                for (qi, q) in queries.iter().enumerate() {
                    let qt0 = Instant::now();
                    let hits = run_sovereign_query(&redacted_turns, &redacted_traces, q);
                    let qms = qt0.elapsed().as_secs_f64() * 1000.0;
                    if q.mode == "regex" { regex_ms += qms; } else { literal_ms += qms; }
                    if qi > 0 { out_json.push(','); }
                    out_json.push_str(&serialize_sovereign_result(q, &hits));
                }
                out_json.push(']');
                (decrypt_ms, redact_ms, literal_ms, regex_ms, decrypt_ms + redact_ms + literal_ms + regex_ms, out_json, redacted_turns, redacted_traces)
            };

            for _ in 0..warmup { let _ = run_pass(); }
            let (mut dec_r, mut red_r, mut lit_r, mut reg_r, mut tot_r) = (Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
            let (mut last_json, mut redacted_sha) = (String::new(), String::new());
            for r in 0..rounds {
                let (d, rd, l, rg, tot, js, rt, rtr) = run_pass();
                dec_r.push(d); red_r.push(rd); lit_r.push(l); reg_r.push(rg); tot_r.push(tot);
                last_json = js;
                if r + 1 == rounds { redacted_sha = compute_redacted_digest_hex(&rt, &rtr); }
            }
            let (hwm, rss) = read_proc_memory_kb();
            println!(
                "{{\"vmHwmKb\":{},\"vmRssKb\":{},\"redactedCorpusSha256\":\"{}\",\"decryptRoundsMs\":[{}],\"redactRoundsMs\":[{}],\"literalRoundsMs\":[{}],\"regexRoundsMs\":[{}],\"totalRoundsMs\":[{}],\"results\":{}}}",
                hwm, rss, redacted_sha, fmt_f64_vec(&dec_r), fmt_f64_vec(&red_r), fmt_f64_vec(&lit_r), fmt_f64_vec(&reg_r), fmt_f64_vec(&tot_r), last_json
            );
        }
        "--sovereign-ipc" => {
            let secrets = load_ndjson(&args[2], parse_secret_line);
            let redactor = OutputRedactor::new(&secrets, false);
            let (stdin, stdout) = (io::stdin(), io::stdout());
            let mut reader = BufReader::with_capacity(64 * 1024, stdin.lock());
            let mut writer = BufWriter::new(stdout.lock());
            writeln!(writer, "READY").expect("ready");
            writer.flush().expect("flush");
            let mut line = String::new();
            loop {
                line.clear();
                if reader.read_line(&mut line).expect("read cmd") == 0 { break; }
                let cmd = line.trim();
                if cmd.is_empty() { continue; }
                if cmd == "QUIT" { break; }
                assert_eq!(cmd, "BATCH", "unexpected sovereign-ipc header");
                let mut queries = Vec::new();
                loop {
                    line.clear(); reader.read_line(&mut line).expect("read q");
                    let t = line.trim();
                    if t == "END_QUERIES" { break; }
                    if !t.is_empty() { queries.push(parse_query_line(t).expect("parse q")); }
                }
                let mut turns = Vec::new();
                loop {
                    line.clear(); reader.read_line(&mut line).expect("read turn");
                    let t = line.trim();
                    if t == "END_TURNS" { break; }
                    if !t.is_empty() { turns.push(parse_turn_line(t).expect("parse turn")); }
                }
                let mut traces = Vec::new();
                loop {
                    line.clear(); reader.read_line(&mut line).expect("read trace");
                    let t = line.trim();
                    if t == "END_TRACES" { break; }
                    if !t.is_empty() { traces.push(parse_trajectory_json(t).expect("parse trace")); }
                }
                let t_red0 = Instant::now();
                let (redacted_turns, redacted_traces) = redact_corpus(&redactor, &turns, &traces);
                let redact_ms = t_red0.elapsed().as_secs_f64() * 1000.0;
                let (mut literal_ms, mut regex_ms) = (0.0f64, 0.0f64);
                let mut out_json = String::from("[");
                for (qi, q) in queries.iter().enumerate() {
                    let qt0 = Instant::now();
                    let hits = run_sovereign_query(&redacted_turns, &redacted_traces, q);
                    let qms = qt0.elapsed().as_secs_f64() * 1000.0;
                    if q.mode == "regex" { regex_ms += qms; } else { literal_ms += qms; }
                    if qi > 0 { out_json.push(','); }
                    out_json.push_str(&serialize_sovereign_result(q, &hits));
                }
                out_json.push(']');
                writeln!(writer, "{{\"redactMs\":{:.4},\"literalMs\":{:.4},\"regexMs\":{:.4},\"results\":{}}}", redact_ms, literal_ms, regex_ms, out_json).expect("write ipc");
                writer.flush().expect("flush ipc");
            }
        }
        "--ipc-once" => {
            let stdin = io::stdin();
            let mut reader = BufReader::with_capacity(64 * 1024, stdin.lock());
            let mut header = String::new();
            if reader.read_line(&mut header).expect("read header") == 0 { return; }
            let spec = parse_query_line(header.trim()).expect("parse ipc query");
            let mut turns = Vec::new();
            let mut line = String::new();
            loop {
                line.clear();
                if reader.read_line(&mut line).expect("read turn") == 0 { break; }
                let trimmed = line.trim();
                if trimmed == "END" { break; }
                if !trimmed.is_empty() { turns.push(parse_turn_line(trimmed).expect("parse ipc turn")); }
            }
            println!("{}", serialize_query_result(&spec, &run_search(&turns, &spec, false)));
        }
        "--ipc-stateless" => {
            let (stdin, stdout) = (io::stdin(), io::stdout());
            let mut reader = BufReader::with_capacity(64 * 1024, stdin.lock());
            let mut writer = BufWriter::new(stdout.lock());
            let mut line = String::new();
            loop {
                line.clear();
                if reader.read_line(&mut line).expect("read stateless header") == 0 { break; }
                let header = line.trim().to_string();
                if header.is_empty() { continue; }
                if header == "QUIT" { break; }
                let spec = parse_query_line(&header).expect("parse stateless query");
                let mut turns = Vec::new();
                loop {
                    line.clear();
                    if reader.read_line(&mut line).expect("read stateless turn") == 0 { break; }
                    let trimmed = line.trim();
                    if trimmed == "END" { break; }
                    if !trimmed.is_empty() { turns.push(parse_turn_line(trimmed).expect("parse stateless turn")); }
                }
                writeln!(writer, "{}", serialize_query_result(&spec, &run_search(&turns, &spec, false))).expect("write");
                writer.flush().expect("flush");
            }
        }
        "--ipc-stateful" => {
            let turns = load_ndjson(&args[2], parse_turn_line);
            let (stdin, stdout) = (io::stdin(), io::stdout());
            let mut reader = BufReader::new(stdin.lock());
            let mut writer = BufWriter::new(stdout.lock());
            writeln!(writer, "READY").expect("write ready");
            writer.flush().expect("flush ready");
            let mut line = String::new();
            loop {
                line.clear();
                if reader.read_line(&mut line).expect("read stateful query") == 0 { break; }
                let trimmed = line.trim();
                if trimmed.is_empty() { continue; }
                if trimmed == "QUIT" { break; }
                let spec = parse_query_line(trimmed).expect("parse stateful query");
                writeln!(writer, "{}", serialize_query_result(&spec, &run_search(&turns, &spec, false))).expect("write");
                writer.flush().expect("flush");
            }
        }
        other => {
            eprintln!("Unknown mode: {}", other);
            std::process::exit(2);
        }
    }
}
