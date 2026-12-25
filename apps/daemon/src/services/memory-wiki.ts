import crypto from "node:crypto";
import {
  isB2EligibleSegment,
  planB2PostTurnDistillation,
  recordUserOverrideFeedback,
  toMemCellFactDrafts,
} from "../../../../packages/cognition/src/index.ts";
import {
  COMMITMENT_DIRECTION_LABELS,
  DailyCalendarMonthSummarySchema,
  DailySnapshotSchema,
  PERSONAL_KNOWLEDGE_SPACE_ID,
  type DailyCalendarDaySummary,
  type DailyCalendarMonthSummary,
  type DailyFollowupItem,
  type DailySnapshot,
  type HybridMemoryRoutePort,
  type ModelCatalogRoutePort,
  type NoteDocument,
  type NoteMountRoutePort,
  type TodayNoteRoutePort,
  type WikiNoteStoragePort,
} from "../../../../packages/contracts/src/index.ts";
import {
  deleteNoteEmbeddingsInTx,
  loadCompiledSuppressions,
  mapMemoryEntryRow,
  matchesCompiledSuppression,
  type MemoryEntryRow,
} from "../../../../packages/memory/src/index.ts";
import {
  createSharedSpaceSnapshotFromNote,
  createWikiNoteStoragePort,
  getDailyNoteByDate,
  getOrCreateDailyNote,
  listDailyNoteMonthIndex,
  listNoteSpaceMounts,
  recommendSpacesForNote,
  replaceNoteSpaceMounts,
  type NoteEditOp,
} from "../../../../packages/notes/src/index.ts";
import {
  detectGatewayEmbeddings,
  filterModelCatalog,
  loadBuiltinModelCatalog,
} from "../../../../packages/ports/src/model/index.ts";
import { isCompartmentShreddedAnywhere, isSpaceCompartmentShredded, validateRunBasis } from "../runtime/basis.ts";
import { collectLiveMemoryExclusions } from "../runtime/bot-turn.ts";
import { getCallerSpaceScanner } from "../runtime/tools.ts";
import { inspectSensitiveWritePayload, resolveSensitiveWriteFirewall } from "../security/sensitive-write-guard.ts";
import { getSharedSpaceStrictCompartment, listSharedSpaceCompartmentIds } from "../security/shared-space-policy.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import type {
  AuthSecurityDeps,
  DaemonAuthContext,
  DaemonDeps,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
} from "../types.ts";

type WikiExclusionDeps = Pick<RouteStorageCoreDeps, "store"> & Pick<RouteMemoryWikiDeps, "memoryStore" | "cognitionQueries">;
type PostTurnDistillDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "cognitionQueries" | "commitmentStore"> &
  Pick<AuthSecurityDeps, "getScannerForSpace" | "scanner">;
type UserOverrideFeedbackDeps = Pick<RouteStorageCoreDeps, "kernel" | "store"> &
  Partial<Pick<RouteStorageCoreDeps, "nowMs">> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Pick<AuthSecurityDeps, "getScannerForSpace" | "scanner"> &
  Partial<Pick<AuthSecurityDeps, "leakFirewall" | "getLeakFirewallForAuth" | "getLeakFirewallForSpace">>;

export function collectWikiExclusions(
  deps: WikiExclusionDeps,
  opts?: { allowSharedSpaceId?: string | null; allowArchivedSpaceId?: string | null },
): { excludedCompartmentIds: string[]; excludedBotIds: string[] } {
  const live = collectLiveMemoryExclusions(deps, { callerMode: "silan_brain" });
  const excluded = new Set<string>(live.excludedCompartmentIds ?? []);
  const allowStrictCmp = opts?.allowSharedSpaceId ? getSharedSpaceStrictCompartment(deps, opts.allowSharedSpaceId) : null;
  for (const cmp of listSharedSpaceCompartmentIds(deps)) if (cmp !== allowStrictCmp) excluded.add(cmp);
  for (const sp of deps.store.listSpaces({ includeArchived: true })) {
    if (sp.status === "dropped" || (sp.lifecycleState === "archived" && sp.id !== opts?.allowArchivedSpaceId)) {
      excluded.add(sp.compartmentId);
    }
  }
  for (const cmp of deps.store.isolated.listAllIsolatedCompartmentIds()) excluded.add(cmp);
  return { excludedCompartmentIds: [...excluded], excludedBotIds: live.excludedBotIds ?? [] };
}

