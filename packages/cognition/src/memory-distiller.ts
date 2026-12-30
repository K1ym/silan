import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  COMMITMENT_DIRECTION_LABELS,
  CompartmentIdSchema,
  MemCellDistillInputSchema,
  MemCellDistillResultSchema,
  PERSONAL_KNOWLEDGE_SPACE_ID,
  type CommitmentDirection,
  type MemCellDistillInput,
  type MemCellDistillResult,
  type MemCellSourceItem,
} from "../../contracts/src/index.ts";
import {
  extractMemoryTargetRefKeys,
  findMatchingSuppression,
  mapMemoryEntryRow,
  type MemoryEntryRow,
  type MemoryProjectionStore,
  type ProjectedMemoryEntry,
} from "../../memory/src/index.ts";
import { tokenizeBilingualWords } from "./bilingual-tokens.ts";
import type { CommitmentStore } from "./commitments.ts";
import {
  addArtifactMemorySupportEdgesInDb,
  initDerivedArtifactProvenanceSchema,
  purgeDerivedArtifactSupportEdgesInTx,
  type DerivedMemorySupportRef,
} from "./derived-artifact-provenance.ts";
import { areDisjointSpeakerActors, extractSpeakerActorTag } from "./speaker-attribution.ts";

export interface DistilledFactDraft {
  title: string;
  content: string;
  evidenceQuote: string;
  layer?: "L1" | "L2";
  confidence?: number;
  tags?: string[];
  validFromMs?: number;
  validToMs?: number | null;
}

export interface DistilledCommitmentDraft {
  title: string;
  direction: CommitmentDirection;
  counterparty?: string;
  description?: string;
  dueAtMs?: number;
}

export interface MemCellExtractionOutput {
  facts: DistilledFactDraft[];
  commitments?: DistilledCommitmentDraft[];
}

export interface MemCellDistillerDeps {
  db: DatabaseSync;
  memoryStore: MemoryProjectionStore;
  commitmentStore?: CommitmentStore;
  scanSecret?: (text: string) => { clean: boolean };
  extractWithModel?: (item: MemCellSourceItem) => Promise<MemCellExtractionOutput> | MemCellExtractionOutput;
  /**
   * Internal opt-in: ONLY when `extractWithModel` is also provided AND this flag is `true`
   * may `distillMemCells` bypass the heuristic `isLowEntropyChitchat` pre-filter; all other
   * safety checks (secret scan, watermark dedup, suppression, caps, cancellation) remain enforced.
   */
  semanticEvidenceValidated?: boolean;
  fallbackCommitmentSpaceId?: string;
  strictCompartmentIds?: readonly string[];
  maxFactsPerItem?: number;
  maxCommitmentsPerItem?: number;
  maxConflictsPerItem?: number;
  maxConflictsPerFact?: number;
  maxConflictHeadScan?: number;
  conflictHeadMaxChars?: number;
  skipSiblingConflicts?: boolean;
  yieldBetweenFacts?: boolean;
  shouldContinue?: () => boolean;
  nowMs?: () => number;
}

const LOW_ENTROPY_FILLERS = new Set([
  "好的", "好", "好呀", "好哒", "好滴", "收到", "嗯", "嗯嗯", "哦", "哦哦", "谢谢", "感谢", "多谢",
  "知道了", "明白", "了解了", "没问题", "行", "可以", "哈哈", "哈哈哈", "呵呵", "辛苦了", "拜拜", "再见",
  "ok", "okay", "k", "kk", "yes", "yep", "yeah", "no", "nope", "thanks", "thankyou", "thx", "ty",
  "gotit", "roger", "noted", "cool", "nice", "great", "sure", "lol", "haha", "bye", "hi", "hello", "hey",
]);

const HAS_WORD_OR_NUM_RX = /[\p{L}\p{N}]/u;
const PURE_NUMBER_RX = /^\d+(?:\.\d+)?$/;
const NUMBER_TOKEN_RX = /(?:\$|€|£|¥)?\d+(?:[.,]\d+)?%?/g;
const NUMBER_SIGNAL_RX = /(?:\$|€|£|¥)?\d+(?:[.,]\d+)?%?/;
const NEGATION_POLARITY_RX =
  /(?:^|[\s,.;:!?])(?:never|not|no|cannot|can't|don't|do\s+not|forbid|forbidden|disable|disabled|prohibit|banned|reject|rejected)\b|(?:绝不|严禁|禁止|不可|不得|不要|不能|不允许|关闭|取消|否定|拒绝|不再)/i;
const SIGNAL_CUE_RX =
  /(?:\d|我来跟进|对方跟进|我会|我要|待确认|决定|确定|采用|禁止|取消|改为|报价|预算|元|美元|\$|€|£|¥|follow\s+up|waiting\s+on|need\s+to|will\s+send|decided|confirmed|budget|deadline)/i;
