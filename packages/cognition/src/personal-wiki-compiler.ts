import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  CompartmentIdSchema, IdSchema, PERSONAL_KNOWLEDGE_COMPARTMENT_ID, PERSONAL_KNOWLEDGE_SPACE_ID,
  WIKI_COMPILED_SOURCE_REF_PREFIX, WikiCompileBatchSummarySchema, WikiCompileInputSchema,
  WikiCompileResultSchema, WikiLintReportSchema, WikiUndoResultSchema,
  type BackgroundCognitionBudgetPolicy, type BackgroundCognitionHarnessSecuritySpec,
  type BackgroundCognitionInferencePort, type BackgroundCognitionInferenceResult,
  type NoteBlock, type NoteDocument, type S2TaintState, type WikiCompileBatchSummary,
  type WikiCompileInput, type WikiCompileResult, type WikiLintIssue, type WikiLintReport,
  type WikiNoteStoragePort, type WikiUndoResult,
} from "../../contracts/src/index.ts";
import {
  loadCompiledSuppressions, mapMemoryEntryRow, matchesCompiledSuppression, toUtcDayKey,
  type MemoryEntryRow, type MemoryProjectionStore, type ProjectedMemoryEntry,
} from "../../memory/src/index.ts";
import {
  clusterWithCjkAntiCollapseGuard, DEFAULT_CJK_MAX_CLUSTER_SIZE, enforceClusterSizeCap,
  isSystemMemoryTag, loadMemoryVectorsForIds, type CjkClusterItem,
} from "../../memory/src/cjk-clustering-guard.ts";
import type { BatchNoteSnapshotRestoreItem, NoteStore } from "../../notes/src/index.ts";
import { tokenizeBilingualWords } from "./bilingual-tokens.ts";
import { MarginNoteNotFoundError, MarginNoteValidationError, type MarginNoteStore } from "./margin-notes.ts";
import {
  deleteArtifactMemorySupportEdgesByPrefixInDb,
  initDerivedArtifactProvenanceSchema,
  replaceArtifactMemorySupportEdgesInDb,
} from "./derived-artifact-provenance.ts";
import { reconcileCompiledWikiPagesOnRetraction } from "./memory-retraction-cascade.ts";

export const MAX_WIKI_COMPILE_DAILY_RATIO = 0.05;
export const DEFAULT_MAX_WIKI_BLOCKS_PER_PAGE = 64;

export type WikiCompileBudgetStatus = "completed" | "skipped_budget_inquiry" | "skipped_paused" | "aborted" | "blocked_security";

export interface WikiCompileBudgetDecision {
  readonly status: WikiCompileBudgetStatus; readonly exemptFromMeteredRatioCap: boolean;
  readonly reason: string; readonly inferenceResult?: BackgroundCognitionInferenceResult;
}

export interface WikiCompileWithBudgetResult {
  readonly result: WikiCompileResult; readonly budgetStatus: WikiCompileBudgetStatus;
  readonly exemptFromMeteredRatioCap: boolean; readonly reason: string;
  readonly inferenceResult?: BackgroundCognitionInferenceResult;
}

export interface PersonalWikiCompilerDeps {
  db: DatabaseSync; noteStore: NoteStore; memoryStore: MemoryProjectionStore;
  marginNoteStore: MarginNoteStore; wikiStorage: WikiNoteStoragePort;
  defaultDailyBudgetUsd?: number; minClusterEvidence?: number; costPerPageUsd?: number;
  excludedCompartmentIds?: readonly string[]; excludedBotIds?: readonly string[];
  strictCompartmentIds?: readonly string[]; nowMs?: () => number;
  budgetPolicy?: BackgroundCognitionBudgetPolicy;
  dailySpendUsd?: number; monthlySpendUsd?: number;
  evaluateBudgetGate?: (params: {
    readonly taskKind: "wiki_compile"; readonly estimatedCostUsd: number;
    readonly isManualOnDemand?: boolean; readonly nowMs: number;
  }) => {
    readonly allowed: boolean; readonly status: "allowed" | "skipped_budget_inquiry" | "skipped_paused";
    readonly reason: string; readonly exemptFromMeteredRatioCap?: boolean;
  };
  isManualOnDemand?: boolean;
  inferencePort?: BackgroundCognitionInferencePort;
  harnessSecurity?: BackgroundCognitionHarnessSecuritySpec;
  taintState?: S2TaintState; signal?: AbortSignal;
  maxClusterSize?: number; maxBlocksPerWikiPage?: number;
  onBudgetDecision?: (decision: WikiCompileBudgetDecision) => void;
}

interface StoredUpdatedSnapshot {
  noteId: string; spaceId: string; title: string; tags: string[];
  priorRevision: number; newRevision: number; blocks: NoteBlock[];
}

interface WikiBatchRow {
  batch_id: string; compartment_id: string; day_key: string; status: "applied" | "undone";
  daily_budget_cap_usd: number; estimated_cost_usd: number; created_note_ids_json: string;
  updated_snapshots_json: string; created_margin_note_ids_json: string; receipt_summary: string;
  stopped_reason: WikiCompileBatchSummary["stoppedReason"]; created_at_ms: number; undone_at_ms: number | null;
}

const PURE_NUMBER_RX = /^\d+(?:\.\d+)?$/;
const NUMBER_TOKEN_RX = /(?:\$|€|£|¥)?\d+(?:[.,]\d+)?%?/g;
const NEGATION_POLARITY_RX =
  /(?:^|[\s,.;:!?])(?:never|not|no|cannot|can't|don't|do\s+not|forbid|forbidden|disable|disabled|prohibit|banned|reject|rejected)\b|(?:绝不|严禁|禁止|不可|不得|不要|不能|不允许|关闭|取消|否定|拒绝|不再)/i;

function normalizeText(text: string): string {
  return text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").normalize("NFKC").replace(/[\u200B-\u200D\uFEFF]/g, "").toLowerCase().trim();
}

