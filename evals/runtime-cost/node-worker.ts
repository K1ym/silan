import crypto from "node:crypto";
import fs from "node:fs";
import { performance } from "node:perf_hooks";
import {
  getCompiledRegexSpec,
  runRegexExecOverClausesWithBudget,
  type CompiledPatternSpec,
  type RegexTimeBudget,
} from "../../packages/cognition/src/regex-guard.ts";
import {
  codePointLength,
  parseSearchQuery,
  scoreTextMatch,
  type ParsedSearchQuery,
} from "../../packages/memory/src/fts.ts";
import { OutputRedactor } from "../../packages/secrets/src/output-redactor.ts";

const MAX_SNIPPET_CHARS = 300;
const MAX_REGEX_SCAN_TURNS = 1000;
const REGEX_BATCH_SIZE = 128;
const REGEX_LINE_BATCH_SIZE = 128;
const MAX_ENTRY_SCAN_CHARS = 256 * 1024;
const ENVELOPE_VERSION = 1;
const KDF_INFO = Buffer.from("silan-artifact-envelope-v1", "utf8");

export interface EvalTurn {
  readonly id: string;
  readonly createdAtMs: number;
  readonly userPrompt: string;
  readonly assistantReply: string;
}

export interface EvalQuerySpec {
  readonly name: string;
  readonly query: string;
  readonly mode?: "literal" | "regex";
  readonly ignoreCase: boolean;
  readonly limit: number;
}

export interface EvalSearchHit {
  readonly turnId: string;
  readonly createdAtMs: number;
  readonly matchedField: "user" | "assistant" | "both";
  readonly score: number;
  readonly snippet: string;
}

export interface EvalQueryResult {
  readonly name: string;
  readonly query: string;
  readonly hitCount: number;
  readonly hits: EvalSearchHit[];
}

export interface EvalSecretSpec {
  readonly name: string;
  readonly value: string;
}

export interface EvalTraceFileEntry {
  readonly artifactId: string;
  readonly compartmentId: string;
  readonly filePath: string;
}

export interface EvalPersistedTraceMessage {
  readonly role: "user" | "assistant" | "toolResult";
  readonly timestampMs: number;
  readonly toolName: string;
  readonly content: string;
  readonly callName: string;
  readonly callArgsJson: string;
}

export interface EvalPersistedTrajectory {
  readonly turnId: string;
  readonly conversationId: string;
  readonly compartmentId: string;
  readonly spaceId: string;
  readonly createdAtMs: number;
  readonly messages: readonly EvalPersistedTraceMessage[];
}

export interface EvalRegexPathologyCase {
  readonly id: string;
  readonly pattern: string;
  readonly ignoreCase: boolean;
  readonly texts: readonly string[];
}

export interface EvalRegexPathologyOutcome {
  readonly id: string;
  readonly status: "rejected_static_guard" | "guard_vm_timeout_fallback" | "completed" | "completed_linear_pikevm";
  readonly elapsedMs: number;
  readonly matchedCount: number;
  readonly timedOutOrTruncated: boolean;
}

export interface EvalSovereignHit {
  readonly kind: "turn" | "trace";
  readonly turnId: string;
  readonly timestampMs: number;
  readonly role: "user" | "assistant" | "toolCall" | "toolResult";
  readonly toolName: string | null;
  readonly matchSource: "fts5" | "substring" | "regex" | "trace";
  readonly score: number;
  readonly snippet: string;
}

export interface EvalSovereignQueryResult {
  readonly name: string;
  readonly mode: "literal" | "regex";
  readonly query: string;
  readonly hitCount: number;
  readonly hits: EvalSovereignHit[];
}

interface RedactedTraceMessage {
  readonly role: "user" | "assistant" | "toolResult";
  readonly timestampMs: number;
  readonly toolName: string;
  readonly content: string;
  readonly callName: string;
  readonly callText: string;
}

interface RedactedTrajectory {
  readonly turnId: string;
  readonly messages: readonly RedactedTraceMessage[];
}

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function classifyMatchedField(
  userMatch: boolean,
  assistantMatch: boolean,
): "user" | "assistant" | "both" | null {
  if (userMatch && assistantMatch) return "both";
  if (userMatch) return "user";
  if (assistantMatch) return "assistant";
  return null;
}

