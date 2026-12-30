import type { DatabaseSync } from "node:sqlite";
import {
  ApiConflictErrorSchema,
  CompartmentShreddedDaemonEventSchema,
  CompartmentShreddedErrorSchema,
  CompartmentShreddedEventPayloadSchema,
  DaemonEventBatchSchema,
  MonotonicCursorSchema,
  SnapshotCursorMetaSchema,
  type ApiConflictError,
  type CompartmentShreddedDaemonEvent,
  type CompartmentShreddedError,
  type CompartmentShreddedEventPayload,
  type DaemonEvent,
  type DaemonEventBatch,
  type MonotonicCursor,
  type SnapshotCursorMeta,
} from "../../../../packages/contracts/src/index.ts";
import { mapEventRow, type EventRow } from "./mappers.ts";

/**
 * Returns the strictly monotonic latest cursor for `daemon_events` in `daemon.sqlite`.
 *
 * Uses `MAX(COALESCE(sqlite_sequence.seq, 0), COALESCE(MAX(cursor), 0))` so that deleting
 * rows during crypto-shred (`shred-purge.ts`) followed by WAL TRUNCATE / VACUUM NEVER causes
 * the cursor to regress backward.
 */
export function getLatestMonotonicDaemonCursor(db: DatabaseSync): MonotonicCursor {
  try {
    const row = db
      .prepare(
        `SELECT MAX(
           COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'daemon_events'), 0),
           COALESCE((SELECT MAX(cursor) FROM daemon_events), 0)
         ) AS c`,
      )
      .get() as { c?: number | null } | undefined;
    return MonotonicCursorSchema.parse(Number(row?.c ?? 0));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/no such table:\s*sqlite_sequence/i.test(msg)) {
      const fallback = db
        .prepare(`SELECT COALESCE(MAX(cursor), 0) AS c FROM daemon_events`)
        .get() as { c?: number | null } | undefined;
      return MonotonicCursorSchema.parse(Number(fallback?.c ?? 0));
    }
    throw err;
  }
}

/**
 * Constructs a strict `SnapshotCursorMeta` object carrying `snapshotCursor` and optional
 * backward-compatible legacy cursor aliases (`cursor`, `streamCursor`).
 */
export function buildSnapshotCursorMeta(
  snapshotCursor: number,
  opts?: {
    readonly includeCursorAlias?: boolean;
    readonly includeStreamCursorAlias?: boolean;
  },
): SnapshotCursorMeta {
  const safeCursor = MonotonicCursorSchema.parse(snapshotCursor);
  return SnapshotCursorMetaSchema.parse({
    snapshotCursor: safeCursor,
    ...(opts?.includeCursorAlias ? { cursor: safeCursor } : {}),
    ...(opts?.includeStreamCursorAlias ? { streamCursor: safeCursor } : {}),
  });
}

export interface BuildCompartmentShreddedEventDraftInput {
  readonly compartmentId: string;
  readonly shreddedSpaceId?: string | null;
  readonly shreddedBotId?: string | null;
  readonly shreddedAtMs: number;
  readonly reason?: string;
  readonly authorityEpoch?: number;
}

export interface CompartmentShreddedEventDraft {
  readonly type: "compartment.shredded";
  readonly spaceId: null;
  readonly entityId: string;
  readonly authorityEpoch?: number;
  readonly payload: CompartmentShreddedEventPayload;
}

/**
 * Builds the post-shred `compartment.shredded` event draft to be emitted STRICTLY AFTER
 * `shredCompartment` completes.
 *
 * Guarantees:
 * - Top-level `spaceId` is strictly `null` so same-space purge never deletes this tombstone.
 * - `payload` passes `CompartmentShreddedEventPayloadSchema` in strict mode (zero raw
 *   `...outcome` field leakage).
 */
export function buildCompartmentShreddedEventDraft(
  input: BuildCompartmentShreddedEventDraftInput,
): CompartmentShreddedEventDraft {
  const trimmedReason = typeof input.reason === "string" ? input.reason.trim() : "";
  const payload = CompartmentShreddedEventPayloadSchema.parse({
    compartmentId: input.compartmentId,
    shreddedSpaceId: input.shreddedSpaceId ?? null,
    ...(input.shreddedBotId !== undefined ? { shreddedBotId: input.shreddedBotId } : {}),
    shreddedAtMs: input.shreddedAtMs,
    ...(trimmedReason.length > 0 ? { reason: trimmedReason.slice(0, 500) } : {}),
  });
  return {
    type: "compartment.shredded",
    spaceId: null,
    entityId: payload.compartmentId,
    ...(input.authorityEpoch !== undefined ? { authorityEpoch: input.authorityEpoch } : {}),
    payload,
  };
}

/** Validates an emitted `compartment.shredded` `DaemonEvent` envelope against the strict G1 contract. */
export function validateCompartmentShreddedDaemonEvent(event: unknown): CompartmentShreddedDaemonEvent {
  return CompartmentShreddedDaemonEventSchema.parse(event);
}

export interface BuildCompartmentShredded410Input {
  readonly error?: string;
  readonly message?: string;
  readonly compartmentId?: string;
  readonly shreddedSpaceId?: string | null;
  readonly shreddedBotId?: string | null;
  readonly shreddedAtMs?: number;
  readonly snapshotCursor?: number;
}

