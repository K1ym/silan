import { DatabaseSync } from "node:sqlite";
import type { HybridMemorySearchResult, MemoryEmbeddingMeta } from "../../contracts/src/index.ts";
import {
  assembleL0WithinBudget,
  assembleL1CatalogWithinBudget,
  computeMemoryBudgets,
  estimateMemoryTokens,
} from "./budget.ts";
import {
  isCompartmentShreddedInDb,
  linkExistingCheckpointCompartment,
  purgeCompartmentInTx,
  readCheckpoint,
  runStrictWalTruncateAndVacuum,
  saveCheckpointInTx,
} from "./checkpoints.ts";
import {
  getDailyConsolidationSpendUsd,
  listConflictCandidates,
  listConsolidationBatches,
  purgeCompartmentConsolidationInTx,
  resolveConflictCandidate,
  runIdleConsolidationInTx,
  undoConsolidationBatchInTx,
  type IdleConsolidationExtendedResult,
  type RunIdleConsolidationExtendedInput,
} from "./consolidation.ts";
import {
  archiveCompartmentMemoriesInTx,
  archiveMemoryEntryInTx,
  isEntryExcludedByDisclosure,
  isEntryExplicitlyGranted,
  isForeignBotEntry,
  listArchivedMemoryRows,
  wakeCompartmentMemoriesInTx,
  wakeMemoryEntryInTx,
} from "./disclosure.ts";
import type { ArchiveMemoryResult, BulkLifecycleResult } from "./disclosure.ts";
import { deleteNoteEmbeddingsInTx, SqliteBlobVectorIndex } from "./embeddings.ts";
import type { UpsertVectorInput, VectorIndexPort } from "./embeddings.ts";
import { executeHybridMemorySearchWithEntries } from "./hybrid-search.ts";
import type { HybridMemorySearchParams } from "./hybrid-search.ts";
import { insertMemorySuppression, upsertMemoryEntryInTx } from "./mutations.ts";
import {
  buildProgressiveMemoryIndexInDb,
  type AssembleProgressiveIndexOptions,
  type ProgressiveMemoryIndex,
} from "./progressive-index.ts";
import {
  assertValidContext,
  computeVisibleMemoryBasisFingerprintInDb,
  findMatchingSuppression,
  isForeignSpaceEntry,
  listActiveSuppressions,
  queryAccessLogRows,
  recordAccessLogEntry,
  scanVisibleEntriesForBudget,
} from "./query.ts";
import type { NormalizedAccessContext } from "./query.ts";
import { executeMemorySearch } from "./search.ts";
import { initMemorySchema, mapMemoryEntryRow, mapSuppressionRow } from "./schema.ts";
import { applyStoreStrictCompartmentPolicy, auditBatchMemoryReadInDb } from "./strict-compartment.ts";
import type { MemoryEntryRow, SuppressionRow } from "./schema.ts";
import { isEntryVisibleForTargetRef } from "./target-ref.ts";
import { CrossSpaceMemoryAccessError, MemoryValidationError } from "./types.ts";
import type {
  AssembledL0Result,
  AssembledL1Result,
  ConsolidationBatchSummary,
  ConversationCheckpoint,
  IdleConsolidationResult,
  MemoryAccessContext,
  MemoryAccessLogEntry,
  MemoryAccessOperation,
  MemoryConflictCandidate,
  MemoryConflictCandidateStatus,
  MemoryEvidenceResult,
  MemoryLayer,
  MemoryProjectionStoreOptions,
  MemorySuppression,
  MemorySuppressionInput,
  ProjectedMemoryEntry,
  PurgeCompartmentResult,
  RunIdleConsolidationInput,
  SaveCheckpointInput,
  SearchMemoryHit,
  SearchMemoryParams,
  UndoConsolidationOptions,
  UndoConsolidationResult,
  UpsertMemoryEntryInput,
} from "./types.ts";

/**
 * Ring-1.5 Rebuildable 5-Scope Memory Projection Store.
 * Owns memory_entries (single-head lineage + bitemporal), memory_fts (FTS5 trigram),
 * memory_access_log (real-name L0/L1/L2 & cross-space audit), memory_suppressions,
 * conversation_checkpoints, and atomic Ring-0-coupled compartment purge.
 */