/** Exact semantic mirror of `literalMatchedField` in `apps/daemon/src/stores/turn-history-fts.ts`. */
function literalMatchedField(
  turn: EvalTurn,
  parsed: ParsedSearchQuery,
  ignoreCase: boolean,
): { matchedField: "user" | "assistant" | "both"; exactPhraseHit: boolean } | null {
  const userText = ignoreCase ? turn.userPrompt.toLowerCase() : turn.userPrompt;
  const assistantText = ignoreCase ? turn.assistantReply.toLowerCase() : turn.assistantReply;
  const needle = ignoreCase ? parsed.raw.toLowerCase() : parsed.raw;

  const userExact = userText.includes(needle);
  const assistantExact = assistantText.includes(needle);
  if (userExact || assistantExact) {
    return {
      matchedField: classifyMatchedField(userExact, assistantExact)!,
      exactPhraseHit: true,
    };
  }
  if (!ignoreCase) return null;

  let matchedTokenCount = 0;
  let userTokHit = false;
  let assistantTokHit = false;
  for (const tok of parsed.allTokens) {
    const low = tok.toLowerCase();
    const uHit = userText.includes(low);
    const aHit = assistantText.includes(low);
    if (uHit || aHit) {
      matchedTokenCount += 1;
      if (uHit) userTokHit = true;
      if (aHit) assistantTokHit = true;
    }
  }
  const allTokensMatched = parsed.allTokens.length > 0 && matchedTokenCount === parsed.allTokens.length;
  const strongMultiTokenOverlap =
    parsed.allTokens.length >= 2 &&
    matchedTokenCount >= 2 &&
    matchedTokenCount / parsed.allTokens.length >= 0.5;
  if (allTokensMatched || strongMultiTokenOverlap) {
    const field = classifyMatchedField(userTokHit, assistantTokHit);
    return field ? { matchedField: field, exactPhraseHit: false } : null;
  }

  if (parsed.cjkTrigrams.length > 0) {
    const combined = `${userText}\n${assistantText}`;
    let hitTris = 0;
    let uTri = false;
    let aTri = false;
    for (const tri of parsed.cjkTrigrams) {
      const low = tri.toLowerCase();
      if (combined.includes(low)) {
        hitTris += 1;
        if (!uTri && userText.includes(low)) uTri = true;
        if (!aTri && assistantText.includes(low)) aTri = true;
      }
    }
    if (hitTris > 0 && hitTris / parsed.cjkTrigrams.length >= 0.5) {
      const field = classifyMatchedField(uTri, aTri);
      return field ? { matchedField: field, exactPhraseHit: false } : null;
    }
  }
  return null;
}

/** Exact semantic mirror of `findLiteralMatch` in `apps/daemon/src/s2/history-search.ts` (line 163). */
function findLiteralMatch(
  redactedText: string,
  parsed: ParsedSearchQuery,
  ignoreCase: boolean,
): { matched: boolean; matchIndex: number; score: number } {
  if (!redactedText) return { matched: false, matchIndex: -1, score: 0 };
  const hay = ignoreCase ? redactedText.toLowerCase() : redactedText;
  const needle = ignoreCase ? parsed.raw.toLowerCase() : parsed.raw;
  const exactIdx = hay.indexOf(needle);
  if (exactIdx >= 0) {
    return { matched: true, matchIndex: exactIdx, score: 0.96 };
  }
  if (!ignoreCase) return { matched: false, matchIndex: -1, score: 0 };

  let firstIdx = -1;
  let hits = 0;
  for (const tok of parsed.allTokens) {
    const idx = hay.indexOf(tok.toLowerCase());
    if (idx >= 0) {
      hits += 1;
      if (firstIdx < 0 || idx < firstIdx) firstIdx = idx;
    }
  }
  const allTokensMatched = parsed.allTokens.length > 0 && hits === parsed.allTokens.length;
  const strongMultiTokenOverlap =
    parsed.allTokens.length >= 2 && hits >= 2 && hits / parsed.allTokens.length >= 0.5;
  if (allTokensMatched || strongMultiTokenOverlap) {
    const sc = scoreTextMatch({ title: "", body: redactedText }, parsed);
    return { matched: true, matchIndex: firstIdx, score: sc };
  }
  if (parsed.cjkTrigrams.length > 0) {
    let triHits = 0;
    let triIdx = -1;
    for (const tri of parsed.cjkTrigrams) {
      const idx = hay.indexOf(tri.toLowerCase());
      if (idx >= 0) {
        triHits += 1;
        if (triIdx < 0 || idx < triIdx) triIdx = idx;
      }
    }
    if (triHits > 0 && triHits / parsed.cjkTrigrams.length >= 0.5) {
      const sc = scoreTextMatch({ title: "", body: redactedText }, parsed);
      return { matched: true, matchIndex: triIdx, score: sc };
    }
  }
  return { matched: false, matchIndex: -1, score: 0 };
}

/** Exact semantic mirror of `findRegexMatchInText` in `apps/daemon/src/s2/history-search.ts` (line 207). */
function findRegexMatchInText(
  redactedText: string,
  regexSpec: CompiledPatternSpec,
  budget: RegexTimeBudget,
  deadlineMs: number,
): { matched: boolean; matchIndex: number; abortedOrTimedOut: boolean } {
  if (!redactedText) return { matched: false, matchIndex: -1, abortedOrTimedOut: false };
  const bounded =
    redactedText.length > MAX_ENTRY_SCAN_CHARS
      ? redactedText.slice(0, MAX_ENTRY_SCAN_CHARS)
      : redactedText;
  const lines = bounded.split(/\r?\n/);
  let offset = 0;
  for (let i = 0; i < lines.length; i += REGEX_LINE_BATCH_SIZE) {
    const leftMs = deadlineMs - Date.now();
    if (leftMs <= 0) {
      budget.exhausted = true;
      return { matched: false, matchIndex: -1, abortedOrTimedOut: true };
    }
    budget.remainingMs = Math.min(budget.remainingMs, leftMs);
    const batch = lines.slice(i, i + REGEX_LINE_BATCH_SIZE);
    const matches = runRegexExecOverClausesWithBudget(regexSpec, batch, budget);
    if (!matches) {
      return { matched: false, matchIndex: -1, abortedOrTimedOut: true };
    }
    for (let j = 0; j < batch.length; j += 1) {
      const m = matches[j];
      if (m) {
        return { matched: true, matchIndex: offset + m[0], abortedOrTimedOut: false };
      }
      offset += batch[j]!.length + 1;
    }
  }
  return { matched: false, matchIndex: -1, abortedOrTimedOut: false };
}

