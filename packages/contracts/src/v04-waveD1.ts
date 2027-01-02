import { z } from "zod";
import { CompartmentIdSchema, IdSchema, NonNegativeEpochMsSchema, Sha256HexSchema, SpaceIdSchema } from "./common.ts";
import {
  BotHarnessSchema,
  EXPLICIT_TURN_SPEND_CAP_MAX_USD,
  UNBOUNDED_BOT_TURN_SPEND_USD,
} from "./v04-bots.ts";

export const PlanStepExecutorBindingSchema = z.union([z.literal("deterministic"), BotHarnessSchema]);
export type PlanStepExecutorBinding = z.infer<typeof PlanStepExecutorBindingSchema>;

// --- Plan Steps & Assumption-Tree Replanning (F-05.06) ---
export const PlanRunStatusSchema = z.enum([
  "draft",
  "running",
  "replanning",
  "paused_epoch_flip",
  "hysteresis_blocked",
  "completed",
  "abandoned",
]);
export type PlanRunStatus = z.infer<typeof PlanRunStatusSchema>;

export const PlanAssumptionProvenanceSchema = z.enum(["declared", "observed", "inferred"]);
export type PlanAssumptionProvenance = z.infer<typeof PlanAssumptionProvenanceSchema>;

export const PlanAssumptionStatusSchema = z.enum(["assumed", "verified", "falsified", "superseded"]);
export type PlanAssumptionStatus = z.infer<typeof PlanAssumptionStatusSchema>;

export const PlanStepActionKindSchema = z.enum(["inspect", "compute", "draft", "verify", "external_effect"]);
export type PlanStepActionKind = z.infer<typeof PlanStepActionKindSchema>;

export const PlanEffectClassSchema = z.enum(["pure_read", "reversible", "compensatable", "irreversible"]);
export type PlanEffectClass = z.infer<typeof PlanEffectClassSchema>;

export const PlanStepStatusSchema = z.enum([
  "pending",
  "ready",
  "running",
  "verified",
  "invalidated",
  "superseded",
  "failed",
  "skipped",
]);
export type PlanStepStatus = z.infer<typeof PlanStepStatusSchema>;

export const PlanEdgeKindSchema = z.enum(["causal", "data"]);
export type PlanEdgeKind = z.infer<typeof PlanEdgeKindSchema>;

export const PlanRunSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    goal: z.string().trim().min(1).max(2000),
    status: PlanRunStatusSchema,
    authorityEpoch: z.number().int().min(1),
    runBasisJson: z.string().min(2),
    mandateIds: z.array(IdSchema).default([]),
    deliberationIds: z.array(IdSchema).default([]),
    replanCount: z.number().int().nonnegative(),
    maxReplans: z.number().int().min(1).max(12),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type PlanRun = z.infer<typeof PlanRunSchema>;

