import { z } from "zod";
import { CompartmentIdSchema, IdSchema, NonNegativeEpochMsSchema, Sha256HexSchema, SpaceIdSchema } from "./common.ts";
import { IsolationMaskConfigSchema } from "./v04-waveB-isolated.ts";
import { PlanEffectClassSchema, PlanStepActionKindSchema, PlanStepExecutorBindingSchema } from "./v04-waveD1.ts";
import { S2SoftHarnessPolicyOverrideSchema } from "./v05-s2-policy.ts";

export const PLAYBOOK_INPUT_SLOT_TYPES = [
  "source_bundle",
  "folder_glob",
  "note_ref",
  "file_list",
  "number",
  "string",
  "boolean",
  "table_rules",
  "enum",
] as const;
export const PlaybookInputSlotTypeSchema = z.enum(PLAYBOOK_INPUT_SLOT_TYPES);
export type PlaybookInputSlotType = z.infer<typeof PlaybookInputSlotTypeSchema>;

export const PlaybookInlineSourceSchema = z
  .object({
    id: IdSchema,
    name: z.string().trim().min(1).max(256),
    content: z.string().min(1).max(256_000),
  })
  .strict();

export const PlaybookSourceBundleSchema = z
  .object({
    inlineSources: z.array(PlaybookInlineSourceSchema).max(32).default([]),
    noteIds: z.array(IdSchema).max(32).default([]),
    filePaths: z.array(z.string().trim().min(1).max(1024)).max(32).default([]),
  })
  .strict();
export type PlaybookSourceBundle = z.infer<typeof PlaybookSourceBundleSchema>;

export const PlaybookInputSlotSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    slotType: PlaybookInputSlotTypeSchema,
    description: z.string().trim().min(1).max(400),
    required: z.boolean().default(true),
    enumValues: z.array(z.string().trim().min(1).max(80)).max(32).optional(),
    defaultValue: z.unknown().optional(),
  })
  .strict();
export type PlaybookInputSlot = z.infer<typeof PlaybookInputSlotSchema>;

export const PlaybookStepV2Schema = z
  .object({
    id: IdSchema,
    title: z.string().trim().min(1).max(240),
    description: z.string().trim().min(1).max(1200),
    actionKind: PlanStepActionKindSchema,
    effectClass: PlanEffectClassSchema.default("pure_read"),
    executorBinding: PlanStepExecutorBindingSchema.default("s2"),
    botId: IdSchema.nullable().default(null),
    requiredInputs: z.array(z.string().trim().min(1).max(64)).max(16).default([]),
    dependsOn: z.array(IdSchema).max(16).default([]),
    replanHint: z.string().trim().min(1).max(400).optional(),
    harnessPolicyOverride: S2SoftHarnessPolicyOverrideSchema.optional(),
  })
  .strict();
export type PlaybookStepV2 = z.infer<typeof PlaybookStepV2Schema>;

export const PlaybookAcceptancePredicateSchema = z.discriminatedUnion("kind", [
  z
    .object({
      id: IdSchema,
      kind: z.literal("deterministic_assertion"),
      label: z.string().trim().min(1).max(240),
      required: z.boolean().default(true),
      expression: z.enum([
        "zero_discrepancies",
        "all_steps_verified",
        "min_evidence_count",
        "numeric_tolerance_pass",
        "non_empty_output",
      ]),
      threshold: z.number().finite().optional(),
    })
    .strict(),
  z
    .object({
      id: IdSchema,
      kind: z.literal("sandbox_recipe"),
      label: z.string().trim().min(1).max(240),
      required: z.boolean().default(true),
      recipeId: z.string().trim().min(1).max(128).optional(),
      recipeName: z.string().trim().min(1).max(128).optional(),
    })
    .strict(),
  z
    .object({
      id: IdSchema,
      kind: z.literal("isolated_rubric_review"),
      label: z.string().trim().min(1).max(240),
      required: z.boolean().default(true),
      rubric: z.string().trim().min(1).max(2000),
      minPassScore: z.number().finite().min(0).max(1).default(0.75),
      mask: IsolationMaskConfigSchema.optional(),
    })
    .strict(),
  z
    .object({
      id: IdSchema,
      kind: z.literal("human_signoff"),
      label: z.string().trim().min(1).max(240),
      required: z.boolean().default(true),
      prompt: z.string().trim().min(1).max(500),
    })
    .strict(),
]);
export type PlaybookAcceptancePredicate = z.infer<typeof PlaybookAcceptancePredicateSchema>;

