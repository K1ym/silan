// Sovereign history search pipeline in Rust (Dimension B: OutputRedactor + Encrypted Traces + Literal/Regex).

use std::collections::HashMap;

use crate::crypto_aes_gcm;
use crate::pikevm::{find_regex_match_in_text, PikeVm, PikeVmScratch};
use crate::redactor::OutputRedactor;
use crate::{
    classify_matched_field, extract_centered_snippet, find_single_field_literal_match,
    literal_matched_field, lowercase_into, parse_search_query, round_to_6, score_text_match,
    PersistedTrajectory, QuerySpec, RedactedMessage, RedactedTrajectory, SovereignHit, Turn,
    MAX_REGEX_SCAN_TURNS,
};

pub fn redact_corpus(
    redactor: &OutputRedactor,
    turns: &[Turn],
    trajectories: &[PersistedTrajectory],
) -> (Vec<Turn>, Vec<RedactedTrajectory>) {
    let redacted_turns: Vec<Turn> = turns
        .iter()
        .rev()
        .take(MAX_REGEX_SCAN_TURNS)
        .map(|t| Turn {
            id: t.id.clone(),
            created_at_ms: t.created_at_ms,
            user_prompt: redactor.redact_text(&t.user_prompt),
            assistant_reply: redactor.redact_text(&t.assistant_reply),
        })
        .collect();

    let redacted_traces: Vec<RedactedTrajectory> = trajectories
        .iter()
        .map(|traj| RedactedTrajectory {
            turn_id: traj.turn_id.clone(),
            messages: traj
                .messages
                .iter()
                .map(|m| {
                    let tool_name = if m.tool_name.is_empty() {
                        String::new()
                    } else {
                        redactor.redact_text(&m.tool_name)
                    };
                    let content = if m.content.is_empty() {
                        String::new()
                    } else {
                        redactor.redact_text(&m.content)
                    };
                    let (call_name, call_text) = if m.call_name.is_empty() {
                        (String::new(), String::new())
                    } else {
                        let raw_call = format!("{} {}", m.call_name, m.call_args_json);
                        (redactor.redact_text(&m.call_name), redactor.redact_text(&raw_call))
                    };
                    RedactedMessage {
                        role: m.role.clone(),
                        timestamp_ms: m.timestamp_ms,
                        tool_name,
                        content,
                        call_name,
                        call_text,
                    }
                })
                .collect(),
        })
        .collect();

    (redacted_turns, redacted_traces)
}

pub fn compute_redacted_digest_hex(turns: &[Turn], traces: &[RedactedTrajectory]) -> String {
    let mut parts_buf = String::new();
    for t in turns {
        parts_buf.push_str(&t.id);
        parts_buf.push('\n');
        parts_buf.push_str(&t.user_prompt);
        parts_buf.push('\n');
        parts_buf.push_str(&t.assistant_reply);
        parts_buf.push('\n');
    }
    for tr in traces {
        parts_buf.push_str(&tr.turn_id);
        parts_buf.push('\n');
        for m in &tr.messages {
            parts_buf.push_str(&m.role);
            parts_buf.push('|');
            parts_buf.push_str(&m.tool_name);
            parts_buf.push('|');
            parts_buf.push_str(&m.content);
            parts_buf.push('|');
            parts_buf.push_str(&m.call_name);
            parts_buf.push('|');
            parts_buf.push_str(&m.call_text);
            parts_buf.push('\n');
        }
    }
    let digest = crypto_aes_gcm::sha256(&[parts_buf.as_bytes()]);
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

fn dedup_and_rank_sovereign(collected: Vec<SovereignHit>, limit: usize) -> Vec<SovereignHit> {
    let mut dedup: HashMap<String, SovereignHit> = HashMap::with_capacity(collected.len());
    for hit in collected {
        let key = format!("{}\0{}\0{}", hit.turn_id, hit.role, hit.snippet);
        let replace = match dedup.get(&key) {
            None => true,
            Some(prev) => {
                hit.score > prev.score
                    || (hit.score == prev.score && prev.kind == "trace" && hit.kind == "turn")
            }
        };
        if replace {
            dedup.insert(key, hit);
        }
    }
    let mut ranked: Vec<SovereignHit> = dedup.into_values().collect();
    ranked.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| b.timestamp_ms.cmp(&a.timestamp_ms))
            .then_with(|| a.turn_id.cmp(&b.turn_id))
            .then_with(|| a.role.cmp(&b.role))
            .then_with(|| a.snippet.cmp(&b.snippet))
    });
    ranked.truncate(limit);
    ranked
}

