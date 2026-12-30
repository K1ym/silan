import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  IdSchema,
  MonotonicCursorSchema,
  OUTBOX_DEFAULT_COALESCE_WINDOW_MS,
  OutboxDeliveryBatchSchema,
  OutboxDeliveryCursorSchema,
  OutboxDeliveryItemSchema,
  PyramidSummarySchema,
  S2TouchedNoteRefSchema,
  TwoLineReceiptSchema,
  type DetachedPublicRunStatus,
  type OutboxDeliveryBatch,
  type OutboxDeliveryCursor,
  type OutboxDeliveryDisposition,
  type OutboxDeliveryItem,
  type PyramidSummary,
  type S2TouchedNoteRef,
  type TwoLineReceipt,
} from "../../../../packages/contracts/src/index.ts";

export const OUTBOX_DELIVERY_ITEMS_TABLE = "outbox_delivery_items" as const;
export const OUTBOX_DELIVERY_CURSORS_TABLE = "outbox_delivery_cursors" as const;
const MAX_OUTBOX_BATCH_ITEMS = 64;

export interface OutboxDeliveryStoreOptions {
  /** Hard migration gate matching `ExecutorAttemptStore`: defaults to `false` (zero DDL, zero writes). */
  readonly enableDetachedRuns?: boolean;
  /** Default turn-boundary coalescing window in milliseconds (defaults to `OUTBOX_DEFAULT_COALESCE_WINDOW_MS` = 60,000). */
  readonly defaultCoalesceWindowMs?: number;
}

export interface EnqueueOutboxItemInput {
  readonly itemId?: string;
  readonly runId: string;
  readonly attemptId?: string;
  readonly spaceId: string;
  readonly compartmentId: string;
  readonly conversationId: string;
  readonly turnId?: string | null;
  readonly runStatus: DetachedPublicRunStatus;
  readonly eventCursor: number;
  readonly enqueuedAtMs?: number;
  readonly suspendedFiberId?: string | null;
  readonly replayForbidden?: boolean;
  readonly twoLineReceipt?: TwoLineReceipt;
  readonly pyramidSummary?: PyramidSummary;
  readonly touchedNotes?: readonly S2TouchedNoteRef[];
  /** Marks a background completion that yielded no new conclusion/artifacts for silent audit settlement. */
  readonly noNewFinding?: boolean;
  /** Explicitly marks a human confirmation pause that bypasses the 60s coalescing window at 0ms. */
  readonly requiresImmediateApproval?: boolean;
}

export type EnqueueOutboxItemResult =
  | { readonly outcome: "enqueued"; readonly item: OutboxDeliveryItem; readonly immediateEligible: boolean; readonly deliveredThroughCursor: number }
  | { readonly outcome: "deduplicated"; readonly item: OutboxDeliveryItem; readonly immediateEligible: false; readonly deliveredThroughCursor: number }
  | { readonly outcome: "already_delivered"; readonly item: OutboxDeliveryItem; readonly immediateEligible: false; readonly deliveredThroughCursor: number };

export interface FlushOutboxOptions {
  readonly nowMs?: number;
  /** Set true at turn boundaries so rate-limiting applies only since the last user-facing delivery. */
  readonly atTurnBoundary?: boolean;
  /** Forces immediate flush regardless of coalescing window (e.g. explicit user pull). */
  readonly forceFlush?: boolean;
  /** Optional coalescing window override in ms (never overrides 0ms for `immediate_approval`). */
  readonly coalesceWindowMs?: number;
  /** Optional authoritative monotonic `snapshotCursor` attached to the delivered batch. */
  readonly snapshotCursor?: number;
}

export interface OutboxPurgeResult {
  readonly deletedItems: number;
  readonly deletedCursors: number;
}

interface OutboxItemRow {
  item_id: string;
  space_id: string;
  compartment_id: string;
  conversation_id: string;
  run_id: string;
  attempt_id: string | null;
  turn_id: string | null;
  run_status: string;
  disposition: string;
  event_cursor: number;
  enqueued_at_ms: number;
  delivered_at_ms: number | null;
  delivered_batch_id: string | null;
  suspended_fiber_id: string | null;
  replay_forbidden: number;
  two_line_receipt_json: string | null;
  pyramid_summary_json: string | null;
  touched_notes_json: string;
}