export const PlanAssumptionSchema = z
  .object({
    id: IdSchema,
    planRunId: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    statement: z.string().trim().min(1).max(2000),
    provenance: PlanAssumptionProvenanceSchema,
    linkedDeliberationId: IdSchema.nullable().default(null),
    linkedMandateId: IdSchema.nullable().default(null),
    status: PlanAssumptionStatusSchema,
    evidenceDigest: Sha256HexSchema.nullable().default(null),
    falsifiedReason: z.string().max(1000).nullable().default(null),
    falsifiedByStepId: IdSchema.nullable().default(null),
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type PlanAssumption = z.infer<typeof PlanAssumptionSchema>;

export const PlanStepSchema = z
  .object({
    id: IdSchema,
    planRunId: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    botId: IdSchema.nullable().default(null),
    botCompartmentId: CompartmentIdSchema.nullable().default(null),
    revision: z.number().int().min(1),
    reusedFromStepId: IdSchema.nullable().default(null),
    title: z.string().trim().min(1).max(300),
    actionKind: PlanStepActionKindSchema,
    effectClass: PlanEffectClassSchema,
    executorBinding: PlanStepExecutorBindingSchema.default("s2"),
    status: PlanStepStatusSchema,
    executionCount: z.number().int().nonnegative(),
    inputDigest: Sha256HexSchema.nullable().default(null),
    outputDigest: Sha256HexSchema.nullable().default(null),
    outputRef: z.record(z.string(), z.unknown()).nullable().default(null),
    undoRef: z.record(z.string(), z.unknown()).nullable().default(null),
    kernelEffectId: IdSchema.nullable().default(null),
    authorityEpoch: z.number().int().min(1),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type PlanStep = z.infer<typeof PlanStepSchema>;

export const PlanStepEdgeSchema = z
  .object({
    planRunId: IdSchema,
    fromStepId: IdSchema,
    toStepId: IdSchema,
    edgeKind: PlanEdgeKindSchema,
  })
  .strict();
export type PlanStepEdge = z.infer<typeof PlanStepEdgeSchema>;

export const PlanStepAssumptionSchema = z
  .object({
    planRunId: IdSchema,
    stepId: IdSchema,
    assumptionId: IdSchema,
  })
  .strict();
export type PlanStepAssumption = z.infer<typeof PlanStepAssumptionSchema>;

export const CreatePlanRunInputSchema = z
  .object({
    id: IdSchema.optional(),
    goal: z.string().trim().min(1).max(2000),
    maxReplans: z.number().int().min(1).max(12).default(5),
    mandateIds: z.array(IdSchema).max(32).default([]),
    deliberationIds: z.array(IdSchema).max(32).default([]),
    assumptions: z
      .array(
        z
          .object({
            id: IdSchema,
            statement: z.string().trim().min(1).max(2000),
            provenance: PlanAssumptionProvenanceSchema.default("declared"),
            linkedDeliberationId: IdSchema.optional(),
            linkedMandateId: IdSchema.optional(),
          })
          .strict(),
      )
      .max(64)
      .default([]),
    steps: z
      .array(
        z
          .object({
            id: IdSchema,
            title: z.string().trim().min(1).max(300),
            actionKind: PlanStepActionKindSchema,
            effectClass: PlanEffectClassSchema.default("pure_read"),
            executorBinding: PlanStepExecutorBindingSchema.default("s2"),
            botId: IdSchema.optional(),
            assumptionIds: z.array(IdSchema).max(32).default([]),
            kernelEffectId: IdSchema.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(128),
    edges: z
      .array(
        z
          .object({
            fromStepId: IdSchema,
            toStepId: IdSchema,
            edgeKind: PlanEdgeKindSchema.default("causal"),
          })
          .strict(),
      )
      .max(256)
      .default([]),
  })
  .strict();
export type CreatePlanRunInput = z.input<typeof CreatePlanRunInputSchema>;

export const DispatchPlanStepInputSchema = z
  .object({
    kernelEffectId: IdSchema.optional(),
    inputDigest: Sha256HexSchema.optional(),
  })
  .strict();

export const VerifyPlanStepInputSchema = z
  .object({
    outputDigest: Sha256HexSchema.optional(),
    outputRef: z.record(z.string(), z.unknown()).optional(),
    undoRef: z.record(z.string(), z.unknown()).optional(),
    kernelEffectId: IdSchema.optional(),
  })
  .strict();

export const FalsifyPlanAssumptionInputSchema = z
  .object({
    reason: z.string().trim().min(1).max(1000),
    evidenceDigest: Sha256HexSchema.optional(),
    falsifiedByStepId: IdSchema.optional(),
  })
  .strict();

export const ReplanInputSchema = z
  .object({
    replacementSteps: z
      .array(
        z
          .object({
            id: IdSchema,
            replacesStepId: IdSchema.optional(),
            title: z.string().trim().min(1).max(300),
            actionKind: PlanStepActionKindSchema,
            effectClass: PlanEffectClassSchema.default("pure_read"),
            executorBinding: PlanStepExecutorBindingSchema.default("s2"),
            botId: IdSchema.optional(),
            assumptionIds: z.array(IdSchema).max(32).default([]),
          })
          .strict(),
      )
      .min(1)
      .max(64),
    edges: z
      .array(
        z
          .object({
            fromStepId: IdSchema,
            toStepId: IdSchema,
            edgeKind: PlanEdgeKindSchema.default("causal"),
          })
          .strict(),
      )
      .max(256)
      .default([]),
    newAssumptions: z
      .array(
        z
          .object({
            id: IdSchema,
            statement: z.string().trim().min(1).max(2000),
            provenance: PlanAssumptionProvenanceSchema.default("observed"),
            linkedDeliberationId: IdSchema.optional(),
            linkedMandateId: IdSchema.optional(),
          })
          .strict(),
      )
      .max(32)
      .default([]),
  })
  .strict();
export type ReplanInput = z.input<typeof ReplanInputSchema>;

export const RegroundPlanInputSchema = z
  .object({
    reason: z.string().trim().min(1).max(1000).optional(),
    confirmCompensatingAction: z.boolean().default(false),
  })
  .strict();

// --- Capability Cells Trust Amortization (F-05.08) ---
export const TrustCellEffectClassSchema = z.enum(["pure_read", "reversible"]);
export type TrustCellEffectClass = z.infer<typeof TrustCellEffectClassSchema>;

export const TrustCellStateSchema = z.enum(["learning", "amortized", "revoked", "frozen_by_user"]);
export type TrustCellState = z.infer<typeof TrustCellStateSchema>;

export const TrustCellEventKindSchema = z.enum([
  "human_confirm",
  "human_reject",
  "human_undo",
  "auto_exec",
  "drift_revoked",
  "epoch_revoked",
  "mandate_flip_revoked",
  "ttl_expired",
  "user_freeze",
  "user_unfreeze",
]);
export type TrustCellEventKind = z.infer<typeof TrustCellEventKindSchema>;

export const TrustCellEnvelopeSchema = z
  .object({
    maxBytesChanged: z.number().int().positive().max(16 * 1024 * 1024).default(8192),
    maxFilesPerAction: z.number().int().min(1).max(100).default(1),
    maxCostUsdPerOp: z
      .union([
        z.number().finite().nonnegative().max(EXPLICIT_TURN_SPEND_CAP_MAX_USD),
        z.literal(UNBOUNDED_BOT_TURN_SPEND_USD),
      ])
      .nullable()
      .optional()
      .transform((v) => v ?? UNBOUNDED_BOT_TURN_SPEND_USD),
    maxOpsPerHour: z.number().int().min(1).max(500).default(20),
  })
  .strict();
export type TrustCellEnvelope = z.infer<typeof TrustCellEnvelopeSchema>;

export const TrustCellObservedMetricsSchema = z
  .object({
    bytesChanged: z.number().int().nonnegative().default(0),
    filesCount: z.number().int().nonnegative().default(1),
    costUsd: z.number().finite().nonnegative().default(0),
    opsInWindow: z.number().int().nonnegative().default(1),
  })
  .strict();
export type TrustCellObservedMetrics = z.infer<typeof TrustCellObservedMetricsSchema>;

export const CapabilityCellSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    actorScope: z.string().trim().min(1).max(160),
    botId: IdSchema.nullable().default(null),
    botCompartmentId: CompartmentIdSchema.nullable().default(null),
    actionClass: z.string().trim().regex(/^[a-z0-9][a-z0-9._:-]{0,127}$/),
    targetScope: z.string().trim().min(1).max(2048),
    effectClass: TrustCellEffectClassSchema,
    state: TrustCellStateSchema,
    consecutiveConfirmations: z.number().int().nonnegative(),
    requiredConfirmations: z.number().int().min(3).max(20),
    totalOverturns: z.number().int().nonnegative(),
    envelope: TrustCellEnvelopeSchema,
    opsInWindow: z.number().int().nonnegative(),
    windowStartMs: NonNegativeEpochMsSchema,
    authorityEpoch: z.number().int().min(1),
    mandateFingerprint: Sha256HexSchema,
    grantedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
    expiresAtMs: NonNegativeEpochMsSchema.nullable().default(null),
    lastUsedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
    revokedReason: z.string().max(1000).nullable().default(null),
    plainReason: z.string().max(1000).nullable().optional(),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type CapabilityCell = z.infer<typeof CapabilityCellSchema>;

export const CapabilityCellEventSchema = z
  .object({
    id: IdSchema,
    cellId: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    eventKind: TrustCellEventKindSchema,
    observedMetrics: TrustCellObservedMetricsSchema,
    authorityEpoch: z.number().int().min(1),
    createdAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type CapabilityCellEvent = z.infer<typeof CapabilityCellEventSchema>;

// --- Outbound Leak Firewall & Post-Send Scrub (F-08.03) ---
export const OutboundLeakFindingSchema = z
  .object({
    ruleId: z.string().min(1).max(128),
    kind: z.string().min(1).max(128),
    view: z.enum(["raw", "normalized", "percent_decoded", "base64_decoded", "hex_decoded"]),
    confidence: z.enum(["high", "medium"]),
    maskedPreview: z.string().min(1).max(128),
    secretName: z.string().optional(),
    entropy: z.number().finite().nonnegative().optional(),
  })
  .strict();
export type OutboundLeakFinding = z.infer<typeof OutboundLeakFindingSchema>;

export const OutboundLeakVerdictSchema = z
  .object({
    action: z.enum(["allow", "redact", "block"]),
    findings: z.array(OutboundLeakFindingSchema),
    scrubbedText: z.string(),
  })
  .strict();
export type OutboundLeakVerdict = z.infer<typeof OutboundLeakVerdictSchema>;

export const ScrubAccidentInputSchema = z
  .object({
    spaceId: SpaceIdSchema,
    literalText: z.string().min(4).max(65_536),
    detectedKinds: z.array(z.string().trim().min(1).max(128)).max(32).optional(),
    includeMountedBotPrivateHistory: z.boolean().default(false),
    includeLegacyBotSessions: z.boolean().default(false),
  })
  .strict();
export type ScrubAccidentInput = z.infer<typeof ScrubAccidentInputSchema>;

export const ScrubAccidentResultSchema = z
  .object({
    scrubbedCountByStore: z.record(z.string(), z.number().int().nonnegative()),
    fingerprintSha256: Sha256HexSchema,
    detectedKinds: z.array(z.string()),
    rotationWarning: z.string().min(1),
  })
  .strict();
export type ScrubAccidentResult = z.infer<typeof ScrubAccidentResultSchema>;