function findMatchIndex(text: string, parsed: ParsedSearchQuery, ignoreCase: boolean): number {
  const hay = ignoreCase ? text.toLowerCase() : text;
  const needle = ignoreCase ? parsed.raw.toLowerCase() : parsed.raw;
  const exactIdx = hay.indexOf(needle);
  if (exactIdx >= 0) return exactIdx;
  if (!ignoreCase) return 0;

  let firstIdx = -1;
  for (const tok of parsed.allTokens) {
    const idx = hay.indexOf(tok.toLowerCase());
    if (idx >= 0 && (firstIdx < 0 || idx < firstIdx)) firstIdx = idx;
  }
  if (firstIdx >= 0) return firstIdx;

  for (const tri of parsed.cjkTrigrams) {
    const idx = hay.indexOf(tri.toLowerCase());
    if (idx >= 0 && (firstIdx < 0 || idx < firstIdx)) firstIdx = idx;
  }
  return firstIdx >= 0 ? firstIdx : 0;
}

/** Exact semantic mirror of `extractCenteredSnippet` in `apps/daemon/src/s2/history-search.ts`. */
function extractCenteredSnippet(text: string, matchIndex: number): string {
  const flat = text.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
  if (flat.length <= MAX_SNIPPET_CHARS) return flat;
  const flatIdx = text
    .slice(0, Math.max(0, Math.min(text.length, matchIndex)))
    .replace(/\r?\n/g, " ")
    .replace(/\s+/g, " ")
    .trimStart().length;
  const safeIdx = Math.max(0, Math.min(flat.length - 1, flatIdx));
  const half = Math.floor(MAX_SNIPPET_CHARS / 2);
  let start = Math.max(0, safeIdx - half);
  const end = Math.min(flat.length, start + MAX_SNIPPET_CHARS);
  if (end - start < MAX_SNIPPET_CHARS) {
    start = Math.max(0, end - MAX_SNIPPET_CHARS);
  }
  const hasPrefix = start > 0;
  const hasSuffix = end < flat.length;
  const innerBudget = MAX_SNIPPET_CHARS - (hasPrefix ? 3 : 0) - (hasSuffix ? 3 : 0);
  const body = flat.slice(start, start + innerBudget);
  return `${hasPrefix ? "..." : ""}${body}${hasSuffix ? "..." : ""}`;
}

function runNodeRegexTurnSearch(turns: readonly EvalTurn[], spec: EvalQuerySpec): EvalQueryResult {
  const rawQuery = spec.query.replace(/\u0000/g, "").trim();
  if (!rawQuery) return { name: spec.name, query: spec.query, hitCount: 0, hits: [] };
  const regexSpec = getCompiledRegexSpec(rawQuery, spec.ignoreCase ? "i" : "");
  if (!regexSpec) {
    throw new Error(`UnsafeRegexPattern: regex '${rawQuery}' rejected by ReDoS safety guard`);
  }
  const budget: RegexTimeBudget = { remainingMs: 2_000, exhausted: false };
  const deadlineMs = Date.now() + 5_000;
  const matched: Array<{ turn: EvalTurn; matchedField: "user" | "assistant" | "both"; score: number }> = [];

  for (let i = 0; i < turns.length; i += REGEX_BATCH_SIZE) {
    const leftMs = deadlineMs - Date.now();
    if (leftMs <= 0) break;
    budget.remainingMs = Math.min(budget.remainingMs, leftMs);
    const batch = turns.slice(i, i + REGEX_BATCH_SIZE);
    const userMatches = runRegexExecOverClausesWithBudget(
      regexSpec,
      batch.map((t) => t.userPrompt),
      budget,
    );
    if (!userMatches) break;
    const assistantMatches = runRegexExecOverClausesWithBudget(
      regexSpec,
      batch.map((t) => t.assistantReply),
      budget,
    );
    if (!assistantMatches) break;
    for (let j = 0; j < batch.length; j += 1) {
      const field = classifyMatchedField(Boolean(userMatches[j]), Boolean(assistantMatches[j]));
      if (!field) continue;
      matched.push({
        turn: batch[j]!,
        matchedField: field,
        score: field === "both" ? 0.95 : 0.88,
      });
    }
  }

  matched.sort((a, b) => b.score - a.score || b.turn.createdAtMs - a.turn.createdAtMs || cmpStr(a.turn.id, b.turn.id));
  const top = matched.slice(0, spec.limit);
  const hits: EvalSearchHit[] = top.map((c) => {
    const fieldText = c.matchedField === "assistant" ? c.turn.assistantReply : c.turn.userPrompt;
    const m = findRegexMatchInText(fieldText, regexSpec, budget, deadlineMs);
    return {
      turnId: c.turn.id,
      createdAtMs: c.turn.createdAtMs,
      matchedField: c.matchedField,
      score: c.score,
      snippet: extractCenteredSnippet(fieldText, m.matched ? m.matchIndex : 0),
    };
  });
  return { name: spec.name, query: spec.query, hitCount: hits.length, hits };
}

