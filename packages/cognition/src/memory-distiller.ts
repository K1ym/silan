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
const NEGATION_POLARITY_RX =
  /(?:^|[\s,.;:!?])(?:never|not|no|cannot|can't|don't|do\s+not|forbid|forbidden|disable|disabled|prohibit|banned|reject|rejected)\b|(?:绝不|严禁|禁止|不可|不得|不要|不能|不允许|关闭|取消|否定|拒绝|不再)/i;
const SIGNAL_CUE_RX =
  /(?:\d|我来跟进|对方跟进|我会|我要|待确认|决定|确定|采用|禁止|取消|改为|报价|预算|元|美元|\$|€|£|¥|follow\s+up|waiting\s+on|need\s+to|will\s+send|decided|confirmed|budget|deadline)/i;
const OWED_TO_ME_RX =
  /(?:对方跟进|等[^\s，。,.!?！？]{1,18}(?:回复|发|寄|确认|提供|反馈|报价|送)|让[^\s，。,.!?！？]{1,18}(?:寄|发|确认|提供|跟进|安排)|待[^\s，。,.!?！？]{1,14}(?:回复|确认|寄)|waiting\s+on\s+[^,.!?]{1,40}\s+to\b|waiting\s+for\s+[^,.!?]{1,40}\s+to\b|expecting\s+[^,.!?]{1,40}\s+from\b|owed[_\s]+to[_\s]+me)/i;
const OWED_BY_ME_RX =
  /(?:我来跟进|我会|我要|我需要|我得|记得(?:发|给|找|确认|联系|寄|回)|(?:周一|周二|周三|周四|周五|周六|周日|明天|后天|下周|月底)前(?:发|找|给|确认|提交|完成|联系|寄)|need\s+to\s+(?:send|follow\s+up|confirm|reply|deliver|share|check|prepare)|i\s+will\s+(?:send|follow\s+up|confirm|check|deliver|prepare|contact)|i'll\s+(?:send|follow\s+up|confirm|check)|follow\s+up\s+with|owed[_\s]+by[_\s]+me)/i;
const PREFERENCE_HINT_RX = /(?:偏好|习惯|喜欢|常用|不要用|prefer|preference|always\s+use|avoid\s+using)/i;
const BULLET_PREFIX_RX = /^\s*(?:[-*•·]|\d+[.)、])\s*/;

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