export class MemoryProjectionStore {
  readonly dbPath: string | null;
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly nowMs: () => number;
  private readonly tokenEstimator: (text: string) => number;
  private readonly onPurgeCompartmentInTx?: (compartmentId: string, db: DatabaseSync) => void;
  private readonly resolveStrictCmp?: (spaceId: string) => string | null;
  private readonly listStrictCmps?: () => readonly string[];
  private readonly vectorIndex: SqliteBlobVectorIndex;
  private closed = false;

  constructor(opts: MemoryProjectionStoreOptions = {}) {
    if (opts.db && opts.dbPath) throw new MemoryValidationError("Provide either 'db' or 'dbPath', not both");
    this.ownsDb = !opts.db;
    this.dbPath = opts.db ? null : (opts.dbPath ?? ":memory:");
    this.db = opts.db ?? new DatabaseSync(this.dbPath!);
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.tokenEstimator = opts.estimateTokens ?? estimateMemoryTokens;
    this.onPurgeCompartmentInTx = opts.onPurgeCompartmentInTx;
    this.resolveStrictCmp = opts.resolveSpaceStrictCompartmentId;
    this.listStrictCmps = opts.listStrictCompartmentIds;
    initMemorySchema(this.db);
    this.vectorIndex = new SqliteBlobVectorIndex(this.db, this.nowMs);
  }

  private normCtx(raw: MemoryAccessContext): NormalizedAccessContext {
    return assertValidContext(applyStoreStrictCompartmentPolicy(raw, this.resolveStrictCmp, this.listStrictCmps));
  }

  getDatabase(): DatabaseSync {
    return this.db;
  }

  private runInTx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private logAccess(params: {
    actorId: string;
    operation: MemoryAccessOperation;
    layer: MemoryLayer;
    callerSpaceId: string | null;
    callerConversationId: string | null;
    targetMemoryId?: string | null;
    targetSpaceId?: string | null;
    targetCompartmentId?: string | null;
    crossSpace: boolean;
    allowed: boolean;
    resultCount: number;
  }): void {
    if (params.actorId.startsWith("mcp_client:") && params.operation !== "mcp_memory_read" && params.operation !== "mcp_memory_propose") return;
    recordAccessLogEntry(this.db, this.nowMs(), params, (convId, cmpId, ts) => {
      linkExistingCheckpointCompartment(this.db, convId, cmpId, "read", ts, params.callerSpaceId);
    });
  }

  private auditBatchRead(
    ctx: NormalizedAccessContext,
    operation: MemoryAccessOperation,
    layer: MemoryLayer,
    entries: readonly ProjectedMemoryEntry[],
  ): void {
    auditBatchMemoryReadInDb(this.db, this.nowMs(), ctx, operation, layer, entries);
  }

  upsertEntry(input: UpsertMemoryEntryInput): ProjectedMemoryEntry {
    const strictCmps = this.listStrictCmps ? new Set(this.listStrictCmps()) : undefined;
    return this.runInTx(() => upsertMemoryEntryInTx(this.db, input, this.nowMs(), strictCmps));
  }

  getLineageHistory(lineageId: string): ProjectedMemoryEntry[] {
    const rows = this.db
      .prepare(`SELECT * FROM memory_entries WHERE lineage_id = ? ORDER BY revision ASC`)
      .all(lineageId) as unknown as MemoryEntryRow[];
    return rows.map(mapMemoryEntryRow);
  }