pub fn run_sovereign_query(
    redacted_turns: &[Turn],
    redacted_traces: &[RedactedTrajectory],
    spec: &QuerySpec,
) -> Vec<SovereignHit> {
    let turn_query_limit = (spec.limit * 2).max(20).min(100);
    let mut collected: Vec<SovereignHit> = Vec::new();

    if spec.mode == "regex" {
        let raw = spec.query.replace('\0', "").trim().to_string();
        if raw.is_empty() {
            return Vec::new();
        }
        let vm = PikeVm::compile(&raw, spec.ignore_case).expect("sovereign PikeVM compile");
        let mut scratch = PikeVmScratch::new();

        struct TurnCand<'a> {
            turn: &'a Turn,
            matched_field: &'static str,
            score: f64,
        }
        let mut turn_cands: Vec<TurnCand<'_>> = Vec::new();
        for t in redacted_turns {
            let u_hit = vm.is_match(&t.user_prompt, &mut scratch);
            let a_hit = vm.is_match(&t.assistant_reply, &mut scratch);
            if let Some(field) = classify_matched_field(u_hit, a_hit) {
                turn_cands.push(TurnCand {
                    turn: t,
                    matched_field: field,
                    score: if field == "both" { 0.95 } else { 0.88 },
                });
            }
        }
        turn_cands.sort_by(|a, b| {
            b.score
                .total_cmp(&a.score)
                .then_with(|| b.turn.created_at_ms.cmp(&a.turn.created_at_ms))
                .then_with(|| a.turn.id.cmp(&b.turn.id))
        });
        turn_cands.truncate(turn_query_limit);

        for c in turn_cands {
            let fields: &[(&'static str, &str)] = match c.matched_field {
                "both" => &[("user", &c.turn.user_prompt), ("assistant", &c.turn.assistant_reply)],
                "user" => &[("user", &c.turn.user_prompt)],
                _ => &[("assistant", &c.turn.assistant_reply)],
            };
            for &(role, text) in fields {
                if let Some(idx) = find_regex_match_in_text(text, &vm, &mut scratch) {
                    collected.push(SovereignHit {
                        kind: "turn",
                        turn_id: c.turn.id.clone(),
                        timestamp_ms: c.turn.created_at_ms,
                        role,
                        tool_name: None,
                        match_source: "regex",
                        score: 0.9,
                        snippet: extract_centered_snippet(text, idx),
                    });
                }
            }
        }

        for traj in redacted_traces {
            for msg in &traj.messages {
                if !msg.content.is_empty() {
                    if let Some(idx) = find_regex_match_in_text(&msg.content, &vm, &mut scratch) {
                        let role = match msg.role.as_str() {
                            "toolResult" => "toolResult",
                            "user" => "user",
                            _ => "assistant",
                        };
                        let mult = if role == "toolResult" { 0.99 } else { 0.95 };
                        collected.push(SovereignHit {
                            kind: "trace",
                            turn_id: traj.turn_id.clone(),
                            timestamp_ms: msg.timestamp_ms,
                            role,
                            tool_name: if msg.tool_name.is_empty() { None } else { Some(msg.tool_name.clone()) },
                            match_source: "trace",
                            score: round_to_6(0.9 * mult),
                            snippet: extract_centered_snippet(&msg.content, idx),
                        });
                    }
                }
                if !msg.call_text.is_empty() {
                    if let Some(idx) = find_regex_match_in_text(&msg.call_text, &vm, &mut scratch) {
                        collected.push(SovereignHit {
                            kind: "trace",
                            turn_id: traj.turn_id.clone(),
                            timestamp_ms: msg.timestamp_ms,
                            role: "toolCall",
                            tool_name: Some(msg.call_name.clone()),
                            match_source: "trace",
                            score: round_to_6(0.9 * 0.96),
                            snippet: extract_centered_snippet(&msg.call_text, idx),
                        });
                    }
                }
            }
        }
        return dedup_and_rank_sovereign(collected, spec.limit);
    }

    let parsed = parse_search_query(&spec.query);
    if parsed.raw.is_empty() {
        return Vec::new();
    }
    let raw_lower = parsed.raw.to_lowercase();
    let needle = if spec.ignore_case { raw_lower.clone() } else { parsed.raw.clone() };
    let tokens_lower: Vec<String> = parsed.all_tokens.iter().map(|t| t.to_lowercase()).collect();
    let trigrams_lower: Vec<String> = parsed.cjk_trigrams.iter().map(|t| t.to_lowercase()).collect();
    let match_source = if parsed.raw.chars().count() >= 3 { "fts5" } else { "substring" };

    let (mut u_buf, mut a_buf, mut hay_buf, mut body_buf, mut combined_buf) =
        (String::new(), String::new(), String::new(), String::new(), String::new());

    struct LitTurnCand<'a> {
        turn: &'a Turn,
        matched_field: &'static str,
        score: f64,
    }
    let mut turn_cands: Vec<LitTurnCand<'_>> = Vec::new();
    for t in redacted_turns {
        let fc = if spec.ignore_case {
            lowercase_into(&t.user_prompt, &mut u_buf);
            lowercase_into(&t.assistant_reply, &mut a_buf);
            literal_matched_field(&u_buf, &a_buf, &needle, &tokens_lower, &trigrams_lower, true)
        } else {
            literal_matched_field(
                &t.user_prompt, &t.assistant_reply, &needle, &tokens_lower, &trigrams_lower, false,
            )
        };
        if let Some((matched_field, exact_hit)) = fc {
            let base = score_text_match(
                &t.user_prompt, &t.assistant_reply, &parsed, &tokens_lower, &raw_lower,
                false, &mut body_buf, &mut combined_buf,
            );
            let sc = if exact_hit { round_to_6(base + 0.2).min(1.0) } else { base };
            turn_cands.push(LitTurnCand { turn: t, matched_field, score: sc });
        }
    }
    turn_cands.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| b.turn.created_at_ms.cmp(&a.turn.created_at_ms))
            .then_with(|| a.turn.id.cmp(&b.turn.id))
    });
    turn_cands.truncate(turn_query_limit);

    for c in turn_cands {
        let fields: &[(&'static str, &str)] = match c.matched_field {
            "both" => &[("user", &c.turn.user_prompt), ("assistant", &c.turn.assistant_reply)],
            "user" => &[("user", &c.turn.user_prompt)],
            _ => &[("assistant", &c.turn.assistant_reply)],
        };
        for &(role, text) in fields {
            if let Some((idx, sc)) = find_single_field_literal_match(
                text, &parsed, &needle, &raw_lower, &tokens_lower, &trigrams_lower,
                spec.ignore_case, &mut hay_buf, &mut body_buf, &mut combined_buf,
            ) {
                collected.push(SovereignHit {
                    kind: "turn",
                    turn_id: c.turn.id.clone(),
                    timestamp_ms: c.turn.created_at_ms,
                    role,
                    tool_name: None,
                    match_source,
                    score: round_to_6(sc),
                    snippet: extract_centered_snippet(text, idx),
                });
            }
        }
    }

    for traj in redacted_traces {
        for msg in &traj.messages {
            if !msg.content.is_empty() {
                if let Some((idx, sc)) = find_single_field_literal_match(
                    &msg.content, &parsed, &needle, &raw_lower, &tokens_lower, &trigrams_lower,
                    spec.ignore_case, &mut hay_buf, &mut body_buf, &mut combined_buf,
                ) {
                    let role = match msg.role.as_str() {
                        "toolResult" => "toolResult",
                        "user" => "user",
                        _ => "assistant",
                    };
                    let mult = if role == "toolResult" { 0.99 } else { 0.95 };
                    collected.push(SovereignHit {
                        kind: "trace",
                        turn_id: traj.turn_id.clone(),
                        timestamp_ms: msg.timestamp_ms,
                        role,
                        tool_name: if msg.tool_name.is_empty() { None } else { Some(msg.tool_name.clone()) },
                        match_source: "trace",
                        score: round_to_6(sc * mult),
                        snippet: extract_centered_snippet(&msg.content, idx),
                    });
                }
            }
            if !msg.call_text.is_empty() {
                if let Some((idx, sc)) = find_single_field_literal_match(
                    &msg.call_text, &parsed, &needle, &raw_lower, &tokens_lower, &trigrams_lower,
                    spec.ignore_case, &mut hay_buf, &mut body_buf, &mut combined_buf,
                ) {
                    collected.push(SovereignHit {
                        kind: "trace",
                        turn_id: traj.turn_id.clone(),
                        timestamp_ms: msg.timestamp_ms,
                        role: "toolCall",
                        tool_name: Some(msg.call_name.clone()),
                        match_source: "trace",
                        score: round_to_6(sc * 0.96),
                        snippet: extract_centered_snippet(&msg.call_text, idx),
                    });
                }
            }
        }
    }

    dedup_and_rank_sovereign(collected, spec.limit)
}
