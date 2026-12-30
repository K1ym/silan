import type { DatabaseSync } from "node:sqlite";
import {
  PlaybookV2Store,
  compilePersonalWiki,
  compilePersonalWikiWithBudget,
  distillMemCells,
  getWikiCompileBatchById,
  lintPersonalWiki,
  reconcileDerivedArtifactsAfterMemoryRetraction,
  undoWikiCompileBatch,
  type CommitmentStore,
  type LivingSynthesisStore,
  type MarginNoteStore,
  type MemoryRetractionCascadeInput,
  type MemoryRetractionCascadeResult,
  type PersonalWikiCompilerDeps,
  type SeamsEvolutionStore,
} from "../../../../packages/cognition/src/index.ts";
import { createMemoryStoreImeLookup } from "../../../../packages/ports/src/ime/index.ts";
import type {
  MemCellDistillInput,
  PreferenceSampleSet,
  UpdateMemoryInput,
  WikiCompileInput,
  WikiNoteStoragePort,
} from "../../../../packages/contracts/src/index.ts";
import {
  archiveBotInSpaceMemoriesInDb,
  auditExpandedMemoryHits,
  auditSearchMemoryBatch,
  collectOneHopNeighbors,
  createExternalMemoryProposal,
  deactivateMemorySuppressionInDb,
  deleteMemoryLineageInDb,
  detectProvenanceCycle,
  executeMemorySearch,
  findMatchingSuppression,
  getAuthorizedMemoryEntryInDb,
  getExternalMemoryProposal,
  getMemoryEntryRawInDb,
  getMemoryLifecycleTargetMetaInDb,
  getMemorySuppressionByIdInDb,
  getOutgoingEdgesForMemory,
  insertProvenanceEdgesInTx,
  inspectHybridRetrievalAvailability,
  listExternalMemoryProposals,
  listProvenanceEdgesForMemory,
  listVisibleMemoriesPaginatedInDb,
  loadCompiledSuppressions,
  mapMemoryEntryRow,
  recordAccessLogEntry,
  resolveExternalMemoryProposal,
  updateMemoryEntryRevisionInDb,
  upsertMemoryEntryInTx,
  wakeBotInSpaceMemoriesInDb,
  type MemoryAccessContext,
  type MemoryEntryRow,
  type MemoryProjectionStore,
  type ProjectedMemoryEntry,
} from "../../../../packages/memory/src/index.ts";
import type { NoteStore } from "../../../../packages/notes/src/index.ts";
import type { RouteSafeCommitmentStore, RouteSafeNoteStore } from "../types.ts";
import { getPreferenceSampleSetInDb, insertPreferenceSampleSetInDb } from "./preference-samples.ts";

function queryCountBySpace(rows: Array<{ space_id: string | null; cnt: number }>): Map<string, number> {
  const map = new Map<string, number>();
  for (const r of rows) {
    if (r.space_id) map.set(r.space_id, Number(r.cnt));
  }
  return map;
}

/**
 * Named daemon-side query facade over `cognition.sqlite` so HTTP routes never import `node:sqlite`,
 * call `.getDatabase()`, or execute raw `.prepare()` / `.exec()` SQL.
 */
export class CognitionQueryStore {
  private readonly memoryStore: MemoryProjectionStore;

  constructor(memoryStore: MemoryProjectionStore) {
    this.memoryStore = memoryStore;
  }

  private get db(): DatabaseSync {
    return this.memoryStore.getDatabase();
  }

  hasUnscopedGlobalMemoryInCompartment(compartmentId: string): boolean {
    const entry = this.db
      .prepare(`SELECT 1 FROM memory_entries WHERE compartment_id = ? AND space_id IS NULL LIMIT 1`)
      .get(compartmentId);
    if (entry !== undefined) return true;
    const sup = this.db
      .prepare(`SELECT 1 FROM memory_suppressions WHERE compartment_id = ? AND space_id IS NULL LIMIT 1`)
      .get(compartmentId);
    return sup !== undefined;
  }