/** Executes zero-oracle post-redaction history search (literal or ReDoS-guarded regex) using live repo modules. */
export function runNodeHistorySearch(turns: readonly EvalTurn[], spec: EvalQuerySpec): EvalQueryResult {
  if (spec.mode === "regex") {
    return runNodeRegexTurnSearch(turns, spec);
  }
  const parsed = parseSearchQuery(spec.query);
  if (!parsed.raw) {
    return { name: spec.name, query: spec.query, hitCount: 0, hits: [] };
  }

  const matched: Array<{ turn: EvalTurn; matchedField: "user" | "assistant" | "both"; score: number }> = [];
  for (const turn of turns) {
    const fieldCheck = literalMatchedField(turn, parsed, spec.ignoreCase);
    if (!fieldCheck) continue;
    const baseScore = scoreTextMatch({ title: "", body: turn.userPrompt, extra: turn.assistantReply }, parsed);
    const boosted = fieldCheck.exactPhraseHit ? Math.min(1, Number((baseScore + 0.2).toFixed(6))) : baseScore;
    matched.push({ turn, matchedField: fieldCheck.matchedField, score: boosted });
  }

  matched.sort((a, b) => b.score - a.score || b.turn.createdAtMs - a.turn.createdAtMs || cmpStr(a.turn.id, b.turn.id));
  const top = matched.slice(0, spec.limit);

  const hits: EvalSearchHit[] = top.map((c) => {
    const fieldText = c.matchedField === "assistant" ? c.turn.assistantReply : c.turn.userPrompt;
    const idx = findMatchIndex(fieldText, parsed, spec.ignoreCase);
    return {
      turnId: c.turn.id,
      createdAtMs: c.turn.createdAtMs,
      matchedField: c.matchedField,
      score: c.score,
      snippet: extractCenteredSnippet(fieldText, idx),
    };
  });

  return { name: spec.name, query: spec.query, hitCount: hits.length, hits };
}

export function runNodeRegexPathologyCases(
  cases: readonly EvalRegexPathologyCase[],
): EvalRegexPathologyOutcome[] {
  return cases.map((c) => {
    const t0 = performance.now();
    const regexSpec = getCompiledRegexSpec(c.pattern, c.ignoreCase ? "i" : "");
    if (!regexSpec) {
      return {
        id: c.id,
        status: "rejected_static_guard",
        elapsedMs: Number((performance.now() - t0).toFixed(4)),
        matchedCount: 0,
        timedOutOrTruncated: true,
      };
    }
    const budget: RegexTimeBudget = { remainingMs: 2_000, exhausted: false };
    const deadlineMs = Date.now() + 2_000;
    let matchedCount = 0;
    let timedOut = false;
    for (let i = 0; i < c.texts.length; i += REGEX_BATCH_SIZE) {
      const batch = c.texts.slice(i, i + REGEX_BATCH_SIZE);
      const res = runRegexExecOverClausesWithBudget(regexSpec, batch, budget);
      if (!res) {
        timedOut = true;
        break;
      }
      for (const m of res) {
        if (m) matchedCount += 1;
      }
    }
    return {
      id: c.id,
      status: timedOut ? "guard_vm_timeout_fallback" : "completed",
      elapsedMs: Number((performance.now() - t0).toFixed(4)),
      matchedCount,
      timedOutOrTruncated: timedOut,
    };
  });
}

/** Authenticates and decrypts `.enc.json` envelopes produced by `CompartmentEnvelopeStore` using `node:crypto`. */
export function decryptArtifactEnvelopeNode(
  entry: EvalTraceFileEntry,
  kekBuf: Buffer,
): EvalPersistedTrajectory {
  const raw = fs.readFileSync(entry.filePath, "utf8");
  const env = JSON.parse(raw) as {
    version?: number;
    alg?: string;
    kdf?: string;
    compartmentId?: string;
    saltHex?: string;
    ivHex?: string;
    tagHex?: string;
    ctHex?: string;
  };
  if (
    env.version !== ENVELOPE_VERSION ||
    env.alg !== "aes-256-gcm" ||
    env.kdf !== "hkdf-sha256" ||
    env.compartmentId !== entry.compartmentId ||
    typeof env.saltHex !== "string" ||
    typeof env.ivHex !== "string" ||
    typeof env.tagHex !== "string" ||
    typeof env.ctHex !== "string"
  ) {
    throw new Error("CorruptArtifactEnvelope: invalid header or compartment mismatch");
  }
  const salt = Buffer.from(env.saltHex, "hex");
  const iv = Buffer.from(env.ivHex, "hex");
  const tag = Buffer.from(env.tagHex, "hex");
  const subkey = Buffer.from(crypto.hkdfSync("sha256", kekBuf, salt, KDF_INFO, 32));
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", subkey, iv);
    decipher.setAAD(Buffer.from(`${entry.compartmentId}:sessions:${entry.artifactId}`, "utf8"));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(Buffer.from(env.ctHex, "hex")), decipher.final()]);
    return JSON.parse(plain.toString("utf8")) as EvalPersistedTrajectory;
  } finally {
    subkey.fill(0);
  }
}

