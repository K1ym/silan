import { z } from "zod";
import { CompartmentIdSchema, IdSchema, NonNegativeEpochMsSchema, SpaceIdSchema } from "./common.ts";
import { DaemonEventSchema } from "./runtime.ts";
import { NoteBlockConflictDiffSchema } from "./v03-cognition.ts";

// ============================================================================
// Silan G1 Freeze (C-1): Monotonic Cursors, Structured 409/410 Errors &
// Zero-Framework 9-Rule ThreadStateLedger Reconciliation Contracts
// ============================================================================

export const MonotonicCursorSchema = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER);
export type MonotonicCursor = z.infer<typeof MonotonicCursorSchema>;

/** Authoritative monotonic cursor metadata carried by snapshot responses (preserves optional legacy aliases). */
export const SnapshotCursorMetaSchema = z
  .object({
    snapshotCursor: MonotonicCursorSchema,
    cursor: MonotonicCursorSchema.optional(),
    streamCursor: MonotonicCursorSchema.optional(),
  })
  .strict();
export type SnapshotCursorMeta = z.infer<typeof SnapshotCursorMetaSchema>;

export const API_CONFLICT_ERROR_CODES = [
  "already_settled",
  "wake_rejected",
  "idempotency_conflict",
  "stale_run_basis",
  "space_archived",
  "revision_conflict",
] as const;

export const ApiConflictErrorCodeSchema = z.enum(API_CONFLICT_ERROR_CODES);
export type ApiConflictErrorCode = z.infer<typeof ApiConflictErrorCodeSchema>;

export const CapturedRunBasisSchema = z
  .object({
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    authorityEpoch: z.number().int().min(1),
    compartmentGeneration: z.number().int().nonnegative(),
  })
  .strict();
export type CapturedRunBasis = z.infer<typeof CapturedRunBasisSchema>;

/** Structured HTTP 409 Conflict payload for deterministic client reconciliation routing. */
export const ApiConflictErrorSchema = z
  .object({
    code: ApiConflictErrorCodeSchema,
    error: z.string().trim().min(1).max(1000).optional(),
    message: z.string().trim().min(1).max(1000).optional(),
    status: z.enum(["already_settled", "wake_rejected", "conflict"]).optional(),
    spaceId: SpaceIdSchema.nullable().optional(),
    runId: IdSchema.nullable().optional(),
    fiberId: IdSchema.nullable().optional(),
    batchId: IdSchema.nullable().optional(),
    noteId: IdSchema.nullable().optional(),
    canvasId: IdSchema.nullable().optional(),
    wakeState: z.string().trim().min(1).max(128).optional(),
    reason: z.string().trim().min(1).max(500).optional(),
    currentStatus: z.string().trim().min(1).max(64).optional(),
    expectedRevision: z.number().int().min(1).optional(),
    actualRevision: z.number().int().min(1).optional(),
    currentRevision: z.number().int().min(1).optional(),
    conflictingIds: z.array(IdSchema).max(256).optional(),
    conflicts: z.array(NoteBlockConflictDiffSchema).max(256).optional(),
    stale: z.boolean().optional(),
    compartmentShredded: z.boolean().optional(),
    capturedBasis: CapturedRunBasisSchema.optional(),
    currentAuthorityEpoch: z.number().int().min(1).optional(),
    existingRunId: IdSchema.optional(),
    existingAttemptId: IdSchema.optional(),
    snapshotCursor: MonotonicCursorSchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const isWakeRejectedWithDetail =
      v.code === "wake_rejected" && (v.reason !== undefined || v.wakeState !== undefined);
    if (!isWakeRejectedWithDetail && (v.error === undefined || v.error.trim().length === 0)) {
      ctx.addIssue({
        code: "custom",
        path: ["error"],
        message: "Non-empty 'error' is required for all 409 conflicts except wake_rejected with reason or wakeState",
      });
    }
    if (v.code === "revision_conflict" && v.expectedRevision !== undefined) {
      if (v.actualRevision !== undefined && v.actualRevision === v.expectedRevision) {
        ctx.addIssue({
          code: "custom",
          path: ["actualRevision"],
          message: "revision_conflict actualRevision must differ from expectedRevision",
        });
      }
      if (v.currentRevision !== undefined && v.currentRevision === v.expectedRevision) {
        ctx.addIssue({
          code: "custom",
          path: ["currentRevision"],
          message: "revision_conflict currentRevision must differ from expectedRevision",
        });
      }
    }
  });
