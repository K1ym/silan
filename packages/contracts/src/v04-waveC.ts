import { z } from "zod";
import {
  CompartmentIdSchema,
  EffectClassSchema,
  IdSchema,
  NonNegativeEpochMsSchema,
  Sha256HexSchema,
  SpaceIdSchema,
} from "./common.ts";
import {
  BotCapPresetSchema,
  BotDisclosurePolicySchema,
  BotHarnessSchema,
  BotIdSchema,
  EXPLICIT_TURN_SPEND_CAP_MAX_USD,
  EXPLICIT_TURN_SPEND_CAP_MIN_USD,
  SpeakerAttributionSchema,
  UNBOUNDED_BOT_TURN_SPEND_USD,
} from "./v04-bots.ts";

// ============================================================================
// v0.4 Wave C1 Contracts — External-Grounded Multi-Agent Collaboration & ExecutorPort
// ============================================================================

const RECIPE_TAG_RX = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export const CollaborationRunStatusSchema = z.enum([
  "planned",
  "running",
  "paused_recoverable",
  "converged",
  "stalled_no_new_evidence",
  "budget_exhausted",
  "revoked_by_epoch",
  "cancelled",
  "failed",
]);
export type CollaborationRunStatus = z.infer<typeof CollaborationRunStatusSchema>;

/** Unified brand display status per docs/brand/BRAND_GUIDELINES.md §5. */
export const CollaborationDisplayStatusSchema = z.enum([
  "思考中",
  "处理中",
  "等待确认",
  "已完成",
  "未完成",
]);
export type CollaborationDisplayStatus = z.infer<typeof CollaborationDisplayStatusSchema>;

export function mapCollaborationDisplayStatus(status: CollaborationRunStatus): CollaborationDisplayStatus {
  switch (status) {
    case "planned":
      return "思考中";
    case "running":
      return "处理中";
    case "paused_recoverable":
      return "等待确认";
    case "converged":
      return "已完成";
    case "stalled_no_new_evidence":
    case "budget_exhausted":
    case "revoked_by_epoch":
    case "cancelled":
    case "failed":
      return "未完成";
  }
}

export const CollaborationPositionSchema = z.enum([
  "propose",
  "verify",
  "challenge",
  "refine",
  "synthesize",
]);
export type CollaborationPosition = z.infer<typeof CollaborationPositionSchema>;

export const CollaborationEvidenceKindSchema = z.enum([
  "file_diff",
  "note_diff",
  "file_excerpt",
  "browser_capture",
  "tool_output",
  "falsifiable_counterexample",
]);
export type CollaborationEvidenceKind = z.infer<typeof CollaborationEvidenceKindSchema>;

export const CollaborationRejectionReasonSchema = z.enum([
  "missing_external_evidence",
  "duplicate_evidence_hash",
  "unverifiable_ref",
]);
export type CollaborationRejectionReason = z.infer<typeof CollaborationRejectionReasonSchema>;

export const CollaborationEvidenceItemSchema = z
  .object({
    id: IdSchema,
    kind: CollaborationEvidenceKindSchema,
    sourceRef: z.string().trim().min(1).max(1024),
    verifiedContentHash: Sha256HexSchema,
    summary: z.string().trim().min(1).max(4000),
    preSha256: Sha256HexSchema.optional(),
    postSha256: Sha256HexSchema.optional(),
    fromRevision: z.number().int().min(0).optional(),
    toRevision: z.number().int().min(1).optional(),
    noteId: IdSchema.optional(),
    blockIds: z.array(IdSchema).max(64).optional(),
    lineStart: z.number().int().min(1).optional(),
    lineEnd: z.number().int().min(1).optional(),
    entityKind: z.enum(["deliberation", "mandate", "memory", "note_block", "external_artifact"]).optional(),
    entityId: IdSchema.optional(),
    quote: z.string().trim().min(1).max(2000).optional(),
    connectorId: IdSchema.optional(),
    toolName: z.string().trim().min(1).max(128).optional(),
    statusCode: z.number().int().min(0).max(999).optional(),
    screenshotSha256: Sha256HexSchema.optional(),
    capturedAtMs: NonNegativeEpochMsSchema.optional(),
    artifactRef: z.string().trim().min(1).max(256).optional(),
  })
  .strict();
export type CollaborationEvidenceItem = z.infer<typeof CollaborationEvidenceItemSchema>;

