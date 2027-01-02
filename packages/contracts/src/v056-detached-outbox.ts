import { z } from "zod";
import {
  CompartmentIdSchema,
  EffectStateSchema,
  IdSchema,
  NonNegativeEpochMsSchema,
  Sha256HexSchema,
  SpaceIdSchema,
  TurnWeightSchema,
} from "./common.ts";
import { SpeakerAttributionSchema } from "./v04-bots.ts";
import { ExecutorAttemptStatusSchema } from "./v05-handoff.ts";
import {
  BatchCoEditManifestSchema,
  S2ExecutionTraceSchema,
  S2TouchedNoteRefSchema,
} from "./v05-s2.ts";
import {
  ApprovalTimeHorizonSchema,
  WorkspaceGrantDecisionSchema,
  WorkspaceGrantOutcomeSchema,
  WorkspaceGrantProposalSchema,
  WorkspaceGrantRevokeOutcomeSchema,
} from "./v055-workspace-grants.ts";
import { MonotonicCursorSchema } from "./v056-reconcile.ts";

// ============================================================================
// Silan G1 Freeze (C-2): Detached Runs, Resume, Explicit Stop,
// Conversation Snapshots & Outbox Watermark Contracts
// ============================================================================

export const DETACHED_PUBLIC_RUN_STATUSES = [
  "running",
  "suspended",
  "completed",
  "stopped",
  "revoked",
  "interrupted",
  "failed_clean",
  "failed_dirty",
] as const;
export const DetachedPublicRunStatusSchema = z.enum(DETACHED_PUBLIC_RUN_STATUSES);
export type DetachedPublicRunStatus = z.infer<typeof DetachedPublicRunStatusSchema>;

/** Strictly monotonic cost state: `unsettled > estimated > reported > none`. */
export const DETACHED_RUN_COST_STATES = ["none", "reported", "estimated", "unsettled"] as const;
export const DetachedRunCostStateSchema = z.enum(DETACHED_RUN_COST_STATES);
export type DetachedRunCostState = z.infer<typeof DetachedRunCostStateSchema>;

export const DETACHED_RUN_EFFECT_STATES = [
  "none",
  "staged",
  "dispatched",
  "confirmed",
  "rolled_back",
  "compensation_incomplete",
  "outcome_unknown",
] as const;
export const DetachedRunEffectStateSchema = z.enum(DETACHED_RUN_EFFECT_STATES);
export type DetachedRunEffectState = z.infer<typeof DetachedRunEffectStateSchema>;

export const ObservedAttemptAbortReasonSchema = z.enum([
  "user_stop",
  "authority_revoked",
  "shutdown",
  "signal_aborted",
]);
export type ObservedAttemptAbortReason = z.infer<typeof ObservedAttemptAbortReasonSchema>;

export const DetachedAttemptStopReasonSchema = z.enum([
  "user_stop",
  "authority_revoked",
  "authority_flipped",
  "daemon_shutdown",
  "daemon_restart",
  "signal_aborted",
]);
export type DetachedAttemptStopReason = z.infer<typeof DetachedAttemptStopReasonSchema>;

export const ObservedBatchEffectSchema = z
  .object({
    batchId: IdSchema,
    status: z.string().trim().min(1).max(64),
    summary: z.string().max(1000),
    fiberId: IdSchema.nullable(),
    filesCount: z.number().int().nonnegative(),
    notesCount: z.number().int().nonnegative(),
    undoable: z.boolean(),
    conflictPaths: z.array(z.string().max(2048)),
    ambiguousEffectIds: z.array(IdSchema),
  })
  .strict();
export type ObservedBatchEffect = z.infer<typeof ObservedBatchEffectSchema>;