  /**
   * Lists distinct non-empty `evidence_quote` values from superseded (`is_head = 0`) revisions
   * inside `compartmentId` whose lineage has an active (`is_head = 1`) head in the same compartment.
   * Fail-closed on shredded / excluded compartments, enforces `bot` / `botInSpace` & `conversation`
   * scope isolation (zero cross-bot or foreign-conversation oracle), and respects `excludedBotIds`.
   */
  listSupersededEvidenceQuotes(
    compartmentId: string,
    opts?: {
      excludedBotIds?: ReadonlySet<string>;
      excludedCompartmentIds?: ReadonlySet<string>;
      callerBotId?: string | null;
      conversationId?: string;
    },
  ): string[] {
    if (opts?.excludedCompartmentIds?.has(compartmentId) || isCompartmentShreddedInDb(this.db, compartmentId)) {
      return [];
    }
    const excludedBots = opts?.excludedBotIds ? [...opts.excludedBotIds] : [];
    const params: Array<string> = [compartmentId];
    let clauses = "";
    if (excludedBots.length > 0) {
      const ph = excludedBots.map(() => "?").join(", ");
      clauses += ` AND (old_e.bot_id IS NULL OR old_e.bot_id NOT IN (${ph})) AND (head_e.bot_id IS NULL OR head_e.bot_id NOT IN (${ph}))`;
      params.push(...excludedBots, ...excludedBots);
    }
    if (opts?.callerBotId) {
      clauses += ` AND (old_e.scope NOT IN ('bot', 'botInSpace') OR old_e.bot_id = ?) AND (head_e.scope NOT IN ('bot', 'botInSpace') OR head_e.bot_id = ?)`;
      params.push(opts.callerBotId, opts.callerBotId);
    } else {
      clauses += ` AND old_e.scope NOT IN ('bot', 'botInSpace') AND head_e.scope NOT IN ('bot', 'botInSpace')`;
    }
    if (opts?.conversationId) {
      clauses += ` AND (old_e.scope != 'conversation' OR old_e.conversation_id = ?) AND (head_e.scope != 'conversation' OR head_e.conversation_id = ?)`;
      params.push(opts.conversationId, opts.conversationId);
    } else {
      clauses += ` AND old_e.scope != 'conversation' AND head_e.scope != 'conversation'`;
    }
    const rows = this.db
      .prepare(
        `SELECT DISTINCT old_e.evidence_quote
         FROM memory_entries old_e
         INNER JOIN memory_entries head_e
           ON head_e.lineage_id = old_e.lineage_id
          AND head_e.is_head = 1
          AND head_e.compartment_id = old_e.compartment_id
          AND head_e.lifecycle_state = 'active'
         WHERE old_e.compartment_id = ?
           AND old_e.is_head = 0
           AND length(trim(old_e.evidence_quote)) >= 3
           AND trim(old_e.evidence_quote) != trim(head_e.evidence_quote)${clauses}
         ORDER BY old_e.recorded_at DESC
         LIMIT 500`,
      )
      .all(...params) as Array<{ evidence_quote: string }>;
    return rows.map((r) => r.evidence_quote.trim()).filter((q) => q.length >= 3);
  }

  addSuppression(input: MemorySuppressionInput): MemorySuppression {
    return insertMemorySuppression(this.db, input, this.nowMs());
  }

  listSuppressions(opts?: { includeInactive?: boolean }): MemorySuppression[] {
    if (!opts?.includeInactive) return listActiveSuppressions(this.db);
    const rows = this.db
      .prepare(`SELECT * FROM memory_suppressions ORDER BY created_at_ms ASC`)
      .all() as unknown as SuppressionRow[];
    return rows.map(mapSuppressionRow);
  }

  saveCheckpoint(input: SaveCheckpointInput): ConversationCheckpoint {
    return this.runInTx(() => saveCheckpointInTx(this.db, input, this.nowMs()));
  }

  getCheckpoint(conversationId: string): ConversationCheckpoint | null {
    return readCheckpoint(this.db, conversationId);
  }

  assembleL0(contextWindowTokens: number, rawCtx: MemoryAccessContext): AssembledL0Result {
    const ctx = this.normCtx(rawCtx);
    const asOfMs = rawCtx.asOfMs ?? this.nowMs();
    const { l0BudgetTokens } = computeMemoryBudgets(contextWindowTokens);
    const { entries, totalVisibleCount } = scanVisibleEntriesForBudget(this.db, ctx, asOfMs, {
      layer: "L0",
      budgetTokens: l0BudgetTokens,
      tokenEstimator: this.tokenEstimator,
    });
    const result = assembleL0WithinBudget(entries, l0BudgetTokens, this.tokenEstimator, totalVisibleCount);
    this.auditBatchRead(ctx, "assemble_l0", "L0", result.entries);
    return result;
  }