export const PlaybookStatusSchema = z.enum(["draft", "published", "archived"]);
export type PlaybookStatus = z.infer<typeof PlaybookStatusSchema>;

export const PlaybookDefinitionV2Schema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    slug: z.string().trim().min(1).max(80).regex(/^[a-z0-9][a-z0-9._-]{0,79}$/),
    version: z.number().int().min(1),
    status: PlaybookStatusSchema,
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().min(1).max(1200),
    inputs: z.array(PlaybookInputSlotSchema).max(24),
    steps: z.array(PlaybookStepV2Schema).min(1).max(32),
    acceptancePredicates: z.array(PlaybookAcceptancePredicateSchema).min(1).max(32),
    replanHints: z.array(z.string().trim().min(1).max(400)).max(24).default([]),
    contributorBotIds: z.array(IdSchema).max(32).default([]),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type PlaybookDefinitionV2 = z.infer<typeof PlaybookDefinitionV2Schema>;

export const CreatePlaybookV2InputSchema = z
  .object({
    id: IdSchema.optional(),
    slug: z.string().trim().min(1).max(80).regex(/^[a-z0-9][a-z0-9._-]{0,79}$/),
    name: z.string().trim().min(1).max(160),
    description: z.string().trim().min(1).max(1200),
    status: z.enum(["draft", "published"]).default("published"),
    inputs: z.array(PlaybookInputSlotSchema).max(24).default([]),
    steps: z.array(PlaybookStepV2Schema).min(1).max(32),
    acceptancePredicates: z.array(PlaybookAcceptancePredicateSchema).min(1).max(32),
    replanHints: z.array(z.string().trim().min(1).max(400)).max(24).default([]),
    contributorBotIds: z.array(IdSchema).max(32).default([]),
  })
  .strict();
export type CreatePlaybookV2Input = z.infer<typeof CreatePlaybookV2InputSchema>;

export const PlaybookTelemetryFrictionKindSchema = z.enum([
  "step_failed",
  "replan_triggered",
  "human_edit",
  "human_pause",
  "acceptance_failed",
  "timeout",
  "slow_step",
]);
export type PlaybookTelemetryFrictionKind = z.infer<typeof PlaybookTelemetryFrictionKindSchema>;