interface OutboxCursorRow {
  space_id: string;
  conversation_id: string;
  compartment_id: string;
  delivered_through_cursor: number;
  last_batch_delivered_at_ms: number | null;
  last_user_notified_at_ms: number | null;
  configured_coalesce_window_ms: number;
  last_coalesce_window_ms: number;
  last_disposition: string;
  last_batch_id: string | null;
  updated_at_ms: number;
}

function safeParseJson<T>(raw: string | null, parse: (v: unknown) => T): T | undefined {
  if (!raw) return undefined;
  try {
    return parse(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

function mapOutboxItemRow(row: OutboxItemRow): OutboxDeliveryItem {
  const twoLineReceipt = safeParseJson(row.two_line_receipt_json, (v) => TwoLineReceiptSchema.parse(v));
  const pyramidSummary = safeParseJson(row.pyramid_summary_json, (v) => PyramidSummarySchema.parse(v));
  const touchedNotes =
    safeParseJson(row.touched_notes_json, (v) =>
      Array.isArray(v) ? v.map((item) => S2TouchedNoteRefSchema.parse(item)) : [],
    ) ?? [];
  return OutboxDeliveryItemSchema.parse({
    itemId: row.item_id,
    runId: row.run_id,
    ...(row.attempt_id !== null ? { attemptId: row.attempt_id } : {}),
    spaceId: row.space_id,
    conversationId: row.conversation_id,
    ...(row.turn_id !== null ? { turnId: row.turn_id } : {}),
    runStatus: row.run_status,
    disposition: row.disposition,
    eventCursor: row.event_cursor,
    enqueuedAtMs: row.enqueued_at_ms,
    deliveredAtMs: row.delivered_at_ms,
    suspendedFiberId: row.suspended_fiber_id,
    replayForbidden: row.replay_forbidden === 1,
    ...(twoLineReceipt !== undefined ? { twoLineReceipt } : {}),
    ...(pyramidSummary !== undefined ? { pyramidSummary } : {}),
    touchedNotes,
  });
}

/** Pure read-only check whether both outbox tables exist in `sqlite_master` (zero DDL). */
export function hasOutboxDeliveryTables(db: DatabaseSync): boolean {
  const rows = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (?, ?)`)
    .all(OUTBOX_DELIVERY_ITEMS_TABLE, OUTBOX_DELIVERY_CURSORS_TABLE) as Array<{ name: string }>;
  return rows.length === 2;
}

function normalizeCoalesceWindowMs(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 0) return fallback;
  return Math.min(3_600_000, Math.floor(value));
}

/**
 * Durable A3 Outbox delivery watermark & coalescing batch engine (`daemon.sqlite`).
 * Hard migration gate: executes ZERO DDL and ZERO writes when `enableDetachedRuns !== true`;
 * read/flush/purge methods degrade safely without querying absent tables.
 */
export class OutboxDeliveryStore {
  private detachedEnabled: boolean;
  readonly defaultCoalesceWindowMs: number;
  private readonly db: DatabaseSync;
  private readonly nowMs: () => number;

  constructor(db: DatabaseSync, nowMs: () => number = () => Date.now(), opts?: OutboxDeliveryStoreOptions) {
    this.db = db;
    this.nowMs = nowMs;
    this.detachedEnabled = opts?.enableDetachedRuns === true;
    this.defaultCoalesceWindowMs = normalizeCoalesceWindowMs(opts?.defaultCoalesceWindowMs, OUTBOX_DEFAULT_COALESCE_WINDOW_MS);
    if (this.detachedEnabled) this.ensureSchema();
  }

  get enableDetachedRuns(): boolean {
    return this.detachedEnabled;
  }

  isEnabled(): boolean {
    return this.detachedEnabled;
  }

  setEnabled(enabled: boolean): void {
    if (enabled) this.ensureSchema();
    this.detachedEnabled = enabled;
  }

  hasSchema(): boolean {
    return hasOutboxDeliveryTables(this.db);
  }

  private assertEnabled(): void {
    if (!this.detachedEnabled) {
      throw new Error("DetachedExecutionDisabled: enableDetachedRuns must be true to access outbox delivery storage");
    }
  }

  private ensureSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ${OUTBOX_DELIVERY_ITEMS_TABLE} (
        item_id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        attempt_id TEXT,
        turn_id TEXT,
        run_status TEXT NOT NULL,
        disposition TEXT NOT NULL,
        event_cursor INTEGER NOT NULL,
        enqueued_at_ms INTEGER NOT NULL,
        delivered_at_ms INTEGER,
        delivered_batch_id TEXT,
        suspended_fiber_id TEXT,
        replay_forbidden INTEGER NOT NULL DEFAULT 0,
        two_line_receipt_json TEXT,
        pyramid_summary_json TEXT,
        touched_notes_json TEXT NOT NULL DEFAULT '[]'
      );
      CREATE INDEX IF NOT EXISTS idx_outbox_items_pending
        ON ${OUTBOX_DELIVERY_ITEMS_TABLE}(space_id, conversation_id, event_cursor ASC)
        WHERE delivered_at_ms IS NULL;
      CREATE INDEX IF NOT EXISTS idx_outbox_items_conv_cursor
        ON ${OUTBOX_DELIVERY_ITEMS_TABLE}(space_id, conversation_id, event_cursor ASC);
      CREATE INDEX IF NOT EXISTS idx_outbox_items_cmp ON ${OUTBOX_DELIVERY_ITEMS_TABLE}(compartment_id);
      CREATE INDEX IF NOT EXISTS idx_outbox_items_run ON ${OUTBOX_DELIVERY_ITEMS_TABLE}(space_id, run_id, event_cursor ASC);

      CREATE TABLE IF NOT EXISTS ${OUTBOX_DELIVERY_CURSORS_TABLE} (
        space_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        delivered_through_cursor INTEGER NOT NULL DEFAULT 0,
        last_batch_delivered_at_ms INTEGER,
        last_user_notified_at_ms INTEGER,
        configured_coalesce_window_ms INTEGER NOT NULL DEFAULT ${OUTBOX_DEFAULT_COALESCE_WINDOW_MS},
        last_coalesce_window_ms INTEGER NOT NULL DEFAULT ${OUTBOX_DEFAULT_COALESCE_WINDOW_MS},
        last_disposition TEXT NOT NULL DEFAULT 'delivered',
        last_batch_id TEXT,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (space_id, conversation_id)
      );
      CREATE INDEX IF NOT EXISTS idx_outbox_cursors_cmp ON ${OUTBOX_DELIVERY_CURSORS_TABLE}(compartment_id);
    `);
  }

  private runInTx<T>(fn: () => T, inExistingTx?: boolean): T {
    if (inExistingTx) return fn();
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

  private getCursorRow(spaceId: string, conversationId: string): OutboxCursorRow | undefined {
    return this.db
      .prepare(`SELECT * FROM ${OUTBOX_DELIVERY_CURSORS_TABLE} WHERE space_id = ? AND conversation_id = ?`)
      .get(spaceId, conversationId) as OutboxCursorRow | undefined;
  }

  /**
   * Enqueues one off-page run outcome into the conversation outbox with strict watermark deduplication.
   * Human confirmation pauses bypass 60s coalescing (`immediate_approval`); `noNewFinding` settles silently.
   */
  enqueueItem(input: EnqueueOutboxItemInput): EnqueueOutboxItemResult {
    this.assertEnabled();
    const compartmentId = IdSchema.parse(input.compartmentId);
    const itemId = input.itemId ? IdSchema.parse(input.itemId) : `ob_${crypto.randomBytes(8).toString("hex")}`;
    const enqueuedAtMs = input.enqueuedAtMs ?? this.nowMs();
    const suspendedFiberId = input.suspendedFiberId ?? null;
    const isImmediateApproval =
      input.requiresImmediateApproval === true ||
      (input.requiresImmediateApproval !== false && input.runStatus === "suspended" && suspendedFiberId !== null);

    if (isImmediateApproval && suspendedFiberId === null) {
      throw new Error("OutboxValidationError: immediate_approval outbox item requires a non-null suspendedFiberId");
    }

    const initialDisposition: OutboxDeliveryDisposition = isImmediateApproval
      ? "immediate_approval"
      : input.noNewFinding === true
        ? "suppressed_no_new_finding"
        : "delivered";

    const candidate = OutboxDeliveryItemSchema.parse({
      itemId,
      runId: input.runId,
      ...(input.attemptId !== undefined ? { attemptId: input.attemptId } : {}),
      spaceId: input.spaceId,
      conversationId: input.conversationId,
      ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
      runStatus: input.runStatus,
      disposition: initialDisposition,
      eventCursor: MonotonicCursorSchema.parse(input.eventCursor),
      enqueuedAtMs,
      deliveredAtMs: null,
      suspendedFiberId,
      replayForbidden: input.replayForbidden === true,
      ...(input.twoLineReceipt !== undefined ? { twoLineReceipt: input.twoLineReceipt } : {}),
      ...(input.pyramidSummary !== undefined ? { pyramidSummary: input.pyramidSummary } : {}),
      touchedNotes: input.touchedNotes ? [...input.touchedNotes] : [],
    });

    return this.runInTx(() => {
      const deliveredThrough = this.getCursorRow(candidate.spaceId, candidate.conversationId)?.delivered_through_cursor ?? 0;
      const existingById = this.db
        .prepare(`SELECT * FROM ${OUTBOX_DELIVERY_ITEMS_TABLE} WHERE item_id = ?`)
        .get(candidate.itemId) as OutboxItemRow | undefined;
      if (existingById) {
        return { outcome: "deduplicated" as const, item: mapOutboxItemRow(existingById), immediateEligible: false as const, deliveredThroughCursor: deliveredThrough };
      }

      const existingSameEvent = this.db
        .prepare(
          `SELECT * FROM ${OUTBOX_DELIVERY_ITEMS_TABLE}
           WHERE space_id = ? AND conversation_id = ? AND run_id = ? AND event_cursor = ? LIMIT 1`,
        )
        .get(candidate.spaceId, candidate.conversationId, candidate.runId, candidate.eventCursor) as OutboxItemRow | undefined;
      if (existingSameEvent) {
        return { outcome: "deduplicated" as const, item: mapOutboxItemRow(existingSameEvent), immediateEligible: false as const, deliveredThroughCursor: deliveredThrough };
      }

      if (candidate.eventCursor <= deliveredThrough) {
        return { outcome: "already_delivered" as const, item: candidate, immediateEligible: false as const, deliveredThroughCursor: deliveredThrough };
      }

      this.db
        .prepare(
          `INSERT INTO ${OUTBOX_DELIVERY_ITEMS_TABLE}(
             item_id, space_id, compartment_id, conversation_id, run_id, attempt_id, turn_id,
             run_status, disposition, event_cursor, enqueued_at_ms, delivered_at_ms, delivered_batch_id,
             suspended_fiber_id, replay_forbidden, two_line_receipt_json, pyramid_summary_json, touched_notes_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?)`,
        )
        .run(
          candidate.itemId, candidate.spaceId, compartmentId, candidate.conversationId, candidate.runId,
          candidate.attemptId ?? null, candidate.turnId ?? null, candidate.runStatus, candidate.disposition,
          candidate.eventCursor, candidate.enqueuedAtMs, candidate.suspendedFiberId, candidate.replayForbidden ? 1 : 0,
          candidate.twoLineReceipt ? JSON.stringify(candidate.twoLineReceipt) : null,
          candidate.pyramidSummary ? JSON.stringify(candidate.pyramidSummary) : null,
          JSON.stringify(candidate.touchedNotes),
        );

      return {
        outcome: "enqueued" as const,
        item: candidate,
        immediateEligible: candidate.disposition === "immediate_approval",
        deliveredThroughCursor: deliveredThrough,
      };
    });
  }

  /** Returns durable watermark & latest delivered batch items for a conversation, or `null` when absent/disabled. */
  getCursor(spaceId: string, conversationId: string): OutboxDeliveryCursor | null {
    if (!this.enableDetachedRuns || !this.hasSchema()) return null;
    const row = this.getCursorRow(spaceId, conversationId);
    if (!row) return null;
    let items: OutboxDeliveryItem[] = [];
    if (row.last_disposition !== "suppressed_no_new_finding" && row.last_batch_id) {
      const itemRows = this.db
        .prepare(
          `SELECT * FROM ${OUTBOX_DELIVERY_ITEMS_TABLE}
           WHERE space_id = ? AND conversation_id = ? AND delivered_batch_id = ? AND disposition != 'suppressed_no_new_finding'
           ORDER BY event_cursor ASC, rowid ASC LIMIT ${MAX_OUTBOX_BATCH_ITEMS}`,
        )
        .all(spaceId, conversationId, row.last_batch_id) as unknown as OutboxItemRow[];
      items = itemRows.map(mapOutboxItemRow);
    }
    return OutboxDeliveryCursorSchema.parse({
      spaceId: row.space_id,
      conversationId: row.conversation_id,
      deliveredThroughCursor: row.delivered_through_cursor,
      lastBatchDeliveredAtMs: row.last_batch_delivered_at_ms,
      coalesceWindowMs: row.last_disposition === "immediate_approval" ? 0 : row.last_coalesce_window_ms,
      disposition: row.last_disposition,
      items,
    });
  }

  /** Lists currently undelivered items for `(spaceId, conversationId)` ordered monotonically by `eventCursor`. */
  listPendingItems(spaceId: string, conversationId: string, limit = MAX_OUTBOX_BATCH_ITEMS): OutboxDeliveryItem[] {
    if (!this.enableDetachedRuns || !this.hasSchema()) return [];
    const safeLimit = Math.max(1, Math.min(MAX_OUTBOX_BATCH_ITEMS, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT * FROM ${OUTBOX_DELIVERY_ITEMS_TABLE}
         WHERE space_id = ? AND conversation_id = ? AND delivered_at_ms IS NULL
         ORDER BY event_cursor ASC, rowid ASC LIMIT ?`,
      )
      .all(spaceId, conversationId, safeLimit) as unknown as OutboxItemRow[];
    return rows.map(mapOutboxItemRow);
  }

  /** Lists distinct `(spaceId, conversationId)` pairs that currently hold undelivered outbox items (urgent `immediate_approval` first). */
  listPendingConversations(): Array<{ spaceId: string; conversationId: string }> {
    if (!this.enableDetachedRuns || !this.hasSchema()) return [];
    const rows = this.db
      .prepare(
        `SELECT space_id, conversation_id FROM ${OUTBOX_DELIVERY_ITEMS_TABLE}
         WHERE delivered_at_ms IS NULL GROUP BY space_id, conversation_id
         ORDER BY MAX(CASE WHEN disposition = 'immediate_approval' AND suspended_fiber_id IS NOT NULL THEN 1 ELSE 0 END) DESC,
                  MIN(enqueued_at_ms) ASC, space_id ASC, conversation_id ASC`,
      )
      .all() as Array<{ space_id: string; conversation_id: string }>;
    return rows.map((r) => ({ spaceId: r.space_id, conversationId: r.conversation_id }));
  }

  /**
   * Flushes pending outbox items for one conversation:
   * - `immediate_approval`: 0ms bypass (`coalesceWindowMs: 0`, non-null `suspendedFiberId`), prioritized ahead of >64 normal backlog (`R1-m4`).
   * - All `suppressed_no_new_finding`: silently advances audit watermark with `items: []`.
   * - Normal items: coalesces within `coalesceWindowMs` (default 60s), emitting 1 batch strictly once.
   */
  flushConversation(spaceId: string, conversationId: string, opts?: FlushOutboxOptions): OutboxDeliveryBatch | null {
    if (!this.enableDetachedRuns || !this.hasSchema()) return null;
    const now = opts?.nowMs ?? this.nowMs();

    return this.runInTx(() => {
      const immediateRows = this.db
        .prepare(
          `SELECT * FROM ${OUTBOX_DELIVERY_ITEMS_TABLE}
           WHERE space_id = ? AND conversation_id = ? AND delivered_at_ms IS NULL
             AND disposition = 'immediate_approval' AND suspended_fiber_id IS NOT NULL
           ORDER BY event_cursor ASC, rowid ASC LIMIT ${MAX_OUTBOX_BATCH_ITEMS}`,
        )
        .all(spaceId, conversationId) as unknown as OutboxItemRow[];
      const pendingRows =
        immediateRows.length > 0
          ? immediateRows
          : (this.db
              .prepare(
                `SELECT * FROM ${OUTBOX_DELIVERY_ITEMS_TABLE}
                 WHERE space_id = ? AND conversation_id = ? AND delivered_at_ms IS NULL
                   AND NOT (disposition = 'immediate_approval' AND suspended_fiber_id IS NOT NULL)
                 ORDER BY event_cursor ASC, rowid ASC LIMIT ${MAX_OUTBOX_BATCH_ITEMS}`,
              )
              .all(spaceId, conversationId) as unknown as OutboxItemRow[]);
      if (pendingRows.length === 0) return null;

      const cursorRow = this.getCursorRow(spaceId, conversationId);
      const prevCursor = cursorRow?.delivered_through_cursor ?? 0;
      const configuredWindowMs = normalizeCoalesceWindowMs(
        opts?.coalesceWindowMs,
        cursorRow?.configured_coalesce_window_ms ?? this.defaultCoalesceWindowMs,
      );
      const hasImmediate = pendingRows.some((r) => r.disposition === "immediate_approval" && r.suspended_fiber_id !== null);
      const visibleRows = pendingRows.filter((r) => r.disposition !== "suppressed_no_new_finding");
      const allSuppressed = visibleRows.length === 0;

      if (!hasImmediate && !allSuppressed && opts?.forceFlush !== true) {
        const lastUserNotifiedAtMs = cursorRow?.last_user_notified_at_ms ?? null;
        if (lastUserNotifiedAtMs !== null && now - lastUserNotifiedAtMs < configuredWindowMs) return null;
        if (opts?.atTurnBoundary !== true) {
          const earliestEnqueued = visibleRows.reduce((min, r) => Math.min(min, r.enqueued_at_ms), visibleRows[0]!.enqueued_at_ms);
          if (now - earliestEnqueued < configuredWindowMs) return null;
        }
      }

      const batchId = `ob_batch_${crypto.randomBytes(8).toString("hex")}`;
      const batchDisposition: OutboxDeliveryDisposition = hasImmediate
        ? "immediate_approval"
        : allSuppressed
          ? "suppressed_no_new_finding"
          : visibleRows.length > 1
            ? "coalesced"
            : "delivered";
      const effectiveWindowMs = batchDisposition === "immediate_approval" ? 0 : configuredWindowMs;
      const compartmentId = cursorRow?.compartment_id ?? pendingRows[0]!.compartment_id;
      const deliveredItems: OutboxDeliveryItem[] = [];

      const updateItemStmt = this.db.prepare(
        `UPDATE ${OUTBOX_DELIVERY_ITEMS_TABLE} SET disposition = ?, delivered_at_ms = ?, delivered_batch_id = ?
         WHERE item_id = ? AND delivered_at_ms IS NULL`,
      );
      for (const row of pendingRows) {
        const finalDisposition: OutboxDeliveryDisposition =
          row.disposition === "immediate_approval"
            ? "immediate_approval"
            : row.disposition === "suppressed_no_new_finding"
              ? "suppressed_no_new_finding"
              : visibleRows.length > 1
                ? "coalesced"
                : "delivered";
        updateItemStmt.run(finalDisposition, now, batchId, row.item_id);
        if (finalDisposition !== "suppressed_no_new_finding") {
          deliveredItems.push(
            mapOutboxItemRow({ ...row, disposition: finalDisposition, delivered_at_ms: now, delivered_batch_id: batchId }),
          );
        }
      }

      // Contiguous delivered prefix watermark (`R2-B1`): never advance past undelivered normal items
      const minPendingRow = this.db
        .prepare(
          `SELECT MIN(event_cursor) AS min_pending FROM ${OUTBOX_DELIVERY_ITEMS_TABLE}
           WHERE space_id = ? AND conversation_id = ? AND delivered_at_ms IS NULL`,
        )
        .get(spaceId, conversationId) as { min_pending: number | null } | undefined;
      const minPending = minPendingRow?.min_pending ?? null;
      const contiguousMaxRow =
        minPending === null
          ? (this.db
              .prepare(
                `SELECT COALESCE(MAX(event_cursor), 0) AS max_cur FROM ${OUTBOX_DELIVERY_ITEMS_TABLE}
                 WHERE space_id = ? AND conversation_id = ? AND delivered_at_ms IS NOT NULL`,
              )
              .get(spaceId, conversationId) as { max_cur: number } | undefined)
          : (this.db
              .prepare(
                `SELECT COALESCE(MAX(event_cursor), 0) AS max_cur FROM ${OUTBOX_DELIVERY_ITEMS_TABLE}
                 WHERE space_id = ? AND conversation_id = ? AND delivered_at_ms IS NOT NULL AND event_cursor < ?`,
              )
              .get(spaceId, conversationId, minPending) as { max_cur: number } | undefined);
      const nextWatermark = Math.max(prevCursor, Number(contiguousMaxRow?.max_cur ?? 0));

      const nextUserNotifiedAtMs = batchDisposition === "suppressed_no_new_finding" ? (cursorRow?.last_user_notified_at_ms ?? null) : now;
      this.db
        .prepare(
          `INSERT INTO ${OUTBOX_DELIVERY_CURSORS_TABLE}(
             space_id, conversation_id, compartment_id, delivered_through_cursor,
             last_batch_delivered_at_ms, last_user_notified_at_ms, configured_coalesce_window_ms,
             last_coalesce_window_ms, last_disposition, last_batch_id, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(space_id, conversation_id) DO UPDATE SET
             delivered_through_cursor = MAX(${OUTBOX_DELIVERY_CURSORS_TABLE}.delivered_through_cursor, excluded.delivered_through_cursor),
             last_batch_delivered_at_ms = excluded.last_batch_delivered_at_ms,
             last_user_notified_at_ms = excluded.last_user_notified_at_ms,
             configured_coalesce_window_ms = excluded.configured_coalesce_window_ms,
             last_coalesce_window_ms = excluded.last_coalesce_window_ms,
             last_disposition = excluded.last_disposition,
             last_batch_id = excluded.last_batch_id,
             updated_at_ms = excluded.updated_at_ms`,
        )
        .run(
          spaceId, conversationId, compartmentId, nextWatermark, now, nextUserNotifiedAtMs,
          configuredWindowMs, effectiveWindowMs, batchDisposition, batchId, now,
        );

      const snapshotCursor =
        opts?.snapshotCursor !== undefined ? Math.max(MonotonicCursorSchema.parse(opts.snapshotCursor), nextWatermark) : undefined;
      return OutboxDeliveryBatchSchema.parse({
        batchId, spaceId, conversationId, deliveredThroughCursor: nextWatermark, lastBatchDeliveredAtMs: now,
        coalesceWindowMs: effectiveWindowMs, disposition: batchDisposition, items: deliveredItems,
        ...(snapshotCursor !== undefined ? { snapshotCursor } : {}),
      });
    });
  }

  /** Flushes every conversation whose pending outbox batch is currently due (0ms for `immediate_approval`). */
  flushDueBatches(opts?: FlushOutboxOptions): OutboxDeliveryBatch[] {
    if (!this.enableDetachedRuns || !this.hasSchema()) return [];
    const batches: OutboxDeliveryBatch[] = [];
    for (const { spaceId, conversationId } of this.listPendingConversations()) {
      const flushed = this.flushConversation(spaceId, conversationId, opts);
      if (flushed) batches.push(flushed);
    }
    return batches;
  }

  /** Deletes all outbox items & cursor state for one conversation with `secure_delete` (no-op with zero DDL when disabled). */
  purgeByConversation(spaceId: string, conversationId: string, opts?: { readonly inExistingTx?: boolean }): OutboxPurgeResult {
    if (!this.hasSchema()) return { deletedItems: 0, deletedCursors: 0 };
    if (!opts?.inExistingTx) {
      try { this.db.exec("PRAGMA secure_delete = ON;"); } catch { /* ignore */ }
    }
    const res = this.runInTx(() => {
      const itemsRes = this.db
        .prepare(`DELETE FROM ${OUTBOX_DELIVERY_ITEMS_TABLE} WHERE space_id = ? AND conversation_id = ?`)
        .run(spaceId, conversationId);
      const cursorsRes = this.db
        .prepare(`DELETE FROM ${OUTBOX_DELIVERY_CURSORS_TABLE} WHERE space_id = ? AND conversation_id = ?`)
        .run(spaceId, conversationId);
      return { deletedItems: Number(itemsRes.changes ?? 0), deletedCursors: Number(cursorsRes.changes ?? 0) };
    }, opts?.inExistingTx);
    if (!opts?.inExistingTx && res.deletedItems + res.deletedCursors > 0) {
      try { this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);"); } catch { /* ignore */ }
    }
    return res;
  }

  /** Compartment Forget registry entry: physically deletes all outbox rows for `compartmentId` (zero DDL when disabled). */
  purgeByCompartment(
    compartmentId: string,
    opts?: { readonly spaceId?: string | null; readonly inExistingTx?: boolean },
  ): OutboxPurgeResult {
    if (!this.hasSchema()) return { deletedItems: 0, deletedCursors: 0 };
    const cleanCmp = IdSchema.parse(compartmentId);
    const spaceId = opts?.spaceId ?? null;
    if (!opts?.inExistingTx) {
      try { this.db.exec("PRAGMA secure_delete = ON;"); } catch { /* ignore */ }
    }
    return this.runInTx(() => {
      const where = spaceId ? `compartment_id = ? OR space_id = ?` : `compartment_id = ?`;
      const args = spaceId ? [cleanCmp, spaceId] : [cleanCmp];
      const itemsRes = this.db.prepare(`DELETE FROM ${OUTBOX_DELIVERY_ITEMS_TABLE} WHERE ${where}`).run(...args);
      const cursorsRes = this.db.prepare(`DELETE FROM ${OUTBOX_DELIVERY_CURSORS_TABLE} WHERE ${where}`).run(...args);
      return { deletedItems: Number(itemsRes.changes ?? 0), deletedCursors: Number(cursorsRes.changes ?? 0) };
    }, opts?.inExistingTx);
  }

  /**
   * Purges cross-space derived outbox items/cursors in surviving compartments referencing a forgotten
   * compartment's conversations, turns, IDs, or source snippets (`R2-M2`; zero DDL when disabled).
   */
  purgeDerivedBySnapshot(params: {
    readonly compartmentId: string;
    readonly derivedConversationIds?: ReadonlySet<string>;
    readonly derivedTurnIds?: ReadonlySet<string>;
    readonly forgottenIds?: ReadonlySet<string>;
    readonly snippets?: readonly string[];
    readonly inExistingTx?: boolean;
  }): OutboxPurgeResult {
    if (!this.hasSchema()) return { deletedItems: 0, deletedCursors: 0 };
    const rows = this.db
      .prepare(
        `SELECT item_id, space_id, conversation_id, turn_id, two_line_receipt_json, pyramid_summary_json, touched_notes_json
         FROM ${OUTBOX_DELIVERY_ITEMS_TABLE} WHERE compartment_id != ?`,
      )
      .all(params.compartmentId) as Array<{
      item_id: string;
      space_id: string;
      conversation_id: string;
      turn_id: string | null;
      two_line_receipt_json: string | null;
      pyramid_summary_json: string | null;
      touched_notes_json: string;
    }>;
    const snippets = (params.snippets ?? []).filter((s) => s.length >= 6);
    const ids = params.forgottenIds ? [...params.forgottenIds].filter((id) => id.length >= 4) : [];
    const matchesText = (blob: string): boolean => {
      for (const s of snippets) if (blob.includes(s)) return true;
      for (const id of ids) {
        for (let pos = 0; (pos = blob.indexOf(id, pos)) !== -1; pos += id.length) {
          const before = pos > 0 ? blob[pos - 1] : undefined;
          const after = blob[pos + id.length];
          if ((before === undefined || !/[A-Za-z0-9_-]/.test(before)) && (after === undefined || !/[A-Za-z0-9_-]/.test(after))) {
            return true;
          }
        }
      }
      return false;
    };
    if (!params.inExistingTx) {
      try { this.db.exec("PRAGMA secure_delete = ON;"); } catch { /* ignore */ }
    }
    return this.runInTx(() => {
      const delItem = this.db.prepare(`DELETE FROM ${OUTBOX_DELIVERY_ITEMS_TABLE} WHERE item_id = ?`);
      const delCur = this.db.prepare(`DELETE FROM ${OUTBOX_DELIVERY_CURSORS_TABLE} WHERE space_id = ? AND conversation_id = ?`);
      let deletedItems = 0;
      let deletedCursors = 0;
      const purgedConvs = new Set<string>();
      for (const r of rows) {
        const hitConv = Boolean(params.derivedConversationIds?.has(r.conversation_id));
        const hitTurn = Boolean(r.turn_id && params.derivedTurnIds?.has(r.turn_id));
        const blob = `${r.two_line_receipt_json ?? ""}\n${r.pyramid_summary_json ?? ""}\n${r.touched_notes_json}`;
        if (hitConv || hitTurn || matchesText(blob)) {
          deletedItems += Number(delItem.run(r.item_id).changes ?? 0);
          if (hitConv) purgedConvs.add(`${r.space_id}\0${r.conversation_id}`);
        }
      }
      for (const convId of params.derivedConversationIds ?? []) {
        const curRows = this.db
          .prepare(`SELECT space_id, conversation_id FROM ${OUTBOX_DELIVERY_CURSORS_TABLE} WHERE compartment_id != ? AND conversation_id = ?`)
          .all(params.compartmentId, convId) as Array<{ space_id: string; conversation_id: string }>;
        for (const cr of curRows) purgedConvs.add(`${cr.space_id}\0${cr.conversation_id}`);
      }
      for (const key of purgedConvs) {
        const [spId, convId] = key.split("\0");
        deletedCursors += Number(delCur.run(spId!, convId!).changes ?? 0);
      }
      return { deletedItems, deletedCursors };
    }, params.inExistingTx);
  }
}