export function initPersonalWikiCompilerSchema(db: DatabaseSync): void {
  initDerivedArtifactProvenanceSchema(db);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS wiki_compile_batches (
      batch_id TEXT PRIMARY KEY, compartment_id TEXT NOT NULL, day_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'applied' CHECK(status IN ('applied', 'undone')),
      daily_budget_cap_usd REAL NOT NULL, estimated_cost_usd REAL NOT NULL,
      created_note_ids_json TEXT NOT NULL, updated_snapshots_json TEXT NOT NULL,
      created_margin_note_ids_json TEXT NOT NULL, receipt_summary TEXT NOT NULL,
      stopped_reason TEXT NOT NULL, created_at_ms INTEGER NOT NULL, undone_at_ms INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_wiki_compile_batches_day ON wiki_compile_batches(day_key);
    CREATE INDEX IF NOT EXISTS idx_wiki_compile_batches_compartment ON wiki_compile_batches(compartment_id);
    CREATE TABLE IF NOT EXISTS wiki_compile_batch_compartments (
      batch_id TEXT NOT NULL REFERENCES wiki_compile_batches(batch_id) ON DELETE CASCADE,
      compartment_id TEXT NOT NULL, PRIMARY KEY (batch_id, compartment_id)
    );
    CREATE INDEX IF NOT EXISTS idx_wiki_compile_batch_cmps_cmp ON wiki_compile_batch_compartments(compartment_id);
    CREATE TABLE IF NOT EXISTS wiki_compile_spend_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT, day_key TEXT NOT NULL,
      cost_usd REAL NOT NULL CHECK(cost_usd >= 0), recorded_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_wiki_compile_spend_day ON wiki_compile_spend_ledger(day_key);
  `);
}

/** Hard-deletes Wiki batches owned by OR referencing `compartmentId` while preserving plaintext-free `wiki_compile_spend_ledger`. */
export function purgeCompartmentWikiBatchesInTx(db: DatabaseSync, compartmentId: string): number {
  const valid = CompartmentIdSchema.parse(compartmentId);
  db.exec(`PRAGMA foreign_keys = ON`);
  return Number(
    db.prepare(`DELETE FROM wiki_compile_batches WHERE compartment_id = ? OR batch_id IN (SELECT batch_id FROM wiki_compile_batch_compartments WHERE compartment_id = ?)`).run(valid, valid).changes,
  );
}

export function getDailyWikiCompileSpendUsd(db: DatabaseSync, dayKeyOrNowMs?: string | number): number {
  initPersonalWikiCompilerSchema(db);
  const val = dayKeyOrNowMs ?? Date.now();
  const dayKey = typeof val === "number" ? toUtcDayKey(val) : val;
  const row = db.prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS total FROM wiki_compile_spend_ledger WHERE day_key = ?`).get(dayKey) as { total: number } | undefined;
  return Number(Number(row?.total ?? 0).toFixed(6));
}

function mapBatchRow(row: WikiBatchRow): WikiCompileBatchSummary {
  const createdNoteIds = JSON.parse(row.created_note_ids_json) as string[];
  const updatedSnapshots = JSON.parse(row.updated_snapshots_json) as StoredUpdatedSnapshot[];
  const createdMarginNoteIds = JSON.parse(row.created_margin_note_ids_json) as string[];
  return WikiCompileBatchSummarySchema.parse({
    batchId: row.batch_id, compartmentId: row.compartment_id, dayKey: row.day_key, status: row.status,
    createdNoteIds, updatedNoteIds: updatedSnapshots.map((s) => s.noteId), createdMarginNoteIds,
    touchedHumanBlocks: 0, estimatedCostUsd: row.estimated_cost_usd, dailyBudgetCapUsd: row.daily_budget_cap_usd,
    stoppedReason: row.stopped_reason, receiptSummary: row.receipt_summary,
    createdAtMs: row.created_at_ms, undoneAtMs: row.undone_at_ms,
  });
}

export function getWikiCompileBatchById(db: DatabaseSync, batchId: string): WikiCompileBatchSummary | null {
  const validBatchId = IdSchema.parse(batchId);
  initPersonalWikiCompilerSchema(db);
  const row = db.prepare(`SELECT * FROM wiki_compile_batches WHERE batch_id = ?`).get(validBatchId) as WikiBatchRow | undefined;
  return row ? mapBatchRow(row) : null;
}

export function listWikiCompileBatches(
  db: DatabaseSync,
  opts?: { compartmentId?: string; dayKey?: string; limit?: number },
): WikiCompileBatchSummary[] {
  initPersonalWikiCompilerSchema(db);
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (opts?.compartmentId) { where.push(`compartment_id = ?`); params.push(CompartmentIdSchema.parse(opts.compartmentId)); }
  if (opts?.dayKey) { where.push(`day_key = ?`); params.push(opts.dayKey); }
  const limit = Math.min(200, Math.max(1, Math.floor(opts?.limit ?? 50)));
  const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const rows = db
    .prepare(`SELECT * FROM wiki_compile_batches ${clause} ORDER BY created_at_ms DESC, batch_id ASC LIMIT ?`)
    .all(...params, limit) as unknown as WikiBatchRow[];
  return rows.map(mapBatchRow);
}

/** 0-LLM Personal Wiki lint: flags unresolved wikilinks, orphan pages, and broken source refs. */
export function lintPersonalWiki(
  wikiStorage: WikiNoteStoragePort,
  opts?: { compartmentId?: string; spaceId?: string; excludedCompartmentIds?: readonly string[]; memoryStore?: MemoryProjectionStore },
): WikiLintReport {
  const pages = wikiStorage.listWikiPages({ compartmentId: opts?.compartmentId, spaceId: opts?.spaceId, excludedCompartmentIds: opts?.excludedCompartmentIds });
  const links = wikiStorage.listAllWikiLinks({ compartmentId: opts?.compartmentId, excludedCompartmentIds: opts?.excludedCompartmentIds });
  const pageById = new Map<string, NoteDocument>(pages.map((p) => [p.id, p]));
  const incomingCount = new Map<string, number>();
  const outgoingCount = new Map<string, number>();
  const issues: WikiLintIssue[] = [];
  let unresolvedCount = 0;
  let orphanCount = 0;
  let brokenSourceRefCount = 0;

  for (const link of links) {
    if (pageById.has(link.srcNoteId)) outgoingCount.set(link.srcNoteId, (outgoingCount.get(link.srcNoteId) ?? 0) + 1);
    if (link.resolved && link.dstNoteId && pageById.has(link.dstNoteId)) {
      incomingCount.set(link.dstNoteId, (incomingCount.get(link.dstNoteId) ?? 0) + 1);
    }
    if (!link.resolved) {
      const srcPage = pageById.get(link.srcNoteId);
      if (srcPage) {
        unresolvedCount += 1;
        issues.push({ kind: "unresolved_link", noteId: srcPage.id, noteTitle: srcPage.title, target: link.rawTarget, detail: `Unresolved wikilink [[${link.rawTarget}]] in '${srcPage.title}'` });
      }
    }
  }

  const checkMemStmt = opts?.memoryStore?.getDatabase().prepare(`SELECT id FROM memory_entries WHERE id = ? AND lifecycle_state = 'active'`) ?? null;
  for (const page of pages) {
    if ((incomingCount.get(page.id) ?? 0) === 0 && (outgoingCount.get(page.id) ?? 0) === 0) {
      orphanCount += 1;
      issues.push({ kind: "orphan_page", noteId: page.id, noteTitle: page.title, detail: `Wiki page '${page.title}' has no incoming or outgoing links` });
    }
    for (const blk of page.blocks) {
      const ref = blk.attribution.sourceRef;
      if (!ref) continue;
      if (ref.startsWith("memory:") && checkMemStmt) {
        const memId = ref.slice("memory:".length).trim();
        if (!memId || !checkMemStmt.get(memId)) {
          brokenSourceRefCount += 1;
          issues.push({ kind: "broken_source_ref", noteId: page.id, noteTitle: page.title, target: ref, detail: `Block '${blk.id}' references missing or archived memory '${memId}'` });
        }
      } else if (ref === WIKI_COMPILED_SOURCE_REF_PREFIX) {
        brokenSourceRefCount += 1;
        issues.push({ kind: "broken_source_ref", noteId: page.id, noteTitle: page.title, target: ref, detail: `Block '${blk.id}' has empty compiled wiki slug reference` });
      }
    }
  }

  return WikiLintReportSchema.parse({ scannedPages: pages.length, totalLinks: links.length, unresolvedCount, orphanCount, brokenSourceRefCount, issues });
}

