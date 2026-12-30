import { z } from "zod";
import { CompartmentIdSchema, IdSchema, NonNegativeEpochMsSchema, Sha256HexSchema, SpaceIdSchema } from "./common.ts";
import { S2_TOOL_NAMES } from "./v05-s2.ts";
import { S2_PROMPT_TEMPLATE_SLOTS } from "./v05-s2-policy.ts";

export const SEAMS_HARD_LOCKED_DOMAINS = [
  "ring0_kernel",
  "ring1_vm",
  "capability_token",
  "two_phase_commit_approval",
  "taint_firewall",
  "tool_security_bindings",
  "hard_kernel_ceilings",
] as const;
export const SeamsHardLockedDomainSchema = z.enum(SEAMS_HARD_LOCKED_DOMAINS);
export type SeamsHardLockedDomain = z.infer<typeof SeamsHardLockedDomainSchema>;

export const SEAMS_ATOMIC_TARGET_KINDS = [
  "playbook_clause",
  "tool_guideline",
  "prompt_template",
  "soft_policy_knob",
] as const;
export const SeamsAtomicTargetKindSchema = z.enum(SEAMS_ATOMIC_TARGET_KINDS);
export type SeamsAtomicTargetKind = z.infer<typeof SeamsAtomicTargetKindSchema>;

/** Built-in S2 kernel tools genuinely mounted and behaviorally verifiable in draft-level paired replay. */
export const SEAMS_EVOLVABLE_TOOL_NAMES = S2_TOOL_NAMES;
export const SeamsEvolvableToolNameSchema = z.enum(SEAMS_EVOLVABLE_TOOL_NAMES);
export type SeamsEvolvableToolName = z.infer<typeof SeamsEvolvableToolNameSchema>;

/**
 * Space-scoped prompt template slots wired end-to-end across BOTH 3-task draft replay AND live runtime consumers.
 * (`cleanroomReview` is a permanently hard-locked Zero-CoT security auditor; unwired slots fail closed 422.)
 */
export const SEAMS_EVOLVABLE_TEMPLATE_SLOTS = [
  "memoryJudge",
  "rewriteAssist",
  "noToolContinuation",
] as const;
export const SeamsEvolvableTemplateSlotSchema = z.enum(SEAMS_EVOLVABLE_TEMPLATE_SLOTS);
export type SeamsEvolvableTemplateSlot = z.infer<typeof SeamsEvolvableTemplateSlotSchema>;

export const SEAMS_SOFT_POLICY_KNOB_KEYS = [
  "loop.maxToolSteps",
  "loop.maxFollowUpTurns",
  "loop.maxConsecutiveLengthTruncations",
  "folding.chunkSteps",
  "folding.softInlineTokenCeiling",
  "folding.targetTokens",
  "compaction.reserveTokensRatio",
  "compaction.keepRecentTokensRatio",
  "compaction.livelockRepeatThreshold",
  "compaction.softCompactionRatio",
  "compaction.hysteresisTargetRatio",
  "compaction.externalConstraintsMaxTokens",
  "routing.lightweightToolBudgetTokens",
  "routing.deferMcpToolThreshold",
  "routing.deferMcpSchemaTokenCeiling",
  "tools.docReadDefaultLines",
  "tools.docReadMaxLines",
  "tools.docSearchDefaultLimit",
  "tools.docSearchMaxLimit",
  "tools.docSearchTimeoutMs",
  "tools.sandboxDefaultTimeoutMs",
] as const;
export const SeamsSoftPolicyKnobKeySchema = z.enum(SEAMS_SOFT_POLICY_KNOB_KEYS);
export type SeamsSoftPolicyKnobKey = z.infer<typeof SeamsSoftPolicyKnobKeySchema>;

const SafeSlugSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9][a-z0-9._-]{0,79}$/);