function redactCorpusNode(
  redactor: OutputRedactor,
  turns: readonly EvalTurn[],
  trajectories: readonly EvalPersistedTrajectory[],
): { redactedTurns: EvalTurn[]; redactedTraces: RedactedTrajectory[] } {
  const recent = [...turns].reverse().slice(0, MAX_REGEX_SCAN_TURNS);
  const redactedTurns: EvalTurn[] = recent.map((t) => ({
    id: t.id,
    createdAtMs: t.createdAtMs,
    userPrompt: redactor.redactText(t.userPrompt),
    assistantReply: redactor.redactText(t.assistantReply),
  }));
  const redactedTraces: RedactedTrajectory[] = trajectories.map((traj) => ({
    turnId: traj.turnId,
    messages: traj.messages.map((m) => ({
      role: m.role,
      timestampMs: m.timestampMs,
      toolName: m.toolName ? redactor.redactText(m.toolName) : "",
      content: m.content ? redactor.redactText(m.content) : "",
      callName: m.callName ? redactor.redactText(m.callName) : "",
      callText: m.callName ? redactor.redactText(`${m.callName} ${m.callArgsJson}`) : "",
    })),
  }));
  return { redactedTurns, redactedTraces };
}

function computeRedactedDigestHex(
  turns: readonly EvalTurn[],
  traces: readonly RedactedTrajectory[],
): string {
  const h = crypto.createHash("sha256");
  for (const t of turns) {
    h.update(`${t.id}\n${t.userPrompt}\n${t.assistantReply}\n`, "utf8");
  }
  for (const tr of traces) {
    h.update(`${tr.turnId}\n`, "utf8");
    for (const m of tr.messages) {
      h.update(`${m.role}|${m.toolName}|${m.content}|${m.callName}|${m.callText}\n`, "utf8");
    }
  }
  return h.digest("hex");
}

function dedupAndRankSovereign(collected: readonly EvalSovereignHit[], limit: number): EvalSovereignHit[] {
  const dedup = new Map<string, EvalSovereignHit>();
  for (const hit of collected) {
    const key = `${hit.turnId}\0${hit.role}\0${hit.snippet}`;
    const prev = dedup.get(key);
    if (!prev || hit.score > prev.score || (hit.score === prev.score && prev.kind === "trace" && hit.kind === "turn")) {
      dedup.set(key, hit);
    }
  }
  return [...dedup.values()]
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.timestampMs - a.timestampMs ||
        cmpStr(a.turnId, b.turnId) ||
        cmpStr(a.role, b.role) ||
        cmpStr(a.snippet, b.snippet),
    )
    .slice(0, limit);
}