const OWED_TO_ME_RX =
  /(?:对方跟进|等[^\s，。,.!?！？]{1,18}(?:回复|发|寄|确认|提供|反馈|报价|送)|让[^\s，。,.!?！？]{1,18}(?:寄|发|确认|提供|跟进|安排)|待[^\s，。,.!?！？]{1,14}(?:回复|确认|寄)|waiting\s+on\s+[^,.!?]{1,40}\s+to\b|waiting\s+for\s+[^,.!?]{1,40}\s+to\b|expecting\s+[^,.!?]{1,40}\s+from\b|owed[_\s]+to[_\s]+me)/i;
const OWED_BY_ME_RX =
  /(?:我来跟进|我会|我要|我需要|我得|记得(?:发|给|找|确认|联系|寄|回)|(?:周一|周二|周三|周四|周五|周六|周日|明天|后天|下周|月底)前(?:发|找|给|确认|提交|完成|联系|寄)|need\s+to\s+(?:send|follow\s+up|confirm|reply|deliver|share|check|prepare)|i\s+will\s+(?:send|follow\s+up|confirm|check|deliver|prepare|contact)|i'll\s+(?:send|follow\s+up|confirm|check)|follow\s+up\s+with|owed[_\s]+by[_\s]+me)/i;
const PREFERENCE_HINT_RX = /(?:偏好|习惯|喜欢|常用|不要用|prefer|preference|always\s+use|avoid\s+using)/i;
const BULLET_PREFIX_RX = /^(?:[•·]\s*|[-*]\s+|\d{1,6}(?:\.\s+|[)）、]\s*))/;

// Meta-memory opt-out commands only (strictly references memory/memo persistence, zero user domain vocabulary).
const EXPLICIT_MEMORY_OPT_OUT_CN_RX =
  /(?:别|不要|不用|不必|勿|请勿|切勿|无需|没必要)(?:把[^\s，。；,.!?！？]{1,16})?(?:(?:放|写|存|加|记|录)(?:进|入|到)?(?:备忘|记忆)(?:里|中|录)?|记作(?:备忘|记忆)|当成(?:备忘|记忆)|算作(?:备忘|记忆)|存成(?:备忘|记忆))|(?:别|不要|不用|不必|勿|请勿|切勿|无需|没必要)往(?:备忘|记忆)(?:录)?(?:里|中)?(?:放|写|存|加|记)|(?:别|不要|不用|不必|勿|请勿|切勿|无需|没必要)(?:备忘|记(?:住|下来|下)?)(?:这(?:句|条|事|个|段|番话)?|那(?:句|条|事|个|段|番话)?|它|此(?:事|条)?|刚才[^\s，。；,.!?！？]{0,10})?(?:了|啦|哈|啊|哦|吧)?(?:$|[，。；,.!?！？\s”"」』）)])/;
const EXPLICIT_MEMORY_OPT_OUT_EN_RX =
  /\b(?:do\s+not|don'?t|never|no\s+need\s+to|please\s+don'?t)\s+(?:remember\s+(?:this|that|it)\b|(?:note|jot|write)\s+(?:this|that|it)\s+down\b|(?:save|store|put|add|write|record|log)\s+(?:this|that|it)\s+(?:to|in|into)\s+(?:memory|notes?|memos?)\b|keep\s+(?:this|that|it)\s+in\s+mind\b)/i;
const PREV_SENTENCE_OPT_OUT_RX =
  /(?:上一(?:句|条|段)|(?:刚才|前面|上面)那(?:句|条|段)|\b(?:previous\s+(?:sentence|remark|line)|that\s+remark\s+just\s+now|(?:sentence|remark)\s+above)\b)/i;

/** Linear-time O(N) check for explicit user meta-memory directives forbidding memory/memo persistence. */
export function hasExplicitMemoryOptOut(text: string): boolean {
  if (!text) return false;
  const bounded = text.length > 4_096 ? `${text.slice(0, 2_048)}\n${text.slice(-2_048)}` : text;
  return EXPLICIT_MEMORY_OPT_OUT_CN_RX.test(bounded) || EXPLICIT_MEMORY_OPT_OUT_EN_RX.test(bounded);
}

/**
 * Drops user prompt sentence segments that explicitly forbid memory persistence or are retracted
 * by an immediately following previous-sentence opt-out remark (preserving earlier and later independent remarks).
 */
export function filterNonOptedOutUserSegments(segments: readonly string[]): string[] {
  if (segments.length === 0) return [];
  const optedOut = new Array<boolean>(segments.length).fill(false);
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    if (hasExplicitMemoryOptOut(seg)) {
      optedOut[i] = true;
      if (i > 0 && PREV_SENTENCE_OPT_OUT_RX.test(seg)) {
        optedOut[i - 1] = true;
      }
    }
  }
  return segments.filter((_, idx) => !optedOut[idx]);
}

/**
 * Fail-closed check rejecting even a partial substring `quote` sliced by a semantic judge
 * out of a sentence the user explicitly forbade persisting.
 */
export function isQuoteOptedOutInUserPrompt(userPrompt: string, quote: string): boolean {
  const trimmedQuote = quote.trim();
  if (!trimmedQuote || !userPrompt) return false;
  if (hasExplicitMemoryOptOut(trimmedQuote)) return true;
  const segments = splitMemCellSegments(userPrompt);
  if (segments.length === 0) return false;
  const optedOut = new Array<boolean>(segments.length).fill(false);
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    if (hasExplicitMemoryOptOut(seg)) {
      optedOut[i] = true;
      if (i > 0 && PREV_SENTENCE_OPT_OUT_RX.test(seg)) {
        optedOut[i - 1] = true;
      }
    }
  }
  if (!optedOut.some(Boolean)) return false;

  const optedOutSpans: Array<readonly [number, number]> = [];
  let cursor = 0;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    const idx = userPrompt.indexOf(seg, cursor);
    if (idx >= 0) {
      if (optedOut[i]) optedOutSpans.push([idx, idx + seg.length]);
      cursor = idx + seg.length;
    } else if (optedOut[i]) {
      return true;
    }
  }

  for (let at = userPrompt.indexOf(trimmedQuote); at >= 0; at = userPrompt.indexOf(trimmedQuote, at + 1)) {
    const end = at + trimmedQuote.length;
    const overlapsOptedOut = optedOutSpans.some(([s, e]) => s < end && e > at);
    if (!overlapsOptedOut) return false;
  }
  return true;
}