/** Filters margin notes against excluded compartments (`ShredPending`, shredded, `!shareWithBrain`, `sealed_runs`, other shared/archived spaces) via both owning compartment and `margin_note_compartments`. */
export function filterVisibleMarginNotes<T extends { id: string; compartmentId: string }>(
  deps: WikiExclusionDeps,
  marginNotes: readonly T[],
  opts?: { allowSpaceId?: string | null },
): T[] {
  if (marginNotes.length === 0) return [];
  const allowSpaceId = opts?.allowSpaceId && opts.allowSpaceId !== PERSONAL_KNOWLEDGE_SPACE_ID ? opts.allowSpaceId : null;
  const exclIds = collectWikiExclusions(deps, { allowSharedSpaceId: allowSpaceId, allowArchivedSpaceId: allowSpaceId }).excludedCompartmentIds;
  if (exclIds.length === 0) return [...marginNotes];
  const exclSet = new Set(exclIds);
  const exclMarginIds = resolveCognitionQueries(deps).listMarginNoteIdsInCompartments(exclIds);
  return marginNotes.filter((m) => !exclSet.has(m.compartmentId) && !exclMarginIds.has(m.id));
}

function utcDayFromMs(tsMs: number): string {
  return new Date(tsMs).toISOString().slice(0, 10);
}

function monthBoundsMs(month: string): { startMs: number; endMs: number } {
  const [yStr, mStr] = month.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const startMs = Date.UTC(y, m - 1, 1, 0, 0, 0, 0);
  const endMs = Date.UTC(y, m, 1, 0, 0, 0, 0);
  return { startMs, endMs };
}

function dayBoundsMs(date: string): { startMs: number; endMs: number } {
  const [yStr, mStr, dStr] = date.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const startMs = Date.UTC(y, m - 1, d, 0, 0, 0, 0);
  const endMs = Date.UTC(y, m - 1, d + 1, 0, 0, 0, 0);
  return { startMs, endMs };
}

function buildExcludedNotInClause(col: string, excluded?: readonly string[]): { sql: string; params: string[] } {
  if (!excluded || excluded.length === 0) return { sql: "", params: [] };
  const ph = excluded.map(() => "?").join(", ");
  return { sql: `AND ${col} NOT IN (${ph})`, params: [...excluded] };
}

function buildExcludedBotClause(excludedBotIds?: readonly string[]): { sql: string; params: string[] } {
  if (!excludedBotIds || excludedBotIds.length === 0) return { sql: "", params: [] };
  const ph = excludedBotIds.map(() => "?").join(", ");
  return { sql: `AND (bot_id IS NULL OR bot_id NOT IN (${ph}))`, params: [...excludedBotIds] };
}

function buildExcludedWikiBatchClause(excluded?: readonly string[]): { sql: string; params: string[] } {
  if (!excluded || excluded.length === 0) return { sql: "", params: [] };
  const ph = excluded.map(() => "?").join(", ");
  return {
    sql: `AND compartment_id NOT IN (${ph}) AND batch_id NOT IN (SELECT batch_id FROM wiki_compile_batch_compartments WHERE compartment_id IN (${ph}))`,
    params: [...excluded, ...excluded],
  };
}

