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
  findMatchingSuppression,
  mapMemoryEntryRow,
  type MemoryEntryRow,
  type MemoryProjectionStore,
  type ProjectedMemoryEntry,
} from "../../memory/src/index.ts";
import { tokenizeBilingualWords } from "./bilingual-tokens.ts";
import type { CommitmentStore } from "./commitments.ts";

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
  `);
}

export function purgeCompartmentIngestWatermarksInTx(db: DatabaseSync, compartmentId: string): number {
  const valid = CompartmentIdSchema.parse(compartmentId);
  return Number(db.prepare(`DELETE FROM ingest_watermarks WHERE compartment_id = ?`).run(valid).changes);
}

/** Shared bilingual commitment detector (`我来跟进` / `对方跟进`) reused by post-turn distillation. */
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

/** Splits source text into trimmed non-empty sentence/line segments cleanly. */
export function splitMemCellSegments(text: string): string[] {
  return text
    .split(/\r?\n+/)
    .flatMap((line) => line.split(/(?<=[。！？!?])\s*/))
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

function prepareConflictItem(id: string, title: string, content: string, maxContentChars: number): PreparedConflictItem {
  const boundedContent = boundConflictContent(content, maxContentChars);
  const full = `${title} ${boundedContent}`;
  return {
    id,
    normTitle: normalizeText(title),
    tokens: extractTopicTokens(full),
    titleTokens: extractTopicTokens(title),
    nums: extractNumbers(full),
    hasNeg: NEGATION_POLARITY_RX.test(normalizeText(full)),
  };
}

function detectPreparedFactConflict(
  existing: PreparedConflictItem,
  candidate: PreparedConflictItem,
): { topicKey: string; reason: string } | null {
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

function extractCommitmentsFromSegment(segment: string): DistilledCommitmentDraft[] {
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
  const rawSegments = splitMemCellSegments(item.text).filter((seg) => !isLowEntropyChitchat(seg));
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

function loadExistingSourceRefFactKeys(
  memDb: DatabaseSync,
  compartmentId: string,
  spaceId: string | null,
  sourceRef: string,
): Set<string> {
  const sql =
    spaceId !== null
      ? `SELECT title, content FROM memory_entries WHERE compartment_id = ? AND space_id = ? AND source_ref = ? AND is_head = 1 AND superseded_at IS NULL AND lifecycle_state = 'active'`
      : `SELECT title, content FROM memory_entries WHERE compartment_id = ? AND space_id IS NULL AND source_ref = ? AND is_head = 1 AND superseded_at IS NULL AND lifecycle_state = 'active'`;
  const rows = (spaceId !== null
    ? memDb.prepare(sql).all(compartmentId, spaceId, sourceRef)
    : memDb.prepare(sql).all(compartmentId, sourceRef)) as Array<{ title: string; content: string }>;
  return new Set(rows.map((r) => `${normalizeText(r.title)}\0${normalizeText(r.content)}`));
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
    if (isLowEntropyChitchat(item.text) && (!item.title || isLowEntropyChitchat(item.title))) {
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
        preparedPriorHeads.push(prepareConflictItem(h.id, h.title, h.content, conflictHeadMaxChars));
      }
      let itemConflictCount = 0;

      const boundedFacts = Number.isFinite(maxFactsPerItem) ? extracted.facts.slice(0, maxFactsPerItem) : extracted.facts;
      for (let fi = 0; fi < boundedFacts.length; fi++) {
        const draft = boundedFacts[fi]!;
        if (deps.yieldBetweenFacts && fi > 0) await yieldImmediate();
        if (isCancelled()) { aborted = true; return; }

        const title = draft.title.trim().slice(0, 200);
        const content = draft.content.trim().slice(0, 16_000);
        const evidenceQuote = draft.evidenceQuote.trim().slice(0, 1500);
        if (!title || !content || !evidenceQuote) continue;
        const factKey = `${normalizeText(title)}\0${normalizeText(content)}`;
        if (existingSourceFactKeys.has(factKey)) continue;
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

        const needCandPrepare =
          (preparedPriorHeads.length > 0 && itemConflictCount < maxConflictsPerItem && maxConflictsPerFact > 0) || !deps.skipSiblingConflicts;
        if (needCandPrepare) {
          const preparedCand = prepareConflictItem(created.id, created.title, created.content, conflictHeadMaxChars);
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