function normalizeText(text: string): string {
  return text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").normalize("NFKC").replace(/[\u200B-\u200D\uFEFF]/g, "").toLowerCase().trim();
}

export function initMemoryDistillerSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ingest_watermarks (
      source_kind TEXT NOT NULL,
      source_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      last_content_hash TEXT NOT NULL,
      last_processed_at_ms INTEGER NOT NULL,
      PRIMARY KEY (source_kind, source_id, compartment_id)
    );
    CREATE INDEX IF NOT EXISTS idx_ingest_watermarks_compartment ON ingest_watermarks(compartment_id);
    CREATE TABLE IF NOT EXISTS distiller_retracted_facts (
      compartment_id TEXT NOT NULL,
      source_key TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      retracted_at_ms INTEGER NOT NULL,
      PRIMARY KEY (compartment_id, source_key, content_hash)
    );
    CREATE INDEX IF NOT EXISTS idx_distiller_retracted_compartment ON distiller_retracted_facts(compartment_id);
  `);
  initDerivedArtifactProvenanceSchema(db);
}

export function purgeCompartmentIngestWatermarksInTx(db: DatabaseSync, compartmentId: string): number {
  const valid = CompartmentIdSchema.parse(compartmentId);
  if (db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'distiller_retracted_facts'`).get()) {
    db.prepare(`DELETE FROM distiller_retracted_facts WHERE compartment_id = ?`).run(valid);
  }
  purgeDerivedArtifactSupportEdgesInTx(db, valid);
  return Number(db.prepare(`DELETE FROM ingest_watermarks WHERE compartment_id = ?`).run(valid).changes);
}

function collectSourceKeysForEntry(
  sourceRef: string | null | undefined,
  tags?: readonly string[],
): string[] {
  const keys = new Set<string>();
  if (typeof sourceRef === "string" && sourceRef.trim()) {
    keys.add(sha256Hex(sourceRef.trim()));
  }
  for (const raw of tags ?? []) {
    const t = raw.trim();
    if (t.startsWith("src:turn:") && t.length > "src:turn:".length) {
      const turnPrefix = t.slice("src:turn:".length);
      keys.add(sha256Hex(`turn_tag:${turnPrefix}`));
      keys.add(sha256Hex(`chat_turn:${turnPrefix}`));
    }
  }
  return [...keys];
}

/**
 * Records zero-plaintext SHA-256 non-resurrection tombstones for explicitly deleted memories
 * so re-distilling the same historical turn or note never silently re-creates retracted facts.
 */
export function recordRetractedDistillerSourceFactsInDb(
  db: DatabaseSync,
  entries: readonly Pick<ProjectedMemoryEntry, "compartmentId" | "sourceRef" | "content" | "tags">[],
  nowMs: number,
): number {
  initMemoryDistillerSchema(db);
  const ins = db.prepare(
    `INSERT OR REPLACE INTO distiller_retracted_facts(compartment_id, source_key, content_hash, retracted_at_ms)
     VALUES (?, ?, ?, ?)`,
  );
  let recorded = 0;
  for (const entry of entries) {
    const contentHash = sha256Hex(normalizeText(entry.content));
    const sourceKeys = collectSourceKeysForEntry(entry.sourceRef, entry.tags);
    for (const sk of sourceKeys) {
      ins.run(entry.compartmentId, sk, contentHash, nowMs);
      recorded += 1;
    }
  }
  return recorded;
}

function isFactRetractedForSourceInDb(
  db: DatabaseSync,
  compartmentId: string,
  sourceRef: string,
  content: string,
  tags?: readonly string[],
): boolean {
  const contentHash = sha256Hex(normalizeText(content));
  const candidateKeys = collectSourceKeysForEntry(sourceRef, tags);
  if (sourceRef.startsWith("chat_turn:")) {
    const rawId = sourceRef.slice("chat_turn:".length);
    candidateKeys.push(sha256Hex(`turn_tag:${rawId.slice(0, 52)}`));
  }
  if (candidateKeys.length === 0) return false;
  const stmt = db.prepare(
    `SELECT 1 FROM distiller_retracted_facts WHERE compartment_id = ? AND source_key = ? AND content_hash = ? LIMIT 1`,
  );
  return candidateKeys.some((sk) => stmt.get(compartmentId, sk, contentHash) !== undefined);
}