export const ObservedNoteEffectSchema = z
  .object({
    noteId: IdSchema,
    title: z.string().max(300),
    revision: z.number().int().min(1),
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type ObservedNoteEffect = z.infer<typeof ObservedNoteEffectSchema>;

export const DetachedAttemptToolSummarySchema = z
  .object({
    callId: IdSchema.optional(),
    toolName: IdSchema,
    status: z.enum(["running", "ok", "error", "blocked", "suspended"]),
    stepIndex: z.number().int().min(0).max(10_000).optional(),
    batchId: IdSchema.optional(),
    fiberId: IdSchema.optional(),
    noteIds: z.array(IdSchema).max(64).optional(),
  })
  .strict();
export type DetachedAttemptToolSummary = z.infer<typeof DetachedAttemptToolSummarySchema>;

export const TwoLineReceiptPendingSuspensionSchema = z
  .object({
    fiberId: IdSchema,
    kind: z.enum(["batch_coedit", "confirmation", "mcp_effect"]),
    summary: z.string().trim().min(1).max(1_000),
    batchId: IdSchema.nullable().optional(),
    approvalHorizon: ApprovalTimeHorizonSchema.optional(),
  })
  .strict();
export type TwoLineReceiptPendingSuspension = z.infer<typeof TwoLineReceiptPendingSuspensionSchema>;

/** Honest two-line receipt separating committed action truth from remaining work or new pause points. */
export const TwoLineReceiptSchema = z
  .object({
    actionLine: z.string().trim().min(1).max(1_000),
    remainingLine: z.string().trim().min(1).max(1_000),
    pendingSuspension: TwoLineReceiptPendingSuspensionSchema.nullable().optional(),
  })
  .strict();
export type TwoLineReceipt = z.infer<typeof TwoLineReceiptSchema>;

export const PyramidSummaryArtifactRefSchema = z
  .object({
    kind: z.enum(["note", "file", "batch", "canvas", "surface"]),
    id: z.string().trim().min(1).max(512),
    label: z.string().trim().min(1).max(240),
    revision: z.number().int().min(1).optional(),
  })
  .strict();
export type PyramidSummaryArtifactRef = z.infer<typeof PyramidSummaryArtifactRefSchema>;

export const PyramidSummaryPendingDecisionSchema = z
  .object({
    fiberId: IdSchema.optional(),
    prompt: z.string().trim().min(1).max(2_000),
    urgency: z.enum(["immediate_approval", "when_convenient"]).default("when_convenient"),
    approvalHorizon: ApprovalTimeHorizonSchema.optional(),
  })
  .strict();
export type PyramidSummaryPendingDecision = z.infer<typeof PyramidSummaryPendingDecisionSchema>;

/**
 * Three-layer pyramid receipt for off-page completion: lead conclusion (`headline`),
 * direct artifact links (`artifactRefs`), supporting evidence (`evidenceBullets`), and
 * optional single pending decision (`pendingDecision`).
 * Detail and length scale naturally with task complexity (aligned with `DESIGN.md & docs/design/DESIGN_SYSTEM.md`);
 * schema bounds are generous anti-DoS ceilings only (no artificial character cap).
 */
export const PyramidSummarySchema = z
  .object({
    headline: z.string().trim().min(1).max(2_000),
    artifactRefs: z.array(PyramidSummaryArtifactRefSchema).max(32).default([]),
    evidenceBullets: z.array(z.string().trim().min(1).max(2_000)).max(12).default([]),
    pendingDecision: PyramidSummaryPendingDecisionSchema.nullable().optional(),
  })
  .strict();
export type PyramidSummary = z.infer<typeof PyramidSummarySchema>;

export const DetachedRunTurnSummarySchema = z
  .object({
    id: IdSchema,
    conversationId: IdSchema,
    assistantReply: z.string(),
    mode: z.string().trim().min(1).max(64).nullable(),
    createdAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type DetachedRunTurnSummary = z.infer<typeof DetachedRunTurnSummarySchema>;

/** Read-only truth projection for `GET /api/spaces/:id/s2/runs/:runId` and `includeRunStatus=1`. */
export const DetachedRunStatusViewSchema = z
  .object({
    runId: IdSchema,
    attemptId: IdSchema,
    attemptCount: z.number().int().min(1),
    spaceId: SpaceIdSchema,
    conversationId: IdSchema.nullable(),
    turnId: IdSchema.nullable(),
    clientRequestId: IdSchema.nullable(),
    attemptStatus: ExecutorAttemptStatusSchema,
    runStatus: DetachedPublicRunStatusSchema,
    stopReason: z.string().trim().min(1).max(64).nullable(),
    suspendedFiberId: IdSchema.nullable(),
    replayForbidden: z.boolean(),
    startedAtMs: NonNegativeEpochMsSchema,
    endedAtMs: NonNegativeEpochMsSchema.nullable(),
    knownCostUsd: z.number().finite().nonnegative(),
    costState: DetachedRunCostStateSchema,
    effectState: DetachedRunEffectStateSchema.optional(),
    dispatchedEffectIds: z.array(z.string().trim().min(1).max(2048)),
    unknownEffectIds: z.array(z.string().trim().min(1).max(256)),
    batches: z.array(ObservedBatchEffectSchema),
    notes: z.array(ObservedNoteEffectSchema),
    touchedNotes: z.array(S2TouchedNoteRefSchema).optional(),
    tools: z.array(DetachedAttemptToolSummarySchema).max(128),
    hasCommittedTurn: z.boolean(),
    replyText: z.string().nullable(),
    turn: DetachedRunTurnSummarySchema.nullable(),
    snapshotCursor: MonotonicCursorSchema.optional(),
    cursor: MonotonicCursorSchema.optional(),
    streamCursor: MonotonicCursorSchema.optional(),
    twoLineReceipt: TwoLineReceiptSchema.optional(),
    pyramidSummary: PyramidSummarySchema.optional(),
  })
  .strict();
export type DetachedRunStatusView = z.infer<typeof DetachedRunStatusViewSchema>;

// --- Resume & Explicit Stop Contracts ---

export const S2ResumeRequestBodySchema = z
  .object({
    approved: z.boolean(),
    /**
     * Single canonical human note field (zero duplicate `approvalNote` alias):
     * - When `approved: true`, carries the optional approval note forwarded to continuation (mirrored by `S2ResumeResponse.approvalNoteApplied`).
     * - When `approved: false`, carries the optional human rejection reason.
     */
    reason: z.string().trim().max(500).optional(),
    continueRun: z.boolean().default(false),
    stream: z.boolean().default(false),
    grantDecision: WorkspaceGrantDecisionSchema.optional(),
    detachOnDisconnect: z.boolean().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (!v.approved && v.grantDecision !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["grantDecision"],
        message: "grantDecision cannot be provided when approved is false",
      });
    }
  });
export type S2ResumeRequestBody = z.infer<typeof S2ResumeRequestBodySchema>;

export const S2ResumeStatusSchema = z.enum([
  "committed",
  "suspended",
  "rolled_back",
  "compensation_incomplete",
  "rejected",
  "confirmed",
  "dispatched",
  "action_failed",
  "wake_rejected",
]);
export type S2ResumeStatus = z.infer<typeof S2ResumeStatusSchema>;

export const S2ResumeResponseSchema = z
  .object({
    status: S2ResumeStatusSchema,
    fiberId: IdSchema.nullable().optional(),
    batchId: IdSchema.nullable().optional(),
    kind: z.enum(["batch_coedit", "confirmation", "mcp_effect"]).optional(),
    manifest: BatchCoEditManifestSchema.optional(),
    unifiedDiffs: z.array(z.object({ target: z.string(), diff: z.string() }).strict()).optional(),
    explicitOnceEligible: z.boolean().optional(),
    grantProposal: WorkspaceGrantProposalSchema.nullable().optional(),
    grantOutcome: WorkspaceGrantOutcomeSchema.optional(),
    grantRevokeOutcome: WorkspaceGrantRevokeOutcomeSchema.optional(),
    effectId: IdSchema.nullable().optional(),
    effectState: EffectStateSchema.optional(),
    replayForbidden: z.boolean().optional(),
    connectorId: z.string().trim().min(1).max(256).optional(),
    toolName: z.string().trim().min(1).max(128).nullable().optional(),
    witnessSha256: Sha256HexSchema.optional(),
    result: z.unknown().optional(),
    approvalStatus: z.enum(["approved", "rejected"]).optional(),
    actionStatus: z
      .enum(["executed", "in_flight", "timed_out", "revoked", "failed", "not_executed", "outcome_unknown"])
      .optional(),
    actionDispatched: z.boolean().optional(),
    actionExecuted: z.boolean().optional(),
    actionError: z.string().max(1000).optional(),
    proposalKind: z.enum(["node_dispatch", "node_adopt_proposal"]).nullable().optional(),
    nodeOutcome: z.record(z.string(), z.unknown()).optional(),
    wakeState: z.string().trim().min(1).max(128).optional(),
    reason: z.string().trim().max(500).optional(),
    error: z.string().trim().max(1000).optional(),
    continuationCompleted: z.boolean().optional(),
    continuationDetached: z.boolean().optional(),
    continuationError: z.string().max(1000).optional(),
    continuationRunId: IdSchema.optional(),
    continuationAttemptId: IdSchema.optional(),
    continuationStatus: DetachedPublicRunStatusSchema.optional(),
    runId: IdSchema.optional(),
    attemptId: IdSchema.optional(),
    turnId: IdSchema.optional(),
    conversationId: IdSchema.optional(),
    replyText: z.string().optional(),
    toolsRemoved: z.array(z.string().trim().min(1).max(128)).optional(),
    s2Trace: S2ExecutionTraceSchema.optional(),
    batchIds: z.array(IdSchema).optional(),
    suspendedFiberId: IdSchema.nullable().optional(),
    touchedNotes: z.array(S2TouchedNoteRefSchema).optional(),
    approvalNoteApplied: z.boolean().optional(),
    twoLineReceipt: TwoLineReceiptSchema.optional(),
    snapshotCursor: MonotonicCursorSchema.optional(),
    cursor: MonotonicCursorSchema.optional(),
    streamCursor: MonotonicCursorSchema.optional(),
  })
  .strict();
export type S2ResumeResponse = z.infer<typeof S2ResumeResponseSchema>;

export const S2RunStopStateSchema = z.enum([
  "stop_requested",
  "completed",
  "interrupted",
  "aborted",
  "failed",
]);
export type S2RunStopState = z.infer<typeof S2RunStopStateSchema>;

export const S2RunStopResponseSchema = z
  .object({
    ok: z.literal(true),
    runId: IdSchema,
    spaceId: SpaceIdSchema,
    state: S2RunStopStateSchema,
    stopRequested: z.boolean(),
    alreadyTerminal: z.boolean(),
    attemptStatus: ExecutorAttemptStatusSchema,
    abortReason: ObservedAttemptAbortReasonSchema.optional(),
    stopReason: z.string().trim().min(1).max(64).optional(),
    snapshotCursor: MonotonicCursorSchema.optional(),
    cursor: MonotonicCursorSchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.state === "stop_requested" && v.alreadyTerminal) {
      ctx.addIssue({
        code: "custom",
        path: ["alreadyTerminal"],
        message: "stop_requested state cannot report alreadyTerminal: true",
      });
    }
    if (v.state !== "stop_requested" && !v.alreadyTerminal) {
      ctx.addIssue({
        code: "custom",
        path: ["alreadyTerminal"],
        message: "Terminal stop response must report alreadyTerminal: true",
      });
    }
  });
export type S2RunStopResponse = z.infer<typeof S2RunStopResponseSchema>;

// --- Conversation Turns Snapshot Response ---

export const ChatTurnCitationSchema = z
  .object({
    id: IdSchema,
    title: z.string(),
    scope: z.string(),
    evidenceQuote: z.string(),
    compartmentId: CompartmentIdSchema.optional(),
    botId: IdSchema.nullable().optional(),
  })
  .strict();
export type ChatTurnCitation = z.infer<typeof ChatTurnCitationSchema>;

export const TurnRecoveryHintSchema = z
  .object({
    batchId: IdSchema,
    suspendedFiberId: IdSchema,
  })
  .strict();
export type TurnRecoveryHint = z.infer<typeof TurnRecoveryHintSchema>;

export const RecoveredToolCallSummarySchema = z
  .object({
    callId: z.string().trim().min(1).max(128),
    toolName: z.string().trim().min(1).max(64),
    effectClass: z.enum(["pure_read", "reversible", "irreversible"]),
    status: z.enum(["ok", "error", "blocked", "suspended"]),
    durationMs: z.number().int().nonnegative(),
  })
  .strict();
export type RecoveredToolCallSummary = z.infer<typeof RecoveredToolCallSummarySchema>;

export const ConversationTurnItemSchema = z
  .object({
    id: IdSchema,
    conversationId: IdSchema,
    turnWeight: TurnWeightSchema,
    userPrompt: z.string(),
    assistantReply: z.string(),
    provider: z.string().nullable(),
    modelId: z.string().nullable(),
    speaker: SpeakerAttributionSchema.nullable(),
    mode: z.enum(["model", "local_context_only"]).nullable(),
    citations: z.array(ChatTurnCitationSchema).default([]),
    createdAtMs: NonNegativeEpochMsSchema,
    recovery: TurnRecoveryHintSchema.optional(),
    touchedNotes: z.array(S2TouchedNoteRefSchema).optional(),
    thinking: z.string().optional(),
    thinkingDurationMs: z.number().int().nonnegative().optional(),
    toolCalls: z.array(RecoveredToolCallSummarySchema).optional(),
  })
  .strict();
export type ConversationTurnItem = z.infer<typeof ConversationTurnItemSchema>;

export const ConversationTurnsResponseSchema = z
  .object({
    spaceId: SpaceIdSchema,
    conversationId: IdSchema.nullable(),
    turns: z.array(ConversationTurnItemSchema),
    runs: z.array(DetachedRunStatusViewSchema).optional(),
    recovery: TurnRecoveryHintSchema.nullable().optional(),
    touchedNotes: z.array(S2TouchedNoteRefSchema).optional(),
    snapshotCursor: MonotonicCursorSchema.optional(),
    cursor: MonotonicCursorSchema.optional(),
    streamCursor: MonotonicCursorSchema.optional(),
  })
  .strict();
export type ConversationTurnsResponse = z.infer<typeof ConversationTurnsResponseSchema>;

// --- Outbox Watermark & Coalesced Delivery Batch Contracts ---

export const OUTBOX_DELIVERY_DISPOSITIONS = [
  "delivered",
  "coalesced",
  "suppressed_no_new_finding",
  "immediate_approval",
] as const;
export const OutboxDeliveryDispositionSchema = z.enum(OUTBOX_DELIVERY_DISPOSITIONS);
export type OutboxDeliveryDisposition = z.infer<typeof OutboxDeliveryDispositionSchema>;

export const OUTBOX_DEFAULT_COALESCE_WINDOW_MS = 60_000 as const;

export const OutboxDeliveryItemSchema = z
  .object({
    itemId: IdSchema,
    runId: IdSchema,
    attemptId: IdSchema.optional(),
    spaceId: SpaceIdSchema,
    conversationId: IdSchema,
    turnId: IdSchema.nullable().optional(),
    runStatus: DetachedPublicRunStatusSchema,
    disposition: OutboxDeliveryDispositionSchema,
    eventCursor: MonotonicCursorSchema,
    enqueuedAtMs: NonNegativeEpochMsSchema,
    deliveredAtMs: NonNegativeEpochMsSchema.nullable().default(null),
    suspendedFiberId: IdSchema.nullable().default(null),
    replayForbidden: z.boolean().default(false),
    twoLineReceipt: TwoLineReceiptSchema.optional(),
    pyramidSummary: PyramidSummarySchema.optional(),
    touchedNotes: z.array(S2TouchedNoteRefSchema).default([]),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.disposition === "immediate_approval" && v.suspendedFiberId === null) {
      ctx.addIssue({
        code: "custom",
        path: ["suspendedFiberId"],
        message: "immediate_approval outbox item must reference a non-null suspendedFiberId",
      });
    }
  });