  listMarginNoteIdsInCompartments(compartmentIds: readonly string[]): Set<string> {
    if (compartmentIds.length === 0) return new Set();
    try {
      const ph = compartmentIds.map(() => "?").join(", ");
      const rows = this.db
        .prepare(`SELECT DISTINCT margin_note_id FROM margin_note_compartments WHERE compartment_id IN (${ph})`)
        .all(...compartmentIds) as Array<{ margin_note_id: string }>;
      return new Set(rows.map((r) => r.margin_note_id));
    } catch {
      return new Set();
    }
  }

  getMarginNoteSpaceId(marginNoteId: string): string | undefined {
    try {
      const row = this.db
        .prepare(`SELECT space_id FROM margin_notes WHERE id = ?`)
        .get(marginNoteId) as { space_id: string } | undefined;
      return row?.space_id;
    } catch {
      return undefined;
    }
  }

  getSuppressionSpaceId(suppressionId: string): string | null | undefined {
    const row = this.db
      .prepare(`SELECT space_id FROM memory_suppressions WHERE id = ?`)
      .get(suppressionId) as { space_id: string | null } | undefined;
    return row?.space_id;
  }

  getConsolidationBatchCompartmentId(batchId: string): string | null | undefined {
    const row = this.db
      .prepare(`SELECT compartment_id FROM memory_consolidation_batches WHERE batch_id = ?`)
      .get(batchId) as { compartment_id: string | null } | undefined;
    return row?.compartment_id;
  }

  getConflictCandidateScope(conflictId: string): { spaceId: string | null; compartmentId: string } | undefined {
    const row = this.db
      .prepare(`SELECT space_id, compartment_id FROM memory_conflict_candidates WHERE id = ?`)
      .get(conflictId) as { space_id: string | null; compartment_id: string } | undefined;
    return row ? { spaceId: row.space_id, compartmentId: row.compartment_id } : undefined;
  }

  listVerifiedMemoryEntryRows(): MemoryEntryRow[] {
    return this.db
      .prepare(`SELECT * FROM memory_entries WHERE truth_record_id IS NOT NULL AND truth_verified = 1`)
      .all() as unknown as MemoryEntryRow[];
  }

  detectProvenanceCycle(sourceId: string, sourceLineageId: string, targetIds: readonly string[]) {
    return detectProvenanceCycle(this.db, sourceId, sourceLineageId, targetIds);
  }

  executeMemorySearch(
    input: Parameters<typeof executeMemorySearch>[1],
    normCtx: Parameters<typeof executeMemorySearch>[2],
    nowMs: number,
  ) {
    return executeMemorySearch(this.db, input, normCtx, nowMs);
  }

  collectOneHopNeighbors(
    seeds: Parameters<typeof collectOneHopNeighbors>[1],
    maxNeighbors: number,
  ) {
    return collectOneHopNeighbors(this.db, seeds, maxNeighbors);
  }

  auditSearchMemoryBatch(
    normCtx: Parameters<typeof auditSearchMemoryBatch>[1],
    entries: Parameters<typeof auditSearchMemoryBatch>[2],
    nowMs: number,
  ) {
    return auditSearchMemoryBatch(this.db, normCtx, entries, nowMs);
  }

  auditExpandedMemoryHits(
    ctx: Parameters<typeof auditExpandedMemoryHits>[1],
    entries: Parameters<typeof auditExpandedMemoryHits>[2],
    nowMs: number,
  ) {
    return auditExpandedMemoryHits(this.db, ctx, entries, nowMs);
  }

  recordAccessLog(nowMs: number, entry: Parameters<typeof recordAccessLogEntry>[2]) {
    return recordAccessLogEntry(this.db, nowMs, entry);
  }

  createExternalMemoryProposal(opts: Parameters<typeof createExternalMemoryProposal>[1]) {
    return createExternalMemoryProposal(this.db, opts);
  }