/** Shared bilingual commitment detector (`我来跟进` / `对方跟进`) reused by post-turn heuristic fallback. */
export function hasCommitmentSignal(text: string): boolean {
  return OWED_TO_ME_RX.test(text) || OWED_BY_ME_RX.test(text);
}

/** Returns the earliest character index of a commitment cue in `text`, or `-1`. */
export function findCommitmentSignalIndex(text: string): number {
  const m1 = OWED_TO_ME_RX.exec(text);
  const m2 = OWED_BY_ME_RX.exec(text);
  if (m1 && m2) return Math.min(m1.index, m2.index);
  return m1 ? m1.index : m2 ? m2.index : -1;
}

/** Splits source text into trimmed non-empty sentence/line segments cleanly (keeping closing quotes/brackets attached). */
export function splitMemCellSegments(text: string): string[] {
  return text
    .split(/\r?\n+/)
    .flatMap((line) => line.split(/(?<=[。！？!?][”"」』）)]*)(?![”"」』）)])\s*/))
    .map((seg) => seg.trimStart().replace(BULLET_PREFIX_RX, "").trim())
    .filter((seg) => seg.length > 0);
}

/** SimpleMem 0-LLM entropy filter: skips trivial fillers, emoji-only text, and < 8-char remarks without signals. */
export function isLowEntropyChitchat(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || !HAS_WORD_OR_NUM_RX.test(trimmed)) return true;
  const compact = trimmed.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  if (!compact || LOW_ENTROPY_FILLERS.has(compact)) return true;
  return Array.from(compact).length < 8 && !SIGNAL_CUE_RX.test(trimmed);
}

function sha256Hex(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function extractNumbers(text: string): string[] {
  const matches = normalizeText(text).match(NUMBER_TOKEN_RX) ?? [];
  return [...new Set(matches.map((m) => m.replace(/,/g, "")))].sort();
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function extractTopicTokens(text: string): Set<string> {
  return new Set(tokenizeBilingualWords(text, { unique: true }).filter((t) => !PURE_NUMBER_RX.test(t)));
}

interface PreparedConflictItem {
  id: string;
  normTitle: string;
  tokens: Set<string>;
  titleTokens: Set<string>;
  nums: string[];
  hasNeg: boolean;
  actorTag: string | null;
}

const inFlightDistillLocks = new WeakMap<DatabaseSync, Map<string, Promise<void>>>();

async function withDistillSourceLock<T>(db: DatabaseSync, key: string, fn: () => Promise<T>): Promise<T> {
  let locks = inFlightDistillLocks.get(db);
  if (!locks) {
    locks = new Map();
    inFlightDistillLocks.set(db, locks);
  }
  const prev = locks.get(key);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = prev ? prev.then(() => gate) : gate;
  locks.set(key, tail);
  if (prev) await prev;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(key) === tail) locks.delete(key);
  }
}

