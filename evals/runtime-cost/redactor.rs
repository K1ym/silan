// Multi-secret OutputRedactor in pure safe std Rust (zero external crates, zero unsafe).
// Exact semantic mirror of `packages/secrets/src/output-redactor.ts`:
// - Multi-encoding secret expansion (raw, JSON-escaped, URL/RFC-3986/form/double-encoded `%XX`,
//   Base64 / unpadded Base64 / Base64URL / shifted-alignment Base64 + URL-encoded Base64)
// - Array-indexed byte-level Aho-Corasick multi-pattern automaton with BFS failure & output links
// - Case-insensitive `%XX` / `%25XX` hex pattern scanner
// - Leftmost-longest non-overlapping span merger emitting `[REDACTED:<name>]`

use std::collections::{HashSet, VecDeque};

const MIN_SECRET_LENGTH: usize = 4;
const B64_STD: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_URL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

#[derive(Clone)]
pub struct SecretSpec {
    pub name: String,
    pub value: String,
}

fn utf16_len(s: &str) -> usize {
    s.chars().map(|c| c.len_utf16()).sum()
}

fn json_escape_inner(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{0008}' => out.push_str("\\b"),
            '\u{000C}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out
}

fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for &b in s.as_bytes() {
        if b.is_ascii_alphanumeric()
            || matches!(b, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')')
        {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn rfc3986_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for &b in s.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn base64_encode(bytes: &[u8], alphabet: &[u8; 64], pad: bool) -> String {
    let mut out = String::with_capacity(((bytes.len() + 2) / 3) * 4);
    let mut i = 0usize;
    while i + 3 <= bytes.len() {
        let n = ((bytes[i] as u32) << 16) | ((bytes[i + 1] as u32) << 8) | (bytes[i + 2] as u32);
        out.push(alphabet[((n >> 18) & 0x3F) as usize] as char);
        out.push(alphabet[((n >> 12) & 0x3F) as usize] as char);
        out.push(alphabet[((n >> 6) & 0x3F) as usize] as char);
        out.push(alphabet[(n & 0x3F) as usize] as char);
        i += 3;
    }
    let rem = bytes.len() - i;
    if rem == 1 {
        let n = (bytes[i] as u32) << 16;
        out.push(alphabet[((n >> 18) & 0x3F) as usize] as char);
        out.push(alphabet[((n >> 12) & 0x3F) as usize] as char);
        if pad {
            out.push('=');
            out.push('=');
        }
    } else if rem == 2 {
        let n = ((bytes[i] as u32) << 16) | ((bytes[i + 1] as u32) << 8);
        out.push(alphabet[((n >> 18) & 0x3F) as usize] as char);
        out.push(alphabet[((n >> 12) & 0x3F) as usize] as char);
        out.push(alphabet[((n >> 6) & 0x3F) as usize] as char);
        if pad {
            out.push('=');
        }
    }
    out
}

fn collect_base64_variants(secret_bytes: &[u8]) -> Vec<String> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut ordered: Vec<String> = Vec::new();
    let mut add_b64 = |buf: &[u8]| {
        let std_b64 = base64_encode(buf, B64_STD, true);
        let no_pad = std_b64.trim_end_matches('=').to_string();
        let url_b64 = base64_encode(buf, B64_URL, false);
        for candidate in [std_b64, no_pad, url_b64] {
            if utf16_len(&candidate) >= MIN_SECRET_LENGTH && seen.insert(candidate.clone()) {
                ordered.push(candidate);
            }
        }
    };

    add_b64(secret_bytes);
    if secret_bytes.len() >= 12 {
        let len0 = secret_bytes.len() - (secret_bytes.len() % 3);
        if len0 >= 9 {
            add_b64(&secret_bytes[0..len0]);
        }
        let rem1 = secret_bytes.len() - 2;
        let len1 = rem1 - (rem1 % 3);
        if len1 >= 9 {
            add_b64(&secret_bytes[2..2 + len1]);
        }
        let rem2 = secret_bytes.len() - 1;
        let len2 = rem2 - (rem2 % 3);
        if len2 >= 9 {
            add_b64(&secret_bytes[1..1 + len2]);
        }
    }
    ordered
}

#[derive(Clone, Copy)]
enum PercentToken {
    Exact(u8),
    HexCaseFold(u8), // uppercase ASCII hex char ('0'..'9' | 'A'..'F')
}

#[derive(Clone)]
struct PercentPattern {
    name_idx: usize,
    byte_len: usize,
    tokens: Vec<PercentToken>,
    first_byte: u8,
}

impl PercentPattern {
    fn compile(name_idx: usize, encoded: &str, double_encoded: bool) -> Self {
        let eb = encoded.as_bytes();
        let mut tokens = Vec::with_capacity(eb.len());
        let mut i = 0usize;
        while i < eb.len() {
            if double_encoded
                && i + 5 <= eb.len()
                && &eb[i..i + 3] == b"%25"
                && eb[i + 3].is_ascii_hexdigit()
                && eb[i + 4].is_ascii_hexdigit()
            {
                tokens.push(PercentToken::Exact(b'%'));
                tokens.push(PercentToken::Exact(b'2'));
                tokens.push(PercentToken::Exact(b'5'));
                tokens.push(PercentToken::HexCaseFold(eb[i + 3].to_ascii_uppercase()));
                tokens.push(PercentToken::HexCaseFold(eb[i + 4].to_ascii_uppercase()));
                i += 5;
            } else if i + 3 <= eb.len()
                && eb[i] == b'%'
                && eb[i + 1].is_ascii_hexdigit()
                && eb[i + 2].is_ascii_hexdigit()
            {
                tokens.push(PercentToken::Exact(b'%'));
                tokens.push(PercentToken::HexCaseFold(eb[i + 1].to_ascii_uppercase()));
                tokens.push(PercentToken::HexCaseFold(eb[i + 2].to_ascii_uppercase()));
                i += 3;
            } else {
                tokens.push(PercentToken::Exact(eb[i]));
                i += 1;
            }
        }
        let first_byte = match tokens[0] {
            PercentToken::Exact(b) | PercentToken::HexCaseFold(b) => b,
        };
        Self {
            name_idx,
            byte_len: tokens.len(),
            tokens,
            first_byte,
        }
    }

    #[inline]
    fn matches_at(&self, hay: &[u8], start: usize) -> bool {
        if start + self.byte_len > hay.len() {
            return false;
        }
        for (k, tok) in self.tokens.iter().enumerate() {
            let hb = hay[start + k];
            match *tok {
                PercentToken::Exact(exp) => {
                    if hb != exp {
                        return false;
                    }
                }
                PercentToken::HexCaseFold(exp_upper) => {
                    if hb.to_ascii_uppercase() != exp_upper {
                        return false;
                    }
                }
            }
        }
        true
    }

    fn collect_matches(&self, hay: &[u8], out: &mut Vec<MatchSpan>) {
        if hay.len() < self.byte_len {
            return;
        }
        let last_start = hay.len() - self.byte_len;
        let mut pos = 0usize;
        let fb_lower = self.first_byte.to_ascii_lowercase();
        let fb_is_folded = matches!(self.tokens[0], PercentToken::HexCaseFold(_));
        while pos <= last_start {
            let hb = hay[pos];
            let first_ok = if fb_is_folded {
                hb.to_ascii_lowercase() == fb_lower
            } else {
                hb == self.first_byte
            };
            if first_ok && self.matches_at(hay, pos) {
                out.push(MatchSpan {
                    start: pos,
                    end: pos + self.byte_len,
                    name_idx: self.name_idx,
                });
                pos += self.byte_len;
            } else {
                pos += 1;
            }
        }
    }
}

fn uppercase_percent_escapes(enc: &str, double_encoded: bool) -> String {
    let b = enc.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0usize;
    while i < b.len() {
        if double_encoded
            && i + 5 <= b.len()
            && &b[i..i + 3] == b"%25"
            && b[i + 3].is_ascii_hexdigit()
            && b[i + 4].is_ascii_hexdigit()
        {
            out.extend_from_slice(b"%25");
            out.push(b[i + 3].to_ascii_uppercase());
            out.push(b[i + 4].to_ascii_uppercase());
            i += 5;
        } else if i + 3 <= b.len()
            && b[i] == b'%'
            && b[i + 1].is_ascii_hexdigit()
            && b[i + 2].is_ascii_hexdigit()
        {
            out.push(b'%');
            out.push(b[i + 1].to_ascii_uppercase());
            out.push(b[i + 2].to_ascii_uppercase());
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).unwrap()
}

enum RawCompiledPattern {
    Literal {
        name_idx: usize,
        length_hint: usize,
        lit: String,
    },
    Percent {
        length_hint: usize,
        pat: PercentPattern,
    },
}

impl RawCompiledPattern {
    fn length_hint(&self) -> usize {
        match self {
            Self::Literal { length_hint, .. } | Self::Percent { length_hint, .. } => *length_hint,
        }
    }
}

#[derive(Clone, Copy)]
struct AcOutput {
    byte_len: u32,
    name_idx: u32,
}

struct AcNode {
    // Sparse sorted transitions during build, flattened into dense 256-entry transition table for O(1) step
    edges: Vec<(u8, u32)>,
    fail: u32,
    output: Option<AcOutput>,
    dict_suffix: u32, // nearest ancestor via fail links with Some(output), or 0
}

struct AhoCorasickAutomaton {
    // Flattened DFA table: `trans[state * 256 + byte]` gives next state in O(1) with zero branches!
    trans: Vec<u32>,
    outputs: Vec<Option<AcOutput>>,
    dict_suffix: Vec<u32>,
}

impl AhoCorasickAutomaton {
    fn build(patterns: &[(String, usize)]) -> Self {
        let mut nodes: Vec<AcNode> = Vec::with_capacity(patterns.len() * 16 + 1);
        nodes.push(AcNode {
            edges: Vec::new(),
            fail: 0,
            output: None,
            dict_suffix: 0,
        });

        for (pat, name_idx) in patterns {
            let mut cur = 0usize;
            for &b in pat.as_bytes() {
                let next = if let Some(&(_, target)) = nodes[cur].edges.iter().find(|&&(eb, _)| eb == b) {
                    target as usize
                } else {
                    let id = nodes.len() as u32;
                    nodes.push(AcNode {
                        edges: Vec::new(),
                        fail: 0,
                        output: None,
                        dict_suffix: 0,
                    });
                    nodes[cur].edges.push((b, id));
                    id as usize
                };
                cur = next;
            }
            if nodes[cur].output.is_none() {
                nodes[cur].output = Some(AcOutput {
                    byte_len: pat.len() as u32,
                    name_idx: *name_idx as u32,
                });
            }
        }

        let state_count = nodes.len();
        let mut trans = vec![0u32; state_count * 256];
        let mut queue: VecDeque<u32> = VecDeque::new();

        for &(b, target) in &nodes[0].edges {
            trans[b as usize] = target;
            queue.push_back(target);
        }

        while let Some(u) = queue.pop_front() {
            let u_idx = u as usize;
            let u_fail = nodes[u_idx].fail as usize;
            nodes[u_idx].dict_suffix = if nodes[u_fail].output.is_some() {
                u_fail as u32
            } else {
                nodes[u_fail].dict_suffix
            };

            // Inherit failure transitions across all 256 byte values, then overwrite explicit trie edges
            let fail_base = u_fail * 256;
            let cur_base = u_idx * 256;
            for b in 0..256usize {
                trans[cur_base + b] = trans[fail_base + b];
            }
            let edges = nodes[u_idx].edges.clone();
            for (b, v) in edges {
                let f_target = trans[fail_base + (b as usize)];
                nodes[v as usize].fail = f_target;
                trans[cur_base + (b as usize)] = v;
                queue.push_back(v);
            }
        }

        let outputs = nodes.iter().map(|n| n.output).collect();
        let dict_suffix = nodes.iter().map(|n| n.dict_suffix).collect();
        Self {
            trans,
            outputs,
            dict_suffix,
        }
    }

    #[inline]
    fn find_all(&self, hay: &[u8], out: &mut Vec<MatchSpan>) {
        let mut state = 0usize;
        for (idx, &b) in hay.iter().enumerate() {
            state = self.trans[state * 256 + (b as usize)] as usize;
            if let Some(hit) = self.outputs[state] {
                let end = idx + 1;
                out.push(MatchSpan {
                    start: end - (hit.byte_len as usize),
                    end,
                    name_idx: hit.name_idx as usize,
                });
            }
            let mut ds = self.dict_suffix[state] as usize;
            while ds != 0 {
                if let Some(hit) = self.outputs[ds] {
                    let end = idx + 1;
                    out.push(MatchSpan {
                        start: end - (hit.byte_len as usize),
                        end,
                        name_idx: hit.name_idx as usize,
                    });
                }
                ds = self.dict_suffix[ds] as usize;
            }
        }
    }
}

#[derive(Clone, Copy)]
struct MatchSpan {
    start: usize,
    end: usize,
    name_idx: usize,
}

pub struct OutputRedactor {
    names: Vec<String>,
    ac: Option<AhoCorasickAutomaton>,
    percent_patterns: Vec<PercentPattern>,
    gate_percent: bool,
}

impl OutputRedactor {
    pub fn new(secrets: &[SecretSpec], gate_percent: bool) -> Self {
        let mut names: Vec<String> = Vec::with_capacity(secrets.len());
        let mut all: Vec<RawCompiledPattern> = Vec::new();

        for entry in secrets {
            if entry.name.is_empty() || utf16_len(&entry.value) < MIN_SECRET_LENGTH {
                continue;
            }
            let name_idx = names.len();
            names.push(entry.name.clone());
            Self::compile_for_secret(name_idx, &entry.value, &mut all);
        }

        // Stable sort longest lengthHint first, matching `OutputRedactor.rebuild()`
        all.sort_by(|a, b| b.length_hint().cmp(&a.length_hint()));

        let mut seen_lit: HashSet<String> = HashSet::new();
        let mut lit_inputs: Vec<(String, usize)> = Vec::new();
        let mut percent_patterns: Vec<PercentPattern> = Vec::new();

        for item in all {
            match item {
                RawCompiledPattern::Literal { name_idx, lit, .. } => {
                    if seen_lit.insert(lit.clone()) {
                        lit_inputs.push((lit, name_idx));
                    }
                }
                RawCompiledPattern::Percent { pat, .. } => {
                    percent_patterns.push(pat);
                }
            }
        }

        let ac = if lit_inputs.is_empty() {
            None
        } else {
            Some(AhoCorasickAutomaton::build(&lit_inputs))
        };

        Self {
            names,
            ac,
            percent_patterns,
            gate_percent,
        }
    }

    fn push_literal(
        name_idx: usize,
        lit: String,
        seen_keys: &mut HashSet<String>,
        out: &mut Vec<RawCompiledPattern>,
    ) {
        let lhint = utf16_len(&lit);
        if lhint < MIN_SECRET_LENGTH {
            return;
        }
        let key = format!("L:{}", lit);
        if seen_keys.insert(key) {
            out.push(RawCompiledPattern::Literal {
                name_idx,
                length_hint: lhint,
                lit,
            });
        }
    }

    fn push_percent(
        name_idx: usize,
        enc: String,
        double_encoded: bool,
        seen_keys: &mut HashSet<String>,
        out: &mut Vec<RawCompiledPattern>,
    ) {
        let lhint = utf16_len(&enc);
        if lhint < MIN_SECRET_LENGTH || !enc.contains('%') {
            return;
        }
        let upper = uppercase_percent_escapes(&enc, double_encoded);
        let key = format!("{}:{}", if double_encoded { "D" } else { "P" }, upper);
        if seen_keys.insert(key) {
            let pat = PercentPattern::compile(name_idx, &enc, double_encoded);
            out.push(RawCompiledPattern::Percent {
                length_hint: lhint,
                pat,
            });
        }
    }

    fn compile_for_secret(name_idx: usize, value: &str, out: &mut Vec<RawCompiledPattern>) {
        let mut seen_keys: HashSet<String> = HashSet::new();

        Self::push_literal(name_idx, value.to_string(), &mut seen_keys, out);

        let json_escaped = json_escape_inner(value);
        if json_escaped != value {
            Self::push_literal(name_idx, json_escaped, &mut seen_keys, out);
        }

        let url1 = encode_uri_component(value);
        let url_rfc = rfc3986_encode(value);
        let url_form = url1.replace("%20", "+");
        let url_double = encode_uri_component(&url1);
        Self::push_percent(name_idx, url1, false, &mut seen_keys, out);
        Self::push_percent(name_idx, url_rfc, false, &mut seen_keys, out);
        Self::push_percent(name_idx, url_form.clone(), false, &mut seen_keys, out);
        if url_form != value && !url_form.contains('%') {
            Self::push_literal(name_idx, url_form, &mut seen_keys, out);
        }
        Self::push_percent(name_idx, url_double, true, &mut seen_keys, out);

        for b64 in collect_base64_variants(value.as_bytes()) {
            if b64.contains('+') || b64.contains('/') || b64.contains('=') {
                let enc_b64 = encode_uri_component(&b64);
                Self::push_literal(name_idx, b64, &mut seen_keys, out);
                Self::push_percent(name_idx, enc_b64, false, &mut seen_keys, out);
            } else {
                Self::push_literal(name_idx, b64, &mut seen_keys, out);
            }
        }
    }

    pub fn redact_text(&self, text: &str) -> String {
        if text.is_empty() || (self.ac.is_none() && self.percent_patterns.is_empty()) {
            return text.to_string();
        }
        let hay = text.as_bytes();
        let mut spans: Vec<MatchSpan> = Vec::new();

        if let Some(ref ac) = self.ac {
            ac.find_all(hay, &mut spans);
        }
        if !self.percent_patterns.is_empty() && (!self.gate_percent || hay.contains(&b'%')) {
            for pp in &self.percent_patterns {
                pp.collect_matches(hay, &mut spans);
            }
        }
        if spans.is_empty() {
            return text.to_string();
        }

        // Deterministic leftmost-longest non-overlapping span merge
        spans.sort_by(|a, b| a.start.cmp(&b.start).then_with(|| b.end.cmp(&a.end)));
        let mut merged: Vec<MatchSpan> = Vec::with_capacity(spans.len());
        for s in spans {
            if let Some(prev) = merged.last_mut() {
                if s.start < prev.end {
                    if s.end > prev.end {
                        prev.end = s.end;
                    }
                    continue;
                }
            }
            merged.push(s);
        }

        let mut out = String::with_capacity(text.len() + merged.len() * 16);
        let mut cursor = 0usize;
        for s in merged {
            if s.start > cursor {
                out.push_str(&text[cursor..s.start]);
            }
            out.push_str("[REDACTED:");
            out.push_str(&self.names[s.name_idx]);
            out.push(']');
            cursor = s.end;
        }
        if cursor < text.len() {
            out.push_str(&text[cursor..]);
        }
        out
    }
}