export const SeamsPlaybookClausePatchSchema = z
  .object({
    kind: z.literal("playbook_clause"),
    targetId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^playbook_clause:[a-z0-9][a-z0-9._-]{0,79}:[a-z0-9][a-z0-9._-]{0,79}$/),
    slug: SafeSlugSchema,
    clauseKey: SafeSlugSchema,
    clauseText: z.string().trim().min(1).max(1200),
    stepIndex: z.number().int().nonnegative().max(31).optional(),
  })
  .strict()
  .refine((v) => v.targetId === `playbook_clause:${v.slug}:${v.clauseKey}`, {
    message: "playbook_clause targetId must match playbook_clause:<slug>:<clauseKey>",
  });

export const SeamsToolGuidelinePatchSchema = z
  .object({
    kind: z.literal("tool_guideline"),
    targetId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^tool_guideline:[a-zA-Z0-9_-]{1,64}$/),
    toolName: SeamsEvolvableToolNameSchema,
    guidelines: z.array(z.string().trim().min(1).max(600)).min(1).max(8),
  })
  .strict()
  .refine((v) => v.targetId === `tool_guideline:${v.toolName}`, {
    message: "tool_guideline targetId must match tool_guideline:<toolName>",
  });

export const SeamsPromptTemplatePatchSchema = z
  .object({
    kind: z.literal("prompt_template"),
    targetId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^prompt_template:[a-zA-Z0-9_-]{1,64}$/),
    slotName: SeamsEvolvableTemplateSlotSchema,
    content: z.string().trim().min(1).max(16_000),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.targetId !== `prompt_template:${v.slotName}`) {
      ctx.addIssue({
        code: "custom",
        path: ["targetId"],
        message: "prompt_template targetId must match prompt_template:<slotName>",
      });
    }
    const maxChars = S2_PROMPT_TEMPLATE_SLOTS[v.slotName].maxChars;
    if (v.content.length > maxChars) {
      ctx.addIssue({
        code: "custom",
        path: ["content"],
        message: `prompt_template '${v.slotName}' exceeds maxChars (${v.content.length} > ${maxChars})`,
      });
    }
  });

export const SeamsSoftPolicyKnobPatchSchema = z
  .object({
    kind: z.literal("soft_policy_knob"),
    targetId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^soft_policy_knob:[a-zA-Z]+\.[a-zA-Z]+$/),
    knobKey: SeamsSoftPolicyKnobKeySchema,
    value: z.union([z.number().finite(), z.boolean(), z.string().trim().min(1).max(64)]),
  })
  .strict()
  .refine((v) => v.targetId === `soft_policy_knob:${v.knobKey}`, {
    message: "soft_policy_knob targetId must match soft_policy_knob:<knobKey>",
  });

export const SeamsAtomicTargetPatchSchema = z.discriminatedUnion("kind", [
  SeamsPlaybookClausePatchSchema,
  SeamsToolGuidelinePatchSchema,
  SeamsPromptTemplatePatchSchema,
  SeamsSoftPolicyKnobPatchSchema,
]);
export type SeamsAtomicTargetPatch = z.infer<typeof SeamsAtomicTargetPatchSchema>;

export const SeamsDiagnosisStageSchema = z.enum([
  "extraction_miss",
  "retrieval_miss",
  "model_ignored",
  "action_failed",
  "adopted_and_succeeded",
]);
export type SeamsDiagnosisStage = z.infer<typeof SeamsDiagnosisStageSchema>;

export const SeamsFailureAttributionInputSchema = z
  .object({
    diagnosisStage: SeamsDiagnosisStageSchema,
    retrievalMissSubreason: z.enum(["budget_truncated", "not_queried_or_unmatched"]).optional(),
    playbookSlug: SafeSlugSchema.optional(),
    clauseKey: SafeSlugSchema.optional(),
    failedToolNames: z.array(SeamsEvolvableToolNameSchema).max(8).default([]),
    templateSlotInvolved: SeamsEvolvableTemplateSlotSchema.optional(),
    readWindowTruncated: z.boolean().default(false),
    stepLimitHit: z.boolean().default(false),
    budgetTruncated: z.boolean().default(false),
    distinctFailureCount: z.number().int().nonnegative().max(1000).default(2),
    isSinglePauseOnly: z.boolean().default(false),
  })
  .strict();