function extractNumbers(text: string): string[] {
  const matches = normalizeText(text).match(NUMBER_TOKEN_RX) ?? [];
  return [...new Set(matches.map((m) => m.replace(/,/g, "")))].sort();
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function topicTokens(text: string): Set<string> {
  return new Set(tokenizeBilingualWords(text, { unique: true }).filter((t) => !PURE_NUMBER_RX.test(t)));
}

function hasContradictionWithUserBlock(userContent: string, mem: ProjectedMemoryEntry): boolean {
  const memText = `${mem.title} ${mem.content}`;
  const uTokens = topicTokens(userContent);
  const shared = [...topicTokens(memText)].filter((t) => uTokens.has(t));
  if (shared.length === 0) return false;
  const uNums = extractNumbers(userContent);
  const mNums = extractNumbers(memText);
  if (uNums.length > 0 && mNums.length > 0 && !sameStringArray(uNums, mNums)) return true;
  return NEGATION_POLARITY_RX.test(normalizeText(userContent)) !== NEGATION_POLARITY_RX.test(normalizeText(memText)) && shared.length >= 2;
}

function toCanonicalSlug(title: string): string {
  const norm = title.normalize("NFKC").trim().toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "");
  return norm.length > 0 ? norm.slice(0, 120) : `topic-${crypto.createHash("sha256").update(title, "utf8").digest("hex").slice(0, 10)}`;
}

function loadCandidateMemories(
  deps: PersonalWikiCompilerDeps,
  opts: {
    spaceId?: string;
    compartmentId?: string;
    excludedCompartmentIds: readonly string[];
    excludedBotIds: readonly string[];
    maxItems: number;
  },
): ProjectedMemoryEntry[] {
  const where = [`is_head = 1`, `superseded_at IS NULL`, `lifecycle_state = 'active'`, `compartment_id NOT IN (SELECT compartment_id FROM memory_shredded_compartments)`];
  const params: Array<string | number> = [];
  if (opts.compartmentId) { where.push(`compartment_id = ?`); params.push(opts.compartmentId); }
  if (opts.spaceId && opts.spaceId !== PERSONAL_KNOWLEDGE_SPACE_ID) { where.push(`space_id = ?`); params.push(opts.spaceId); }
  if (opts.excludedCompartmentIds.length > 0) {
    where.push(`compartment_id NOT IN (${opts.excludedCompartmentIds.map(() => "?").join(", ")})`);
    params.push(...opts.excludedCompartmentIds);
  }
  if (opts.excludedBotIds.length > 0) {
    where.push(`(bot_id IS NULL OR bot_id NOT IN (${opts.excludedBotIds.map(() => "?").join(", ")}))`);
    params.push(...opts.excludedBotIds);
  }
  const db = deps.memoryStore.getDatabase();
  const suppressions = loadCompiledSuppressions(db);
  const fetchLimit = suppressions.length > 0 ? Math.min(opts.maxItems * 4, 2000) : opts.maxItems;
  const rows = db
    .prepare(`SELECT * FROM memory_entries WHERE ${where.join(" AND ")} ORDER BY recorded_at DESC, id ASC LIMIT ?`)
    .all(...params, fetchLimit) as unknown as MemoryEntryRow[];
  const mapped = rows.map(mapMemoryEntryRow);
  if (suppressions.length === 0) return mapped;
  const strictCmpSet = new Set(deps.strictCompartmentIds ?? []);
  return mapped.filter((m) => !matchesCompiledSuppression(suppressions, m, strictCmpSet)).slice(0, opts.maxItems);
}

function matchExistingWikiPage(mem: ProjectedMemoryEntry, pages: readonly NoteDocument[]): NoteDocument | null {
  const memText = `${mem.title} ${mem.tags.join(" ")} ${mem.content}`;
  const normMem = normalizeText(memText);
  const memTokens = topicTokens(memText);
  let best: { page: NoteDocument; score: number } | null = null;
  for (const page of pages) {
    if (page.wikiStatus === "archived") continue;
    let score = 0;
    for (const label of [page.title, ...(page.aliases ?? []), ...(page.canonicalSlug ? [page.canonicalSlug] : [])]) {
      const n = normalizeText(label);
      if (n.length >= 2 && normMem.includes(n)) score += 3;
    }
    for (const tok of topicTokens(`${page.title} ${(page.aliases ?? []).join(" ")}`)) {
      if (memTokens.has(tok)) score += 1;
    }
    if (score >= 2 && (!best || score > best.score)) best = { page, score };
  }
  return best?.page ?? null;
}

function pickSeedClusterKey(mem: ProjectedMemoryEntry): { key: string; title: string; tags: string[] } {
  const userTag = mem.tags.find((t) => !isSystemMemoryTag(t));
  if (userTag) return { key: normalizeText(userTag), title: userTag.trim(), tags: [userTag.trim()] };
  const toks = [...topicTokens(mem.title)];
  if (toks.length > 0) return { key: toks.slice(0, 2).sort().join("_"), title: mem.title.trim().slice(0, 120), tags: toks.slice(0, 3) };
  return { key: normalizeText(mem.title) || mem.id, title: mem.title.trim().slice(0, 120), tags: [] };
}

function hasWikiRoleOverlap(aTitle: string, bTitle: string, aTags: readonly string[], bTags: readonly string[]): boolean {
  const tokA = topicTokens(`${aTitle} ${aTags.filter((t) => !isSystemMemoryTag(t)).join(" ")}`);
  const tokB = topicTokens(`${bTitle} ${bTags.filter((t) => !isSystemMemoryTag(t)).join(" ")}`);
  if (tokA.size === 0 || tokB.size === 0) return false;
  let shared = 0;
  for (const t of tokA) if (tokB.has(t)) shared += 1;
  return (2 * shared) / (tokA.size + tokB.size) >= 0.75;
}