/** Concrete Rank-8 Today adapter composing Rank-5 daily note index + memories + wiki updates + follow-ups. */
export function createDaemonTodayNotePort(deps: DaemonDeps): TodayNoteRoutePort {
  const cogDb = deps.memoryStore.getDatabase();

  return {
    getDailyCalendarMonth({ month, excludedCompartmentIds, excludedBotIds, includeArchived }): DailyCalendarMonthSummary {
      const noteDays = listDailyNoteMonthIndex(cogDb, { month, excludedCompartmentIds });
      const byDate = new Map<string, DailyCalendarDaySummary>();
      const ensure = (date: string): DailyCalendarDaySummary => {
        let cur = byDate.get(date);
        if (!cur) {
          cur = { date, noteId: null, hasNote: false, blockCount: 0, memoryCount: 0, wikiUpdateCount: 0, followupCount: 0 };
          byDate.set(date, cur);
        }
        return cur;
      };

      for (const nd of noteDays) {
        const cur = ensure(nd.date);
        cur.noteId = nd.noteId;
        cur.hasNote = nd.hasNote;
        cur.blockCount = nd.blockCount;
      }

      const { startMs, endMs } = monthBoundsMs(month);
      const exclMem = buildExcludedNotInClause("compartment_id", excludedCompartmentIds);
      const exclBot = buildExcludedBotClause(excludedBotIds);
      const lifecycleClause = includeArchived ? "" : `AND lifecycle_state = 'active'`;
      const suppressions = loadCompiledSuppressions(cogDb);
      const strictCmps = new Set(listSharedSpaceCompartmentIds(deps));
      const memRows = cogDb
        .prepare(
          `SELECT * FROM memory_entries
           WHERE is_head = 1 AND superseded_at IS NULL ${lifecycleClause}
             AND recorded_at >= ? AND recorded_at < ? ${exclMem.sql} ${exclBot.sql}`,
        )
        .all(startMs, endMs, ...exclMem.params, ...exclBot.params) as unknown as MemoryEntryRow[];
      for (const row of memRows) {
        const mapped = mapMemoryEntryRow(row);
        if (suppressions.length > 0 && matchesCompiledSuppression(suppressions, mapped, strictCmps)) continue;
        const day = utcDayFromMs(mapped.recordedAtMs);
        if (day.startsWith(`${month}-`)) ensure(day).memoryCount += 1;
      }

      try {
        const exclWiki = buildExcludedWikiBatchClause(excludedCompartmentIds);
        const wikiRows = cogDb
          .prepare(
            `SELECT day_key, COUNT(*) AS cnt FROM wiki_compile_batches
             WHERE status = 'applied' AND day_key >= ? AND day_key <= ? ${exclWiki.sql}
             GROUP BY day_key`,
          )
          .all(`${month}-01`, `${month}-31`, ...exclWiki.params) as Array<{ day_key: string; cnt: number }>;
        for (const r of wikiRows) ensure(r.day_key).wikiUpdateCount += Number(r.cnt);
      } catch { /* compiler table absent in minimal DB */ }

      const exclSet = new Set(excludedCompartmentIds ?? []);
      for (const cm of deps.commitmentStore.listCommitments({ openOnly: true })) {
        if (exclSet.has(cm.compartmentId)) continue;
        if (typeof cm.dueAtMs === "number" && cm.dueAtMs >= startMs && cm.dueAtMs < endMs) {
          const day = utcDayFromMs(cm.dueAtMs);
          if (day.startsWith(`${month}-`)) ensure(day).followupCount += 1;
        }
      }

      return DailyCalendarMonthSummarySchema.parse({
        month,
        days: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
      });
    },

    getDailySnapshot({ date, ensureNote, actorId, excludedCompartmentIds, excludedBotIds }): DailySnapshot {
      const note = ensureNote
        ? getOrCreateDailyNote(deps.noteStore, { dateKey: date, actorId, nowMs: deps.nowMs() })
        : getDailyNoteByDate(deps.noteStore, date);

      const { startMs, endMs } = dayBoundsMs(date);
      const exclMem = buildExcludedNotInClause("compartment_id", excludedCompartmentIds);
      const exclBot = buildExcludedBotClause(excludedBotIds);
      const suppressions = loadCompiledSuppressions(cogDb);
      const strictCmps = new Set(listSharedSpaceCompartmentIds(deps));
      const fetchLimit = suppressions.length > 0 ? 200 : 50;
      const rawMemRows = cogDb
        .prepare(
          `SELECT * FROM memory_entries
           WHERE is_head = 1 AND superseded_at IS NULL AND lifecycle_state = 'active'
             AND ((recorded_at >= ? AND recorded_at < ?) OR source_ref LIKE ?)
             ${exclMem.sql} ${exclBot.sql}
           ORDER BY recorded_at DESC LIMIT ?`,
        )
        .all(startMs, endMs, `%${date}%`, ...exclMem.params, ...exclBot.params, fetchLimit) as unknown as MemoryEntryRow[];
      const memRows = rawMemRows
        .map(mapMemoryEntryRow)
        .filter((m) => suppressions.length === 0 || !matchesCompiledSuppression(suppressions, m, strictCmps))
        .slice(0, 50);

      const wikiUpdates: DailySnapshot["wikiUpdates"] = [];
      try {
        const exclWiki = buildExcludedWikiBatchClause(excludedCompartmentIds);
        const batchRows = cogDb
          .prepare(
            `SELECT batch_id, created_note_ids_json, updated_snapshots_json, receipt_summary, created_at_ms
             FROM wiki_compile_batches
             WHERE status = 'applied' AND day_key = ? ${exclWiki.sql}
             ORDER BY created_at_ms DESC LIMIT 20`,
          )
          .all(date, ...exclWiki.params) as Array<{
          batch_id: string;
          created_note_ids_json: string;
          updated_snapshots_json: string;
          receipt_summary: string;
          created_at_ms: number;
        }>;
        for (const r of batchRows) {
          const createdNoteIds = JSON.parse(r.created_note_ids_json) as string[];
          const snaps = JSON.parse(r.updated_snapshots_json) as Array<{ noteId: string }>;
          wikiUpdates.push({
            batchId: r.batch_id,
            createdNoteIds,
            updatedNoteIds: snaps.map((s) => s.noteId),
            receiptSummary: r.receipt_summary,
            createdAtMs: Number(r.created_at_ms),
          });
        }
      } catch { /* ignore */ }

      const exclSet = new Set(excludedCompartmentIds ?? []);
      const owedByMe: DailyFollowupItem[] = [];
      const owedToMe: DailyFollowupItem[] = [];
      for (const cm of deps.commitmentStore.listCommitments({ openOnly: true })) {
        if (exclSet.has(cm.compartmentId)) continue;
        const item: DailyFollowupItem = {
          id: cm.id,
          spaceId: cm.spaceId,
          title: cm.title,
          direction: cm.direction,
          directionLabel: COMMITMENT_DIRECTION_LABELS[cm.direction],
          status: cm.status,
          ...(cm.dueAtMs !== undefined ? { dueAtMs: cm.dueAtMs } : {}),
        };
        if (cm.direction === "owed_by_me") owedByMe.push(item);
        else owedToMe.push(item);
      }

      const lastCompileReceipt = wikiUpdates[0]
        ? {
            batchId: wikiUpdates[0].batchId,
            receiptSummary: wikiUpdates[0].receiptSummary,
            createdAtMs: wikiUpdates[0].createdAtMs,
          }
        : null;

      return DailySnapshotSchema.parse({
        date,
        note,
        distilledMemories: memRows.map((m) => ({
          id: m.id,
          title: m.title,
          content: m.content,
          provenance: m.provenance,
          ...(m.sourceRef ? { sourceRef: m.sourceRef } : {}),
          recordedAtMs: m.recordedAtMs,
        })),
        wikiUpdates,
        followups: { owedByMe, owedToMe },
        lastCompileReceipt,
      });
    },

    upsertDailyNote(params): NoteDocument {
      const existing = getDailyNoteByDate(deps.noteStore, params.date);
      const now = params.nowMs ?? deps.nowMs();
      if (!existing) {
        return getOrCreateDailyNote(deps.noteStore, {
          dateKey: params.date,
          actorId: params.actorId,
          title: params.title,
          markdown: params.markdown,
          blocks: params.blocks,
          tags: params.tags,
          nowMs: now,
        });
      }
      const baseRevision = params.baseRevision ?? existing.revision;
      if (params.markdown !== undefined) {
        return deps.noteStore.importMarkdownIntoNote(existing.id, {
          baseRevision,
          markdown: params.markdown,
          author: params.author,
          actorId: params.actorId,
          title: params.title,
          tags: params.tags,
          nowMs: now,
        });
      }
      const ops: NoteEditOp[] = [];
      if (params.blocks !== undefined) {
        const existingById = new Map(existing.blocks.map((b) => [b.id, b]));
        const incomingIds = new Set(params.blocks.map((b) => b.id).filter((id): id is string => Boolean(id)));
        for (const oldBlk of existing.blocks) {
          if (!incomingIds.has(oldBlk.id)) ops.push({ op: "delete", blockId: oldBlk.id });
        }
        let prevId: string | null = null;
        for (const blk of params.blocks) {
          if (blk.id && existingById.has(blk.id)) {
            ops.push({ op: "update", blockId: blk.id, kind: blk.kind, headingLevel: blk.headingLevel, content: blk.content, sourceRef: blk.sourceRef });
            prevId = blk.id;
          } else {
            const newId = blk.id ?? `blk_${crypto.randomUUID().slice(0, 12)}`;
            ops.push({ op: "insert", id: newId, afterBlockId: prevId, kind: blk.kind, headingLevel: blk.headingLevel, content: blk.content, sourceRef: blk.sourceRef });
            prevId = newId;
          }
        }
      }
      return deps.noteStore.applyEdits(existing.id, {
        baseRevision,
        author: params.author,
        actorId: params.actorId,
        title: params.title,
        tags: params.tags,
        operations: ops,
        nowMs: now,
      });
    },
  };
}