function runSovereignQueryNode(
  redactedTurns: readonly EvalTurn[],
  redactedTraces: readonly RedactedTrajectory[],
  spec: EvalQuerySpec,
): EvalSovereignQueryResult {
  const mode = spec.mode === "regex" ? "regex" : "literal";
  const turnQueryLimit = Math.min(100, Math.max(spec.limit * 2, 20));
  const collected: EvalSovereignHit[] = [];

  if (mode === "regex") {
    const rawQuery = spec.query.replace(/\u0000/g, "").trim();
    if (!rawQuery) return { name: spec.name, mode, query: spec.query, hitCount: 0, hits: [] };
    const regexSpec = getCompiledRegexSpec(rawQuery, spec.ignoreCase ? "i" : "");
    if (!regexSpec) throw new Error(`UnsafeRegexPattern: '${rawQuery}'`);
    const budget: RegexTimeBudget = { remainingMs: 2_000, exhausted: false };
    const deadlineMs = Date.now() + 5_000;

    const turnCands: Array<{ turn: EvalTurn; matchedField: "user" | "assistant" | "both"; score: number }> = [];
    for (let i = 0; i < redactedTurns.length; i += REGEX_BATCH_SIZE) {
      const batch = redactedTurns.slice(i, i + REGEX_BATCH_SIZE);
      const uM = runRegexExecOverClausesWithBudget(regexSpec, batch.map((t) => t.userPrompt), budget);
      if (!uM) break;
      const aM = runRegexExecOverClausesWithBudget(regexSpec, batch.map((t) => t.assistantReply), budget);
      if (!aM) break;
      for (let j = 0; j < batch.length; j += 1) {
        const field = classifyMatchedField(Boolean(uM[j]), Boolean(aM[j]));
        if (field) turnCands.push({ turn: batch[j]!, matchedField: field, score: field === "both" ? 0.95 : 0.88 });
      }
    }
    turnCands.sort((a, b) => b.score - a.score || b.turn.createdAtMs - a.turn.createdAtMs || cmpStr(a.turn.id, b.turn.id));
    for (const c of turnCands.slice(0, turnQueryLimit)) {
      const fields: Array<{ role: "user" | "assistant"; text: string }> =
        c.matchedField === "both"
          ? [{ role: "user", text: c.turn.userPrompt }, { role: "assistant", text: c.turn.assistantReply }]
          : c.matchedField === "user"
            ? [{ role: "user", text: c.turn.userPrompt }]
            : [{ role: "assistant", text: c.turn.assistantReply }];
      for (const f of fields) {
        const m = findRegexMatchInText(f.text, regexSpec, budget, deadlineMs);
        if (!m.matched) continue;
        collected.push({
          kind: "turn",
          turnId: c.turn.id,
          timestampMs: c.turn.createdAtMs,
          role: f.role,
          toolName: null,
          matchSource: "regex",
          score: 0.9,
          snippet: extractCenteredSnippet(f.text, m.matchIndex),
        });
      }
    }
    const traceItems: Array<{
      readonly text: string;
      readonly emit: (matchIdx: number) => void;
    }> = [];
    for (const traj of redactedTraces) {
      for (const msg of traj.messages) {
        if (msg.content) {
          const role = msg.role === "toolResult" ? "toolResult" : msg.role === "user" ? "user" : "assistant";
          const toolName = msg.toolName || null;
          const ts = msg.timestampMs;
          const text = msg.content.length > MAX_ENTRY_SCAN_CHARS ? msg.content.slice(0, MAX_ENTRY_SCAN_CHARS) : msg.content;
          traceItems.push({
            text,
            emit: (matchIdx) => {
              collected.push({
                kind: "trace",
                turnId: traj.turnId,
                timestampMs: ts,
                role,
                toolName,
                matchSource: "trace",
                score: Number((0.9 * (role === "toolResult" ? 0.99 : 0.95)).toFixed(6)),
                snippet: extractCenteredSnippet(text, matchIdx),
              });
            },
          });
        }
        if (msg.callText) {
          const callName = msg.callName;
          const ts = msg.timestampMs;
          const text = msg.callText.length > MAX_ENTRY_SCAN_CHARS ? msg.callText.slice(0, MAX_ENTRY_SCAN_CHARS) : msg.callText;
          traceItems.push({
            text,
            emit: (matchIdx) => {
              collected.push({
                kind: "trace",
                turnId: traj.turnId,
                timestampMs: ts,
                role: "toolCall",
                toolName: callName,
                matchSource: "trace",
                score: Number((0.9 * 0.96).toFixed(6)),
                snippet: extractCenteredSnippet(text, matchIdx),
              });
            },
          });
        }
      }
    }
    const matchOffsets = new Int32Array(traceItems.length).fill(-1);
    const splitLines = traceItems.map((it) => (it.text ? it.text.split(/\r?\n/) : []));
    let entryCursor = 0;
    let lineCursor = 0;
    let lineOffset = 0;
    while (entryCursor < traceItems.length) {
      const leftMs = deadlineMs - Date.now();
      if (leftMs <= 0) break;
      const batch: Array<{ entryIdx: number; offset: number; text: string }> = [];
      while (entryCursor < traceItems.length && batch.length < REGEX_LINE_BATCH_SIZE) {
        const lines = splitLines[entryCursor]!;
        if (matchOffsets[entryCursor]! >= 0 || lineCursor >= lines.length) {
          entryCursor += 1;
          lineCursor = 0;
          lineOffset = 0;
          continue;
        }
        const lineText = lines[lineCursor]!;
        batch.push({ entryIdx: entryCursor, offset: lineOffset, text: lineText });
        lineOffset += lineText.length + 1;
        lineCursor += 1;
      }
      if (batch.length === 0) break;
      budget.remainingMs = Math.min(budget.remainingMs, leftMs);
      const matches = runRegexExecOverClausesWithBudget(regexSpec, batch.map((b) => b.text), budget);
      if (!matches) break;
      for (let j = 0; j < batch.length; j += 1) {
        const m = matches[j];
        const item = batch[j]!;
        if (m && matchOffsets[item.entryIdx]! < 0) {
          matchOffsets[item.entryIdx] = item.offset + m[0];
        }
      }
    }
    for (let i = 0; i < traceItems.length; i += 1) {
      if (matchOffsets[i]! >= 0) traceItems[i]!.emit(matchOffsets[i]!);
    }
    const hits = dedupAndRankSovereign(collected, spec.limit);
    return { name: spec.name, mode, query: spec.query, hitCount: hits.length, hits };
  }

  // Literal sovereign mode
  const parsed = parseSearchQuery(spec.query);
  if (!parsed.raw) return { name: spec.name, mode, query: spec.query, hitCount: 0, hits: [] };
  const matchSource = codePointLength(parsed.raw) >= 3 ? "fts5" : "substring";

  const turnCands: Array<{ turn: EvalTurn; matchedField: "user" | "assistant" | "both"; score: number }> = [];
  for (const t of redactedTurns) {
    const fc = literalMatchedField(t, parsed, spec.ignoreCase);
    if (!fc) continue;
    const base = scoreTextMatch({ title: "", body: t.userPrompt, extra: t.assistantReply }, parsed);
    const sc = fc.exactPhraseHit ? Math.min(1, Number((base + 0.2).toFixed(6))) : base;
    turnCands.push({ turn: t, matchedField: fc.matchedField, score: sc });
  }
  turnCands.sort((a, b) => b.score - a.score || b.turn.createdAtMs - a.turn.createdAtMs || cmpStr(a.turn.id, b.turn.id));
  for (const c of turnCands.slice(0, turnQueryLimit)) {
    const fields: Array<{ role: "user" | "assistant"; text: string }> =
      c.matchedField === "both"
        ? [{ role: "user", text: c.turn.userPrompt }, { role: "assistant", text: c.turn.assistantReply }]
        : c.matchedField === "user"
          ? [{ role: "user", text: c.turn.userPrompt }]
          : [{ role: "assistant", text: c.turn.assistantReply }];
    for (const f of fields) {
      const m = findLiteralMatch(f.text, parsed, spec.ignoreCase);
      if (!m.matched) continue;
      collected.push({
        kind: "turn",
        turnId: c.turn.id,
        timestampMs: c.turn.createdAtMs,
        role: f.role,
        toolName: null,
        matchSource,
        score: Number(m.score.toFixed(6)),
        snippet: extractCenteredSnippet(f.text, m.matchIndex),
      });
    }
  }
  for (const traj of redactedTraces) {
    for (const msg of traj.messages) {
      if (msg.content) {
        const m = findLiteralMatch(msg.content, parsed, spec.ignoreCase);
        if (m.matched) {
          const role = msg.role === "toolResult" ? "toolResult" : msg.role === "user" ? "user" : "assistant";
          collected.push({
            kind: "trace",
            turnId: traj.turnId,
            timestampMs: msg.timestampMs,
            role,
            toolName: msg.toolName || null,
            matchSource: "trace",
            score: Number((m.score * (role === "toolResult" ? 0.99 : 0.95)).toFixed(6)),
            snippet: extractCenteredSnippet(msg.content, m.matchIndex),
          });
        }
      }
      if (msg.callText) {
        const m = findLiteralMatch(msg.callText, parsed, spec.ignoreCase);
        if (m.matched) {
          collected.push({
            kind: "trace",
            turnId: traj.turnId,
            timestampMs: msg.timestampMs,
            role: "toolCall",
            toolName: msg.callName,
            matchSource: "trace",
            score: Number((m.score * 0.96).toFixed(6)),
            snippet: extractCenteredSnippet(msg.callText, m.matchIndex),
          });
        }
      }
    }
  }
  const hits = dedupAndRankSovereign(collected, spec.limit);
  return { name: spec.name, mode, query: spec.query, hitCount: hits.length, hits };
}