  assembleL1(contextWindowTokens: number, rawCtx: MemoryAccessContext): AssembledL1Result {
    const ctx = this.normCtx(rawCtx);
    const asOfMs = rawCtx.asOfMs ?? this.nowMs();
    const { l1BudgetTokens } = computeMemoryBudgets(contextWindowTokens);
    const { entries, totalVisibleCount } = scanVisibleEntriesForBudget(this.db, ctx, asOfMs, {
      layer: "L1",
      budgetTokens: l1BudgetTokens,
      tokenEstimator: this.tokenEstimator,
    });
    const result = assembleL1CatalogWithinBudget(entries, l1BudgetTokens, this.tokenEstimator, totalVisibleCount);
    const selectedIds = new Set(result.items.map((i) => i.id));
    this.auditBatchRead(
      ctx,
      "assemble_l1",
      "L1",
      entries.filter((c) => selectedIds.has(c.id)),
    );
    return result;
  }

  /** Computes a zero-audit-log SHA-256 basis fingerprint over currently visible active L0/L1 memories. */
  computeVisibleMemoryBasisFingerprint(rawCtx: MemoryAccessContext): string {
    const ctx = this.normCtx(rawCtx);
    const asOfMs = rawCtx.asOfMs ?? this.nowMs();
    return computeVisibleMemoryBasisFingerprintInDb(this.db, ctx, asOfMs);
  }

  isCompartmentShredded(compartmentId: string): boolean {
    return isCompartmentShreddedInDb(this.db, compartmentId);
  }