export const CollaborationEvidenceHintSchema = z
  .object({
    kind: CollaborationEvidenceKindSchema,
    sourceRef: z.string().trim().min(1).max(1024),
    summary: z.string().trim().min(1).max(2000).optional(),
    preContent: z.string().max(200_000).optional(),
    fromRevision: z.number().int().min(0).optional(),
    toRevision: z.number().int().min(1).optional(),
    noteId: IdSchema.optional(),
    sectionId: IdSchema.optional(),
    lineStart: z.number().int().min(1).optional(),
    lineEnd: z.number().int().min(1).optional(),
    entityKind: z.enum(["deliberation", "mandate", "memory", "note_block", "external_artifact"]).optional(),
    entityId: IdSchema.optional(),
    quote: z.string().trim().min(1).max(2000).optional(),
    connectorId: IdSchema.optional(),
    toolName: z.string().trim().min(1).max(128).optional(),
    statusCode: z.number().int().min(0).max(999).optional(),
    outputText: z.string().max(100_000).optional(),
    screenshotSha256: Sha256HexSchema.optional(),
    capturedAtMs: NonNegativeEpochMsSchema.optional(),
    artifactRef: z.string().trim().min(1).max(256).optional(),
    verifiedContentHash: Sha256HexSchema.optional(),
  })
  .strict();
export type CollaborationEvidenceHint = z.infer<typeof CollaborationEvidenceHintSchema>;