function buildSeedClustersWithCjkGuard(
  db: DatabaseSync,
  unmatched: readonly ProjectedMemoryEntry[],
  maxClusterSize: number,
): Array<{ title: string; tags: string[]; memories: ProjectedMemoryEntry[] }> {
  if (unmatched.length === 0) return [];
  const loadedVectors = loadMemoryVectorsForIds(db, "memory", unmatched.map((m) => m.id));
  const withVectors: Array<CjkClusterItem & { mem: ProjectedMemoryEntry }> = [];
  const withoutVectors: ProjectedMemoryEntry[] = [];

  for (const mem of unmatched) {
    const vec = loadedVectors.get(mem.id);
    if (vec) {
      withVectors.push({
        id: mem.id,
        title: mem.title,
        content: mem.content,
        tags: mem.tags,
        vectorBlob: vec.vectorBlob,
        quantKind: vec.quantKind,
        normScale: vec.normScale,
        dims: vec.dims,
        modelId: vec.modelId,
        mem,
      });
    } else {
      withoutVectors.push(mem);
    }
  }

  const out: Array<{ title: string; tags: string[]; memories: ProjectedMemoryEntry[] }> = [];
  if (withVectors.length > 0) {
    const guarded = clusterWithCjkAntiCollapseGuard(withVectors, { maxClusterSize });
    for (const grp of guarded.clusters) {
      const mems = grp.members.map((m) => m.mem);
      const sk = pickSeedClusterKey(mems[0]!);
      out.push({ title: sk.title, tags: [...sk.tags], memories: mems });
    }
  }

  if (withoutVectors.length > 0) {
    const byKey = new Map<string, { title: string; tags: string[]; memories: ProjectedMemoryEntry[] }>();
    for (const mem of withoutVectors) {
      const sk = pickSeedClusterKey(mem);
      const entry = byKey.get(sk.key) ?? { title: sk.title, tags: [...sk.tags], memories: [] };
      entry.memories.push(mem);
      byKey.set(sk.key, entry);
    }
    for (const cluster of byKey.values()) {
      const items = cluster.memories.map((mem) => ({
        id: mem.id,
        title: mem.title,
        content: mem.content,
        tags: mem.tags,
        mem,
      }));
      const splitBuckets = enforceClusterSizeCap(items, maxClusterSize);
      splitBuckets.forEach((bucket, idx) => {
        const mems = bucket.map((b) => b.mem);
        const suffix = splitBuckets.length > 1 ? ` (${idx + 1})` : "";
        out.push({ title: `${cluster.title}${suffix}`.slice(0, 120), tags: [...cluster.tags], memories: mems });
      });
    }
  }

  // Enforce Wiki page role boundary: prevent duplicate overlapping seed pages in the same pass
  const deduped: Array<{ title: string; tags: string[]; memories: ProjectedMemoryEntry[] }> = [];
  for (const cand of out) {
    const existingRole = deduped.find(
      (prev) =>
        prev.memories.length + cand.memories.length <= maxClusterSize &&
        hasWikiRoleOverlap(prev.title, cand.title, prev.tags, cand.tags),
    );
    if (existingRole) {
      existingRole.memories.push(...cand.memories);
      existingRole.tags = [...new Set([...existingRole.tags, ...cand.tags])].slice(0, 12);
    } else {
      deduped.push(cand);
    }
  }
  return deduped;
}

const UNTRUSTED_SOURCE_TAG_RX =
  /^(?:taint:external_untrusted|external_untrusted|untrusted|source:(?:web|clipper|external|untrusted))$/i;

function isUntrustedWikiMemory(mem: ProjectedMemoryEntry): boolean {
  if (mem.provenance === "peer") return true;
  return mem.tags.some((t) => UNTRUSTED_SOURCE_TAG_RX.test(t.trim()));
}

function extractVerifiedCandidateInsights(
  candidates: ReadonlyArray<Record<string, unknown>> | undefined,
  clusterTitle: string,
  allowedCompartmentIds: ReadonlySet<string>,
): string[] {
  if (!candidates || candidates.length === 0) return [];
  const normTitle = normalizeText(clusterTitle);
  const insights: string[] = [];
  for (const raw of candidates.slice(0, 16)) {
    if (!raw || typeof raw !== "object") continue;
    const cmps = Array.isArray(raw.sourceCompartmentIds)
      ? raw.sourceCompartmentIds.filter((c): c is string => typeof c === "string" && c.trim().length > 0)
      : [];
    if (cmps.length === 0 || cmps.some((c) => !allowedCompartmentIds.has(c))) continue;
    const candTitle = typeof raw.title === "string" ? raw.title.trim() : "";
    const textCandidate =
      (typeof raw.summary === "string" && raw.summary.trim()) ||
      (typeof raw.insight === "string" && raw.insight.trim()) ||
      (typeof raw.content === "string" && raw.content.trim()) ||
      "";
    if (!textCandidate) continue;
    const normCandTitle = normalizeText(candTitle);
    const titleMatches =
      !normCandTitle ||
      normCandTitle.includes(normTitle) ||
      normTitle.includes(normCandTitle) ||
      candidates.length === 1;
    if (!titleMatches) continue;
    const clean = textCandidate.replace(/\s+/g, " ").trim().slice(0, 240);
    if (clean && !insights.includes(clean)) insights.push(clean);
    if (insights.length >= 2) break;
  }
  return insights;
}

function formatCompiledBlockContent(
  title: string,
  memories: readonly ProjectedMemoryEntry[],
  candidateInsights: readonly string[] = [],
): string {
  const lines = [`[Silan 自动整理 · ${title}]`];
  for (const m of memories.slice(0, 12)) {
    lines.push(`- ${m.title}：${m.content.replace(/\s+/g, " ").trim().slice(0, 240)}（来源 ${m.id}）`);
  }
  for (const insight of candidateInsights.slice(0, 2)) {
    lines.push(`- [结构化提炼] ${insight}`);
  }
  return lines.join("\n");
}