/**
 * Builds a structured HTTP 410 Gone payload strictly validated against `CompartmentShreddedErrorSchema`.
 */
export function buildCompartmentShredded410Body(
  input: BuildCompartmentShredded410Input = {},
): CompartmentShreddedError {
  const trimmedError = typeof input.error === "string" ? input.error.trim() : "";
  const defaultError = input.shreddedSpaceId
    ? `CompartmentShredded: space '${input.shreddedSpaceId}' was crypto-shredded`
    : input.shreddedBotId
      ? `CompartmentShredded: bot '${input.shreddedBotId}' was crypto-shredded`
      : input.compartmentId
        ? `CompartmentShredded: compartment '${input.compartmentId}' was crypto-shredded`
        : "CompartmentShredded: compartment was crypto-shredded";
  const trimmedMessage = typeof input.message === "string" ? input.message.trim() : "";

  return CompartmentShreddedErrorSchema.parse({
    code: "compartment_shredded",
    error: (trimmedError.length > 0 ? trimmedError : defaultError).slice(0, 1000),
    ...(trimmedMessage.length > 0 ? { message: trimmedMessage.slice(0, 1000) } : {}),
    ...(input.compartmentId !== undefined ? { compartmentId: input.compartmentId } : {}),
    ...(input.shreddedSpaceId !== undefined ? { shreddedSpaceId: input.shreddedSpaceId } : {}),
    ...(input.shreddedBotId !== undefined ? { shreddedBotId: input.shreddedBotId } : {}),
    ...(input.shreddedAtMs !== undefined ? { shreddedAtMs: input.shreddedAtMs } : {}),
    ...(input.snapshotCursor !== undefined ? { snapshotCursor: input.snapshotCursor } : {}),
  });
}

export type BuildStructured409Input = ApiConflictError;

/**
 * Builds a structured HTTP 409 Conflict payload strictly validated against `ApiConflictErrorSchema`.
 *
 * Preserves the live daemon invariant (`tests/a3-once.test.ts:329`): when `code === "wake_rejected"`,
 * the `error` field is ALWAYS omitted (with `status: "wake_rejected"` and `wakeState`/`reason`).
 */
export function buildStructured409Body(input: BuildStructured409Input): ApiConflictError {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    if (input.code === "wake_rejected" && key === "error") continue;
    cleaned[key] = value;
  }
  if (input.code === "wake_rejected") {
    if (cleaned.status === undefined) cleaned.status = "wake_rejected";
    if (cleaned.reason === undefined && cleaned.wakeState === undefined) {
      cleaned.wakeState = "NeedsReauthorization";
    }
  }
  return ApiConflictErrorSchema.parse(cleaned);
}

/**
 * Bounded forward read of space-scoped `daemon_events` (plus `space_id IS NULL` `effect.*` rows
 * whose ownership is verified by the caller) strictly after `afterCursor`.
 */
export function getSpaceActivityEventsAfterInDb(
  db: DatabaseSync,
  spaceId: string,
  afterCursor: number,
  limit = 100,
): DaemonEventBatch {
  const safeAfter = Math.max(0, Math.floor(afterCursor));
  const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)));
  const rows = db
    .prepare(
      `SELECT * FROM daemon_events
       WHERE cursor > ?
         AND (space_id = ? OR (space_id IS NULL AND type LIKE 'effect.%' AND entity_id IS NOT NULL))
       ORDER BY cursor ASC
       LIMIT ?`,
    )
    .all(safeAfter, spaceId, safeLimit + 1) as unknown as EventRow[];
  const hasMore = rows.length > safeLimit;
  const events = (hasMore ? rows.slice(0, safeLimit) : rows).map(mapEventRow);
  const latestCursor =
    events.length > 0 ? events[events.length - 1]!.cursor : Math.max(safeAfter, getLatestMonotonicDaemonCursor(db));
  return DaemonEventBatchSchema.parse({ cursor: latestCursor, events, hasMore });
}

/**
 * Bounded tail-first reverse read of space-scoped `daemon_events` (plus `space_id IS NULL` `effect.*` rows)
 * strictly before `beforeCursor` (newest first). Never scans historical events from cursor 0.
 */
export function getSpaceActivityEventsBeforeInDb(
  db: DatabaseSync,
  spaceId: string,
  beforeCursor: number | null,
  limit = 100,
): { events: DaemonEvent[]; hasOlder: boolean; latestCursor: number } {
  const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)));
  const latestCursor = getLatestMonotonicDaemonCursor(db);
  const upperBound =
    beforeCursor !== null && Number.isFinite(beforeCursor)
      ? Math.max(0, Math.floor(beforeCursor))
      : latestCursor + 1;
  const rows = db
    .prepare(
      `SELECT * FROM daemon_events
       WHERE cursor < ?
         AND (space_id = ? OR (space_id IS NULL AND type LIKE 'effect.%' AND entity_id IS NOT NULL))
       ORDER BY cursor DESC
       LIMIT ?`,
    )
    .all(upperBound, spaceId, safeLimit + 1) as unknown as EventRow[];
  const hasOlder = rows.length > safeLimit;
  const events = (hasOlder ? rows.slice(0, safeLimit) : rows).map(mapEventRow);
  return { events, hasOlder, latestCursor };
}