function yieldImmediate(): Promise<void> {
  return new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

function boundConflictContent(content: string, maxChars: number): string {
  if (!Number.isFinite(maxChars) || content.length <= maxChars) return content;
  const headLen = Math.floor(maxChars / 3);
  const tailLen = Math.floor(maxChars / 3);
  const midLen = maxChars - headLen - tailLen;
  const head = content.slice(0, headLen);
  const tail = content.slice(content.length - tailLen);
  const middle = content.slice(headLen, content.length - tailLen);
  const numIdx = middle.search(NUMBER_SIGNAL_RX);
  const negIdx = middle.search(NEGATION_POLARITY_RX);
  const sigIdx = numIdx >= 0 && negIdx >= 0 ? Math.min(numIdx, negIdx) : numIdx >= 0 ? numIdx : negIdx;
  const midSlice =
    sigIdx >= 0
      ? middle.slice(Math.max(0, Math.min(sigIdx - Math.floor(midLen / 3), middle.length - midLen)), Math.max(0, Math.min(sigIdx - Math.floor(midLen / 3), middle.length - midLen)) + midLen)
      : middle.slice(0, midLen);
  return `${head}\n${midSlice}\n${tail}`;
}

function prepareConflictItem(
  id: string,
  title: string,
  content: string,
  maxContentChars: number,
  tags?: readonly string[],
): PreparedConflictItem {
  const boundedContent = boundConflictContent(content, maxContentChars);
  const full = `${title} ${boundedContent}`;
  return {
    id,
    normTitle: normalizeText(title),
    tokens: extractTopicTokens(full),
    titleTokens: extractTopicTokens(title),
    nums: extractNumbers(full),
    hasNeg: NEGATION_POLARITY_RX.test(normalizeText(full)),
    actorTag: extractSpeakerActorTag(tags),
  };
}

function detectPreparedFactConflict(
  existing: PreparedConflictItem,
  candidate: PreparedConflictItem,
): { topicKey: string; reason: string } | null {
  if (existing.actorTag !== null && candidate.actorTag !== null && existing.actorTag !== candidate.actorTag) {
    return null;
  }
  const sharedTokens: string[] = [];
  for (const tok of candidate.tokens) {
    if (existing.tokens.has(tok)) sharedTokens.push(tok);
  }
  if (sharedTokens.length === 0) return null;
  sharedTokens.sort();

  let titleOverlap = 0;
  for (const tok of candidate.titleTokens) {
    if (existing.titleTokens.has(tok)) { titleOverlap += 1; break; }
  }
  const normTitleMatch = existing.normTitle === candidate.normTitle;
  if (!normTitleMatch && sharedTokens.length < 2 && titleOverlap < 1) return null;

  const topicKey = sharedTokens.slice(0, 4).join("_") || existing.normTitle.slice(0, 64);
  if (existing.nums.length > 0 && candidate.nums.length > 0 && !sameStringArray(existing.nums, candidate.nums)) {
    return {
      topicKey,
      reason: `Numeric discrepancy on shared topic (${sharedTokens.slice(0, 3).join(", ")}): [${existing.nums.join(", ")}] vs [${candidate.nums.join(", ")}]`,
    };
  }
  if (existing.hasNeg !== candidate.hasNeg && (sharedTokens.length >= 2 || normTitleMatch)) {
    return {
      topicKey,
      reason: `Negation polarity contradiction on shared topic (${sharedTokens.slice(0, 3).join(", ")})`,
    };
  }
  return null;
}

function deriveFactTitle(segment: string, fallbackTitle?: string): string {
  const colonIdx = segment.search(/[:：]/);
  if (colonIdx > 1 && colonIdx <= 40) {
    const head = segment.slice(0, colonIdx).trim();
    if (head.length >= 2) return head.slice(0, 120);
  }
  if (fallbackTitle && fallbackTitle.trim().length >= 2) return fallbackTitle.trim().slice(0, 120);
  const clean = segment.replace(/\s+/g, " ").trim();
  return Array.from(clean).slice(0, 42).join("").trim() || "Distilled memory";
}

export function extractCommitmentsFromSegment(segment: string): DistilledCommitmentDraft[] {
  const results: DistilledCommitmentDraft[] = [];
  const clauses = segment.split(/[；;。\n]+/).map((c) => c.trim()).filter((c) => c.length >= 4);
  for (const clause of clauses) {
    const subClauses = clause.split(/[，,]+/).map((s) => s.trim()).filter((s) => s.length >= 4);
    const units =
      subClauses.length > 1 && subClauses.some((s) => OWED_TO_ME_RX.test(s)) && subClauses.some((s) => OWED_BY_ME_RX.test(s))
        ? subClauses
        : [clause];
    for (const unit of units) {
      let direction: CommitmentDirection | null = null;
      if (/对方跟进/.test(unit)) direction = "owed_to_me";
      else if (/我来跟进/.test(unit)) direction = "owed_by_me";
      else if (OWED_TO_ME_RX.test(unit)) direction = "owed_to_me";
      else if (OWED_BY_ME_RX.test(unit)) direction = "owed_by_me";
      if (!direction) continue;
      const title = unit.replace(/[（(]\s*(?:我来跟进|对方跟进)\s*[）)]/g, "").replace(/\s+/g, " ").trim().slice(0, 200);
      if (title.length >= 3) results.push({ title, direction, description: segment.slice(0, 600) });
    }
  }
  return results;
}

function extractMemCellsDeterministic(item: MemCellSourceItem, maxFacts: number): MemCellExtractionOutput {
  const nonOptedOut = filterNonOptedOutUserSegments(splitMemCellSegments(item.text));
  if (nonOptedOut.length === 0 && hasExplicitMemoryOptOut(item.text)) {
    return { facts: [], commitments: [] };
  }
  const rawSegments = nonOptedOut.filter((seg) => !isLowEntropyChitchat(seg));
  const segments = rawSegments.length > 0 ? rawSegments : [item.text.trim()];
  const seenNorm = new Set<string>();
  const facts: DistilledFactDraft[] = [];
  const commitments: DistilledCommitmentDraft[] = [];

  for (const seg of segments) {
    if (facts.length >= maxFacts) break;
    const norm = normalizeText(seg);
    if (!norm || seenNorm.has(norm)) continue;
    seenNorm.add(norm);
    commitments.push(...extractCommitmentsFromSegment(seg));
    facts.push({
      title: deriveFactTitle(seg, item.title),
      content: seg.slice(0, 4000),
      evidenceQuote: seg.slice(0, 1000),
      layer: PREFERENCE_HINT_RX.test(seg) ? "L1" : "L2",
      confidence: 0.72,
      tags: [...new Set([...(item.tags ?? []), `src:${item.sourceKind}`])].slice(0, 16),
      validFromMs: item.createdAtMs,
    });
  }
  return { facts, commitments };
}

function loadActiveCompartmentHeads(memDb: DatabaseSync, compartmentId: string, spaceId: string | null, limit = 200): ProjectedMemoryEntry[] {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const sql =
    spaceId !== null
      ? `SELECT * FROM memory_entries WHERE compartment_id = ? AND (space_id = ? OR space_id IS NULL) AND is_head = 1 AND superseded_at IS NULL AND lifecycle_state = 'active' ORDER BY recorded_at DESC LIMIT ?`
      : `SELECT * FROM memory_entries WHERE compartment_id = ? AND is_head = 1 AND superseded_at IS NULL AND lifecycle_state = 'active' ORDER BY recorded_at DESC LIMIT ?`;
  const rows = (spaceId !== null ? memDb.prepare(sql).all(compartmentId, spaceId, safeLimit) : memDb.prepare(sql).all(compartmentId, safeLimit)) as unknown as MemoryEntryRow[];
  return rows.map(mapMemoryEntryRow);
}

function sourceFactKey(title: string, content: string, tags?: readonly string[]): string {
  return JSON.stringify([normalizeText(title), normalizeText(content), extractMemoryTargetRefKeys(tags).sort()]);
}

function loadExistingSourceRefFactKeys(
  memDb: DatabaseSync,
  compartmentId: string,
  spaceId: string | null,
  sourceRef: string,
): Set<string> {
  const sql =
    spaceId !== null
      ? `SELECT title, content, tags_json FROM memory_entries WHERE compartment_id = ? AND space_id = ? AND source_ref = ? AND is_head = 1 AND superseded_at IS NULL AND lifecycle_state = 'active'`
      : `SELECT title, content, tags_json FROM memory_entries WHERE compartment_id = ? AND space_id IS NULL AND source_ref = ? AND is_head = 1 AND superseded_at IS NULL AND lifecycle_state = 'active'`;
  const rows = (spaceId !== null
    ? memDb.prepare(sql).all(compartmentId, spaceId, sourceRef)
    : memDb.prepare(sql).all(compartmentId, sourceRef)) as Array<{ title: string; content: string; tags_json: string }>;
  return new Set(rows.map((r) => sourceFactKey(r.title, r.content, JSON.parse(r.tags_json))));
}

function insertConflictCandidateIfAbsent(
  memDb: DatabaseSync,
  p: { compartmentId: string; spaceId: string | null; entryAId: string; entryBId: string; topicKey: string; reason: string; nowMs: number },
): string | null {
  const dup = memDb
    .prepare(`SELECT id FROM memory_conflict_candidates WHERE status = 'pending' AND ((entry_a_id = ? AND entry_b_id = ?) OR (entry_a_id = ? AND entry_b_id = ?))`)
    .get(p.entryAId, p.entryBId, p.entryBId, p.entryAId) as { id: string } | undefined;
  if (dup) return null;
  const id = `mcf_${crypto.randomUUID().slice(0, 12)}`;
  memDb
    .prepare(`INSERT INTO memory_conflict_candidates(id, compartment_id, space_id, entry_a_id, entry_b_id, topic_key, reason, status, created_at_ms, resolved_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)`)
    .run(id, p.compartmentId, p.spaceId, p.entryAId, p.entryBId, p.topicKey.slice(0, 160), p.reason.slice(0, 500), p.nowMs);
  return id;
}

export async function distillMemCells(
  deps: MemCellDistillerDeps,
  rawInput: Omit<MemCellDistillInput, "maxItems"> & { maxItems?: number },
): Promise<MemCellDistillResult> {
  initMemoryDistillerSchema(deps.db);
  const input = MemCellDistillInputSchema.parse(rawInput);
  const now = deps.nowMs?.() ?? Date.now();
  const memDb = deps.memoryStore.getDatabase();
  const strictCmpSet = deps.strictCompartmentIds?.length ? new Set(deps.strictCompartmentIds) : undefined;

  let processedItems = 0;
  let deduplicatedCount = 0;
  let skippedLowEntropyCount = 0;
  let skippedSecretCount = 0;
  let skippedSuppressedCount = 0;
  const createdMemoryIds: string[] = [];
  const conflictCandidateIds: string[] = [];
  const proposedCommitments: MemCellDistillResult["proposedCommitments"] = [];

  const getWmStmt = deps.db.prepare(`SELECT last_content_hash FROM ingest_watermarks WHERE source_kind = ? AND source_id = ? AND compartment_id = ?`);
  const upsertWmStmt = deps.db.prepare(
    `INSERT INTO ingest_watermarks(source_kind, source_id, compartment_id, last_content_hash, last_processed_at_ms) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(source_kind, source_id, compartment_id) DO UPDATE SET last_content_hash = excluded.last_content_hash, last_processed_at_ms = excluded.last_processed_at_ms`,
  );

  const isCancelled = (): boolean => Boolean(deps.shouldContinue && !deps.shouldContinue());
  let aborted = false;

  for (const item of input.items.slice(0, input.maxItems)) {
    if (aborted || isCancelled()) break;
    processedItems += 1;
    const compartmentId = item.compartmentId;
    const spaceId = item.spaceId ?? input.spaceId ?? null;
    const scope = spaceId ? "space" : "global";
    const fullText = item.title ? `${item.title}\n${item.text}` : item.text;

    if (deps.scanSecret && !deps.scanSecret(fullText).clean) {
      skippedSecretCount += 1;
      continue;
    }
    const bypassLowEntropy = Boolean(deps.extractWithModel && deps.semanticEvidenceValidated === true);
    if (!bypassLowEntropy && isLowEntropyChitchat(item.text) && (!item.title || isLowEntropyChitchat(item.title))) {
      skippedLowEntropyCount += 1;
      continue;
    }
    const contentHash = sha256Hex(fullText);
    const lockKey = `${item.sourceKind}\0${item.sourceId}\0${compartmentId}`;

    await withDistillSourceLock(deps.db, lockKey, async () => {
      if (isCancelled()) { aborted = true; return; }
      const wmRow = getWmStmt.get(item.sourceKind, item.sourceId, compartmentId) as { last_content_hash: string } | undefined;
      if (wmRow?.last_content_hash === contentHash) {
        deduplicatedCount += 1;
        return;
      }
      if (
        findMatchingSuppression(memDb, {
          compartmentId, scope, spaceId, conversationId: item.conversationId ?? null, botId: null,
          provenance: "inferred", title: item.title ?? "", content: item.text, evidenceQuote: item.text.slice(0, 1000), tags: item.tags ?? [],
        }, strictCmpSet) !== null
      ) {
        skippedSuppressedCount += 1;
        return;
      }

      const maxFactsPerItem = deps.maxFactsPerItem !== undefined ? Math.max(1, Math.floor(deps.maxFactsPerItem)) : Number.POSITIVE_INFINITY;
      const maxCommitmentsPerItem = deps.maxCommitmentsPerItem !== undefined ? Math.max(0, Math.floor(deps.maxCommitmentsPerItem)) : Number.POSITIVE_INFINITY;
      const maxConflictsPerItem = deps.maxConflictsPerItem !== undefined ? Math.max(0, Math.floor(deps.maxConflictsPerItem)) : Number.POSITIVE_INFINITY;
      const maxConflictsPerFact = deps.maxConflictsPerFact !== undefined ? Math.max(0, Math.floor(deps.maxConflictsPerFact)) : Number.POSITIVE_INFINITY;
      const maxConflictHeadScan = deps.maxConflictHeadScan !== undefined ? Math.max(0, Math.min(200, Math.floor(deps.maxConflictHeadScan))) : 200;
      const conflictHeadMaxChars =
        deps.conflictHeadMaxChars !== undefined ? Math.max(120, Math.min(16_000, Math.floor(deps.conflictHeadMaxChars))) : Number.POSITIVE_INFINITY;

      const extracted = deps.extractWithModel ? await deps.extractWithModel(item) : extractMemCellsDeterministic(item, maxFactsPerItem);
      if (isCancelled()) { aborted = true; return; }

      const sourceRef = `${item.sourceKind}:${item.sourceId}`;
      const existingSourceFactKeys = loadExistingSourceRefFactKeys(memDb, compartmentId, spaceId, sourceRef);
      const priorHeads = maxConflictHeadScan > 0 ? loadActiveCompartmentHeads(memDb, compartmentId, spaceId, maxConflictHeadScan) : [];
      const preparedPriorHeads: PreparedConflictItem[] = [];
      for (let hi = 0; hi < priorHeads.length; hi++) {
        if (deps.yieldBetweenFacts && hi > 0 && hi % 4 === 0) {
          await yieldImmediate();
          if (isCancelled()) { aborted = true; return; }
        }
        const h = priorHeads[hi]!;
        if (deps.skipSiblingConflicts && h.sourceRef === sourceRef) continue;
        if (areDisjointSpeakerActors(h.tags, item.tags)) continue;
        preparedPriorHeads.push(prepareConflictItem(h.id, h.title, h.content, conflictHeadMaxChars, h.tags));
      }
      let itemConflictCount = 0;
      const itemCreatedSupportRefs: DerivedMemorySupportRef[] = [];

      const boundedFacts = Number.isFinite(maxFactsPerItem) ? extracted.facts.slice(0, maxFactsPerItem) : extracted.facts;
      for (let fi = 0; fi < boundedFacts.length; fi++) {
        const draft = boundedFacts[fi]!;
        if (deps.yieldBetweenFacts && fi > 0) await yieldImmediate();
        if (isCancelled()) { aborted = true; return; }

        const title = draft.title.trim().slice(0, 200);
        const content = draft.content.trim().slice(0, 16_000);
        const evidenceQuote = draft.evidenceQuote.trim().slice(0, 1500);
        if (!title || !content || !evidenceQuote) continue;
        const factKey = sourceFactKey(title, content, draft.tags ?? item.tags);
        if (existingSourceFactKeys.has(factKey)) continue;
        if (isFactRetractedForSourceInDb(deps.db, compartmentId, sourceRef, content, draft.tags ?? item.tags)) {
          skippedSuppressedCount += 1;
          continue;
        }
        if (deps.scanSecret && !deps.scanSecret(`${title}\n${content}\n${evidenceQuote}`).clean) {
          skippedSecretCount += 1;
          continue;
        }
        if (
          findMatchingSuppression(memDb, {
            compartmentId, scope, spaceId, conversationId: item.conversationId ?? null, botId: null,
            provenance: "inferred", title, content, evidenceQuote, tags: draft.tags ?? item.tags ?? [],
          }, strictCmpSet) !== null
        ) {
          skippedSuppressedCount += 1;
          continue;
        }

        const created = deps.memoryStore.upsertEntry({
          compartmentId, scope, spaceId, conversationId: item.conversationId ?? null,
          layer: draft.layer === "L1" ? "L1" : "L2",
          title, content,
          validFromMs: draft.validFromMs ?? item.createdAtMs ?? now,
          ...(draft.validToMs !== undefined ? { validToMs: draft.validToMs } : {}),
          recordedAtMs: now,
          provenance: "inferred",
          worldScope: "real",
          evidenceQuote, sourceRef,
          confidence: Math.min(0.95, Math.max(0.1, draft.confidence ?? 0.72)),
          pinned: false,
          tags: draft.tags ?? item.tags ?? [],
        });
        existingSourceFactKeys.add(factKey);
        createdMemoryIds.push(created.id);
        itemCreatedSupportRefs.push({
          id: created.id,
          lineageId: created.lineageId,
          compartmentId: created.compartmentId,
        });

        const needCandPrepare =
          (preparedPriorHeads.length > 0 && itemConflictCount < maxConflictsPerItem && maxConflictsPerFact > 0) || !deps.skipSiblingConflicts;
        if (needCandPrepare) {
          const preparedCand = prepareConflictItem(created.id, created.title, created.content, conflictHeadMaxChars, created.tags);
          if (preparedPriorHeads.length > 0 && itemConflictCount < maxConflictsPerItem && maxConflictsPerFact > 0) {
            let factConflicts = 0;
            for (const prev of preparedPriorHeads) {
              if (itemConflictCount >= maxConflictsPerItem || factConflicts >= maxConflictsPerFact) break;
              const conflict = detectPreparedFactConflict(prev, preparedCand);
              if (!conflict) continue;
              const cid = insertConflictCandidateIfAbsent(memDb, {
                compartmentId, spaceId, entryAId: prev.id, entryBId: created.id, topicKey: conflict.topicKey, reason: conflict.reason, nowMs: now,
              });
              if (cid) {
                conflictCandidateIds.push(cid);
                itemConflictCount += 1;
                factConflicts += 1;
              }
            }
          }
          if (!deps.skipSiblingConflicts) preparedPriorHeads.unshift(preparedCand);
        }
      }

      if (isCancelled()) { aborted = true; return; }
      const commitmentSpaceId =
        spaceId && spaceId !== PERSONAL_KNOWLEDGE_SPACE_ID ? spaceId : (deps.fallbackCommitmentSpaceId ?? null);
      if (deps.commitmentStore && commitmentSpaceId && extracted.commitments && extracted.commitments.length > 0 && maxCommitmentsPerItem > 0) {
        const seenKeys = new Set(
          deps.commitmentStore.listCommitments({ spaceId: commitmentSpaceId, openOnly: true }).map((c) => `${c.direction}:${normalizeText(c.title)}`),
        );
        let itemCommitmentCount = 0;
        for (const draft of extracted.commitments) {
          if (itemCommitmentCount >= maxCommitmentsPerItem) break;
          if (isCancelled()) { aborted = true; return; }
          const cleanTitle = draft.title.trim().slice(0, 240);
          if (cleanTitle.length < 3) continue;
          if (deps.scanSecret && !deps.scanSecret(`${cleanTitle}\n${draft.description ?? ""}`).clean) {
            skippedSecretCount += 1;
            continue;
          }
          const key = `${draft.direction}:${normalizeText(cleanTitle)}`;
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);

          const createdCmt = deps.commitmentStore.createCommitment({
            spaceId: commitmentSpaceId, compartmentId,
            direction: draft.direction,
            posture: draft.direction === "owed_by_me" ? "drive" : "watch",
            status: "proposed",
            title: cleanTitle, counterparty: draft.counterparty, description: draft.description, dueAtMs: draft.dueAtMs, sourceRef, nowMs: now,
          });
          if (itemCreatedSupportRefs.length > 0) {
            addArtifactMemorySupportEdgesInDb(deps.db, {
              artifactKind: "proposed_commitment",
              artifactId: createdCmt.id,
              artifactSpaceId: createdCmt.spaceId,
              artifactCompartmentId: createdCmt.compartmentId,
              supportingEntries: itemCreatedSupportRefs,
              nowMs: now,
            });
          }
          itemCommitmentCount += 1;
          proposedCommitments.push({
            id: createdCmt.id, title: createdCmt.title, direction: createdCmt.direction,
            directionLabel: COMMITMENT_DIRECTION_LABELS[createdCmt.direction], status: "proposed", spaceId: createdCmt.spaceId,
          });
        }
      }

      if (isCancelled()) { aborted = true; return; }
      upsertWmStmt.run(item.sourceKind, item.sourceId, compartmentId, contentHash, now);
    });
  }

  return MemCellDistillResultSchema.parse({
    processedItems, createdMemoryIds, deduplicatedCount, skippedLowEntropyCount,
    skippedSecretCount, skippedSuppressedCount, conflictCandidateIds, proposedCommitments,
  });
}
