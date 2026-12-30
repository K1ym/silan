import crypto from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type {
  Commitment,
  CreateDeliberationInput,
  CreateMandateInput,
  CreateSpaceInput,
  DaemonEvent,
  DaemonEventBatch,
  DaemonEventType,
  Deliberation,
  FlipCondition,
  FlipDeliberationInput,
  FlipMandateInput,
  Mandate,
  RuntimeModelSettings,
  Space,
  SpendBudgetConfig,
  SpendRecord,
  UpdateSpaceInput,
} from "../../../../packages/contracts/src/index.ts";
import {
  CommitmentDirectionSchema,
  CommitmentPostureSchema,
  CommitmentStatusSchema,
  CreateDeliberationInputSchema,
  CreateMandateInputSchema,
  CreateSpaceInputSchema,
  DaemonEventBatchSchema,
  DaemonEventSchema,
  FlipDeliberationInputSchema,
  FlipMandateInputSchema,
  IdSchema,
  NonNegativeEpochMsSchema,
  resolveSpaceCodeAndCapabilities,
  SpaceIdSchema,
  UpdateSpaceInputSchema,
} from "../../../../packages/contracts/src/index.ts";
import { CompartmentShreddedError, runStrictWalTruncateAndVacuum } from "../../../../packages/memory/src/index.ts";
import type { SpendPersistenceStore } from "../../../../packages/ports/src/model/index.ts";
import { derivePersonalSpaceCompartmentId, isReservedCompartmentId, isSafeCompartmentPathSegment } from "../types.ts";
import { ExecutorAttemptStore } from "./attempts.ts";
import { BotStore } from "./bots.ts";
import { CollaborationStore } from "./collaborations.ts";
import { ConnectorStore } from "./connectors.ts";
import { ContractDriftStore } from "./contracts.ts";
import {
  getLatestMonotonicDaemonCursor,
  getSpaceActivityEventsAfterInDb,
  getSpaceActivityEventsBeforeInDb,
} from "./cursor-monotonic.ts";
import { IsolatedRunStore } from "./isolated.ts";
import {
  insertSpendRecord,
  queryDailySpendUsd,
  queryRunSpendSummary,
  querySpendSummary,
  queryTaskSpendUsd,
  readSpendBudget,
  writeSpendBudget,
} from "./ledger.ts";
import type { ChatTurnRecord, ChatTurnRow, CommitmentRow, DeliberationRow, EventRow, MandateRow, SpaceRow } from "./mappers.ts";
import {
  initDaemonSchema,
  mapChatTurnRow,
  mapCommitmentRow,
  mapDeliberationRow,
  mapEventRow,
  mapMandateRow,
  mapSpaceRow,
  resolveUpdatedSpaceCodeAndCapabilities,
} from "./mappers.ts";
import { McpMemoryStore } from "./mcp-memory.ts";
import { McpConnectorStore } from "./mcp.ts";
import { NodeStore } from "./nodes.ts";
import {
  deleteBotConversationWithTurnIdsInDb,
  deleteSpaceConversationWithTurnIdsInDb,
  ensureChatHistorySchema,
  listBotConversationsInDb,
  listBotTurnsPaginatedInDb,
  listSpaceConversationsInDb,
  listSpaceTurnsPaginatedInDb,
  readRuntimeModelSettings,
  writeRuntimeModelSettings,
} from "./settings.ts";
import {
  clearCompartmentRecordsInDb,
  clearPendingShredCompartmentInDb,
  collectDaemonExcludedState,
  filterExcludedCitations,
  getPendingShredCompartmentInDb,
  isDaemonCompartmentShreddedInDb,
  listCompartmentRecordsInDb,
  listPendingShredCompartmentsForRecordInDb,
  listPendingShredCompartmentsInDb,
  markPendingShredCompartmentInDb,
  purgeDaemonCompartmentData,
  removeCompartmentRecordInDb,
  trackCompartmentRecordInDb,
  truncateEventText,
  type ExcludedShredState,
  type PurgeDaemonCompartmentResult,
  type StoreTxHelpers,
} from "./shred-purge.ts";
import {
  ensureTurnsFtsSchema,
  getRawConversationTurnForReadInDb,
  searchRawConversationTurnsInDb,
  searchRawConversationTurnsInDbAsync,
  type RawConversationTurnHit,
  type RawConversationTurnRecord,
  type RawConversationTurnSearchOptions,
  type RawConversationTurnSearchResult,
  type RawTurnSearchScope,
} from "./turn-history-fts.ts";

export {
  collectDaemonExcludedState,
  filterExcludedCitations,
  isDaemonCompartmentShreddedInDb,
  truncateEventText,
  type ExcludedShredState,
  type PurgeDaemonCompartmentResult,
  type RawConversationTurnHit,
  type RawConversationTurnRecord,
  type RawConversationTurnSearchOptions,
  type RawConversationTurnSearchResult,
  type RawTurnSearchScope,
  type StoreTxHelpers,
};

export const CreateCommitmentInputSchema = z
  .object({
    id: IdSchema.optional(),
    spaceId: SpaceIdSchema,
    direction: CommitmentDirectionSchema.default("owed_by_me"),
    posture: CommitmentPostureSchema.default("drive"),
    status: CommitmentStatusSchema.default("accepted"),
    title: z.string().trim().min(1).max(240),
    counterparty: z.string().trim().min(1).max(160).optional(),
    description: z.string().max(2000).optional(),
    dueAtMs: NonNegativeEpochMsSchema.optional(),
    sourceRef: z.string().trim().min(1).max(512).optional(),
  })
  .strict();
export type CreateCommitmentInput = z.infer<typeof CreateCommitmentInputSchema>;