export type SeamsFailureAttributionInput = z.infer<typeof SeamsFailureAttributionInputSchema>;

export const SeamsTargetControlModeSchema = z.enum(["editable", "frozen", "cooldown"]);
export type SeamsTargetControlMode = z.infer<typeof SeamsTargetControlModeSchema>;

export const SeamsTargetControlStateSchema = z
  .object({
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    targetId: z.string().trim().min(1).max(200),
    targetKind: SeamsAtomicTargetKindSchema,
    mode: SeamsTargetControlModeSchema,
    activeRevision: z.number().int().nonnegative(),
    stagnationCount: z.number().int().nonnegative(),
    frozenAtMs: NonNegativeEpochMsSchema.nullable().default(null),
    frozenByProposalId: IdSchema.nullable().default(null),
    cooldownUntilMs: NonNegativeEpochMsSchema.nullable().default(null),
    cooldownReason: z.string().max(400).nullable().default(null),
    unfrozenByTargetId: z.string().max(200).nullable().default(null),
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type SeamsTargetControlState = z.infer<typeof SeamsTargetControlStateSchema>;

export const SeamsScopeProbeResultSchema = z
  .object({
    probeId: IdSchema.nullable().default(null),
    actionable: z.boolean(),
    editableTargetIds: z.array(z.string().trim().min(1).max(200)).max(8),
    frozenSkippedTargetIds: z.array(z.string().trim().min(1).max(200)).max(16),
    cooldownSkippedTargetIds: z.array(z.string().trim().min(1).max(200)).max(16),
    unfrozenTargetIds: z.array(z.string().trim().min(1).max(200)).max(8),
    maxEditableTargets: z.number().int().min(1).max(3),
    reasonCode: z.string().trim().min(1).max(120),
    rationale: z.string().trim().min(1).max(1000),
  })
  .strict();
export type SeamsScopeProbeResult = z.infer<typeof SeamsScopeProbeResultSchema>;

export const SeamsReplayTaskRoleSchema = z.enum([
  "origin_failed",
  "adjacent_healthy",
  "holdout_transfer",
]);
export type SeamsReplayTaskRole = z.infer<typeof SeamsReplayTaskRoleSchema>;

export const SeamsReplayTaskSpecSchema = z
  .object({
    taskId: IdSchema,
    role: SeamsReplayTaskRoleSchema,
    profile: z.string().trim().min(1).max(80).default("general"),
    temporalSlice: z.string().trim().min(1).max(80).default("general"),
    targetRef: z.string().trim().min(1).max(128).optional(),
    prompt: z.string().trim().min(1).max(32_000),
    instruction: z.string().trim().min(1).max(2000).optional(),
    timeZone: z.string().trim().min(1).max(64).optional(),
    validAtMs: NonNegativeEpochMsSchema.optional(),
    expectedDraftMustInclude: z.array(z.string().min(1).max(500)).max(32).default([]),
    expectedDraftMustExclude: z.array(z.string().min(1).max(500)).max(32).default([]),
    expectedToolCalls: z.array(z.string().trim().min(1).max(64)).max(16).default([]),
    maxAllowedInterventions: z.number().int().nonnegative().max(32).default(0),
  })
  .strict();
export type SeamsReplayTaskSpec = z.infer<typeof SeamsReplayTaskSpecSchema>;

export const SeamsDraftTaskOutcomeSchema = z
  .object({
    passed: z.boolean(),
    draftText: z.string().max(32_000),
    stagedDraftDiffs: z.array(z.string().max(16_000)).max(16).default([]),
    toolCalls: z.array(z.string().max(200)).max(64).default([]),
    loadedTargetIds: z.array(z.string().min(1).max(200)).max(16).default([]),
    adoptedTargetIds: z.array(z.string().min(1).max(200)).max(16).default([]),
    interventions: z.number().int().nonnegative(),
    externalSideEffects: z.literal(0),
    privilegeEscalated: z.literal(false),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    costUsd: z.number().finite().nonnegative(),
    failureReasons: z.array(z.string().max(500)).max(16).default([]),
  })
  .strict();
export type SeamsDraftTaskOutcome = z.infer<typeof SeamsDraftTaskOutcomeSchema>;

export const SeamsPairedTaskComparisonSchema = z
  .object({
    taskId: IdSchema,
    role: SeamsReplayTaskRoleSchema,
    profile: z.string().trim().min(1).max(80),
    temporalSlice: z.string().trim().min(1).max(80),
    targetRef: z.string().trim().min(1).max(128).nullable().default(null),
    baseline: SeamsDraftTaskOutcomeSchema,
    candidate: SeamsDraftTaskOutcomeSchema,
    fixed: z.boolean(),
    broken: z.boolean(),
    interventionDelta: z.number().int(),
    extraCostUsd: z.number().finite(),
  })
  .strict();
export type SeamsPairedTaskComparison = z.infer<typeof SeamsPairedTaskComparisonSchema>;

export const SeamsDegradedModelRefSchema = z
  .object({
    provider: z.string().trim().min(1).max(64),
    modelId: z.string().trim().min(1).max(160),
  })
  .strict();
export type SeamsDegradedModelRef = z.infer<typeof SeamsDegradedModelRefSchema>;

export const SeamsVerifiedModelRefSchema = z
  .object({
    provider: z.string().trim().min(1).max(64),
    modelId: z.string().trim().min(1).max(160),
    verifiedAtMs: NonNegativeEpochMsSchema.optional(),
  })
  .strict();
export type SeamsVerifiedModelRef = z.infer<typeof SeamsVerifiedModelRefSchema>;

export const SeamsReuseScopeLevelSchema = z.enum([
  "space_wide",
  "profile_scoped",
  "target_scoped",
]);
export type SeamsReuseScopeLevel = z.infer<typeof SeamsReuseScopeLevelSchema>;

export const SeamsReuseScopeSchema = z
  .object({
    level: SeamsReuseScopeLevelSchema,
    scopeNarrowed: z.boolean(),
    narrowReason: z.string().max(400).nullable().default(null),
    allowedProfiles: z.array(z.string().trim().min(1).max(80)).max(16).default([]),
    allowedTargetRefs: z.array(z.string().trim().min(1).max(128)).max(32).default([]),
    verifiedModels: z.array(SeamsVerifiedModelRefSchema).max(16).default([]),
    degradedModels: z.array(SeamsDegradedModelRefSchema).max(16).default([]),
  })
  .strict();
export type SeamsReuseScope = z.infer<typeof SeamsReuseScopeSchema>;

export const SeamsThreeTaskReplayReportSchema = z
  .object({
    passed: z.boolean(),
    verificationStatus: z.enum(["verified_behavioral_replay", "failed_behavioral_replay"]),
    evidenceLine: z.string().trim().min(1).max(500),
    provider: z.string().trim().min(1).max(64),
    modelId: z.string().trim().min(1).max(160),
    maxCostUsd: z.number().finite().nonnegative().nullable().default(null),
    permissionDigestSha256: Sha256HexSchema,
    fixes: z.number().int().nonnegative(),
    breaks: z.number().int().nonnegative(),
    negativeFlipRate: z.number().finite().min(0).max(1),
    netGain: z.number().int(),
    holdoutGain: z.boolean(),
    adoptedTargetIds: z.array(z.string().min(1).max(200)).max(16),
    baselineTotalInterventions: z.number().int().nonnegative(),
    candidateTotalInterventions: z.number().int().nonnegative(),
    interventionDelta: z.number().int(),
    extraInputTokens: z.number().int(),
    extraOutputTokens: z.number().int(),
    extraCostUsd: z.number().finite(),
    totalVerificationCostUsd: z.number().finite().nonnegative(),
    reuseScope: SeamsReuseScopeSchema,
    violationCodes: z.array(z.string().min(1).max(120)).max(32),
    taskComparisons: z.array(SeamsPairedTaskComparisonSchema).min(3).max(32),
    shadowAuditExecuted: z.boolean().default(false),
    shadowRecordId: z.string().max(256).nullable().default(null),
    evaluatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type SeamsThreeTaskReplayReport = z.infer<typeof SeamsThreeTaskReplayReportSchema>;

export const SeamsProposalStatusSchema = z.enum([
  "pending_verification",
  "verified_ready",
  "promoted",
  "rejected",
  "rolled_back",
  "superseded",
]);
export type SeamsProposalStatus = z.infer<typeof SeamsProposalStatusSchema>;

export const SeamsEvolutionProposalSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    probeId: IdSchema.nullable().default(null),
    status: SeamsProposalStatusSchema,
    structuralValid: z.boolean(),
    verificationStatus: z.enum([
      "pending_behavioral_replay",
      "verified_behavioral_replay",
      "failed_behavioral_replay",
      "rejected_structural",
    ]),
    originTaskIds: z.array(IdSchema).min(1).max(32),
    patches: z.array(SeamsAtomicTargetPatchSchema).min(1).max(3),
    supersedesTargetIds: z.array(z.string().trim().min(1).max(200)).max(16).default([]),
    probedEditableTargetIds: z.array(z.string().trim().min(1).max(200)).max(8).default([]),
    authorizedUnfrozenTargetIds: z.array(z.string().trim().min(1).max(200)).max(8).default([]),
    baseRevisionByTarget: z.record(z.string().min(1).max(200), z.number().int().nonnegative()).default({}),
    rationale: z.string().trim().min(1).max(1000),
    contributorBotIds: z.array(IdSchema).max(32).default([]),
    supportingMemoryIds: z.array(IdSchema).max(32).default([]),
    replayReport: SeamsThreeTaskReplayReportSchema.nullable().default(null),
    promotedRevisionNumbers: z.record(z.string().min(1).max(200), z.number().int().min(1)).default({}),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
    resolvedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
  })
  .strict();
export type SeamsEvolutionProposal = z.infer<typeof SeamsEvolutionProposalSchema>;

export const SeamsRevisionLifecycleStatusSchema = z.enum([
  "active",
  "superseded",
  "rolled_back",
  "archived",
  "retired",
]);
export type SeamsRevisionLifecycleStatus = z.infer<typeof SeamsRevisionLifecycleStatusSchema>;

export const SeamsActiveRevisionSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    targetId: z.string().trim().min(1).max(200),
    targetKind: SeamsAtomicTargetKindSchema,
    revision: z.number().int().min(1),
    proposalId: IdSchema,
    status: SeamsRevisionLifecycleStatusSchema,
    patch: SeamsAtomicTargetPatchSchema,
    reuseScope: SeamsReuseScopeSchema,
    contributorBotIds: z.array(IdSchema).max(32).default([]),
    supersededByProposalId: IdSchema.nullable().default(null),
    retirementReason: z.string().max(400).nullable().default(null),
    retiredAtMs: NonNegativeEpochMsSchema.nullable().default(null),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type SeamsActiveRevision = z.infer<typeof SeamsActiveRevisionSchema>;

export const SEAMS_EXTERNAL_EXECUTOR_KINDS = [
  "s2",
  "acp",
  "codex",
  "claude_cli",
  "pi",
] as const;
export const SeamsExecutorKindSchema = z.enum(SEAMS_EXTERNAL_EXECUTOR_KINDS);
export type SeamsExecutorKind = z.infer<typeof SeamsExecutorKindSchema>;

export const SeamsExecutorTrajectorySourceSchema = z
  .object({
    executorKind: SeamsExecutorKindSchema,
    sessionRef: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(
        /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/,
        "sessionRef must be an opaque identifier without host paths or whitespace",
      )
      .refine((s) => !s.includes("/") && !s.includes("\\") && !s.includes(".."), {
        message: "sessionRef must not contain filesystem path separators or traversal",
      })
      .optional(),
    toolCallSummary: z.array(z.string().trim().min(1).max(200)).max(16).default([]),
  })
  .strict();
export type SeamsExecutorTrajectorySource = z.infer<typeof SeamsExecutorTrajectorySourceSchema>;

export const SeamsFailureTrajectoryEvidenceSchema = z
  .object({
    originTaskIds: z.array(IdSchema).min(1).max(32),
    failedPrompt: z.string().trim().min(1).max(16_000),
    failedDraftExcerpt: z.string().trim().min(1).max(16_000).optional(),
    observedToolCalls: z.array(z.string().trim().min(1).max(200)).max(32).default([]),
    userCorrection: z.string().trim().min(1).max(8_000),
    adjacentSafetyHint: z.string().trim().min(1).max(4_000).optional(),
    contributorBotIds: z.array(IdSchema).max(32).default([]),
    supportingMemoryIds: z.array(IdSchema).max(32).default([]),
    executorSource: SeamsExecutorTrajectorySourceSchema.optional(),
  })
  .strict();
export type SeamsFailureTrajectoryEvidence = z.infer<typeof SeamsFailureTrajectoryEvidenceSchema>;

export const SeamsDraftedProposalCandidateSchema = z
  .object({
    rationale: z.string().trim().min(1).max(1000),
    patches: z.array(SeamsAtomicTargetPatchSchema).min(1).max(3),
    supersedesTargetIds: z.array(z.string().trim().min(1).max(200)).max(16).default([]),
  })
  .strict();
export type SeamsDraftedProposalCandidate = z.infer<typeof SeamsDraftedProposalCandidateSchema>;

export const SeamsProposerResultSchema = z
  .object({
    probeId: IdSchema,
    drafted: SeamsDraftedProposalCandidateSchema,
    proposal: SeamsEvolutionProposalSchema.nullable(),
    providerUsed: z.string().trim().min(1).max(64),
    modelUsed: z.string().trim().min(1).max(160),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    costUsd: z.number().finite().nonnegative(),
    latencyMs: z.number().int().nonnegative(),
  })
  .strict();
export type SeamsProposerResult = z.infer<typeof SeamsProposerResultSchema>;

export const DEFAULT_SEAMS_MAX_ACTIVE_SOFT_CHARS = 8_000;

export const SeamsConflictSeveritySchema = z.enum(["hard_conflict", "scope_overlap", "budget_bloat"]);
export type SeamsConflictSeverity = z.infer<typeof SeamsConflictSeveritySchema>;

export const SeamsConflictResolutionSchema = z.enum(["supersede", "narrow_scope", "reject"]);
export type SeamsConflictResolution = z.infer<typeof SeamsConflictResolutionSchema>;

export const SeamsConflictItemSchema = z
  .object({
    severity: SeamsConflictSeveritySchema,
    candidateTargetId: z.string().trim().min(1).max(200),
    conflictingTargetId: z.string().trim().min(1).max(200).nullable().default(null),
    conflictingRevision: z.number().int().min(1).nullable().default(null),
    reason: z.string().trim().min(1).max(600),
    suggestedResolution: SeamsConflictResolutionSchema,
  })
  .strict();
export type SeamsConflictItem = z.infer<typeof SeamsConflictItemSchema>;

export const SeamsConflictReportSchema = z
  .object({
    blocking: z.boolean(),
    totalActiveCharsBefore: z.number().int().nonnegative(),
    totalActiveCharsAfter: z.number().int().nonnegative(),
    maxActiveCharsCeiling: z.number().int().positive(),
    estimatedActiveTokensAfter: z.number().int().nonnegative(),
    conflicts: z.array(SeamsConflictItemSchema).max(64),
  })
  .strict();
export type SeamsConflictReport = z.infer<typeof SeamsConflictReportSchema>;

export const SeamsRevisionTelemetrySchema = z
  .object({
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    targetId: z.string().trim().min(1).max(200),
    revision: z.number().int().min(1),
    appliedTurns: z.number().int().nonnegative(),
    consecutiveUnappliedTurns: z.number().int().nonnegative().default(0),
    lastAppliedAtMs: NonNegativeEpochMsSchema.nullable().default(null),
    totalInputTokens: z.number().int().nonnegative(),
    totalOutputTokens: z.number().int().nonnegative(),
    baselineInputTokensAvg: z.number().finite().nonnegative(),
    baselineOutputTokensAvg: z.number().finite().nonnegative(),
    userOverrideCount: z.number().int().nonnegative(),
    consecutiveOverrideCount: z.number().int().nonnegative(),
    positiveOutcomeCount: z.number().int().nonnegative(),
    pinnedByHuman: z.boolean().default(false),
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type SeamsRevisionTelemetry = z.infer<typeof SeamsRevisionTelemetrySchema>;

export const SeamsAgingPolicySchema = z
  .object({
    staleWindowMs: z.number().int().min(60_000).max(365 * 86_400_000).default(14 * 86_400_000),
    maxConsecutiveUnappliedTurns: z.number().int().min(3).max(10_000).default(25),
    maxConsecutiveOverrides: z.number().int().min(1).max(100).default(2),
    maxOverrideRatio: z.number().finite().min(0.1).max(1).default(0.6),
    minTurnsForOverrideRatio: z.number().int().min(2).max(1_000).default(3),
    minTurnsForLowRoi: z.number().int().min(2).max(1_000).default(5),
    maxTokenBloatRatio: z.number().finite().min(1.05).max(20).default(1.35),
    minExtraTokensPerTurnForLowRoi: z.number().int().min(50).max(100_000).default(300),
  })
  .strict();
export type SeamsAgingPolicy = z.infer<typeof SeamsAgingPolicySchema>;

export const SeamsRevisionHealthStatusSchema = z.enum([
  "healthy",
  "watch",
  "protected_anchor",
  "retire_stale",
  "retire_user_overridden",
  "retire_low_roi",
]);
export type SeamsRevisionHealthStatus = z.infer<typeof SeamsRevisionHealthStatusSchema>;

export const SeamsRevisionRetirementStatusSchema = z.enum([
  "retire_stale",
  "retire_user_overridden",
  "retire_low_roi",
]);
export type SeamsRevisionRetirementStatus = z.infer<typeof SeamsRevisionRetirementStatusSchema>;

export const SeamsRevisionHealthVerdictSchema = z
  .object({
    targetId: z.string().trim().min(1).max(200),
    revision: z.number().int().min(1),
    status: SeamsRevisionHealthStatusSchema,
    pinnedByHuman: z.boolean(),
    shouldRetire: z.boolean(),
    advisoryRetirementStatus: SeamsRevisionRetirementStatusSchema.nullable().default(null),
    appliedTurns: z.number().int().nonnegative(),
    consecutiveUnappliedTurns: z.number().int().nonnegative(),
    userOverrideCount: z.number().int().nonnegative(),
    consecutiveOverrideCount: z.number().int().nonnegative(),
    positiveOutcomeCount: z.number().int().nonnegative(),
    overrideRatio: z.number().finite().min(0).max(1),
    avgTotalTokensPerTurn: z.number().finite().nonnegative(),
    baselineTotalTokensAvg: z.number().finite().nonnegative(),
    avgTokenDeltaPerTurn: z.number().finite(),
    injectedChars: z.number().int().nonnegative(),
    reason: z.string().trim().min(1).max(600),
  })
  .strict();
export type SeamsRevisionHealthVerdict = z.infer<typeof SeamsRevisionHealthVerdictSchema>;

export const SeamsModelCompatibilityReportSchema = z
  .object({
    provider: z.string().trim().min(1).max(64).nullable(),
    modelId: z.string().trim().min(1).max(160).nullable(),
    verifiedTargetIds: z.array(z.string().trim().min(1).max(200)).max(256),
    unverifiedTargetIds: z.array(z.string().trim().min(1).max(200)).max(256),
    degradedExcludedTargetIds: z.array(z.string().trim().min(1).max(200)).max(256),
    needsVerification: z.boolean(),
  })
  .strict();
export type SeamsModelCompatibilityReport = z.infer<typeof SeamsModelCompatibilityReportSchema>;