function persistBatchRecord(
  db: DatabaseSync,
  p: {
    batchId: string; compartmentId: string; dayKey: string; spendDayKey: string; dailyBudgetCapUsd: number; estimatedCostUsd: number;
    createdNoteIds: readonly string[]; updatedSnapshots: readonly StoredUpdatedSnapshot[]; createdMarginNoteIds: readonly string[];
    touchedCompartments: ReadonlySet<string>; receiptSummary: string; stoppedReason: WikiCompileBatchSummary["stoppedReason"]; nowMs: number;
  },
): WikiCompileBatchSummary {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `INSERT INTO wiki_compile_batches(batch_id, compartment_id, day_key, status, daily_budget_cap_usd, estimated_cost_usd, created_note_ids_json, updated_snapshots_json, created_margin_note_ids_json, receipt_summary, stopped_reason, created_at_ms, undone_at_ms)
       VALUES (?, ?, ?, 'applied', ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    ).run(
      p.batchId, p.compartmentId, p.dayKey, p.dailyBudgetCapUsd, p.estimatedCostUsd,
      JSON.stringify(p.createdNoteIds), JSON.stringify(p.updatedSnapshots), JSON.stringify(p.createdMarginNoteIds),
      p.receiptSummary, p.stoppedReason, p.nowMs,
    );
    const linkCmp = db.prepare(`INSERT OR IGNORE INTO wiki_compile_batch_compartments(batch_id, compartment_id) VALUES (?, ?)`);
    linkCmp.run(p.batchId, p.compartmentId);
    for (const cmp of p.touchedCompartments) linkCmp.run(p.batchId, cmp);
    if (p.estimatedCostUsd > 0) {
      db.prepare(`INSERT INTO wiki_compile_spend_ledger(day_key, cost_usd, recorded_at_ms) VALUES (?, ?, ?)`).run(p.spendDayKey, p.estimatedCostUsd, p.nowMs);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return WikiCompileBatchSummarySchema.parse({
    batchId: p.batchId, compartmentId: p.compartmentId, dayKey: p.dayKey, status: "applied",
    createdNoteIds: [...p.createdNoteIds], updatedNoteIds: p.updatedSnapshots.map((s) => s.noteId),
    createdMarginNoteIds: [...p.createdMarginNoteIds], touchedHumanBlocks: 0,
    estimatedCostUsd: p.estimatedCostUsd, dailyBudgetCapUsd: p.dailyBudgetCapUsd,
    stoppedReason: p.stoppedReason, receiptSummary: p.receiptSummary, createdAtMs: p.nowMs, undoneAtMs: null,
  });
}

/** Sleep-time Personal Wiki Compiler: honors legacy <= 5% cap or user-owned `D3③` budget policy, CJK anti-collapse guard, 0 touches on human blocks, contradictions -> quiet 边注, 1-click undo. */
export async function compilePersonalWikiWithBudget(
  deps: PersonalWikiCompilerDeps,
  rawInput: Partial<WikiCompileInput> = {},
): Promise<WikiCompileWithBudgetResult> {
  initPersonalWikiCompilerSchema(deps.db);
  const input = WikiCompileInputSchema.parse(rawInput);
  const now = deps.nowMs?.() ?? Date.now();
  const spendDayKey = toUtcDayKey(now);
  const dayKey = input.targetDate ?? spendDayKey;
  const configuredDailyBudget = deps.defaultDailyBudgetUsd ?? 1.0;
  const effectiveDailyBudget =
    input.dailyBudgetUsd !== undefined ? Math.min(configuredDailyBudget, input.dailyBudgetUsd) : configuredDailyBudget;
  const costPerPageUsd = Math.max(0, deps.costPerPageUsd ?? 0.005);
  const minClusterEvidence = Math.max(1, deps.minClusterEvidence ?? 2);
  const maxClusterSize = Math.max(2, Math.floor(deps.maxClusterSize ?? DEFAULT_CJK_MAX_CLUSTER_SIZE));
  const maxBlocksPerWikiPage = Math.max(4, Math.floor(deps.maxBlocksPerWikiPage ?? DEFAULT_MAX_WIKI_BLOCKS_PER_PAGE));
  const targetCompartmentId = input.compartmentId ?? PERSONAL_KNOWLEDGE_COMPARTMENT_ID;
  const targetSpaceId = input.spaceId ?? PERSONAL_KNOWLEDGE_SPACE_ID;

  const policy = deps.budgetPolicy;
  const exemptFromMeteredRatioCap = Boolean(
    policy &&
      policy.exemptMeteredRatioCapForSubscriptionOrLocal === true &&
      (policy.billingSource === "subscription_harness" || policy.billingSource === "local_model"),
  );
  const dailyBudgetCapUsd = policy
    ? exemptFromMeteredRatioCap
      ? Number((policy.dailyReminderLimitUsd ?? Math.max(effectiveDailyBudget, 100)).toFixed(6))
      : Number((policy.dailyReminderLimitUsd ?? effectiveDailyBudget * MAX_WIKI_COMPILE_DAILY_RATIO).toFixed(6))
    : Number((effectiveDailyBudget * MAX_WIKI_COMPILE_DAILY_RATIO).toFixed(6));

  const excludedSet = new Set<string>(deps.excludedCompartmentIds ?? []);
  for (const strictCmp of deps.strictCompartmentIds ?? []) {
    if (strictCmp !== input.compartmentId) excludedSet.add(strictCmp);
  }
  const excludedCompartmentIds = [...excludedSet];
  const excludedBotIds = [...new Set(deps.excludedBotIds ?? [])];

  const batchId = `wkb_${crypto.randomUUID().slice(0, 12)}`;
  const localWikiSpentBefore = getDailyWikiCompileSpendUsd(deps.db, spendDayKey);
  const spentBefore = Math.max(localWikiSpentBefore, deps.dailySpendUsd ?? 0);
  const monthlySpentBefore = Math.max(spentBefore, deps.monthlySpendUsd ?? spentBefore);
  const createdNoteIds: string[] = [];
  const updatedSnapshots: StoredUpdatedSnapshot[] = [];
  const createdMarginNoteIds: string[] = [];
  const touchedCompartments = new Set<string>([targetCompartmentId]);
  let estimatedCostUsd = 0;
  let inferenceCostUsd = 0;
  let stoppedReason: WikiCompileBatchSummary["stoppedReason"] = "completed";
  let budgetStatus: WikiCompileBudgetStatus = "completed";
  let decisionReason = "Completed Wiki compilation";
  let inferenceResult: BackgroundCognitionInferenceResult | undefined;

  const canSpendNextPage = (): boolean => {
    if (exemptFromMeteredRatioCap) return true;
    const totalProjected = estimatedCostUsd + inferenceCostUsd + costPerPageUsd;
    if (spentBefore + totalProjected > dailyBudgetCapUsd + 1e-12) return false;
    if (
      policy &&
      policy.monthlyReminderLimitUsd !== null &&
      monthlySpentBefore + totalProjected > policy.monthlyReminderLimitUsd + 1e-12
    ) {
      return false;
    }
    return true;
  };
  const notifyThresholdReached = (): void => {
    deps.evaluateBudgetGate?.({
      taskKind: "wiki_compile",
      estimatedCostUsd: Number((estimatedCostUsd + inferenceCostUsd + costPerPageUsd).toFixed(6)),
      isManualOnDemand: deps.isManualOnDemand,
      nowMs: now,
    });
  };

  const preGate =
    !deps.signal?.aborted && policy && deps.evaluateBudgetGate
      ? deps.evaluateBudgetGate({
          taskKind: "wiki_compile",
          estimatedCostUsd: costPerPageUsd,
          isManualOnDemand: deps.isManualOnDemand,
          nowMs: now,
        })
      : null;

  if (deps.signal?.aborted) {
    stoppedReason = "nothing_to_compile";
    budgetStatus = "aborted";
    decisionReason = "Foreground activity active; Wiki compilation aborted before writes";
  } else if (preGate && !preGate.allowed) {
    stoppedReason = "budget_cap";
    budgetStatus = preGate.status === "skipped_paused" ? "skipped_paused" : "skipped_budget_inquiry";
    decisionReason = preGate.reason;
  } else if (policy && (policy.paused || policy.promptState === "paused_by_user")) {
    stoppedReason = "budget_cap";
    budgetStatus = "skipped_paused";
    decisionReason = "后台 Wiki 整理已由用户暂停";
  } else if (
    policy &&
    (!policy.enabled ||
      policy.promptState === "unprompted" ||
      policy.promptState === "awaiting_first_enable" ||
      policy.promptState === "awaiting_threshold_decision")
  ) {
    stoppedReason = "budget_cap";
    budgetStatus = "skipped_budget_inquiry";
    decisionReason = `后台 Wiki 整理等待用户轻量确认（promptState=${policy.promptState}），0 静默扣费`;
  } else if (!canSpendNextPage()) {
    stoppedReason = "budget_cap";
    if (policy) {
      notifyThresholdReached();
      budgetStatus = "skipped_budget_inquiry";
      decisionReason = "已触达用户自定义 Wiki 整理提醒阈值，已暂停并轻询问（0 静默扣费）";
    }
  } else {
    const stalePruned = reconcileCompiledWikiPagesOnRetraction({
      cognitionDb: deps.db,
      noteStore: deps.noteStore,
      compartmentId: targetCompartmentId,
      kind: "deleted",
      strictCompartmentIds: new Set(deps.strictCompartmentIds ?? []),
      nowMs: now,
    });
    const memories = loadCandidateMemories(deps, {
      spaceId: input.spaceId, compartmentId: input.compartmentId, excludedCompartmentIds, excludedBotIds, maxItems: input.maxItems,
    });
    if (memories.length === 0) {
      if (stalePruned.updatedWikiNoteIds.length === 0 && stalePruned.deletedOrPrunedWikiNoteIds.length === 0) {
        stoppedReason = "nothing_to_compile";
      }
    } else {
      // Optional Rank-2 background cognition inference port check (structured candidates only, never mutates DB/FS directly)
      let blockedByInference = false;
      if (deps.inferencePort && policy && policy.routeMode !== "deterministic_only") {
        if (policy.routeMode === "controlled_harness" && !deps.harnessSecurity) {
          // R1-M4: Degrade honestly to deterministic_only when controlled_harness is selected without a configured managed harness spec.
          decisionReason = "ManagedHarnessUnconfigured: degraded cleanly to deterministic_only";
        } else {
          const trustedMemories = memories.filter((m) => !isUntrustedWikiMemory(m));
          const hasOnlyUntrusted = trustedMemories.length === 0;
          const modelMemories = hasOnlyUntrusted ? memories : trustedMemories;
          const srcCmps = [...new Set(modelMemories.map((m) => m.compartmentId))];
          const derivedTaintState: S2TaintState = deps.taintState ?? {
            confidentiality: "space_private",
            integrity: hasOnlyUntrusted ? "external_untrusted" : "trusted",
            sources: hasOnlyUntrusted ? ["memory_store:untrusted"] : ["memory_store"],
          };
          inferenceResult = await deps.inferencePort.infer(
            {
              requestId: `bg_wiki_${batchId.slice(4)}`,
              taskKind: "wiki_compile",
              spaceId: input.spaceId ?? null,
              compartmentId: targetCompartmentId,
              sourceCompartmentIds: srcCmps.length > 0 ? srcCmps : [targetCompartmentId],
              routeMode: policy.routeMode,
              budgetPolicy: policy,
              ...(policy.routeMode === "controlled_harness" && deps.harnessSecurity
                ? { harnessSecurity: deps.harnessSecurity }
                : {}),
              systemPrompt: "Synthesize structured Personal Wiki topic candidates without modifying canonical user blocks.",
              inputText: modelMemories.slice(0, 24).map((m) => `${m.title}: ${m.content.slice(0, 300)}`).join("\n"),
              taintState: derivedTaintState,
              timeoutMs: 30_000,
              requestedAtMs: now,
            },
            { signal: deps.signal, isManualOnDemand: deps.isManualOnDemand },
          );
          if (inferenceResult.status === "completed") {
            inferenceCostUsd = Number((inferenceResult.usage?.estimatedCostUsd ?? 0).toFixed(6));
          }
          if (
            inferenceResult.status === "skipped_budget_inquiry" ||
            inferenceResult.status === "skipped_paused" ||
            inferenceResult.status === "blocked_security" ||
            inferenceResult.status === "aborted"
          ) {
            blockedByInference = true;
            budgetStatus = inferenceResult.status;
            decisionReason = inferenceResult.reason ?? `Inference halted with status ${inferenceResult.status}`;
            stoppedReason = inferenceResult.status === "aborted" ? "nothing_to_compile" : "budget_cap";
          }
        }
      }

      if (!blockedByInference) {
        const existingPages = deps.wikiStorage.listWikiPages({ compartmentId: targetCompartmentId, excludedCompartmentIds });
        const matchedClusters = new Map<string, { doc: NoteDocument; memories: ProjectedMemoryEntry[] }>();
        const unmatchedMemories: ProjectedMemoryEntry[] = [];

        for (const mem of memories) {
          const matched = matchExistingWikiPage(mem, existingPages);
          if (matched) {
            const entry = matchedClusters.get(matched.id) ?? { doc: matched, memories: [] };
            // Enforce Guardrail #2 cluster cap & page role boundary on existing pages
            if (entry.memories.length < maxClusterSize && matched.blocks.length < maxBlocksPerWikiPage) {
              entry.memories.push(mem);
              matchedClusters.set(matched.id, entry);
            }
          } else {
            unmatchedMemories.push(mem);
          }
        }

        const seedClusters = buildSeedClustersWithCjkGuard(
          deps.memoryStore.getDatabase(),
          unmatchedMemories,
          maxClusterSize,
        );

        for (const { doc, memories: clusterMems } of matchedClusters.values()) {
          if (deps.signal?.aborted) {
            budgetStatus = "aborted";
            decisionReason = "Foreground activity triggered AbortSignal during Wiki update";
            break;
          }
          if (!canSpendNextPage()) {
            stoppedReason = "budget_cap";
            if (policy) {
              notifyThresholdReached();
              budgetStatus = "skipped_budget_inquiry";
              decisionReason = "已触达用户自定义提醒阈值，已暂停后续页面整理";
            }
            break;
          }
          const sourceCompartmentIds = [...new Set(clusterMems.map((m) => m.compartmentId))];
          const userBlocks = doc.blocks.filter((b) => b.author === "user");
          const conflictingMemIds = new Set<string>();

          for (const mem of clusterMems) {
            for (const userBlock of userBlocks) {
              if (!hasContradictionWithUserBlock(userBlock.content, mem)) continue;
              conflictingMemIds.add(mem.id);
              const triggerRes = await deps.marginNoteStore.evaluateTrigger({
                spaceId: doc.spaceId, compartmentId: doc.compartmentId, sourceCompartmentIds,
                noteId: doc.id, blockId: userBlock.id, trigger: "folder_new_material",
                triggerSummary: `Wiki 自动整理发现差异：${mem.title}`, triggerText: `${mem.title} ${mem.content}`,
                noteReader: deps.noteStore, estimatedCostUsd: 0, nowMs: now,
                ...(policy ? { budgetPolicy: policy } : {}),
                ...(deps.signal ? { signal: deps.signal } : {}),
              });
              if (triggerRes.created && triggerRes.marginNote) createdMarginNoteIds.push(triggerRes.marginNote.id);
              for (const cmp of sourceCompartmentIds) touchedCompartments.add(cmp);
              touchedCompartments.add(doc.compartmentId);
            }
          }

          if (deps.signal?.aborted) {
            budgetStatus = "aborted";
            decisionReason = "Foreground activity triggered AbortSignal before writing Wiki block";
            break;
          }

          const safeMems = clusterMems.filter((m) => !conflictingMemIds.has(m.id));
          if (safeMems.length === 0) {
            if (conflictingMemIds.size > 0) estimatedCostUsd = Number((estimatedCostUsd + costPerPageUsd).toFixed(6));
            continue;
          }

          const slug = doc.canonicalSlug ?? toCanonicalSlug(doc.title);
          const compiledSourceRef = `${WIKI_COMPILED_SOURCE_REF_PREFIX}${slug}`;
          const safeSrcCmpsSet = new Set(safeMems.map((m) => m.compartmentId));
          const updateInsights = extractVerifiedCandidateInsights(
            inferenceResult?.structuredCandidates,
            doc.title,
            safeSrcCmpsSet,
          );
          const compiledContent = formatCompiledBlockContent(doc.title, safeMems, updateInsights);
          const existingManaged = doc.blocks.find(
            (b) => b.author === "silan" && b.kind !== "heading" && b.attribution.sourceRef === compiledSourceRef,
          );
          if (existingManaged && existingManaged.content === compiledContent) continue;

          const targetBlockId = existingManaged ? existingManaged.id : `blk_wiki_${crypto.randomUUID().slice(0, 10)}`;
          const lastBlockId = doc.blocks.length > 0 ? doc.blocks[doc.blocks.length - 1].id : null;
          const [outcome] = deps.noteStore.applyBatchEdits([
            {
              noteId: doc.id,
              input: {
                baseRevision: doc.revision, author: "silan", actorId: "silan:wiki_compiler", spaceId: doc.spaceId, nowMs: now,
                operations: [
                  existingManaged
                    ? { op: "update", blockId: existingManaged.id, content: compiledContent, sourceRef: compiledSourceRef }
                    : { op: "insert", id: targetBlockId, afterBlockId: lastBlockId, kind: "paragraph", content: compiledContent, sourceRef: compiledSourceRef },
                ],
              },
            },
          ]);
          if (outcome) {
            const safeSrcCmps = [...new Set(safeMems.map((m) => m.compartmentId))];
            deps.wikiStorage.registerBlockSourceCompartments(doc.id, targetBlockId, safeSrcCmps);
            replaceArtifactMemorySupportEdgesInDb(deps.db, {
              artifactKind: "wiki_block",
              artifactId: `${doc.id}:${targetBlockId}`,
              artifactSpaceId: doc.spaceId,
              artifactCompartmentId: doc.compartmentId,
              supportingEntries: safeMems,
              nowMs: now,
            });
            updatedSnapshots.push({ ...outcome.priorSnapshot, spaceId: doc.spaceId });
            for (const cmp of safeSrcCmps) touchedCompartments.add(cmp);
            touchedCompartments.add(doc.compartmentId);
            estimatedCostUsd = Number((estimatedCostUsd + costPerPageUsd).toFixed(6));
          }
        }

        if (stoppedReason !== "budget_cap" && budgetStatus !== "aborted") {
          for (const cluster of seedClusters) {
            if (deps.signal?.aborted) {
              budgetStatus = "aborted";
              decisionReason = "Foreground activity triggered AbortSignal before creating seed page";
              break;
            }
            if (cluster.memories.length < minClusterEvidence) continue;
            if (!canSpendNextPage()) {
              stoppedReason = "budget_cap";
              if (policy) {
                notifyThresholdReached();
                budgetStatus = "skipped_budget_inquiry";
                decisionReason = "已触达用户自定义提醒阈值，已暂停新建 Wiki 页面";
              }
              break;
            }
            const slug = toCanonicalSlug(cluster.title);
            if (deps.wikiStorage.findWikiPageBySlug(slug, { compartmentId: targetCompartmentId })) continue;
            if (existingPages.some((p) => hasWikiRoleOverlap(p.title, cluster.title, p.tags, cluster.tags))) continue;

            const compiledSourceRef = `${WIKI_COMPILED_SOURCE_REF_PREFIX}${slug}`;
            const headingId = `blk_wh_${crypto.randomUUID().slice(0, 10)}`;
            const bodyId = `blk_wb_${crypto.randomUUID().slice(0, 10)}`;
            const sourceCompartmentIds = [...new Set(cluster.memories.map((m) => m.compartmentId))];
            const seedInsights = extractVerifiedCandidateInsights(
              inferenceResult?.structuredCandidates,
              cluster.title,
              new Set(sourceCompartmentIds),
            );
            const created = deps.wikiStorage.createWikiPage({
              title: cluster.title, canonicalSlug: slug, compartmentId: targetCompartmentId, spaceId: targetSpaceId,
              ownershipMode: targetSpaceId === PERSONAL_KNOWLEDGE_SPACE_ID ? "personal_mountable" : "space_exclusive",
              wikiStatus: "seed", tags: [...new Set(["wiki", ...cluster.tags])].slice(0, 16),
              actorId: "silan:wiki_compiler", nowMs: now,
              blocks: [
                { id: headingId, kind: "heading", headingLevel: 1, content: cluster.title, sourceRef: compiledSourceRef },
                { id: bodyId, kind: "paragraph", content: formatCompiledBlockContent(cluster.title, cluster.memories, seedInsights), sourceRef: compiledSourceRef },
              ],
            });
            deps.wikiStorage.registerBlockSourceCompartments(created.id, headingId, sourceCompartmentIds);
            deps.wikiStorage.registerBlockSourceCompartments(created.id, bodyId, sourceCompartmentIds);
            replaceArtifactMemorySupportEdgesInDb(deps.db, {
              artifactKind: "wiki_block",
              artifactId: `${created.id}:${bodyId}`,
              artifactSpaceId: created.spaceId,
              artifactCompartmentId: created.compartmentId,
              supportingEntries: cluster.memories,
              nowMs: now,
            });
            createdNoteIds.push(created.id);
            for (const cmp of sourceCompartmentIds) touchedCompartments.add(cmp);
            touchedCompartments.add(created.compartmentId);
            estimatedCostUsd = Number((estimatedCostUsd + costPerPageUsd).toFixed(6));
          }
        }

        if (stoppedReason === "completed" && createdNoteIds.length === 0 && updatedSnapshots.length === 0 && createdMarginNoteIds.length === 0) {
          stoppedReason = "nothing_to_compile";
        }
      }
    }
  }

  const receiptSummary =
    budgetStatus === "skipped_budget_inquiry"
      ? `[skipped_budget_inquiry] ${decisionReason}；新建 ${createdNoteIds.length} 页、更新 ${updatedSnapshots.length} 页、边注 ${createdMarginNoteIds.length} 条。`
      : budgetStatus === "skipped_paused"
        ? `[skipped_paused] ${decisionReason}。`
        : budgetStatus === "aborted"
          ? `[aborted] 前台活跃，后台整理已立即让路（新建 ${createdNoteIds.length} 页、更新 ${updatedSnapshots.length} 页）。`
          : budgetStatus === "blocked_security"
            ? `[blocked_security] ${decisionReason}。`
            : stoppedReason === "budget_cap"
              ? `达到每日 5% 整理预算上限（$${dailyBudgetCapUsd.toFixed(4)}），已安全停止；新建 ${createdNoteIds.length} 页、更新 ${updatedSnapshots.length} 页、边注 ${createdMarginNoteIds.length} 条。`
              : `本次整理新建 ${createdNoteIds.length} 页、更新 ${updatedSnapshots.length} 页、生成边注 ${createdMarginNoteIds.length} 条（0 人工块触碰）。`;

  const batch = persistBatchRecord(deps.db, {
    batchId, compartmentId: targetCompartmentId, dayKey, spendDayKey, dailyBudgetCapUsd, estimatedCostUsd,
    createdNoteIds, updatedSnapshots, createdMarginNoteIds, touchedCompartments, receiptSummary: receiptSummary.slice(0, 600), stoppedReason, nowMs: now,
  });
  const lint = lintPersonalWiki(deps.wikiStorage, { compartmentId: input.compartmentId, spaceId: input.spaceId, excludedCompartmentIds, memoryStore: deps.memoryStore });
  const result = WikiCompileResultSchema.parse({ batch, lint });
  deps.onBudgetDecision?.({
    status: budgetStatus,
    exemptFromMeteredRatioCap,
    reason: decisionReason,
    ...(inferenceResult ? { inferenceResult } : {}),
  });
  return {
    result,
    budgetStatus,
    exemptFromMeteredRatioCap,
    reason: decisionReason,
    ...(inferenceResult ? { inferenceResult } : {}),
  };
}

/** Sleep-time Personal Wiki Compiler: backward-compatible wrapper returning contract-strict `WikiCompileResult`. */
export async function compilePersonalWiki(
  deps: PersonalWikiCompilerDeps,
  rawInput: Partial<WikiCompileInput> = {},
): Promise<WikiCompileResult> {
  return (await compilePersonalWikiWithBudget(deps, rawInput)).result;
}

/** 1-click atomic undo: restores snapshots (preserving concurrent human edits), deletes untouched seeds, dismisses 边注. */
export function undoWikiCompileBatch(
  deps: Pick<PersonalWikiCompilerDeps, "db" | "noteStore" | "marginNoteStore" | "wikiStorage" | "nowMs">,
  batchId: string,
): WikiUndoResult | null {
  const validBatchId = IdSchema.parse(batchId);
  initPersonalWikiCompilerSchema(deps.db);
  const row = deps.db.prepare(`SELECT * FROM wiki_compile_batches WHERE batch_id = ?`).get(validBatchId) as WikiBatchRow | undefined;
  if (!row) return null;
  if (row.status === "undone") {
    return WikiUndoResultSchema.parse({ batchId: validBatchId, status: "AlreadyUndone", restoredNoteIds: [], deletedSeedNoteIds: [], dismissedMarginNoteIds: [], conflicts: [] });
  }

  const now = deps.nowMs?.() ?? Date.now();
  const createdNoteIds = JSON.parse(row.created_note_ids_json) as string[];
  const updatedSnapshots = JSON.parse(row.updated_snapshots_json) as StoredUpdatedSnapshot[];
  const createdMarginNoteIds = JSON.parse(row.created_margin_note_ids_json) as string[];

  const seedConflicts: Array<{ noteId: string; expectedRevision: number; actualRevision: number }> = [];
  for (const seedId of createdNoteIds) {
    const seedDoc = deps.noteStore.getNote(seedId);
    if (seedDoc && seedDoc.revision !== 1) {
      seedConflicts.push({ noteId: seedId, expectedRevision: 1, actualRevision: seedDoc.revision });
    }
  }
  if (seedConflicts.length > 0) {
    return WikiUndoResultSchema.parse({
      batchId: validBatchId, status: "ConflictPreservedUserEdit",
      restoredNoteIds: [], deletedSeedNoteIds: [], dismissedMarginNoteIds: [], conflicts: seedConflicts,
    });
  }

  const restoreItems: BatchNoteSnapshotRestoreItem[] = updatedSnapshots.map((s) => ({
    noteId: s.noteId, spaceId: s.spaceId, expectedCurrentRevision: s.newRevision, title: s.title, tags: s.tags, blocks: s.blocks, nowMs: now,
  }));
  const restoreRes = deps.noteStore.restoreBatchSnapshots(restoreItems);
  if (restoreRes.status === "ConflictPreservedUserEdit") {
    return WikiUndoResultSchema.parse({
      batchId: validBatchId, status: "ConflictPreservedUserEdit",
      restoredNoteIds: [], deletedSeedNoteIds: [], dismissedMarginNoteIds: [], conflicts: restoreRes.conflicts,
    });
  }

  const deletedSeedNoteIds = createdNoteIds.filter((seedId) => deps.wikiStorage.deleteNoteIfUntouched(seedId, 1));
  for (const seedId of deletedSeedNoteIds) {
    deleteArtifactMemorySupportEdgesByPrefixInDb(deps.db, "wiki_block", `${seedId}:`);
  }
  const dismissedMarginNoteIds: string[] = [];
  for (const mgnId of createdMarginNoteIds) {
    try {
      deps.marginNoteStore.dismissMarginNote(mgnId, { nowMs: now });
      dismissedMarginNoteIds.push(mgnId);
    } catch (err) {
      if (!(err instanceof MarginNoteNotFoundError || err instanceof MarginNoteValidationError)) throw err;
    }
  }

  deps.db.prepare(`UPDATE wiki_compile_batches SET status = 'undone', undone_at_ms = ? WHERE batch_id = ?`).run(now, validBatchId);
  return WikiUndoResultSchema.parse({
    batchId: validBatchId, status: "Restored",
    restoredNoteIds: restoreRes.restored.map((d) => d.id), deletedSeedNoteIds, dismissedMarginNoteIds, conflicts: [],
  });
}