function loadNdjson<T>(filePath: string): T[] {
  const text = fs.readFileSync(filePath, "utf8");
  const out: T[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    out.push(JSON.parse(trimmed) as T);
  }
  return out;
}

function readProcMemoryKb(): { vmHwmKb: number; vmRssKb: number; heapUsedKb: number } {
  let vmHwmKb = 0;
  let vmRssKb = 0;
  try {
    const status = fs.readFileSync("/proc/self/status", "utf8");
    for (const line of status.split("\n")) {
      if (line.startsWith("VmHWM:")) vmHwmKb = Number.parseInt(line.slice(6).trim(), 10) || 0;
      else if (line.startsWith("VmRSS:")) vmRssKb = Number.parseInt(line.slice(6).trim(), 10) || 0;
    }
  } catch {
    // Non-Linux fallback
  }
  return { vmHwmKb, vmRssKb, heapUsedKb: Math.round(process.memoryUsage().heapUsed / 1024) };
}

function runSuite(turns: readonly EvalTurn[], queries: readonly EvalQuerySpec[]): {
  results: EvalQueryResult[];
  perQueryMs: number[];
  totalMs: number;
} {
  const perQueryMs: number[] = [];
  const results: EvalQueryResult[] = [];
  const t0 = performance.now();
  for (const q of queries) {
    const qt0 = performance.now();
    results.push(runNodeHistorySearch(turns, q));
    perQueryMs.push(Number((performance.now() - qt0).toFixed(4)));
  }
  return { results, perQueryMs, totalMs: Number((performance.now() - t0).toFixed(4)) };
}