  private resolveAuthorizedDirectEntry(
    memoryId: string,
    ctx: NormalizedAccessContext,
    asOfMs: number,
    operation: "open_memory" | "read_evidence",
    includeExpired = false,
    includeArchived = false,
    allowUnpinnedTargetScoped = false,
  ): ProjectedMemoryEntry | null {
    const row = this.db.prepare(`SELECT * FROM memory_entries WHERE id = ?`).get(memoryId) as
      | MemoryEntryRow
      | undefined;
    if (!row) return null;
    const entry = mapMemoryEntryRow(row);
    const foreignSpace = isForeignSpaceEntry(entry, ctx.spaceId);
    const foreignBot = isForeignBotEntry(entry, ctx);
    const explicitGrant = isEntryExplicitlyGranted(entry, ctx.disclosure);

    const strictDenied =
      ctx.strictCompartmentId !== null &&
      (entry.compartmentId !== ctx.strictCompartmentId || entry.scope !== "space" || entry.spaceId !== ctx.spaceId);
    if (isEntryExcludedByDisclosure(entry, ctx.disclosure) || strictDenied) {
      this.logAccess({
        actorId: ctx.actorId,
        operation,
        layer: "L2",
        callerSpaceId: ctx.spaceId,
        callerConversationId: ctx.conversationId,
        targetMemoryId: entry.id,
        targetSpaceId: entry.spaceId ?? null,
        targetCompartmentId: entry.compartmentId,
        crossSpace: foreignSpace || foreignBot,
        allowed: false,
        resultCount: 0,
      });
      return null;
    }

    const crossSpaceDisallowed =
      !explicitGrant &&
      foreignSpace &&
      (!ctx.allowCrossSpace || (ctx.targetSpaceIds !== null && !ctx.targetSpaceIds.includes(entry.spaceId!)));

    if (crossSpaceDisallowed) {
      this.logAccess({
        actorId: ctx.actorId,
        operation,
        layer: "L2",
        callerSpaceId: ctx.spaceId,
        callerConversationId: ctx.conversationId,
        targetMemoryId: entry.id,
        targetSpaceId: entry.spaceId ?? null,
        targetCompartmentId: entry.compartmentId,
        crossSpace: true,
        allowed: false,
        resultCount: 0,
      });
      throw new CrossSpaceMemoryAccessError({
        memoryId: entry.id,
        callerSpaceId: ctx.spaceId,
        targetSpaceId: entry.spaceId ?? null,
      });
    }

    const denyScope =
      !explicitGrant &&
      ((entry.scope === "conversation" && entry.conversationId !== ctx.conversationId) ||
        foreignBot ||
        ((ctx.disclosure.callerMode === "bot" || ctx.botId !== null) &&
          !ctx.disclosure.shareOwnPrivateInSpaces &&
          ctx.spaceId !== null &&
          entry.scope === "bot" &&
          entry.botId === ctx.botId));

    if (denyScope) {
      this.logAccess({
        actorId: ctx.actorId,
        operation,
        layer: "L2",
        callerSpaceId: ctx.spaceId,
        callerConversationId: ctx.conversationId,
        targetMemoryId: entry.id,
        targetSpaceId: entry.spaceId ?? null,
        targetCompartmentId: entry.compartmentId,
        crossSpace: foreignSpace || foreignBot,
        allowed: false,
        resultCount: 0,
      });
      return null;
    }

    if (!(allowUnpinnedTargetScoped && ctx.targetRef === null) && !isEntryVisibleForTargetRef(entry.tags, ctx.targetRef)) {
      return null;
    }

    if (!includeArchived && entry.lifecycleState === "archived") {
      return null;
    }
    const effectiveValidAt = ctx.validAtMs ?? asOfMs;
    const effectiveRecordedAt = ctx.asOfRecordedMs;
    if (effectiveRecordedAt !== null) {
      const inTxnWindow =
        entry.recordedAtMs <= effectiveRecordedAt &&
        (entry.supersededAtMs === null || effectiveRecordedAt < entry.supersededAtMs);
      const inValidWindow =
        entry.validFromMs <= effectiveValidAt &&
        (entry.validToMs === null || effectiveValidAt < entry.validToMs) &&
        (includeExpired || entry.expiresAtMs === null || effectiveValidAt < entry.expiresAtMs);
      if (!inTxnWindow || !inValidWindow) return null;
      const maxRevRow = this.db
        .prepare(
          `SELECT MAX(revision) AS max_rev FROM memory_entries
           WHERE lineage_id = ? AND recorded_at <= ? AND (superseded_at IS NULL OR ? < superseded_at)`,
        )
        .get(entry.lineageId, effectiveRecordedAt, effectiveRecordedAt) as { max_rev: number | null } | undefined;
      if (maxRevRow?.max_rev == null || Number(maxRevRow.max_rev) !== entry.revision) return null;
    } else if (!includeExpired) {
      const isActive =
        entry.isHead &&
        entry.supersededAtMs === null &&
        entry.validFromMs <= effectiveValidAt &&
        (entry.validToMs === null || effectiveValidAt < entry.validToMs) &&
        (entry.expiresAtMs === null || effectiveValidAt < entry.expiresAtMs);
      if (!isActive) return null;
    } else if (ctx.validAtMs !== null) {
      const inValidWindow =
        entry.validFromMs <= effectiveValidAt &&
        (entry.validToMs === null || effectiveValidAt < entry.validToMs);
      if (!inValidWindow) return null;
    }
    const strictCmps = this.listStrictCmps
      ? new Set(this.listStrictCmps())
      : (ctx.strictCompartmentId ? new Set([ctx.strictCompartmentId]) : undefined);
    if (findMatchingSuppression(this.db, entry, strictCmps) !== null) {
      return null;
    }

    this.logAccess({
      actorId: ctx.actorId,
      operation,
      layer: "L2",
      callerSpaceId: ctx.spaceId,
      callerConversationId: ctx.conversationId,
      targetMemoryId: entry.id,
      targetSpaceId: entry.spaceId ?? null,
      targetCompartmentId: entry.compartmentId,
      crossSpace: foreignSpace || foreignBot || explicitGrant,
      allowed: true,
      resultCount: 1,
    });
    return entry;
  }