/** Concrete Rank-8 Note Mount adapter over `packages/notes/src/mounts.ts`. */
export function createDaemonNoteMountPort(deps: DaemonDeps): NoteMountRoutePort {
  const db = deps.noteStore.getDatabase();
  return {
    listMounts(noteId) {
      const note = deps.noteStore.getNote(noteId);
      if (!note) return null;
      return { ownershipMode: note.ownershipMode ?? "space_exclusive", mounts: listNoteSpaceMounts(db, noteId) };
    },
    replaceMounts: (params) => replaceNoteSpaceMounts(db, params),
    recommendMounts: (params) => recommendSpacesForNote(db, params),
    createSharedSpaceSnapshot: (params) => createSharedSpaceSnapshotFromNote(deps.noteStore, params),
  };
}

/** Concrete Rank-8 WikiNoteStoragePort cleaning up note embeddings whenever seed notes are undone. */
export function createDaemonWikiStoragePort(deps: DaemonDeps): WikiNoteStoragePort {
  const base = createWikiNoteStoragePort(deps.noteStore);
  const memDb = deps.memoryStore.getDatabase();
  return {
    ...base,
    deleteNoteIfUntouched(noteId, expectedRevision) {
      const deleted = base.deleteNoteIfUntouched(noteId, expectedRevision);
      if (deleted) {
        try {
          deleteNoteEmbeddingsInTx(memDb, [noteId]);
        } catch { /* ignore */ }
      }
      return deleted;
    },
  };
}