function main(): void {
  const [, , mode = "--noop", arg1, arg2, arg3, arg4, arg5, arg6, arg7] = process.argv;
  if (mode === "--noop") {
    console.log(JSON.stringify({ ok: true, ...readProcMemoryKb() }));
    return;
  }
  if (mode === "--once") {
    const t0 = performance.now();
    const turns = loadNdjson<EvalTurn>(arg1!);
    const queries = loadNdjson<EvalQuerySpec>(arg2!);
    const loadMs = Number((performance.now() - t0).toFixed(4));
    const { results, totalMs } = runSuite(turns, queries);
    console.log(JSON.stringify({ loadMs, computeMs: totalMs, ...readProcMemoryKb(), results }));
    return;
  }
  if (mode === "--hot") {
    const warmup = Number.parseInt(arg3 ?? "5", 10);
    const rounds = Number.parseInt(arg4 ?? "25", 10);
    const t0 = performance.now();
    const turns = loadNdjson<EvalTurn>(arg1!);
    const queries = loadNdjson<EvalQuerySpec>(arg2!);
    const loadMs = Number((performance.now() - t0).toFixed(4));

    for (let i = 0; i < warmup; i++) runSuite(turns, queries);
    const suiteRoundsMs: number[] = [];
    const perQueryRoundsMs: number[][] = queries.map(() => []);
    let lastResults: EvalQueryResult[] = [];
    for (let i = 0; i < rounds; i++) {
      const r = runSuite(turns, queries);
      suiteRoundsMs.push(r.totalMs);
      r.perQueryMs.forEach((ms, qi) => perQueryRoundsMs[qi]!.push(ms));
      lastResults = r.results;
    }
    console.log(JSON.stringify({ loadMs, ...readProcMemoryKb(), suiteRoundsMs, perQueryRoundsMs, results: lastResults }));
    return;
  }
  if (mode === "--regex-pathology") {
    const cases = loadNdjson<EvalRegexPathologyCase>(arg1!);
    console.log(JSON.stringify({ cases: runNodeRegexPathologyCases(cases) }));
    return;
  }
  if (mode === "--sovereign-hot") {
    const turns = loadNdjson<EvalTurn>(arg1!);
    const traceEntries = loadNdjson<EvalTraceFileEntry>(arg2!);
    const secrets = loadNdjson<EvalSecretSpec>(arg3!);
    const queries = loadNdjson<EvalQuerySpec>(arg4!);
    const kekBuf = Buffer.from(arg5!, "hex");
    const warmup = Number.parseInt(arg6 ?? "3", 10);
    const rounds = Number.parseInt(arg7 ?? "15", 10);

    const redactor = new OutputRedactor();
    redactor.replaceAll(secrets);

    const runPass = () => {
      const tDec0 = performance.now();
      const trajectories = traceEntries.map((e) => decryptArtifactEnvelopeNode(e, kekBuf));
      const decryptMs = Number((performance.now() - tDec0).toFixed(4));

      const tRed0 = performance.now();
      const { redactedTurns, redactedTraces } = redactCorpusNode(redactor, turns, trajectories);
      const redactMs = Number((performance.now() - tRed0).toFixed(4));

      let literalMs = 0;
      let regexMs = 0;
      const results: EvalSovereignQueryResult[] = [];
      for (const q of queries) {
        const qt0 = performance.now();
        results.push(runSovereignQueryNode(redactedTurns, redactedTraces, q));
        const qms = performance.now() - qt0;
        if (q.mode === "regex") regexMs += qms;
        else literalMs += qms;
      }
      literalMs = Number(literalMs.toFixed(4));
      regexMs = Number(regexMs.toFixed(4));
      const totalMs = Number((decryptMs + redactMs + literalMs + regexMs).toFixed(4));
      return { decryptMs, redactMs, literalMs, regexMs, totalMs, results, redactedTurns, redactedTraces };
    };

    for (let i = 0; i < warmup; i++) runPass();
    const decryptRoundsMs: number[] = [];
    const redactRoundsMs: number[] = [];
    const literalRoundsMs: number[] = [];
    const regexRoundsMs: number[] = [];
    const totalRoundsMs: number[] = [];
    let lastResults: EvalSovereignQueryResult[] = [];
    let redactedCorpusSha256 = "";

    for (let r = 0; r < rounds; r++) {
      const p = runPass();
      decryptRoundsMs.push(p.decryptMs);
      redactRoundsMs.push(p.redactMs);
      literalRoundsMs.push(p.literalMs);
      regexRoundsMs.push(p.regexMs);
      totalRoundsMs.push(p.totalMs);
      lastResults = p.results;
      if (r + 1 === rounds) {
        redactedCorpusSha256 = computeRedactedDigestHex(p.redactedTurns, p.redactedTraces);
      }
    }
    console.log(
      JSON.stringify({
        ...readProcMemoryKb(),
        redactedCorpusSha256,
        decryptRoundsMs,
        redactRoundsMs,
        literalRoundsMs,
        regexRoundsMs,
        totalRoundsMs,
        results: lastResults,
      }),
    );
    return;
  }
  console.error(`Unknown mode: ${mode}`);
  process.exit(2);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