function detectFactConflict(
  existing: ProjectedMemoryEntry,
  candidateTitle: string,
  candidateContent: string,
): { topicKey: string; reason: string } | null {
  const existingFull = `${existing.title} ${existing.content}`;
  const candidateFull = `${candidateTitle} ${candidateContent}`;
  const existingTokens = extractTopicTokens(existingFull);
  const candidateTokens = extractTopicTokens(candidateFull);
  const sharedTokens = [...candidateTokens].filter((t) => existingTokens.has(t)).sort();
  if (sharedTokens.length === 0) return null;

  const existingTitleTokens = extractTopicTokens(existing.title);
  const candidateTitleTokens = extractTopicTokens(candidateTitle);
  const titleOverlap = [...candidateTitleTokens].filter((t) => existingTitleTokens.has(t)).length;
  const normTitleMatch = normalizeText(existing.title) === normalizeText(candidateTitle);
  if (!normTitleMatch && sharedTokens.length < 2 && titleOverlap < 1) return null;

  const topicKey = sharedTokens.slice(0, 4).join("_") || normalizeText(existing.title).slice(0, 64);
  const numsA = extractNumbers(existingFull);
  const numsB = extractNumbers(candidateFull);
  if (numsA.length > 0 && numsB.length > 0 && !sameStringArray(numsA, numsB)) {
    return {
      topicKey,
      reason: `Numeric discrepancy on shared topic (${sharedTokens.slice(0, 3).join(", ")}): [${numsA.join(", ")}] vs [${numsB.join(", ")}]`,
    };
  }
  const negA = NEGATION_POLARITY_RX.test(normalizeText(existingFull));
  const negB = NEGATION_POLARITY_RX.test(normalizeText(candidateFull));
  if (negA !== negB && (sharedTokens.length >= 2 || normTitleMatch)) {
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

function extractMemCellsDeterministic(item: MemCellSourceItem): MemCellExtractionOutput {
  const rawSegments = item.text
    .split(/\r?\n+/)
    .flatMap((line) => line.split(/(?<=[。！？!?])\s*/))
    .map((seg) => seg.replace(BULLET_PREFIX_RX, "").trim())
    .filter((seg) => seg.length > 0 && !isLowEntropyChitchat(seg));
  const segments = rawSegments.length > 0 ? rawSegments : [item.text.trim()];
  const seenNorm = new Set<string>();
  const facts: DistilledFactDraft[] = [];
  const commitments: DistilledCommitmentDraft[] = [];

  for (const seg of segments) {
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

function loadActiveCompartmentHeads(memDb: DatabaseSync, compartmentId: string, spaceId: string | null): ProjectedMemoryEntry[] {
  const sql =
    spaceId !== null
      ? `SELECT * FROM memory_entries WHERE compartment_id = ? AND (space_id = ? OR space_id IS NULL) AND is_head = 1 AND superseded_at IS NULL AND lifecycle_state = 'active' ORDER BY recorded_at DESC LIMIT 200`
      : `SELECT * FROM memory_entries WHERE compartment_id = ? AND is_head = 1 AND superseded_at IS NULL AND lifecycle_state = 'active' ORDER BY recorded_at DESC LIMIT 200`;
  const rows = (spaceId !== null ? memDb.prepare(sql).all(compartmentId, spaceId) : memDb.prepare(sql).all(compartmentId)) as unknown as MemoryEntryRow[];
  return rows.map(mapMemoryEntryRow);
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

  for (const item of input.items.slice(0, input.maxItems)) {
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
    const wmRow = getWmStmt.get(item.sourceKind, item.sourceId, compartmentId) as { last_content_hash: string } | undefined;
    if (wmRow?.last_content_hash === contentHash) {
      deduplicatedCount += 1;
      continue;
    }
    if (
      findMatchingSuppression(memDb, {
        compartmentId, scope, spaceId, conversationId: item.conversationId ?? null, botId: null,
        provenance: "inferred", title: item.title ?? "", content: item.text, evidenceQuote: item.text.slice(0, 1000), tags: item.tags ?? [],
      }, strictCmpSet) !== null
    ) {
      skippedSuppressedCount += 1;
      continue;
    }

    const extracted = deps.extractWithModel ? await deps.extractWithModel(item) : extractMemCellsDeterministic(item);
    const existingHeads = loadActiveCompartmentHeads(memDb, compartmentId, spaceId);
    const sourceRef = `${item.sourceKind}:${item.sourceId}`;

    for (const draft of extracted.facts) {
      const title = draft.title.trim().slice(0, 200);
      const content = draft.content.trim().slice(0, 16_000);
      const evidenceQuote = draft.evidenceQuote.trim().slice(0, 1500);
      if (!title || !content || !evidenceQuote) continue;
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
        recordedAtMs: now,
        provenance: "inferred",
        worldScope: "real",
        evidenceQuote, sourceRef,
        confidence: Math.min(0.95, Math.max(0.1, draft.confidence ?? 0.72)),
        pinned: false,
        tags: draft.tags ?? item.tags ?? [],
      });
      createdMemoryIds.push(created.id);

      for (const prev of existingHeads) {
        const conflict = detectFactConflict(prev, created.title, created.content);
        if (!conflict) continue;
        const cid = insertConflictCandidateIfAbsent(memDb, {
          compartmentId, spaceId, entryAId: prev.id, entryBId: created.id, topicKey: conflict.topicKey, reason: conflict.reason, nowMs: now,
        });
        if (cid) conflictCandidateIds.push(cid);
      }
      existingHeads.unshift(created);
    }

    const commitmentSpaceId =
      spaceId && spaceId !== PERSONAL_KNOWLEDGE_SPACE_ID ? spaceId : (deps.fallbackCommitmentSpaceId ?? null);
    if (deps.commitmentStore && commitmentSpaceId && extracted.commitments && extracted.commitments.length > 0) {
      const seenKeys = new Set(
        deps.commitmentStore.listCommitments({ spaceId: commitmentSpaceId, openOnly: true }).map((c) => `${c.direction}:${normalizeText(c.title)}`),
      );
      for (const draft of extracted.commitments) {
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
        proposedCommitments.push({
          id: createdCmt.id, title: createdCmt.title, direction: createdCmt.direction,
          directionLabel: COMMITMENT_DIRECTION_LABELS[createdCmt.direction], status: "proposed", spaceId: createdCmt.spaceId,
        });
      }
    }

    upsertWmStmt.run(item.sourceKind, item.sourceId, compartmentId, contentHash, now);
  }

  return MemCellDistillResultSchema.parse({
    processedItems, createdMemoryIds, deduplicatedCount, skippedLowEntropyCount,
    skippedSecretCount, skippedSuppressedCount, conflictCandidateIds, proposedCommitments,
  });
}