export type OutboxDeliveryItem = z.infer<typeof OutboxDeliveryItemSchema>;

export const OutboxDeliveryCursorSchema = z
  .object({
    spaceId: SpaceIdSchema,
    conversationId: IdSchema,
    deliveredThroughCursor: MonotonicCursorSchema,
    lastBatchDeliveredAtMs: NonNegativeEpochMsSchema.nullable(),
    coalesceWindowMs: z.number().int().nonnegative().max(3_600_000).default(OUTBOX_DEFAULT_COALESCE_WINDOW_MS),
    disposition: OutboxDeliveryDispositionSchema,
    items: z.array(OutboxDeliveryItemSchema).max(64).default([]),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.disposition === "immediate_approval" && v.coalesceWindowMs !== 0) {
      ctx.addIssue({
        code: "custom",
        path: ["coalesceWindowMs"],
        message: "immediate_approval disposition must bypass 60s coalescing (coalesceWindowMs must be 0)",
      });
    }
  });
export type OutboxDeliveryCursor = z.infer<typeof OutboxDeliveryCursorSchema>;

export const OutboxDeliveryBatchSchema = z
  .object({
    batchId: IdSchema,
    spaceId: SpaceIdSchema,
    conversationId: IdSchema,
    deliveredThroughCursor: MonotonicCursorSchema,
    lastBatchDeliveredAtMs: NonNegativeEpochMsSchema,
    coalesceWindowMs: z.number().int().nonnegative().max(3_600_000),
    disposition: OutboxDeliveryDispositionSchema,
    items: z.array(OutboxDeliveryItemSchema).max(64),
    snapshotCursor: MonotonicCursorSchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.disposition === "immediate_approval") {
      if (v.coalesceWindowMs !== 0) {
        ctx.addIssue({
          code: "custom",
          path: ["coalesceWindowMs"],
          message: "immediate_approval batch must bypass coalescing (coalesceWindowMs must be 0)",
        });
      }
      if (v.items.length === 0 || !v.items.some((item) => item.disposition === "immediate_approval")) {
        ctx.addIssue({
          code: "custom",
          path: ["items"],
          message: "immediate_approval batch must include at least one immediate_approval item",
        });
      }
    }
  });
export type OutboxDeliveryBatch = z.infer<typeof OutboxDeliveryBatchSchema>;