  findLatestVerifiedTruthRecordId(lineageId: string): string | null {
    const row = this.db
      .prepare(
        `SELECT truth_record_id FROM memory_entries
         WHERE lineage_id = ? AND truth_verified = 1 AND truth_record_id IS NOT NULL
         ORDER BY revision DESC LIMIT 1`,
      )
      .get(lineageId) as { truth_record_id: string } | undefined;
    return row?.truth_record_id ?? null;
  }

  memoryEntryExists(entryId: string): boolean {
    return Boolean(this.db.prepare(`SELECT id FROM memory_entries WHERE id = ?`).get(entryId));
  }

  getLineageHeadEntry(lineageId: string): ProjectedMemoryEntry | null {
    const row = this.db
      .prepare(`SELECT * FROM memory_entries WHERE lineage_id = ? AND is_head = 1`)
      .get(lineageId) as MemoryEntryRow | undefined;
    return row ? mapMemoryEntryRow(row) : null;
  }

  private runInTransaction<T>(fn: (db: DatabaseSync) => T): T {
    const db = this.db;
    db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn(db);
      db.exec("COMMIT");
      return out;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  upsertRevisionWithEdgesInTx(
    entryInput: Parameters<typeof upsertMemoryEntryInTx>[1],
    recordedAtMs: number,
    strictCompartmentIds: ReadonlySet<string>,
    edgeInputs: Parameters<typeof insertProvenanceEdgesInTx>[1],
  ) {
    return this.runInTransaction((cogDb) => {
      const entry = upsertMemoryEntryInTx(cogDb, entryInput, recordedAtMs, strictCompartmentIds);
      const edges = edgeInputs.length > 0 ? insertProvenanceEdgesInTx(cogDb, edgeInputs) : [];
      return { entry, edges };
    });
  }

  insertPreferenceSampleSet(sampleSet: PreferenceSampleSet): void {
    insertPreferenceSampleSetInDb(this.db, sampleSet);
  }

  getPreferenceSampleSet(sampleSetId: string, spaceId: string): PreferenceSampleSet | null {
    return getPreferenceSampleSetInDb(this.db, sampleSetId, spaceId);
  }

  archiveBotInSpaceMemories(botId: string, nowMs: number, archiveWeight?: number): number {
    return archiveBotInSpaceMemoriesInDb(this.db, botId, nowMs, archiveWeight);
  }

  wakeBotInSpaceMemories(botId: string, activeSpaceIds: readonly string[], restoreWeight?: number): number {
    return wakeBotInSpaceMemoriesInDb(this.db, botId, activeSpaceIds, restoreWeight);
  }

  getMemoryLifecycleTargetMeta(memoryId: string) {
    return getMemoryLifecycleTargetMetaInDb(this.db, memoryId);
  }

  listVisibleMemoriesPaginated(
    ctx: MemoryAccessContext,
    nowMs: number,
    opts?: Parameters<typeof listVisibleMemoriesPaginatedInDb>[3],
  ) {
    return listVisibleMemoriesPaginatedInDb(this.db, ctx, nowMs, opts);
  }

  getMemoryEntryRaw(memoryId: string) {
    return getMemoryEntryRawInDb(this.db, memoryId);
  }

  getAuthorizedMemoryEntry(
    memoryId: string,
    ctx: Parameters<typeof getAuthorizedMemoryEntryInDb>[2],
    opts?: Parameters<typeof getAuthorizedMemoryEntryInDb>[3],
  ) {
    return getAuthorizedMemoryEntryInDb(this.db, memoryId, ctx, opts);
  }

  loadCompiledSuppressions() {
    return loadCompiledSuppressions(this.db);
  }

  findMatchingSuppression(
    candidate: Parameters<typeof findMatchingSuppression>[1],
    strictCompartmentIds?: ReadonlySet<string>,
  ) {
    return findMatchingSuppression(this.db, candidate, strictCompartmentIds);
  }

  getOutgoingEdgesForMemory(memoryId: string) {
    return getOutgoingEdgesForMemory(this.db, memoryId);
  }

  listProvenanceEdgesForMemory(memoryId: string) {
    return listProvenanceEdgesForMemory(this.db, memoryId);
  }

  getMemorySuppressionById(id: string) {
    return getMemorySuppressionByIdInDb(this.db, id);
  }

  deactivateMemorySuppression(id: string) {
    return deactivateMemorySuppressionInDb(this.db, id);
  }

  updateMemoryEntryRevision(
    id: string,
    input: UpdateMemoryInput,
    nowMs: number,
    strictCompartmentIds: ReadonlySet<string>,
  ) {
    return updateMemoryEntryRevisionInDb(this.db, id, input, nowMs, strictCompartmentIds);
  }

  deleteMemoryLineage(id: string, nowMs: number) {
    return deleteMemoryLineageInDb(this.db, id, nowMs);
  }

  listLineageRevisionsRaw(lineageId: string): ProjectedMemoryEntry[] {
    const rows = this.db
      .prepare(`SELECT * FROM memory_entries WHERE lineage_id = ? ORDER BY revision ASC`)
      .all(lineageId) as unknown as MemoryEntryRow[];
    return rows.map(mapMemoryEntryRow);
  }

  reconcileMemoryRetraction(
    params: {
      synthesisStore?: LivingSynthesisStore;
      noteStore?: RouteSafeNoteStore;
      playbookStore?: PlaybookV2Store;
      seamsStore?: SeamsEvolutionStore;
      commitmentStore?: RouteSafeCommitmentStore;
      resetPreferenceTrialCounter?: (spaceId: string, dimension?: string) => void;
      strictCompartmentIds?: ReadonlySet<string>;
      nowMs?: () => number;
    },
    input: MemoryRetractionCascadeInput,
  ): MemoryRetractionCascadeResult {
    return reconcileDerivedArtifactsAfterMemoryRetraction(
      {
        cognitionDb: this.db,
        memoryStore: this.memoryStore,
        synthesisStore: params.synthesisStore,
        noteStore: params.noteStore,
        playbookStore: params.playbookStore,
        seamsStore: params.seamsStore,
        commitmentStore: params.commitmentStore as CommitmentStore | undefined,
        resetPreferenceTrialCounter: params.resetPreferenceTrialCounter,
        strictCompartmentIds: params.strictCompartmentIds,
        nowMs: params.nowMs,
      },
      input,
    );
  }

  listExternalMemoryProposals(opts?: Parameters<typeof listExternalMemoryProposals>[1]) {
    return listExternalMemoryProposals(this.db, opts);
  }

  getExternalMemoryProposal(proposalId: string) {
    return getExternalMemoryProposal(this.db, proposalId);
  }

  resolveExternalMemoryProposal(opts: Parameters<typeof resolveExternalMemoryProposal>[1]) {
    return resolveExternalMemoryProposal(this.db, opts);
  }

  getWikiCompileBatch(batchId: string) {
    return getWikiCompileBatchById(this.db, batchId);
  }

  lintPersonalWiki(
    wikiStorage: WikiNoteStoragePort,
    opts?: Omit<NonNullable<Parameters<typeof lintPersonalWiki>[1]>, "memoryStore">,
  ) {
    return lintPersonalWiki(wikiStorage, { ...opts, memoryStore: this.memoryStore });
  }

  createImeLookup(opts?: Parameters<typeof createMemoryStoreImeLookup>[1]) {
    return createMemoryStoreImeLookup(this.memoryStore, opts);
  }

  compilePersonalWiki(
    params: {
      noteStore: RouteSafeNoteStore;
      marginNoteStore: MarginNoteStore;
      wikiStorage: WikiNoteStoragePort;
      defaultDailyBudgetUsd: number;
      excludedCompartmentIds?: readonly string[];
      excludedBotIds?: readonly string[];
      strictCompartmentIds?: readonly string[];
      nowMs: () => number;
    },
    input: WikiCompileInput,
  ) {
    return compilePersonalWiki(
      {
        db: this.db,
        memoryStore: this.memoryStore,
        ...params,
        noteStore: params.noteStore as NoteStore,
      },
      input,
    );
  }

  compilePersonalWikiWithBudget(
    params: Omit<PersonalWikiCompilerDeps, "db" | "memoryStore" | "noteStore"> & {
      noteStore: RouteSafeNoteStore;
    },
    input: WikiCompileInput,
  ) {
    return compilePersonalWikiWithBudget(
      {
        db: this.db,
        memoryStore: this.memoryStore,
        ...params,
        noteStore: params.noteStore as NoteStore,
      },
      input,
    );
  }

  undoWikiCompileBatch(
    params: {
      noteStore: RouteSafeNoteStore;
      marginNoteStore: MarginNoteStore;
      wikiStorage: WikiNoteStoragePort;
      nowMs: () => number;
    },
    batchId: string,
  ) {
    return undoWikiCompileBatch({ db: this.db, ...params, noteStore: params.noteStore as NoteStore }, batchId);
  }

  distillMemCells(
    params: Omit<Parameters<typeof distillMemCells>[0], "db" | "memoryStore" | "commitmentStore"> & {
      commitmentStore: RouteSafeCommitmentStore;
    },
    input: MemCellDistillInput,
  ) {
    return distillMemCells(
      {
        db: this.db,
        memoryStore: this.memoryStore,
        ...params,
        commitmentStore: params.commitmentStore as CommitmentStore,
      },
      input,
    );
  }

  countPerSpaceCognitionAggregates(): {
    noteCounts: Map<string, number>;
    openCmtCounts: Map<string, number>;
  } {
    return {
      noteCounts: queryCountBySpace(
        this.db.prepare(`SELECT space_id, COUNT(*) AS cnt FROM notes GROUP BY space_id`).all() as Array<{
          space_id: string | null;
          cnt: number;
        }>,
      ),
      openCmtCounts: queryCountBySpace(
        this.db
          .prepare(
            `SELECT space_id, COUNT(*) AS cnt FROM commitment_ledger
             WHERE status IN ('proposed', 'acknowledged', 'accepted', 'disputed')
             GROUP BY space_id`,
          )
          .all() as Array<{ space_id: string | null; cnt: number }>,
      ),
    };
  }

  listImpactedPlaybookIsolatedRunIds(compartmentId: string, opts?: { botId?: string }): string[] {
    try {
      const pbTable = this.db
        .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'playbook_runs'`)
        .get();
      if (!pbTable) return [];
      return new PlaybookV2Store({ db: this.db }).listImpactedIsolatedRunIds(compartmentId, opts);
    } catch {
      return [];
    }
  }

  inspectHybridRetrievalAvailability(opts?: {
    modelId?: string | null;
    compartmentIds?: readonly string[];
    spaceId?: string | null;
  }) {
    return inspectHybridRetrievalAvailability(this.db, opts);
  }
}

const fallbackQueryStoreCache = new WeakMap<object, CognitionQueryStore>();

/**
 * Resolves the active `CognitionQueryStore` from deps (falling back lazily for minimal unit-test mocks
 * that supply `memoryStore` without `cognitionQueries`).
 */
export function resolveCognitionQueries(deps: {
  cognitionQueries?: CognitionQueryStore;
  memoryStore: object;
}): CognitionQueryStore {
  if (deps.cognitionQueries) return deps.cognitionQueries;
  let cached = fallbackQueryStoreCache.get(deps.memoryStore);
  if (!cached) {
    cached = new CognitionQueryStore(deps.memoryStore as MemoryProjectionStore);
    fallbackQueryStoreCache.set(deps.memoryStore, cached);
  }
  return cached;
}