/** Concrete Rank-8 Model Catalog & Gateway Embedding Auto-Detection adapter. */
export function createDaemonModelCatalogPort(deps: DaemonDeps): ModelCatalogRoutePort {
  return {
    getCatalog: (modelType) => filterModelCatalog(loadBuiltinModelCatalog(), modelType),
    detectEmbeddings: (params) =>
      detectGatewayEmbeddings({
        ...params,
        daemonHost: deps.daemonHost,
        daemonPort: deps.getDaemonPort(),
        dnsLookup: deps.netDnsLookup,
        nowMs: deps.nowMs,
      }),
  };
}

/** Concrete Rank-8 Hybrid Memory Search adapter over `MemoryProjectionStore.searchHybrid`. */
export function createDaemonHybridMemoryPort(deps: DaemonDeps): HybridMemoryRoutePort {
  return {
    searchHybrid(params) {
      const searchInput = {
        query: params.query,
        ...(params.queryVector !== undefined ? { queryVector: params.queryVector } : {}),
        ...(params.modelId !== undefined ? { modelId: params.modelId } : {}),
        ...(params.spaceId !== undefined ? { spaceId: params.spaceId } : {}),
        ...(params.conversationId !== undefined ? { conversationId: params.conversationId } : {}),
        ...(params.botId !== undefined ? { botId: params.botId } : {}),
        ...(params.callerMode !== undefined ? { callerMode: params.callerMode } : {}),
        allowCrossSpace: params.allowCrossSpace,
        includeArchived: params.includeArchived,
        ...(params.targetSpaceIds !== undefined ? { targetSpaceIds: params.targetSpaceIds } : {}),
        limit: params.limit,
        ...(params.layers !== undefined ? { layers: params.layers } : {}),
        ...(params.scopes !== undefined ? { scopes: params.scopes } : {}),
        ...(params.validAtMs !== undefined ? { validAtMs: params.validAtMs } : {}),
        rrfK: params.rrfK,
        expandLinks: params.expandLinks,
      };
      return deps.memoryStore.searchHybrid(searchInput, {
        actorId: params.actorId,
        spaceId: params.spaceId,
        conversationId: params.conversationId,
        botId: params.botId,
        callerMode: params.callerMode,
        allowCrossSpace: params.allowCrossSpace,
        includeArchived: params.includeArchived,
        targetSpaceIds: params.targetSpaceIds,
        validAtMs: params.validAtMs,
        strictCompartmentId: params.strictCompartmentId,
        excludedCompartmentIds: params.excludedCompartmentIds,
        excludedBotIds: params.excludedBotIds,
        includeAllBots: params.includeAllBots,
        shareOwnPrivateInSpaces: params.shareOwnPrivateInSpaces,
        grantedMemoryIds: params.grantedMemoryIds,
        grantedCompartmentIds: params.grantedCompartmentIds,
      });
    },
  };
}