export const UpdateCommitmentInputSchema = z
  .object({
    posture: CommitmentPostureSchema.optional(),
    status: CommitmentStatusSchema.optional(),
    title: z.string().trim().min(1).max(240).optional(),
    description: z.string().max(2000).nullable().optional(),
    dueAtMs: NonNegativeEpochMsSchema.nullable().optional(),
  })
  .strict();
export type UpdateCommitmentInput = z.infer<typeof UpdateCommitmentInputSchema>;

export function createCommitmentInDb(
  h: StoreTxHelpers,
  raw: CreateCommitmentInput,
  authorityEpoch: number,
): Commitment {
  const input = CreateCommitmentInputSchema.parse(raw);
  const id = input.id ?? `cmt_${crypto.randomUUID()}`;
  const now = h.nowMs();
  return h.runInTx(() => {
    h.db
      .prepare(
        `INSERT INTO commitments(
           id, space_id, direction, posture, status, title, counterparty, description, due_at_ms, source_ref, created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.spaceId,
        input.direction,
        input.posture,
        input.status,
        input.title,
        input.counterparty ?? null,
        input.description ?? null,
        input.dueAtMs ?? null,
        input.sourceRef ?? null,
        now,
        now,
      );
    const cmt = mapCommitmentRow(
      h.db.prepare(`SELECT * FROM commitments WHERE id = ?`).get(id) as unknown as CommitmentRow,
    );
    const ev = h.insertEventInTx({
      type: "commitment.created",
      spaceId: cmt.spaceId,
      entityId: cmt.id,
      authorityEpoch,
      payload: { title: cmt.title, status: cmt.status, posture: cmt.posture, dueAtMs: cmt.dueAtMs ?? null },
    });
    return { result: cmt, events: [ev] };
  });
}

export function listCommitmentsInDb(db: DatabaseSync, spaceId?: string): Commitment[] {
  const rows = (
    spaceId
      ? db.prepare(`SELECT * FROM commitments WHERE space_id = ? ORDER BY created_at_ms ASC`).all(spaceId)
      : db.prepare(`SELECT * FROM commitments ORDER BY created_at_ms ASC`).all()
  ) as unknown as CommitmentRow[];
  return rows.map(mapCommitmentRow);
}

export function getCommitmentInDb(db: DatabaseSync, id: string): Commitment | undefined {
  const row = db.prepare(`SELECT * FROM commitments WHERE id = ?`).get(id) as CommitmentRow | undefined;
  return row ? mapCommitmentRow(row) : undefined;
}

export function updateCommitmentInDb(
  h: StoreTxHelpers,
  id: string,
  raw: UpdateCommitmentInput,
  authorityEpoch: number,
): Commitment | undefined {
  const input = UpdateCommitmentInputSchema.parse(raw);
  return h.runInTx(() => {
    const existing = h.db.prepare(`SELECT * FROM commitments WHERE id = ?`).get(id) as CommitmentRow | undefined;
    if (!existing) return { result: undefined, events: [] };
    const now = h.nowMs();
    const nextDesc = input.description === undefined ? existing.description : input.description;
    const nextDue = input.dueAtMs === undefined ? existing.due_at_ms : input.dueAtMs;
    h.db
      .prepare(
        `UPDATE commitments SET posture = ?, status = ?, title = ?, description = ?, due_at_ms = ?, updated_at_ms = ? WHERE id = ?`,
      )
      .run(
        input.posture ?? existing.posture,
        input.status ?? existing.status,
        input.title ?? existing.title,
        nextDesc,
        nextDue,
        now,
        id,
      );
    const updated = mapCommitmentRow(
      h.db.prepare(`SELECT * FROM commitments WHERE id = ?`).get(id) as unknown as CommitmentRow,
    );
    const ev = h.insertEventInTx({
      type: "commitment.updated",
      spaceId: updated.spaceId,
      entityId: updated.id,
      authorityEpoch,
      payload: { title: updated.title, status: updated.status, posture: updated.posture },
    });
    return { result: updated, events: [ev] };
  });
}

export function recordChatTurnInDb(
  db: DatabaseSync,
  input: Omit<ChatTurnRecord, "id" | "createdAtMs"> & { id?: string; createdAtMs: number },
): ChatTurnRecord {
  if (isDaemonCompartmentShreddedInDb(db, input.compartmentId)) {
    throw new CompartmentShreddedError(input.compartmentId, "chat_turn");
  }
  const id = input.id ?? `turn_${crypto.randomUUID()}`;
  db.prepare(
    `INSERT INTO chat_turns(
       id, space_id, compartment_id, conversation_id, turn_weight, user_prompt, assistant_reply, provider, model_id, speaker_json, mode, citations_json, created_at_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.spaceId,
    input.compartmentId,
    input.conversationId,
    input.turnWeight,
    input.userPrompt,
    input.assistantReply,
    input.provider,
    input.modelId,
    input.speaker !== undefined && input.speaker !== null ? JSON.stringify(input.speaker) : null,
    input.mode ?? null,
    input.citations !== undefined ? JSON.stringify(input.citations) : null,
    input.createdAtMs,
  );
  const row = db.prepare(`SELECT * FROM chat_turns WHERE id = ?`).get(id) as unknown as ChatTurnRow;
  return mapChatTurnRow(row);
}

export function listChatTurnsInDb(
  db: DatabaseSync,
  spaceId: string,
  conversationId?: string,
  limit = 50,
): ChatTurnRecord[] {
  const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
  const excluded = collectDaemonExcludedState(db);
  const where: string[] = [`space_id = ?`];
  const params: Array<string | number> = [spaceId];
  if (conversationId) {
    where.push(`conversation_id = ?`);
    params.push(conversationId);
  }
  if (excluded.botIds.size > 0) {
    const excludedBotArr = [...excluded.botIds];
    const placeholders = excludedBotArr.map(() => "?").join(", ");
    where.push(`(speaker_json IS NULL OR COALESCE(json_extract(speaker_json, '$.botId'), '') NOT IN (${placeholders}))`);
    params.push(...excludedBotArr);
  }
  const rows = db
    .prepare(
      `SELECT * FROM chat_turns WHERE ${where.join(" AND ")} ORDER BY created_at_ms DESC, rowid DESC LIMIT ?`,
    )
    .all(...params, safeLimit) as unknown as ChatTurnRow[];
  rows.reverse();
  return rows.map((r) => {
    const mapped = mapChatTurnRow(r);
    return {
      ...mapped,
      citations: filterExcludedCitations(mapped.citations ?? [], excluded),
    };
  });
}

function queryCountBySpace(rows: Array<{ space_id: string | null; cnt: number }>): Map<string, number> {
  const map = new Map<string, number>();
  for (const r of rows) {
    if (r.space_id) map.set(r.space_id, Number(r.cnt));
  }
  return map;
}

export interface DaemonStoreOptions {
  dataDir: string;
  nowMs?: () => number;
  initialBudget?: Partial<SpendBudgetConfig>;
  enableDetachedRuns?: boolean;
  onEventCommitted?: (event: DaemonEvent) => void;
}

/**
 * Persistent daemon state store (daemon.sqlite — isolated from Ring-0 kernel.sqlite)
 * with strictly serialized BEGIN IMMEDIATE mutations and monotonic projection cursors.
 */
export class DaemonStore {
  readonly dbPath: string;
  readonly bots: BotStore;
  readonly collaborations: CollaborationStore;
  readonly connectors: ConnectorStore;
  readonly contracts: ContractDriftStore;
  readonly isolated: IsolatedRunStore;
  readonly mcp: McpConnectorStore;
  readonly mcpMemory: McpMemoryStore;
  readonly attempts: ExecutorAttemptStore;
  readonly nodes: NodeStore;
  private readonly db: DatabaseSync;
  private readonly nowMs: () => number;
  private readonly enableDetachedRuns: boolean;
  private resolvePricingStatus?: (provider: string, modelId: string) => "known" | "unknown";
  private onEventCommitted?: (event: DaemonEvent) => void;
  private closed = false;

  constructor(opts: DaemonStoreOptions) {
    this.dbPath = path.join(opts.dataDir, "daemon.sqlite");
    this.db = new DatabaseSync(this.dbPath);
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.enableDetachedRuns = opts.enableDetachedRuns === true;
    this.onEventCommitted = opts.onEventCommitted;
    initDaemonSchema(this.db, opts.initialBudget, { enableDetachedRuns: this.enableDetachedRuns });
    this.bots = new BotStore(this.txHelpers());
    this.collaborations = new CollaborationStore(this.txHelpers());
    ensureChatHistorySchema(this.db);
    ensureTurnsFtsSchema(this.db);
    this.contracts = new ContractDriftStore(this.txHelpers());
    this.isolated = new IsolatedRunStore(this.txHelpers());
    this.mcp = new McpConnectorStore(this.txHelpers());
    this.mcpMemory = new McpMemoryStore(this.db, this.nowMs);
    this.attempts = new ExecutorAttemptStore(this.db, this.nowMs, {
      enableDetachedRuns: opts.enableDetachedRuns === true,
    });
    this.connectors = new ConnectorStore(this.txHelpers());
    this.nodes = new NodeStore(this.txHelpers());
  }

  getDatabase(): DatabaseSync { return this.db; }

  setEventListener(listener: (event: DaemonEvent) => void): void {
    this.onEventCommitted = listener;
  }

  private runInTx<T>(fn: () => { result: T; events: DaemonEvent[] }): T {
    this.db.exec("BEGIN IMMEDIATE");
    let committed: { result: T; events: DaemonEvent[] };
    try {
      committed = fn();
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    for (const ev of committed.events) {
      this.onEventCommitted?.(ev);
    }
    return committed.result;
  }

  private insertEventInTx(params: {
    type: DaemonEventType;
    spaceId?: string | null;
    entityId?: string;
    authorityEpoch: number;
    payload?: Record<string, unknown>;
    timestampMs?: number;
  }): DaemonEvent {
    const ts = params.timestampMs ?? this.nowMs();
    const res = this.db
      .prepare(
        `INSERT INTO daemon_events(type, space_id, entity_id, authority_epoch, timestamp_ms, payload_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.type,
        params.spaceId ?? null,
        params.entityId ?? null,
        params.authorityEpoch,
        ts,
        JSON.stringify(params.payload ?? {}),
      );
    return DaemonEventSchema.parse({
      cursor: Number(res.lastInsertRowid),
      type: params.type,
      spaceId: params.spaceId ?? null,
      entityId: params.entityId,
      authorityEpoch: params.authorityEpoch,
      timestampMs: ts,
      payload: params.payload ?? {},
    });
  }

  emitEvent(params: {
    type: DaemonEventType;
    spaceId?: string | null;
    entityId?: string;
    authorityEpoch: number;
    payload?: Record<string, unknown>;
  }): DaemonEvent {
    return this.runInTx(() => {
      const ev = this.insertEventInTx(params);
      return { result: ev, events: [ev] };
    });
  }

  getLatestCursor(): number {
    return getLatestMonotonicDaemonCursor(this.db);
  }

  getEventsAfter(afterCursor: number, limit = 100): DaemonEventBatch {
    const safeAfter = Math.max(0, Math.floor(afterCursor));
    const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)));
    const rows = this.db
      .prepare(`SELECT * FROM daemon_events WHERE cursor > ? ORDER BY cursor ASC LIMIT ?`)
      .all(safeAfter, safeLimit + 1) as unknown as EventRow[];
    const hasMore = rows.length > safeLimit;
    const events = (hasMore ? rows.slice(0, safeLimit) : rows).map(mapEventRow);
    const latestCursor =
      events.length > 0 ? events[events.length - 1].cursor : Math.max(safeAfter, this.getLatestCursor());
    return DaemonEventBatchSchema.parse({ cursor: latestCursor, events, hasMore });
  }

  getLatestEventForEntity(spaceId: string, type: string, entityId: string): DaemonEvent | null {
    const row = this.db
      .prepare(`SELECT * FROM daemon_events WHERE space_id = ? AND type = ? AND entity_id = ? ORDER BY cursor DESC LIMIT 1`)
      .get(spaceId, type, entityId) as unknown as EventRow | undefined;
    return row ? mapEventRow(row) : null;
  }

  getSpaceActivityEventsAfter(spaceId: string, afterCursor: number, limit = 100): DaemonEventBatch {
    return getSpaceActivityEventsAfterInDb(this.db, spaceId, afterCursor, limit);
  }

  getSpaceActivityEventsBefore(
    spaceId: string,
    beforeCursor: number | null,
    limit = 100,
  ): { events: DaemonEvent[]; hasOlder: boolean; latestCursor: number } {
    return getSpaceActivityEventsBeforeInDb(this.db, spaceId, beforeCursor, limit);
  }

  /** Earliest `effect.prepared` / `effect.dispatched` ownership map from `daemon_events`. */
  listEffectSpaceMappings(): Map<string, string> {
    const map = new Map<string, string>();
    const rows = this.db
      .prepare(
        `SELECT entity_id, space_id FROM daemon_events
         WHERE type LIKE 'effect.%' AND entity_id IS NOT NULL AND space_id IS NOT NULL
         ORDER BY CASE WHEN type = 'effect.prepared' THEN 0 WHEN type = 'effect.dispatched' THEN 1 ELSE 2 END ASC, cursor ASC`,
      )
      .all() as Array<{ entity_id: string; space_id: string }>;
    for (const r of rows) {
      if (!map.has(r.entity_id)) map.set(r.entity_id, r.space_id);
    }
    return map;
  }

  findEffectOwnerSpaceId(effectId: string): string | null {
    const row = this.db
      .prepare(
        `SELECT space_id FROM daemon_events
         WHERE entity_id = ? AND type IN ('effect.prepared', 'effect.dispatched') AND space_id IS NOT NULL
         ORDER BY CASE WHEN type = 'effect.prepared' THEN 0 ELSE 1 END ASC, cursor ASC
         LIMIT 1`,
      )
      .get(effectId) as { space_id: string } | undefined;
    return row?.space_id ?? null;
  }

  createSpace(raw: CreateSpaceInput, authorityEpoch: number, opts?: { spaceKind?: Space["spaceKind"] }): Space {
    const input = CreateSpaceInputSchema.parse(raw);
    const now = this.nowMs();
    const id = input.id ?? `spc_${crypto.randomUUID()}`;
    const spaceKind: Space["spaceKind"] = opts?.spaceKind ?? "personal";
    if (input.compartmentId !== undefined && !isSafeCompartmentPathSegment(input.compartmentId)) {
      throw new Error(`InvalidCompartmentId: '${input.compartmentId}' must be 1..128 safe ASCII chars without '..'`);
    }
    const compartmentId = input.compartmentId ?? derivePersonalSpaceCompartmentId(id);
    if (isReservedCompartmentId(compartmentId) || compartmentId === "cmp_global") {
      throw new Error(`ReservedCompartmentId: '${compartmentId}' is reserved for system/global/isolated internals`);
    }

    const resolvedCaps = resolveSpaceCodeAndCapabilities({ isCodeSpace: input.isCodeSpace, capabilities: input.capabilities });
    return this.runInTx(() => {
      this.db
        .prepare(
          `INSERT INTO spaces(
             id, name, description, status, space_kind, compartment_id, mounted_folders_json, is_code_space, capabilities_json, tags_json, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id, input.name, input.description ?? null, input.status, spaceKind, compartmentId,
          JSON.stringify(input.mountedFolders), resolvedCaps.isCodeSpace ? 1 : 0,
          resolvedCaps.capabilities ? JSON.stringify(resolvedCaps.capabilities) : null,
          JSON.stringify(input.tags), now, now,
        );
      const space = mapSpaceRow(this.db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(id) as unknown as SpaceRow);
      const ev = this.insertEventInTx({
        type: "space.created",
        spaceId: space.id,
        entityId: space.id,
        authorityEpoch,
        payload: { name: space.name, compartmentId: space.compartmentId, status: space.status },
      });
      return { result: space, events: [ev] };
    });
  }

  listSpaces(opts?: { includeArchived?: boolean }): Space[] {
    const sql = opts?.includeArchived
      ? `SELECT * FROM spaces ORDER BY created_at_ms ASC`
      : `SELECT * FROM spaces WHERE lifecycle_state = 'active' ORDER BY created_at_ms ASC`;
    return (this.db.prepare(sql).all() as unknown as SpaceRow[]).map(mapSpaceRow);
  }

  getSpace(id: string): Space | undefined {
    const row = this.db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(id) as SpaceRow | undefined;
    return row ? mapSpaceRow(row) : undefined;
  }

  getSpaceByCompartment(compartmentId: string): Space | undefined {
    const row = this.db.prepare(`SELECT * FROM spaces WHERE compartment_id = ?`).get(compartmentId) as
      | SpaceRow
      | undefined;
    return row ? mapSpaceRow(row) : undefined;
  }

  updateSpace(id: string, raw: UpdateSpaceInput, authorityEpoch: number): Space | undefined {
    const input = UpdateSpaceInputSchema.parse(raw);
    return this.runInTx(() => {
      const existing = this.db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(id) as SpaceRow | undefined;
      if (!existing) return { result: undefined, events: [] };
      const now = this.nowMs();
      const nextDesc = input.description === undefined ? existing.description : input.description;
      const { isCodeSpace: nextIsCode, capabilitiesJson: nextCapsJson } = resolveUpdatedSpaceCodeAndCapabilities(existing, input);
      this.db
        .prepare(
          `UPDATE spaces
           SET name = ?, description = ?, status = ?, mounted_folders_json = ?, is_code_space = ?, capabilities_json = ?, tags_json = ?, updated_at_ms = ?
           WHERE id = ?`,
        )
        .run(
          input.name ?? existing.name, nextDesc, input.status ?? existing.status,
          input.mountedFolders ? JSON.stringify(input.mountedFolders) : existing.mounted_folders_json,
          nextIsCode, nextCapsJson, input.tags ? JSON.stringify(input.tags) : existing.tags_json, now, id,
        );
      const updated = mapSpaceRow(this.db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(id) as unknown as SpaceRow);
      const ev = this.insertEventInTx({
        type: "space.updated",
        spaceId: updated.id,
        entityId: updated.id,
        authorityEpoch,
        payload: { name: updated.name, status: updated.status },
      });
      return { result: updated, events: [ev] };
    });
  }

  deleteSpace(id: string, authorityEpoch: number): Space | undefined {
    return this.runInTx(() => {
      const existing = this.db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(id) as SpaceRow | undefined;
      if (!existing) return { result: undefined, events: [] };
      const space = mapSpaceRow(existing);
      this.db.prepare(`DELETE FROM spaces WHERE id = ?`).run(id);
      const ev = this.insertEventInTx({
        type: "space.deleted",
        spaceId: space.id,
        entityId: space.id,
        authorityEpoch,
        payload: { compartmentId: space.compartmentId },
      });
      return { result: space, events: [ev] };
    });
  }

  createMandate(raw: CreateMandateInput, authorityEpoch: number): Mandate {
    const input = CreateMandateInputSchema.parse(raw);
    const id = input.id ?? `mnd_${crypto.randomUUID()}`;
    const now = this.nowMs();

    return this.runInTx(() => {
      if (input.deliberationId !== undefined) {
        const linked = this.db
          .prepare(`SELECT space_id FROM deliberations WHERE id = ?`)
          .get(input.deliberationId) as { space_id: string } | undefined;
        if (!linked || linked.space_id !== input.spaceId) {
          throw new Error("CrossSpaceLinkDenied: deliberationId must belong to the same space");
        }
      }
      this.db
        .prepare(
          `INSERT INTO mandates(
             id, space_id, title, statement, constraints_json, status, authority_epoch, deliberation_id,
             flipped_reason, flipped_at_ms, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, NULL, NULL, ?, ?)`,
        )
        .run(
          id, input.spaceId, input.title, input.statement, JSON.stringify(input.constraints),
          authorityEpoch, input.deliberationId ?? null, now, now,
        );
      const mandate = mapMandateRow(
        this.db.prepare(`SELECT * FROM mandates WHERE id = ?`).get(id) as unknown as MandateRow,
      );
      const ev = this.insertEventInTx({
        type: "mandate.created",
        spaceId: mandate.spaceId,
        entityId: mandate.id,
        authorityEpoch,
        payload: { title: mandate.title, status: mandate.status },
      });
      return { result: mandate, events: [ev] };
    });
  }

  listMandates(spaceId?: string): Mandate[] {
    const rows = (
      spaceId
        ? this.db.prepare(`SELECT * FROM mandates WHERE space_id = ? ORDER BY created_at_ms ASC`).all(spaceId)
        : this.db.prepare(`SELECT * FROM mandates ORDER BY created_at_ms ASC`).all()
    ) as unknown as MandateRow[];
    return rows.map(mapMandateRow);
  }

  getMandate(id: string): Mandate | undefined {
    const row = this.db.prepare(`SELECT * FROM mandates WHERE id = ?`).get(id) as MandateRow | undefined;
    return row ? mapMandateRow(row) : undefined;
  }

  flipMandate(id: string, raw: FlipMandateInput, newAuthorityEpoch: number): Mandate | undefined {
    const input = FlipMandateInputSchema.parse(raw);
    const now = this.nowMs();
    return this.runInTx(() => {
      const existing = this.db.prepare(`SELECT * FROM mandates WHERE id = ?`).get(id) as MandateRow | undefined;
      if (!existing) return { result: undefined, events: [] };
      const nextStatement = input.replacementStatement ?? existing.statement;
      this.db
        .prepare(
          `UPDATE mandates
           SET status = 'flipped', statement = ?, authority_epoch = ?, flipped_reason = ?, flipped_at_ms = ?, updated_at_ms = ?
           WHERE id = ?`,
        )
        .run(nextStatement, newAuthorityEpoch, input.reason, now, now, id);
      const mandate = mapMandateRow(
        this.db.prepare(`SELECT * FROM mandates WHERE id = ?`).get(id) as unknown as MandateRow,
      );
      const ev = this.insertEventInTx({
        type: "mandate.flipped",
        spaceId: mandate.spaceId,
        entityId: mandate.id,
        authorityEpoch: newAuthorityEpoch,
        payload: {
          title: mandate.title,
          reason: truncateEventText(input.reason, 200),
          authorityEpoch: newAuthorityEpoch,
        },
      });
      return { result: mandate, events: [ev] };
    });
  }

  createDeliberation(raw: CreateDeliberationInput, authorityEpoch: number): Deliberation {
    const input = CreateDeliberationInputSchema.parse(raw);
    const id = input.id ?? `dlb_${crypto.randomUUID()}`;
    const now = this.nowMs();

    return this.runInTx(() => {
      if (input.mandateId !== undefined) {
        const linked = this.db
          .prepare(`SELECT space_id FROM mandates WHERE id = ?`)
          .get(input.mandateId) as { space_id: string } | undefined;
        if (!linked || linked.space_id !== input.spaceId) {
          throw new Error("CrossSpaceLinkDenied: mandateId must belong to the same space");
        }
      }
      this.db
        .prepare(
          `INSERT INTO deliberations(
             id, space_id, mandate_id, question, chosen_option, rationale,
             rejected_options_json, assumptions_json, flip_conditions_json, evidence_quotes_json,
             status, authority_epoch, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
        )
        .run(
          id, input.spaceId, input.mandateId ?? null, input.question, input.chosenOption, input.rationale,
          JSON.stringify(input.rejectedOptions), JSON.stringify(input.assumptions),
          JSON.stringify(input.flipConditions), JSON.stringify(input.evidenceQuotes),
          authorityEpoch, now, now,
        );
      const dlb = mapDeliberationRow(
        this.db.prepare(`SELECT * FROM deliberations WHERE id = ?`).get(id) as unknown as DeliberationRow,
      );
      const ev = this.insertEventInTx({
        type: "deliberation.created",
        spaceId: dlb.spaceId,
        entityId: dlb.id,
        authorityEpoch,
        payload: { question: dlb.question, chosenOption: dlb.chosenOption, flipConditionCount: dlb.flipConditions.length },
      });
      return { result: dlb, events: [ev] };
    });
  }

  listDeliberations(spaceId?: string): Deliberation[] {
    const rows = (
      spaceId
        ? this.db.prepare(`SELECT * FROM deliberations WHERE space_id = ? ORDER BY created_at_ms ASC`).all(spaceId)
        : this.db.prepare(`SELECT * FROM deliberations ORDER BY created_at_ms ASC`).all()
    ) as unknown as DeliberationRow[];
    return rows.map(mapDeliberationRow);
  }

  getDeliberation(id: string): Deliberation | undefined {
    const row = this.db.prepare(`SELECT * FROM deliberations WHERE id = ?`).get(id) as DeliberationRow | undefined;
    return row ? mapDeliberationRow(row) : undefined;
  }

  flipDeliberation(
    id: string,
    raw: FlipDeliberationInput,
    newAuthorityEpoch: number,
  ): { deliberation: Deliberation; flippedMandate?: Mandate } | undefined {
    const input = FlipDeliberationInputSchema.parse(raw);
    const now = this.nowMs();
    return this.runInTx(() => {
      const existing = this.db.prepare(`SELECT * FROM deliberations WHERE id = ?`).get(id) as
        | DeliberationRow
        | undefined;
      if (!existing || existing.status !== "active") return { result: undefined, events: [] };

      const conditions = JSON.parse(existing.flip_conditions_json) as FlipCondition[];
      const target = conditions.find((c) => c.id === input.flipConditionId);
      if (!target) throw new Error(`FlipConditionNotFound: ${input.flipConditionId}`);
      target.triggered = true;
      target.triggeredAtMs = now;
      target.triggerEvidence = input.triggerEvidence;

      const upd = this.db
        .prepare(
          `UPDATE deliberations
           SET flip_conditions_json = ?, status = 'flipped', authority_epoch = ?, updated_at_ms = ?
           WHERE id = ? AND status = 'active'`,
        )
        .run(JSON.stringify(conditions), newAuthorityEpoch, now, id);
      if (Number(upd.changes) === 0) return { result: undefined, events: [] };

      const dlb = mapDeliberationRow(
        this.db.prepare(`SELECT * FROM deliberations WHERE id = ?`).get(id) as unknown as DeliberationRow,
      );
      const events: DaemonEvent[] = [
        this.insertEventInTx({
          type: "deliberation.flipped",
          spaceId: dlb.spaceId,
          entityId: dlb.id,
          authorityEpoch: newAuthorityEpoch,
          payload: {
            question: truncateEventText(dlb.question, 160),
            chosenOption: truncateEventText(dlb.chosenOption, 160),
            flipConditionId: input.flipConditionId,
            triggerEvidence: truncateEventText(input.triggerEvidence, 200),
            authorityEpoch: newAuthorityEpoch,
          },
        }),
      ];

      let flippedMandate: Mandate | undefined;
      if (input.flipLinkedMandate && dlb.mandateId) {
        const mRow = this.db
          .prepare(`SELECT * FROM mandates WHERE id = ? AND space_id = ?`)
          .get(dlb.mandateId, existing.space_id) as MandateRow | undefined;
        if (mRow) {
          this.db
            .prepare(
              `UPDATE mandates
               SET status = 'flipped', authority_epoch = ?, flipped_reason = ?, flipped_at_ms = ?, updated_at_ms = ?
               WHERE id = ? AND space_id = ?`,
            )
            .run(
              newAuthorityEpoch,
              `Deliberation ${dlb.id} flip: ${truncateEventText(input.triggerEvidence, 400)}`,
              now, now, dlb.mandateId, existing.space_id,
            );
          flippedMandate = mapMandateRow(
            this.db.prepare(`SELECT * FROM mandates WHERE id = ?`).get(dlb.mandateId) as unknown as MandateRow,
          );
          events.push(
            this.insertEventInTx({
              type: "mandate.flipped",
              spaceId: flippedMandate.spaceId,
              entityId: flippedMandate.id,
              authorityEpoch: newAuthorityEpoch,
              payload: {
                title: flippedMandate.title,
                reason: truncateEventText(flippedMandate.flippedReason ?? "", 200),
                authorityEpoch: newAuthorityEpoch,
              },
            }),
          );
        }
      }

      return { result: { deliberation: dlb, flippedMandate }, events };
    });
  }

  private txHelpers(): StoreTxHelpers {
    return { db: this.db, nowMs: this.nowMs, runInTx: (fn) => this.runInTx(fn), insertEventInTx: (p) => this.insertEventInTx(p) };
  }

  setPricingStatusResolver(fn: (provider: string, modelId: string) => "known" | "unknown"): void { this.resolvePricingStatus = fn; }
  getSpendBudget(): SpendBudgetConfig { return readSpendBudget(this.db); }
  setSpendBudget(raw: SpendBudgetConfig): SpendBudgetConfig { return writeSpendBudget(this.db, raw); }
  recordSpend(raw: SpendRecord, authorityEpoch: number, opts?: { enforceBudget?: boolean; suppressEvent?: boolean; idempotent?: boolean }): SpendRecord { return insertSpendRecord(this.txHelpers(), raw, authorityEpoch, opts, { enableDetachedRuns: this.enableDetachedRuns, resolvePricingStatus: this.resolvePricingStatus }); }
  getSpendSummary(opts?: { spaceId?: string | null; utcDay?: string; scopedDaily?: boolean; excludeIsolatedRuns?: boolean; resolvePricingStatus?: (provider: string, modelId: string) => "known" | "unknown" }) { return querySpendSummary(this.db, this.nowMs, { ...opts, resolvePricingStatus: opts?.resolvePricingStatus ?? this.resolvePricingStatus }); }
  getDailySpendUsd(utcDay: string): number { return queryDailySpendUsd(this.db, utcDay); }
  getTaskSpendUsd(taskId: string): number { return queryTaskSpendUsd(this.db, taskId); }
  createSpendStore(getAuthorityEpoch: () => number): SpendPersistenceStore {
    return {
      getDailySpendUsd: (utcDay: string) => this.getDailySpendUsd(utcDay),
      getTaskSpendUsd: (taskId: string) => this.getTaskSpendUsd(taskId),
      recordSpend: (rec: SpendRecord) => { this.recordSpend(rec, getAuthorityEpoch(), { enforceBudget: false, suppressEvent: Boolean(rec.taskId?.startsWith("isolated_run:")) }); },
      getRecords: () => this.getSpendSummary().records,
    };
  }
  createCommitment(raw: CreateCommitmentInput, authorityEpoch: number): Commitment { return createCommitmentInDb(this.txHelpers(), raw, authorityEpoch); }
  listCommitments(spaceId?: string): Commitment[] { return listCommitmentsInDb(this.db, spaceId); }
  getCommitment(id: string): Commitment | undefined { return getCommitmentInDb(this.db, id); }
  updateCommitment(id: string, raw: UpdateCommitmentInput, authorityEpoch: number): Commitment | undefined { return updateCommitmentInDb(this.txHelpers(), id, raw, authorityEpoch); }
  recordChatTurn(input: Omit<ChatTurnRecord, "id" | "createdAtMs"> & { id?: string; createdAtMs?: number }): ChatTurnRecord { return recordChatTurnInDb(this.db, { ...input, createdAtMs: input.createdAtMs ?? this.nowMs() }); }
  listChatTurns(spaceId: string, conversationId?: string, limit = 50): ChatTurnRecord[] { return listChatTurnsInDb(this.db, spaceId, conversationId, limit); }
  searchRawConversationTurns(scope: RawTurnSearchScope, opts: RawConversationTurnSearchOptions): RawConversationTurnSearchResult {
    return searchRawConversationTurnsInDb(this.db, scope, opts);
  }
  searchRawConversationTurnsAsync(scope: RawTurnSearchScope, opts: RawConversationTurnSearchOptions): Promise<RawConversationTurnSearchResult> { return searchRawConversationTurnsInDbAsync(this.db, scope, opts); }
  getRawConversationTurnForRead(
    scope: RawTurnSearchScope,
    turnId: string,
    opts?: { conversationId?: string; excludedBotIds?: ReadonlySet<string>; excludedCompartmentIds?: ReadonlySet<string> },
  ): RawConversationTurnRecord | null {
    return getRawConversationTurnForReadInDb(this.db, scope, turnId, opts);
  }
  getChatTurnById(spaceId: string, turnId: string): ChatTurnRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM chat_turns WHERE space_id = ? AND id = ? LIMIT 1`)
      .get(spaceId, turnId) as unknown as ChatTurnRow | undefined;
    return row ? mapChatTurnRow(row) : null;
  }
  queryRunSpendTotals(spaceId: string, runId: string, turnId?: string | null) {
    return queryRunSpendSummary(this.db, spaceId, runId, { enableDetachedRuns: this.enableDetachedRuns, turnId });
  }
  updateChatTurnReply(spaceId: string, turnId: string, assistantReply: string): void {
    this.db.prepare(`UPDATE chat_turns SET assistant_reply = ? WHERE space_id = ? AND id = ?`).run(assistantReply, spaceId, turnId);
  }
  updateChatTurnPrompt(spaceId: string, turnId: string, userPrompt: string): void {
    const row = this.db
      .prepare(`SELECT compartment_id FROM chat_turns WHERE space_id = ? AND id = ? LIMIT 1`)
      .get(spaceId, turnId) as { compartment_id: string } | undefined;
    if (!row) return;
    if (isDaemonCompartmentShreddedInDb(this.db, row.compartment_id)) {
      throw new CompartmentShreddedError(row.compartment_id, "chat_turn");
    }
    this.db.prepare(`UPDATE chat_turns SET user_prompt = ? WHERE space_id = ? AND id = ?`).run(userPrompt, spaceId, turnId);
  }
  readRuntimeModelSettings(): RuntimeModelSettings { return readRuntimeModelSettings(this.db); }
  writeRuntimeModelSettings(settings: RuntimeModelSettings): RuntimeModelSettings { return writeRuntimeModelSettings(this.db, settings); }
  listSpaceConversations(spaceId: string, exclusions?: Parameters<typeof listSpaceConversationsInDb>[2]) {
    return listSpaceConversationsInDb(this.db, spaceId, exclusions);
  }
  listSpaceTurnsPaginated(spaceId: string, opts: Parameters<typeof listSpaceTurnsPaginatedInDb>[2]) {
    return listSpaceTurnsPaginatedInDb(this.db, spaceId, opts);
  }
  deleteSpaceConversationWithTurnIds(spaceId: string, conversationId: string) {
    return deleteSpaceConversationWithTurnIdsInDb(this.db, spaceId, conversationId);
  }
  listBotConversations(botId: string) { return listBotConversationsInDb(this.db, botId); }
  listBotTurnsPaginated(botId: string, opts: Parameters<typeof listBotTurnsPaginatedInDb>[2]) {
    return listBotTurnsPaginatedInDb(this.db, botId, opts);
  }
  deleteBotConversationWithTurnIds(botId: string, conversationId: string) {
    return deleteBotConversationWithTurnIdsInDb(this.db, botId, conversationId);
  }
  collectExcludedState(extra?: { excludedBotIds?: Iterable<string>; excludedCompartmentIds?: Iterable<string> }): ExcludedShredState {
    return collectDaemonExcludedState(this.db, extra);
  }
  hasMetaFlag(key: string): boolean {
    const row = this.db.prepare(`SELECT 1 AS found FROM daemon_meta WHERE key = ?`).get(key) as { found: number } | undefined;
    return Boolean(row?.found);
  }
  setMetaFlags(keys: readonly string[], value = "1"): void {
    const stmt = this.db.prepare(`INSERT OR REPLACE INTO daemon_meta(key, value) VALUES (?, ?)`);
    for (const k of keys) stmt.run(k, value);
  }
  countPerSpaceDaemonAggregates(opts: { includeArchived: boolean; excludedBotIds: ReadonlySet<string> }): {
    delibCounts: Map<string, number>;
    mandateCounts: Map<string, number>;
    wsCounts: Map<string, number>;
    convCounts: Map<string, number>;
  } {
    const excludedBotArr = [...opts.excludedBotIds];
    const convBotFilter =
      excludedBotArr.length > 0
        ? ` WHERE (speaker_json IS NULL OR COALESCE(json_extract(speaker_json, '$.botId'), '') NOT IN (${excludedBotArr.map(() => "?").join(", ")}))`
        : "";
    const wsWhereParts: string[] = [];
    if (!opts.includeArchived) wsWhereParts.push(`lifecycle_state = 'active'`);
    if (excludedBotArr.length > 0) {
      wsWhereParts.push(`(bot_id IS NULL OR bot_id NOT IN (${excludedBotArr.map(() => "?").join(", ")}))`);
    }
    const wsWhereSql = wsWhereParts.length > 0 ? ` WHERE ${wsWhereParts.join(" AND ")}` : "";
    return {
      delibCounts: queryCountBySpace(
        this.db.prepare(`SELECT space_id, COUNT(*) AS cnt FROM deliberations GROUP BY space_id`).all() as Array<{ space_id: string | null; cnt: number }>,
      ),
      mandateCounts: queryCountBySpace(
        this.db.prepare(`SELECT space_id, COUNT(*) AS cnt FROM mandates GROUP BY space_id`).all() as Array<{ space_id: string | null; cnt: number }>,
      ),
      wsCounts: queryCountBySpace(
        this.db
          .prepare(`SELECT space_id, COUNT(*) AS cnt FROM workstream_bindings${wsWhereSql} GROUP BY space_id`)
          .all(...excludedBotArr) as Array<{ space_id: string | null; cnt: number }>,
      ),
      convCounts: queryCountBySpace(
        this.db
          .prepare(`SELECT space_id, COUNT(DISTINCT conversation_id) AS cnt FROM chat_turns${convBotFilter} GROUP BY space_id`)
          .all(...excludedBotArr) as Array<{ space_id: string | null; cnt: number }>,
      ),
    };
  }
  vacuumStrict(label: string): void { runStrictWalTruncateAndVacuum(this.db, label); }
  purgeCompartmentData(compartmentId: string, spaceId: string | null, opts?: { extraEntityIds?: readonly string[] }): PurgeDaemonCompartmentResult { return purgeDaemonCompartmentData(this.db, compartmentId, spaceId, opts); }
  isCompartmentShredded(compartmentId: string): boolean { return isDaemonCompartmentShreddedInDb(this.db, compartmentId); }
  trackCompartmentRecord(compartmentId: string, recordId: string): void { trackCompartmentRecordInDb(this.db, compartmentId, recordId, this.nowMs()); }
  listCompartmentRecords(compartmentId: string): string[] { return listCompartmentRecordsInDb(this.db, compartmentId); }
  removeCompartmentRecord(compartmentId: string, recordId: string): void { removeCompartmentRecordInDb(this.db, compartmentId, recordId); }
  clearCompartmentRecords(compartmentId: string): void { clearCompartmentRecordsInDb(this.db, compartmentId); }
  markPendingShredCompartment(compartmentId: string, spaceId: string | null, pendingRecordIds: readonly string[]) { return markPendingShredCompartmentInDb(this.db, compartmentId, spaceId, pendingRecordIds, this.nowMs()); }
  clearPendingShredCompartment(compartmentId: string): boolean { return clearPendingShredCompartmentInDb(this.db, compartmentId); }
  getPendingShredCompartment(compartmentId: string) { return getPendingShredCompartmentInDb(this.db, compartmentId); }
  listPendingShredCompartments() { return listPendingShredCompartmentsInDb(this.db); }
  listPendingShredCompartmentsForRecord(recordId: string) { return listPendingShredCompartmentsForRecordInDb(this.db, recordId); }

  close(): void {
    if (this.closed) return;
    this.db.close();
    this.closed = true;
  }
}