/** Server-generated opaque telemetry record (NEVER accepts caller-supplied step IDs or raw external text). */
export const PlaybookTelemetryEventSchema = z
  .object({
    telemetryId: z.string().regex(/^telem_[a-f0-9]{16,64}$/),
    stepIndex: z.number().int().nonnegative(),
    frictionKind: PlaybookTelemetryFrictionKindSchema,
    durationMs: z.number().int().nonnegative(),
    humanActiveMs: z.number().int().nonnegative().default(0),
    interventionCount: z.number().int().nonnegative().default(0),
    recordedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type PlaybookTelemetryEvent = z.infer<typeof PlaybookTelemetryEventSchema>;

export const PlaybookAcceptanceResultSchema = z
  .object({
    predicateId: IdSchema,
    kind: z.enum(["deterministic_assertion", "sandbox_recipe", "isolated_rubric_review", "human_signoff"]),
    passed: z.boolean(),
    detail: z.string().max(1000),
    isolatedRunId: IdSchema.nullable().default(null),
    score: z.number().finite().min(0).max(1).nullable().default(null),
    evaluatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type PlaybookAcceptanceResult = z.infer<typeof PlaybookAcceptanceResultSchema>;

export const PlaybookRunStatusSchema = z.enum(["running", "awaiting_signoff", "completed", "failed"]);
export type PlaybookRunStatus = z.infer<typeof PlaybookRunStatusSchema>;

export const PlaybookRunV2Schema = z
  .object({
    id: IdSchema,
    playbookId: IdSchema,
    playbookVersion: z.number().int().min(1),
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    planRunId: IdSchema,
    status: PlaybookRunStatusSchema,
    inputsDigestSha256: Sha256HexSchema,
    humanActiveMs: z.number().int().nonnegative(),
    interventionCount: z.number().int().nonnegative(),
    telemetryEvents: z.array(PlaybookTelemetryEventSchema).max(256),
    acceptanceResults: z.array(PlaybookAcceptanceResultSchema).max(64),
    deliverableSummary: z.string().max(8000),
    outputRef: z.record(z.string(), z.unknown()).default({}),
    contributorBotIds: z.array(IdSchema).max(32).default([]),
    createdAtMs: NonNegativeEpochMsSchema,
    completedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
  })
  .strict();
export type PlaybookRunV2 = z.infer<typeof PlaybookRunV2Schema>;

export const RunPlaybookV2InputSchema = z
  .object({
    inputs: z.record(z.string(), z.unknown()).default({}),
    humanApprovedSignoffIds: z.array(IdSchema).max(32).default([]),
    observedHumanActiveMs: z.number().int().nonnegative().max(86_400_000).optional(),
    observedInterventionCount: z.number().int().nonnegative().max(1000).optional(),
    contributorBotIds: z.array(IdSchema).max(32).default([]),
    stepSimulations: z
      .array(
        z
          .object({
            stepIndex: z.number().int().nonnegative().max(64),
            frictionKind: PlaybookTelemetryFrictionKindSchema.optional(),
            durationMs: z.number().int().nonnegative().max(600_000).optional(),
            humanActiveMs: z.number().int().nonnegative().max(600_000).optional(),
            interventionCount: z.number().int().nonnegative().max(100).optional(),
          })
          .strict(),
      )
      .max(32)
      .optional(),
  })
  .strict();
export type RunPlaybookV2Input = z.infer<typeof RunPlaybookV2InputSchema>;

/** Strict structural Playbook evolution patch ops (zero free-form untrusted prompt injection). */
export const PlaybookPatchOpSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("add_replan_hint"),
      stepIndex: z.number().int().nonnegative().max(64),
      hintCode: z.enum([
        "prefer_deterministic_precheck",
        "cache_intermediate_bundle",
        "split_heavy_verification",
        "tighten_input_validation",
        "reuse_prior_verified_step",
      ]),
    })
    .strict(),
  z
    .object({
      op: z.literal("tighten_executor_binding"),
      stepIndex: z.number().int().nonnegative().max(64),
      binding: PlanStepExecutorBindingSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("add_acceptance_predicate"),
      predicate: PlaybookAcceptancePredicateSchema,
    })
    .strict(),
]);
export type PlaybookPatchOp = z.infer<typeof PlaybookPatchOpSchema>;

export const PlaybookProposalStatusSchema = z.enum(["pending", "approved", "rejected", "superseded"]);
export type PlaybookProposalStatus = z.infer<typeof PlaybookProposalStatusSchema>;

export const PlaybookEvolutionProposalSchema = z
  .object({
    id: IdSchema,
    playbookId: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    baseVersion: z.number().int().min(1),
    status: PlaybookProposalStatusSchema,
    evidenceTelemetryIds: z.array(z.string().regex(/^telem_[a-f0-9]{16,64}$/)).min(1).max(64),
    rationale: z.string().trim().min(1).max(1000),
    patchOps: z.array(PlaybookPatchOpSchema).min(1).max(16),
    contributorBotIds: z.array(IdSchema).max(32).default([]),
    publishedVersion: z.number().int().min(2).nullable().default(null),
    createdAtMs: NonNegativeEpochMsSchema,
    resolvedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
  })
  .strict();
export type PlaybookEvolutionProposal = z.infer<typeof PlaybookEvolutionProposalSchema>;

export const ReflectPlaybookInputSchema = z
  .object({
    maxRunsToAnalyze: z.number().int().min(1).max(30).default(10),
    contributorBotIds: z.array(IdSchema).max(32).default([]),
  })
  .strict();
export type ReflectPlaybookInput = z.infer<typeof ReflectPlaybookInputSchema>;

export const ResolvePlaybookProposalInputSchema = z
  .object({
    decision: z.enum(["approve", "reject"]).default("approve"),
  })
  .strict();
export type ResolvePlaybookProposalInput = z.infer<typeof ResolvePlaybookProposalInputSchema>;