const POST_TURN_MAX_SEGMENTS = 6;
const POST_TURN_MAX_COMMITMENTS = 6;
const POST_TURN_MAX_SEGMENT_CHARS = 1_500;
const POST_TURN_MAX_TOTAL_CHARS = 4_000;
const POST_TURN_MAX_CONFLICTS = 8;
const POST_TURN_MAX_CONFLICTS_PER_FACT = 4;
const POST_TURN_MAX_CONFLICT_HEADS = 40;
const POST_TURN_CONFLICT_HEAD_MAX_CHARS = 1_500;

const EXPECTED_SHUTDOWN_ERR_RX = /database is not open|not open|closed|SQLITE_MISUSE|CompartmentShredded/i;

const postTurnDiagnostics = { skippedShutdownOrRace: 0, failedUnexpected: 0 };

/** Returns secret-free diagnostic counters for post-turn MemCell distillation. */
export function getPostTurnDistillDiagnostics(): { skippedShutdownOrRace: number; failedUnexpected: number } {
  return { ...postTurnDiagnostics };
}

export interface SchedulePostTurnMemoryDistillInput {
  spaceId: string;
  compartmentId: string;
  conversationId: string;
  turnId: string;
  userPrompt: string;
  assistantReply?: string;
  auth: DaemonAuthContext;
  speakerKind?: "silan" | "bot";
  runBasis?: Parameters<typeof validateRunBasis>[1];
}

/**
 * Non-blocking post-turn MemCell distillation hook for `/api/runtime/turn` (JSON & SSE).
 * Performs O(1) synchronous scheduling; defers signal filtering, hashing, secret scan, and bounded
 * extraction into a referenced `setImmediate` (so idle daemons never stall). Strictly space-scoped (`chat_turn`), SHA-256 watermark
 * idempotent, skips non-human / `@Bot` / low-entropy / archived / dropped / shredded / `ShredPending`
 * targets, and exits silently on `daemon.close()` or DB shutdown races with zero unhandled rejections.
 */