export const CollaborationParticipantSchema = z
  .object({
    runId: IdSchema,
    botId: BotIdSchema,
    botCompartmentId: CompartmentIdSchema,
    roleLabel: z.string().trim().min(1).max(120),
    harness: BotHarnessSchema,
    provider: z.string().trim().min(1).max(64),
    modelId: z.string().trim().min(1).max(128),
    adapterSessionId: z.string().trim().min(1).max(256).nullable().default(null),
    capCeiling: BotCapPresetSchema,
    disclosureGrant: BotDisclosurePolicySchema,
    joinedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type CollaborationParticipant = z.infer<typeof CollaborationParticipantSchema>;

export const CollaborationRoundSchema = z
  .object({
    id: IdSchema,
    runId: IdSchema,
    roundIndex: z.number().int().min(1),
    idempotencyKey: Sha256HexSchema,
    botId: BotIdSchema,
    botCompartmentId: CompartmentIdSchema,
    speaker: SpeakerAttributionSchema,
    harness: BotHarnessSchema,
    provider: z.string().trim().min(1).max(64),
    modelId: z.string().trim().min(1).max(128),
    position: CollaborationPositionSchema,
    summary: z.string().trim().min(1).max(4000),
    claims: z.array(z.string().trim().min(1).max(1000)).max(32).default([]),
    evidenceBundle: z.array(CollaborationEvidenceItemSchema).max(32).default([]),
    evidenceDigestSha256: Sha256HexSchema.nullable().default(null),
    evidenceAccepted: z.boolean(),
    rejectionReason: CollaborationRejectionReasonSchema.nullable().default(null),
    costUsd: z.number().finite().nonnegative().default(0),
    authorityEpoch: z.number().int().min(1),
    createdAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type CollaborationRound = z.infer<typeof CollaborationRoundSchema>;

export const CollaborationDisagreementSchema = z
  .object({
    topic: z.string().trim().min(1).max(300),
    positions: z.array(z.string().trim().min(1).max(500)).min(1).max(8),
    evidenceRefs: z.array(z.string().trim().min(1).max(256)).max(16).default([]),
  })
  .strict();
export type CollaborationDisagreement = z.infer<typeof CollaborationDisagreementSchema>;

export const CollaborationRunSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    goal: z.string().trim().min(1).max(4000),
    recipeTag: z.string().trim().min(1).max(64).regex(RECIPE_TAG_RX).nullable().default(null),
    status: CollaborationRunStatusSchema,
    displayStatus: CollaborationDisplayStatusSchema,
    initiatorActor: z.string().trim().min(1).max(256),
    authorityEpochStart: z.number().int().min(1),
    authorityEpochLatest: z.number().int().min(1),
    requireHeterogeneous: z.boolean().default(true),
    allowHomogeneousOverride: z.boolean().default(false),
    maxRounds: z.number().int().min(1).max(12),
    maxCostUsd: z.number().finite().positive(),
    spentUsd: z.number().finite().nonnegative().default(0),
    currentRound: z.number().int().nonnegative().default(0),
    consecutiveRejections: z.number().int().nonnegative().default(0),
    consensusSummary: z.string().max(4000).nullable().default(null),
    disagreements: z.array(CollaborationDisagreementSchema).max(32).default([]),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
    completedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
  })
  .strict();
export type CollaborationRun = z.infer<typeof CollaborationRunSchema>;

export const CollaborationSummarySchema = z
  .object({
    runId: IdSchema,
    spaceId: SpaceIdSchema,
    goal: z.string().trim().min(1).max(4000),
    recipeTag: z.string().nullable(),
    status: CollaborationRunStatusSchema,
    displayStatus: CollaborationDisplayStatusSchema,
    currentRound: z.number().int().nonnegative(),
    maxRounds: z.number().int().min(1).max(12),
    spentUsd: z.number().finite().nonnegative(),
    maxCostUsd: z.number().finite().positive(),
    allowHomogeneousOverride: z.boolean(),
    acceptedEvidenceCount: z.number().int().nonnegative(),
    verifiedDiffs: z.array(z.string().trim().min(1).max(512)).max(64),
    consensusSummary: z.string().nullable(),
    openDisagreements: z.array(CollaborationDisagreementSchema).max(32),
    nextHumanDecision: z.string().max(500).nullable(),
  })
  .strict();
export type CollaborationSummary = z.infer<typeof CollaborationSummarySchema>;

export const CollaborationParticipantInputSchema = z
  .object({
    botId: BotIdSchema,
    roleLabel: z.string().trim().min(1).max(120).optional(),
    harness: BotHarnessSchema.optional(),
    provider: z.string().trim().min(1).max(64).optional(),
    modelId: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
export type CollaborationParticipantInput = z.infer<typeof CollaborationParticipantInputSchema>;

export const CollaborationCreateBodySchema = z
  .object({
    id: IdSchema.optional(),
    goal: z.string().trim().min(1).max(4000),
    recipeTag: z.string().trim().min(1).max(64).regex(RECIPE_TAG_RX).optional(),
    participants: z.array(CollaborationParticipantInputSchema).min(2).max(8),
    requireHeterogeneous: z.boolean().default(true),
    allowHomogeneousOverride: z.boolean().default(false),
    maxRounds: z.number().int().min(1).max(12).default(4),
    maxCostUsd: z
      .union([
        z.number().finite().min(EXPLICIT_TURN_SPEND_CAP_MIN_USD).max(EXPLICIT_TURN_SPEND_CAP_MAX_USD),
        z.literal(UNBOUNDED_BOT_TURN_SPEND_USD),
      ])
      .nullable()
      .optional()
      .transform((v) => v ?? UNBOUNDED_BOT_TURN_SPEND_USD),
    autoStart: z.boolean().default(false),
  })
  .strict();
export type CollaborationCreateBody = z.infer<typeof CollaborationCreateBodySchema>;

export const CollaborationStepBodySchema = z
  .object({
    position: CollaborationPositionSchema.optional(),
    botId: BotIdSchema.optional(),
    promptOverride: z.string().trim().min(1).max(8000).optional(),
    synthesize: z.boolean().default(false),
    evidenceHints: z.array(CollaborationEvidenceHintSchema).max(16).optional(),
  })
  .strict();
export type CollaborationStepBody = z.infer<typeof CollaborationStepBodySchema>;

export const ExecutorCapabilitiesSchema = z
  .object({
    harness: BotHarnessSchema,
    supportsStreaming: z.boolean(),
    supportsResume: z.boolean(),
    supportsToolCalls: z.boolean(),
    supportsStructuredOutput: z.boolean(),
    requiresExternalBinary: z.boolean(),
  })
  .strict();
export type ExecutorCapabilities = z.infer<typeof ExecutorCapabilitiesSchema>;

export const ExecutorEventSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("status"),
      state: z.enum(["thinking", "working", "waiting", "done", "error"]),
      detail: z.string().max(1000).optional(),
    })
    .strict(),
  z.object({ type: z.literal("delta"), text: z.string() }).strict(),
  z.object({ type: z.literal("thinking"), text: z.string() }).strict(),
  z
    .object({
      type: z.literal("tool_start"),
      toolName: z.string().min(1).max(128),
      callId: IdSchema,
      stepIndex: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("tool_update"),
      toolName: z.string().min(1).max(128),
      callId: IdSchema,
      stream: z.enum(["stdout", "stderr", "progress"]),
      delta: z.string().max(16_384),
    })
    .strict(),
  z
    .object({
      type: z.literal("tool_end"),
      toolName: z.string().min(1).max(128),
      callId: IdSchema,
      status: z.enum(["ok", "error", "blocked", "suspended"]),
      outputSha256: Sha256HexSchema,
      durationMs: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("s2_status"),
      kind: z.enum(["retry", "compaction", "steering", "followup"]),
      detail: z.string().max(1000),
      attempt: z.number().int().positive().optional(),
      maxAttempts: z.number().int().positive().optional(),
    })
    .strict(),
  z.object({ type: z.literal("permission_staged"), effectId: IdSchema, summary: z.string().max(1000) }).strict(),
  z
    .object({
      type: z.literal("usage"),
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
      costUsd: z.number().finite().nonnegative(),
    })
    .strict(),
]);
export type ExecutorEvent = z.infer<typeof ExecutorEventSchema>;

export const StagedEffectEnvelopeSchema = z
  .object({
    version: z.literal(1),
    effectId: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    portId: z.string().trim().min(1).max(128),
    sinkId: z.string().trim().min(1).max(128),
    effectClass: EffectClassSchema,
    summary: z.string().trim().min(1).max(1000),
    witnessSha256: Sha256HexSchema,
    payload: z.record(z.string(), z.unknown()),
    createdAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type StagedEffectEnvelope = z.infer<typeof StagedEffectEnvelopeSchema>;