  openMemory(
    memoryId: string,
    rawCtx: MemoryAccessContext,
    opts?: {
      includeExpired?: boolean;
      includeHistory?: boolean;
      includeArchived?: boolean;
      allowUnpinnedTargetScoped?: boolean;
    },
  ): ProjectedMemoryEntry | null {
    const ctx = this.normCtx(rawCtx);
    return this.resolveAuthorizedDirectEntry(
      memoryId,
      ctx,
      rawCtx.asOfMs ?? this.nowMs(),
      "open_memory",
      Boolean(opts?.includeExpired || opts?.includeHistory),
      Boolean(opts?.includeArchived || ctx.disclosure.includeArchived),
      opts?.allowUnpinnedTargetScoped === true,
    );
  }

  /**
   * Builds a zero-body-leakage Progressive Disclosure Memory Map and multi-axis index
   * under the caller's exact compartment, disclosure, strictCompartmentId, and suppression gates.
   */
  assembleProgressiveIndex(
    rawCtx: MemoryAccessContext,
    opts?: AssembleProgressiveIndexOptions,
  ): ProgressiveMemoryIndex {
    const ctx = this.normCtx(rawCtx);
    const asOfMs = rawCtx.asOfMs ?? this.nowMs();
    return buildProgressiveMemoryIndexInDb(this.db, ctx, asOfMs, {
      ...opts,
      timeZone: opts?.timeZone ?? rawCtx.timeZone ?? "UTC",
    });
  }

  readMemoryEvidence(
    memoryId: string,
    rawCtx: MemoryAccessContext,
    opts?: { includeExpired?: boolean; includeHistory?: boolean; includeArchived?: boolean },
  ): MemoryEvidenceResult | null {
    const ctx = this.normCtx(rawCtx);
    const entry = this.resolveAuthorizedDirectEntry(
      memoryId,
      ctx,
      rawCtx.asOfMs ?? this.nowMs(),
      "read_evidence",
      Boolean(opts?.includeExpired || opts?.includeHistory),
      Boolean(opts?.includeArchived || ctx.disclosure.includeArchived),
    );
    if (!entry) return null;
    return {
      memoryId: entry.id,
      lineageId: entry.lineageId,
      revision: entry.revision,
      compartmentId: entry.compartmentId,
      scope: entry.scope,
      spaceId: entry.spaceId ?? null,
      provenance: entry.provenance,
      worldScope: entry.worldScope,
      evidenceQuote: entry.evidenceQuote,
      sourceRef: entry.sourceRef,
      validFromMs: entry.validFromMs,
      validToMs: entry.validToMs,
      expiresAtMs: entry.expiresAtMs,
      recordedAtMs: entry.recordedAtMs,
    };
  }

  searchMemory(params: SearchMemoryParams, rawCtx: MemoryAccessContext): SearchMemoryHit[] {
    const ctx = this.normCtx(rawCtx);
    const hits = executeMemorySearch(this.db, params, ctx, rawCtx.asOfMs ?? this.nowMs());
    this.auditBatchRead(
      ctx,
      "search_memory",
      "L2",
      hits.map((h) => h.entry),
    );
    return hits;
  }

  getVectorIndex(): VectorIndexPort {
    return this.vectorIndex;
  }

  upsertVector(input: UpsertVectorInput): MemoryEmbeddingMeta {
    return this.runInTx(() => this.vectorIndex.upsertVector(input));
  }

  deleteNoteEmbeddingsInTx(noteIds: readonly string[]): number {
    return deleteNoteEmbeddingsInTx(this.db, noteIds);
  }

  searchHybrid(params: HybridMemorySearchParams, rawCtx: MemoryAccessContext): HybridMemorySearchResult {
    const ctx = this.normCtx(rawCtx);
    const { result, entries } = executeHybridMemorySearchWithEntries(
      this.db,
      params,
      ctx,
      rawCtx.asOfMs ?? this.nowMs(),
    );
    this.auditBatchRead(ctx, "search_memory", "L2", entries);
    return result;
  }

  queryAccessLog(opts?: {
    crossSpaceOnly?: boolean;
    actorId?: string;
    clientId?: string;
    layer?: MemoryLayer;
    limit?: number;
    order?: "asc" | "desc";
  }): MemoryAccessLogEntry[] {
    return queryAccessLogRows(this.db, opts);
  }