export function schedulePostTurnMemoryDistill(
  deps: PostTurnDistillDeps,
  params: SchedulePostTurnMemoryDistillInput,
): void {
  if (!params.auth.isHuman || params.speakerKind === "bot" || !params.userPrompt) return;

  setImmediate(() => {
    void (async () => {
      try {
        const promptText = params.userPrompt.trim();
        if (!promptText) return;
        const isTargetEligible = (): boolean => {
          const cur = deps.store.getSpace(params.spaceId);
          if (!cur || cur.compartmentId !== params.compartmentId) return false;
          if (cur.lifecycleState !== "active" || cur.status === "dropped") return false;
          if (isSpaceCompartmentShredded(deps, cur) || isCompartmentShreddedAnywhere(deps, cur.compartmentId)) return false;
          if (params.runBasis && !validateRunBasis(deps, params.runBasis).ok) return false;
          return true;
        };
        if (!isTargetEligible()) return;
        const space = deps.store.getSpace(params.spaceId)!;

        // Scan full prompt text for secrets BEFORE slicing eligible segments (zero oversized-prompt blind spot).
        const scanner = getCallerSpaceScanner(deps, params.auth, space);
        if (!scanner.scan(promptText).clean) return;
        const rawAssistantReply = typeof params.assistantReply === "string" ? params.assistantReply.trim() : "";
        const safeAssistantReply =
          rawAssistantReply && scanner.scan(rawAssistantReply).clean ? rawAssistantReply : undefined;

        const nowMs = deps.nowMs();
        const turnTag = `src:turn:${params.turnId.slice(0, 52)}`;
        const plan = planB2PostTurnDistillation({
          userPrompt: promptText,
          assistantReply: safeAssistantReply,
          nowMs,
          maxSegments: POST_TURN_MAX_SEGMENTS,
          maxSegmentChars: POST_TURN_MAX_SEGMENT_CHARS,
          maxTotalChars: POST_TURN_MAX_TOTAL_CHARS,
          extraTags: [turnTag],
        });
        const eligibleText = plan.combinedEligibleText;
        if (!eligibleText || plan.candidates.length === 0) return;

        const contentDigest = crypto.createHash("sha256").update(eligibleText, "utf8").digest("hex").slice(0, 16);
        const sourceId = `turn_${contentDigest}`;
        const extractedFacts = toMemCellFactDrafts(plan, ["src:chat_turn", turnTag]);

        await resolveCognitionQueries(deps).distillMemCells(
          {
            commitmentStore: deps.commitmentStore,
            scanSecret: (t) => scanner.scan(t),
            extractWithModel: () => ({
              facts: extractedFacts,
              commitments: plan.commitments,
            }),
            strictCompartmentIds: listSharedSpaceCompartmentIds(deps),
            maxFactsPerItem: POST_TURN_MAX_SEGMENTS,
            maxCommitmentsPerItem: POST_TURN_MAX_COMMITMENTS,
            maxConflictsPerItem: POST_TURN_MAX_CONFLICTS,
            maxConflictsPerFact: POST_TURN_MAX_CONFLICTS_PER_FACT,
            maxConflictHeadScan: POST_TURN_MAX_CONFLICT_HEADS,
            conflictHeadMaxChars: POST_TURN_CONFLICT_HEAD_MAX_CHARS,
            skipSiblingConflicts: true,
            yieldBetweenFacts: true,
            shouldContinue: isTargetEligible,
            nowMs: deps.nowMs,
          },
          {
            spaceId: space.id,
            compartmentId: space.compartmentId,
            items: [
              {
                sourceKind: "chat_turn",
                sourceId,
                compartmentId: space.compartmentId,
                spaceId: space.id,
                conversationId: params.conversationId,
                text: eligibleText,
                createdAtMs: nowMs,
                tags: [turnTag],
              },
            ],
            maxItems: 1,
          },
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (EXPECTED_SHUTDOWN_ERR_RX.test(msg)) postTurnDiagnostics.skippedShutdownOrRace += 1;
        else postTurnDiagnostics.failedUnexpected += 1;
      }
    })();
  });
}

export interface ScheduleUserOverrideFeedbackInput {
  readonly spaceId: string;
  readonly auth: DaemonAuthContext;
  readonly feedbackKind: "undo_ai_edit" | "manual_override" | "reject_suggestion";
  readonly targetTitle: string;
  readonly previousContent: string;
  readonly overrideContent?: string;
  readonly userReason?: string;
  readonly sourceRef?: string;
}

/**
 * Non-blocking B2 user-override / batch-undo feedback distillation hook for notes and co-edit undos.
 * Uses real `OutboundLeakFirewall` + space `PreSendSecretScanner` + live shred checks; zero external I/O,
 * never blocks or fails the primary save/undo response.
 */
export function scheduleUserOverrideFeedback(
  deps: UserOverrideFeedbackDeps,
  params: ScheduleUserOverrideFeedbackInput,
): void {
  if (!params.auth.isHuman || !params.spaceId || params.spaceId === PERSONAL_KNOWLEDGE_SPACE_ID) return;
  const prevTrimmed = params.previousContent.trim();
  const nextTrimmed = (params.overrideContent ?? "").trim();
  if (!prevTrimmed && !nextTrimmed) return;

  setImmediate(() => {
    try {
      const space = deps.store.getSpace(params.spaceId);
      if (!space || space.lifecycleState !== "active" || space.status === "dropped") return;
      if (isSpaceCompartmentShredded(deps, space) || isCompartmentShreddedAnywhere(deps, space.compartmentId)) return;

      const scanner = getCallerSpaceScanner(deps, params.auth, space);
      const firewall = resolveSensitiveWriteFirewall(deps, params.auth, space);
      const scanSecret = (text: string): { clean: boolean } => {
        const res = inspectSensitiveWritePayload({ firewall, scanner, texts: [text], sourceKind: "memory" });
        return { clean: res.clean };
      };
      recordUserOverrideFeedback(
        deps.memoryStore,
        {
          spaceId: space.id,
          compartmentId: space.compartmentId,
          feedbackKind: params.feedbackKind,
          targetTitle: params.targetTitle,
          previousContent: prevTrimmed || "[empty]",
          ...(nextTrimmed ? { overrideContent: nextTrimmed } : {}),
          ...(params.userReason ? { userReason: params.userReason } : {}),
          ...(params.sourceRef ? { sourceRef: params.sourceRef } : {}),
          nowMs: deps.nowMs ? deps.nowMs() : Date.now(),
        },
        { scanSecret },
      );
    } catch {
      // Non-blocking best-effort feedback: never disrupt save/undo or leave unhandled errors
    }
  });
}

/** Extracts up to 3 meaningful human override diffs (AI-block overrides or B2-cue manual edits) and schedules feedback. */
export function scheduleNoteOverrideFeedbackFromDiff(
  deps: UserOverrideFeedbackDeps,
  params: {
    readonly auth: DaemonAuthContext;
    readonly spaceId: string;
    readonly priorNote: NoteDocument | null;
    readonly updatedNote: NoteDocument;
  },
): void {
  if (!params.auth.isHuman || !params.priorNote || params.spaceId === PERSONAL_KNOWLEDGE_SPACE_ID) return;
  const updatedById = new Map(params.updatedNote.blocks.map((b) => [b.id, b]));
  let scheduled = 0;

  for (const prevBlock of params.priorNote.blocks) {
    if (scheduled >= 3) break;
    const prevText = prevBlock.content.trim();
    if (!prevText) continue;
    const nextBlock = updatedById.get(prevBlock.id);
    const nextText = nextBlock ? nextBlock.content.trim() : "";
    if (nextBlock && prevText === nextText) continue;

    const overrodeAiBlock = prevBlock.author !== "user";
    const carriesB2Cue = Boolean(nextText && isB2EligibleSegment(nextText, "user_prompt"));
    if (!overrodeAiBlock && !carriesB2Cue) continue;

    scheduleUserOverrideFeedback(deps, {
      spaceId: params.spaceId,
      auth: params.auth,
      feedbackKind: overrodeAiBlock && !nextBlock ? "undo_ai_edit" : "manual_override",
      targetTitle: params.updatedNote.title,
      previousContent: prevText,
      overrideContent: nextText || undefined,
      sourceRef: `note_override:${params.updatedNote.id}:${prevBlock.id}:rev${params.updatedNote.revision}`,
    });
    scheduled += 1;
  }
}