export type ApiConflictError = z.infer<typeof ApiConflictErrorSchema>;

/** Structured HTTP 410 Gone payload emitted once a compartment has been crypto-shredded. */
export const CompartmentShreddedErrorSchema = z
  .object({
    code: z.literal("compartment_shredded"),
    error: z.string().trim().min(1).max(1000),
    message: z.string().trim().min(1).max(1000).optional(),
    compartmentId: CompartmentIdSchema.optional(),
    shreddedSpaceId: SpaceIdSchema.nullable().optional(),
    shreddedBotId: IdSchema.nullable().optional(),
    shreddedAtMs: NonNegativeEpochMsSchema.optional(),
    snapshotCursor: MonotonicCursorSchema.optional(),
  })
  .strict();
export type CompartmentShreddedError = z.infer<typeof CompartmentShreddedErrorSchema>;

/**
 * Post-shred `compartment.shredded` event payload.
 * Emitted strictly AFTER `shredCompartment` with top-level `DaemonEvent.spaceId === null`
 * so the tombstone survives same-space purge without self-deletion.
 */
export const CompartmentShreddedEventPayloadSchema = z
  .object({
    compartmentId: CompartmentIdSchema,
    shreddedSpaceId: SpaceIdSchema.nullable(),
    shreddedBotId: IdSchema.nullable().optional(),
    shreddedAtMs: NonNegativeEpochMsSchema,
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
export type CompartmentShreddedEventPayload = z.infer<typeof CompartmentShreddedEventPayloadSchema>;

/** Full typed `DaemonEvent` envelope for post-shred `compartment.shredded` tombstones (`spaceId: null`). */
export const CompartmentShreddedDaemonEventSchema = DaemonEventSchema.extend({
  type: z.literal("compartment.shredded"),
  spaceId: z.null(),
  payload: CompartmentShreddedEventPayloadSchema,
}).strict();
export type CompartmentShreddedDaemonEvent = z.infer<typeof CompartmentShreddedDaemonEventSchema>;

// ============================================================================
// Zero-Framework 9-Rule ThreadStateLedger Reconciliation Contracts (`FE-W1`)
// ============================================================================

export const THREAD_LEDGER_RULE_IDS = [
  "R1_MONOTONIC_CURSOR_FENCE",
  "R2_REJECT_STALE_HTTP_SNAPSHOT",
  "R3_TOMBSTONE_PURGE_ON_410",
  "R4_SINGLE_DECISION_PER_FIBER",
  "R5_CONFLICT_409_ROUTING",
  "R6_DISCONNECT_DETACH_ONLY",
  "R7_DROP_LATE_STREAM_AFTER_STOP",
  "R8_IDEMPOTENT_OUTBOX_MERGE",
  "R9_NO_BLIND_REPLAY_ON_INTERRUPTED",
] as const;

export const ThreadLedgerRuleIdSchema = z.enum(THREAD_LEDGER_RULE_IDS);
export type ThreadLedgerRuleId = z.infer<typeof ThreadLedgerRuleIdSchema>;

export const ThreadLedgerPhaseSchema = z.enum([
  "idle",
  "streaming",
  "detached_running",
  "suspended",
  "stopping",
  "settled",
  "shredded",
]);
export type ThreadLedgerPhase = z.infer<typeof ThreadLedgerPhaseSchema>;

export const ThreadLedgerFiberDecisionStateSchema = z.enum([
  "pending",
  "in_flight",
  "settled",
  "stale",
  "rejected",
]);
export type ThreadLedgerFiberDecisionState = z.infer<typeof ThreadLedgerFiberDecisionStateSchema>;

export const ThreadLedgerEntrySchema = z
  .object({
    entryId: IdSchema,
    spaceId: SpaceIdSchema,
    conversationId: IdSchema,
    turnId: IdSchema.nullable().default(null),
    runId: IdSchema.nullable().default(null),
    phase: ThreadLedgerPhaseSchema,
    observerConnected: z.boolean().default(true),
    stopRequested: z.boolean().default(false),
    replayForbidden: z.boolean().default(false),
    suspendedFiberId: IdSchema.nullable().default(null),
    fiberDecisionState: ThreadLedgerFiberDecisionStateSchema.optional(),
    streamText: z.string().default(""),
    lastAppliedCursor: MonotonicCursorSchema,
    lastUpdatedAtMs: NonNegativeEpochMsSchema,
    stopReason: z.string().trim().min(1).max(64).nullable().default(null),
    appliedOutboxItemIds: z.array(IdSchema).max(256).default([]),
  })
  .strict();
export type ThreadLedgerEntry = z.infer<typeof ThreadLedgerEntrySchema>;

export const ThreadLedgerSnapshotSchema = z
  .object({
    spaceId: SpaceIdSchema,
    conversationId: IdSchema,
    localAppliedCursor: MonotonicCursorSchema,
    shreddedCompartmentIds: z.array(CompartmentIdSchema).max(256).default([]),
    shreddedSpaceIds: z.array(SpaceIdSchema).max(256).default([]),
    entries: z.array(ThreadLedgerEntrySchema).max(512).default([]),
    deliveredOutboxThroughCursor: MonotonicCursorSchema.default(0),
    tombstoned: z.boolean().default(false),
  })
  .strict();
export type ThreadLedgerSnapshot = z.infer<typeof ThreadLedgerSnapshotSchema>;

export const ThreadLedgerEventSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("http_snapshot"),
      spaceId: SpaceIdSchema,
      conversationId: IdSchema,
      snapshotCursor: MonotonicCursorSchema,
      requestedAtMs: NonNegativeEpochMsSchema,
      entries: z.array(ThreadLedgerEntrySchema).max(512),
    })
    .strict(),
  z
    .object({
      kind: z.literal("ws_event"),
      event: DaemonEventSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("stream_chunk"),
      entryId: IdSchema,
      runId: IdSchema.nullable().optional(),
      turnId: IdSchema.nullable().optional(),
      cursor: MonotonicCursorSchema.optional(),
      sequenceNo: z.number().int().nonnegative(),
      delta: z.string().max(64_000),
      receivedAtMs: NonNegativeEpochMsSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("observer_detached"),
      entryId: IdSchema,
      reason: z.enum(["tab_hidden", "unmount", "network_drop", "navigation"]),
      occurredAtMs: NonNegativeEpochMsSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("explicit_stop"),
      entryId: IdSchema,
      runId: IdSchema,
      cursor: MonotonicCursorSchema.optional(),
      occurredAtMs: NonNegativeEpochMsSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("fiber_decision_started"),
      entryId: IdSchema,
      fiberId: IdSchema,
      approved: z.boolean(),
      occurredAtMs: NonNegativeEpochMsSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("conflict_409"),
      entryId: IdSchema.optional(),
      error: ApiConflictErrorSchema,
      occurredAtMs: NonNegativeEpochMsSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("shredded_410"),
      error: CompartmentShreddedErrorSchema,
      occurredAtMs: NonNegativeEpochMsSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("outbox_batch"),
      batchId: IdSchema,
      deliveredThroughCursor: MonotonicCursorSchema,
      itemIds: z.array(IdSchema).max(64),
      disposition: z.enum(["delivered", "coalesced", "suppressed_no_new_finding", "immediate_approval"]),
      hasPendingApproval: z.boolean().default(false),
      receivedAtMs: NonNegativeEpochMsSchema,
    })
    .strict(),
]);
export type ThreadLedgerEvent = z.infer<typeof ThreadLedgerEventSchema>;

export const ThreadLedgerEffectActionSchema = z.enum([
  "none",
  "refresh_terminal_status",
  "invalidate_fiber_card",
  "purge_local_cache",
  "surface_immediate_approval",
  "disable_replay_control",
]);
export type ThreadLedgerEffectAction = z.infer<typeof ThreadLedgerEffectActionSchema>;

export const ThreadLedgerReconcileResultSchema = z
  .object({
    nextState: ThreadLedgerSnapshotSchema,
    applied: z.boolean(),
    triggeredRules: z.array(ThreadLedgerRuleIdSchema).min(1),
    rejectedReason: z.string().trim().min(1).max(300).optional(),
    actions: z.array(ThreadLedgerEffectActionSchema).default([]),
  })
  .strict();
export type ThreadLedgerReconcileResult = z.infer<typeof ThreadLedgerReconcileResultSchema>;
