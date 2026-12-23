import { z } from "zod";
import {
  CompartmentIdSchema,
  IdSchema,
  NonNegativeEpochMsSchema,
  Sha256HexSchema,
  SpaceIdSchema,
} from "./common.ts";
import { BotHarnessSchema } from "./v04-bots.ts";

export const FailoverReasonSchema = z.enum([
  "quota_exhausted",
  "rate_limited",
  "overloaded",
  "binary_unavailable",
  "auth_expired",
]);
export type FailoverReason = z.infer<typeof FailoverReasonSchema>;

export const FailoverCandidateSchema = z
  .object({
    harness: BotHarnessSchema,
    provider: z.string().trim().min(1).max(64),
    modelId: z.string().trim().min(1).max(160),
  })
  .strict();
export type FailoverCandidate = z.infer<typeof FailoverCandidateSchema>;

export const HandoffMandateSnapshotSchema = z
  .object({
    id: IdSchema,
    title: z.string().min(1).max(240),
    statement: z.string().min(1).max(2000),
    constraints: z.array(z.string().min(1).max(1000)).max(64),
    userStatedConstraints: z.array(z.string().min(1).max(1000)).max(64).default([]),
    constraintsSha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export type HandoffMandateSnapshot = z.infer<typeof HandoffMandateSnapshotSchema>;

export const HandoffDeliberationSnapshotSchema = z
  .object({
    id: IdSchema,
    question: z.string().min(1).max(1000),
    chosenOption: z.string().min(1).max(1000),
    rationale: z.string().min(1).max(2000),
    flipConditionSummaries: z.array(z.string().min(1).max(500)).max(32),
  })
  .strict();
export type HandoffDeliberationSnapshot = z.infer<typeof HandoffDeliberationSnapshotSchema>;

export const HandoffPlanStepOutputSchema = z
  .object({
    planRunId: IdSchema,
    stepId: IdSchema,
    title: z.string().min(1).max(240),
    status: z.string().min(1).max(64),
    outputSummary: z.string().max(4000),
    outputSha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export type HandoffPlanStepOutput = z.infer<typeof HandoffPlanStepOutputSchema>;

export const HandoffToolSummarySchema = z
  .object({
    toolName: z.string().min(1).max(128),
    status: z.enum(["ok", "error", "blocked"]),
    outputSha256: z.string().regex(/^[0-9a-f]{64}$/),
    excerpt: z.string().max(500),
  })
  .strict();
export type HandoffToolSummary = z.infer<typeof HandoffToolSummarySchema>;

export const HandoffBundleV1Schema = z
  .object({
    version: z.literal(1),
    handoffId: IdSchema,
    runId: IdSchema,
    spaceId: SpaceIdSchema.nullable(),
    compartmentId: CompartmentIdSchema,
    botId: IdSchema.nullable().default(null),
    sourceCompartmentIds: z.array(CompartmentIdSchema).min(1).max(64),
    authorityEpoch: z.number().int().min(1),
    mandateFingerprint: z.string().min(1).max(128),
    fromHarness: BotHarnessSchema,
    fromProvider: z.string().trim().min(1).max(64),
    fromModelId: z.string().trim().min(1).max(160),
    toHarness: BotHarnessSchema,
    toProvider: z.string().trim().min(1).max(64),
    toModelId: z.string().trim().min(1).max(160),
    failoverReason: FailoverReasonSchema,
    livingSynthesisSummary: z.string().max(12_000).default(""),
    activeMandates: z.array(HandoffMandateSnapshotSchema).max(32).default([]),
    activeDeliberations: z.array(HandoffDeliberationSnapshotSchema).max(32).default([]),
    situationFrameSummary: z.string().max(4000).default(""),
    frozenPlanStepOutputs: z.array(HandoffPlanStepOutputSchema).max(64).default([]),
    recentCheckpoints: z.array(z.string().max(2000)).max(16).default([]),
    recentToolSummaries: z.array(HandoffToolSummarySchema).max(64).default([]),
    committedEffectIds: z.array(IdSchema).max(128).default([]),
    userStatedConstraintHash: z.string().regex(/^[0-9a-f]{64}$/),
    bundleDigestSha256: z.string().regex(/^[0-9a-f]{64}$/),
    createdAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type HandoffBundleV1 = z.infer<typeof HandoffBundleV1Schema>;

export const ExecutorAttemptStatusSchema = z.enum([
  "running",
  "completed",
  "failed_clean",
  "failed_dirty",
  "aborted",
  "failed_over",
  "interrupted",
]);
export type ExecutorAttemptStatus = z.infer<typeof ExecutorAttemptStatusSchema>;

export const ExecutorAttemptCostStateSchema = z.enum(["unsettled", "reported", "estimated"]);
export type ExecutorAttemptCostState = z.infer<typeof ExecutorAttemptCostStateSchema>;

export const ExecutorAttemptRecordSchema = z
  .object({
    attemptId: IdSchema,
    runId: IdSchema,
    spaceId: SpaceIdSchema.nullable(),
    botId: IdSchema.nullable(),
    sourceCompartmentIds: z.array(CompartmentIdSchema).max(64),
    handoffArtifactId: IdSchema.nullable(),
    status: ExecutorAttemptStatusSchema,
    dispatchedEffectIds: z.array(IdSchema).max(128),
    startedAtMs: NonNegativeEpochMsSchema,
    endedAtMs: NonNegativeEpochMsSchema.nullable(),
    clientRequestId: IdSchema.nullable().optional(),
    requestDigestSha256: Sha256HexSchema.nullable().optional(),
    conversationId: IdSchema.nullable().optional(),
    turnId: IdSchema.nullable().optional(),
    ownerActorId: IdSchema.nullable().optional(),
    stopReason: z.string().trim().min(1).max(64).nullable().optional(),
    costState: ExecutorAttemptCostStateSchema.nullable().optional(),
    suspendedFiberId: IdSchema.nullable().optional(),
    effectSummaryJson: z.string().max(32_000).nullable().optional(),
  })
  .strict();
export type ExecutorAttemptRecord = z.infer<typeof ExecutorAttemptRecordSchema>;