  runIdleConsolidation(input: RunIdleConsolidationExtendedInput): IdleConsolidationExtendedResult {
    const now = input.nowMs ?? this.nowMs();
    const strictCompartmentIds = input.strictCompartmentIds ?? this.listStrictCmps?.();
    return this.runInTx(() => runIdleConsolidationInTx(this.db, { ...input, strictCompartmentIds }, now));
  }

  undoConsolidationBatch(batchId: string, nowMsOrOpts?: number | UndoConsolidationOptions): UndoConsolidationResult {
    const opts = typeof nowMsOrOpts === "number" ? { nowMs: nowMsOrOpts } : nowMsOrOpts;
    const strictCompartmentIds = opts?.strictCompartmentIds ?? this.listStrictCmps?.();
    return this.runInTx(() =>
      undoConsolidationBatchInTx(this.db, batchId, opts?.nowMs ?? this.nowMs(), { ...opts, strictCompartmentIds }),
    );
  }

  listConflictCandidates(opts?: {
    spaceId?: string;
    compartmentId?: string;
    status?: MemoryConflictCandidateStatus;
  }): MemoryConflictCandidate[] {
    return listConflictCandidates(this.db, opts);
  }

  resolveConflictCandidate(
    candidateId: string,
    status: "resolved" | "dismissed",
    nowMs?: number,
  ): MemoryConflictCandidate | null {
    return resolveConflictCandidate(this.db, candidateId, status, nowMs ?? this.nowMs());
  }

  listConsolidationBatches(opts?: { compartmentId?: string; limit?: number }): ConsolidationBatchSummary[] {
    return listConsolidationBatches(this.db, opts);
  }

  getDailyConsolidationSpendUsd(dayKeyOrNowMs?: string | number): number {
    return getDailyConsolidationSpendUsd(this.db, dayKeyOrNowMs ?? this.nowMs());
  }

  archiveMemory(memoryId: string, opts?: { archiveWeight?: number; nowMs?: number }): ArchiveMemoryResult | null {
    return this.runInTx(() => archiveMemoryEntryInTx(this.db, memoryId, opts?.nowMs ?? this.nowMs(), opts?.archiveWeight));
  }

  wakeMemory(memoryId: string, opts?: { restoreWeight?: number }): ArchiveMemoryResult | null {
    return this.runInTx(() => wakeMemoryEntryInTx(this.db, memoryId, opts?.restoreWeight));
  }

  archiveCompartmentMemories(
    compartmentId: string,
    opts?: { archiveWeight?: number; nowMs?: number },
  ): BulkLifecycleResult {
    return this.runInTx(() =>
      archiveCompartmentMemoriesInTx(this.db, compartmentId, opts?.nowMs ?? this.nowMs(), opts?.archiveWeight),
    );
  }

  wakeCompartmentMemories(
    compartmentId: string,
    opts?: { restoreWeight?: number; nowMs?: number; excludeArchivedBotIds?: readonly string[] },
  ): BulkLifecycleResult {
    return this.runInTx(() =>
      wakeCompartmentMemoriesInTx(this.db, compartmentId, opts?.nowMs ?? this.nowMs(), opts?.restoreWeight, opts?.excludeArchivedBotIds),
    );
  }

  listArchivedMemories(opts?: {
    compartmentId?: string;
    spaceId?: string;
    botId?: string;
    limit?: number;
  }): ProjectedMemoryEntry[] {
    return listArchivedMemoryRows(this.db, opts);
  }

  purgeCompartmentProjection(
    compartmentId: string,
    opts?: { skipVacuum?: boolean; botId?: string },
  ): PurgeCompartmentResult {
    const now = this.nowMs();
    const txResult = this.runInTx(() =>
      purgeCompartmentInTx(this.db, compartmentId, now, (cmpId, db) => {
        purgeCompartmentConsolidationInTx(db, cmpId, now);
        this.onPurgeCompartmentInTx?.(cmpId, db);
      }, { botId: opts?.botId }),
    );
    runStrictWalTruncateAndVacuum(this.db, `memory:${txResult.compartmentId}`, { skipVacuum: opts?.skipVacuum });
    return txResult;
  }

  close(): void {
    if (this.closed) return;
    if (this.ownsDb) this.db.close();
    this.closed = true;
  }
}
