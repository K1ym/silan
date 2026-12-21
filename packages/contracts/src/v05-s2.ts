import { z } from "zod";
import {
  CompartmentIdSchema,
  IdSchema,
  NonNegativeEpochMsSchema,
  Sha256HexSchema,
  SpaceIdSchema,
} from "./common.ts";
import { NoteBlockKindSchema, NoteBlockSchema } from "./v03-cognition.ts";

export const S2NoteEditOpSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("insert"),
      id: IdSchema.optional(),
      afterBlockId: IdSchema.nullable().optional(),
      kind: NoteBlockKindSchema,
      headingLevel: z.number().int().min(1).max(6).nullable().optional(),
      content: z.string().max(64_000),
      sourceRef: z.string().trim().min(1).max(512).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("update"),
      blockId: IdSchema,
      content: z.string().max(64_000),
      kind: NoteBlockKindSchema.optional(),
      headingLevel: z.number().int().min(1).max(6).nullable().optional(),
      sourceRef: z.string().trim().min(1).max(512).optional(),
    })
    .strict(),
  z.object({ op: z.literal("delete"), blockId: IdSchema }).strict(),
  z.object({ op: z.literal("move"), blockId: IdSchema, afterBlockId: IdSchema.nullable() }).strict(),
]);
export type S2NoteEditOp = z.infer<typeof S2NoteEditOpSchema>;

export const S2_MAX_COEDIT_TARGETS = 10;

export const S2_TOOL_NAMES = [
  "doc_catalog",
  "doc_read_window",
  "doc_search",
  "recall_evidence",
  "activate_tools",
  "sandbox_compute",
  "note_patch_blocks",
  "files_patch_batch",
  "verify_recipe",
  "request_confirmation",
] as const;

export const S2ToolNameSchema = z.enum(S2_TOOL_NAMES);
export type S2ToolName = z.infer<typeof S2ToolNameSchema>;

export const S2FileExpectedPreStateSchema = z
  .object({
    existed: z.boolean(),
    sha256: Sha256HexSchema.nullable(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.existed && v.sha256 === null) {
      ctx.addIssue({ code: "custom", path: ["sha256"], message: "sha256 is required when existed is true" });
    }
    if (!v.existed && v.sha256 !== null) {
      ctx.addIssue({ code: "custom", path: ["sha256"], message: "sha256 must be null when existed is false" });
    }
  });
export type S2FileExpectedPreState = z.infer<typeof S2FileExpectedPreStateSchema>;

export const S2BatchFilePatchSchema = z
  .object({
    path: z.string().trim().min(1).max(2048),
    newContent: z.string().max(4 * 1024 * 1024),
    expectedPreState: S2FileExpectedPreStateSchema,
    createParents: z.boolean().default(true),
  })
  .strict();
export type S2BatchFilePatch = z.infer<typeof S2BatchFilePatchSchema>;

export const S2BatchNotePatchSchema = z
  .object({
    noteId: IdSchema,
    baseRevision: z.number().int().min(1),
    operations: z.array(S2NoteEditOpSchema).min(1).max(64),
    title: z.string().trim().min(1).max(200).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  })
  .strict();
export type S2BatchNotePatch = z.infer<typeof S2BatchNotePatchSchema>;

export const S2FilesPatchBatchInputSchema = z
  .object({
    summary: z.string().trim().min(1).max(500),
    files: z.array(S2BatchFilePatchSchema).max(S2_MAX_COEDIT_TARGETS).default([]),
    notes: z.array(S2BatchNotePatchSchema).max(S2_MAX_COEDIT_TARGETS).default([]),
  })
  .strict()
  .superRefine((v, ctx) => {
    const total = v.files.length + v.notes.length;
    if (total < 1) {
      ctx.addIssue({ code: "custom", message: "At least one file or note patch is required" });
    }
    if (total > S2_MAX_COEDIT_TARGETS) {
      ctx.addIssue({
        code: "custom",
        message: `Co-edit batch exceeds hard ceiling of ${S2_MAX_COEDIT_TARGETS} targets`,
      });
    }
  });
export type S2FilesPatchBatchInput = z.infer<typeof S2FilesPatchBatchInputSchema>;

export const S2PriorNoteSnapshotSchema = z
  .object({
    noteId: IdSchema,
    title: z.string().trim().min(1).max(200),
    tags: z.array(z.string().trim().min(1).max(64)).max(32),
    priorRevision: z.number().int().min(1),
    newRevision: z.number().int().min(1),
    blocks: z.array(NoteBlockSchema),
  })
  .strict();
export type S2PriorNoteSnapshot = z.infer<typeof S2PriorNoteSnapshotSchema>;

export const BatchCoEditStatusSchema = z.enum([
  "staged",
  "committing",
  "committed",
  "rolling_back",
  "rolled_back",
  "compensation_incomplete",
  "undone",
  "undo_partial_conflict",
  "rejected",
]);
export type BatchCoEditStatus = z.infer<typeof BatchCoEditStatusSchema>;

export const BatchCoEditFileRecordSchema = z
  .object({
    path: z.string().trim().min(1).max(2048),
    canonicalPath: z.string().trim().min(1).max(2048),
    preassignedEffectId: IdSchema,
    expectedPreState: S2FileExpectedPreStateSchema,
    newContent: z.string().max(4 * 1024 * 1024),
    createParents: z.boolean().default(true),
    unifiedDiff: z.string().max(512 * 1024),
    bytesChanged: z.number().int().nonnegative(),
    commitState: z.enum(["pending", "confirmed", "failed", "outcome_unknown", "undone", "conflict"]).default("pending"),
  })
  .strict();
export type BatchCoEditFileRecord = z.infer<typeof BatchCoEditFileRecordSchema>;

export const BatchCoEditNoteRecordSchema = z
  .object({
    noteId: IdSchema,
    baseRevision: z.number().int().min(1),
    operations: z.array(S2NoteEditOpSchema).min(1).max(64),
    title: z.string().trim().min(1).max(200).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
    unifiedDiff: z.string().max(512 * 1024),
    bytesChanged: z.number().int().nonnegative(),
  })
  .strict();
export type BatchCoEditNoteRecord = z.infer<typeof BatchCoEditNoteRecordSchema>;

export const BatchCoEditOwnershipSchema = z
  .object({
    ownerSpaceId: SpaceIdSchema,
    ownerBotId: IdSchema.nullable().default(null),
    runId: IdSchema.nullable().default(null),
  })
  .strict();

export const BatchCoEditManifestSchema = z
  .object({
    manifestVersion: z.literal(1),
    batchId: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    summary: z.string().trim().min(1).max(500),
    fiberId: IdSchema.nullable().default(null),
    fiberGeneration: z.number().int().min(1).default(1),
    programHash: Sha256HexSchema,
    actorScope: z.string().trim().min(1).max(160),
    noteAuthor: z.enum(["silan", "persona"]),
    actorId: IdSchema,
    botId: IdSchema.nullable().default(null),
    botCompartmentId: CompartmentIdSchema.nullable().default(null),
    targetScope: z.string().trim().min(1).max(2048),
    manifestDigestSha256: Sha256HexSchema,
    authorityEpoch: z.number().int().min(1),
    mandateFingerprint: Sha256HexSchema,
    trustCellEligible: z.boolean(),
    trustCellId: IdSchema.nullable().default(null),
    status: BatchCoEditStatusSchema,
    files: z.array(BatchCoEditFileRecordSchema).max(S2_MAX_COEDIT_TARGETS),
    notes: z.array(BatchCoEditNoteRecordSchema).max(S2_MAX_COEDIT_TARGETS),
    priorNoteSnapshots: z.array(S2PriorNoteSnapshotSchema).default([]),
    notesRestored: z.boolean().default(false),
    ambiguousEffectIds: z.array(IdSchema).default([]),
    conflictPaths: z.array(z.string().max(2048)).default([]),
    ownership: BatchCoEditOwnershipSchema,
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type BatchCoEditManifest = z.infer<typeof BatchCoEditManifestSchema>;

export const S2SuspendedFiberStateSchema = z
  .object({
    version: z.literal(1),
    fiberId: IdSchema,
    generation: z.number().int().min(1),
    programHash: Sha256HexSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    kind: z.enum(["batch_coedit", "confirmation", "mcp_effect"]),
    batchId: IdSchema.nullable().default(null),
    effectId: IdSchema.nullable().optional(),
    connectorId: IdSchema.nullable().optional(),
    toolName: z.string().trim().min(1).max(128).nullable().optional(),
    pendingToolCallId: z.string().trim().min(1).max(128).nullable().optional(),
    conversationId: IdSchema.nullable().optional(),
    turnId: IdSchema.nullable().optional(),
    hasResumeSnapshot: z.boolean().optional(),
    summary: z.string().trim().min(1).max(1000),
    unifiedDiffs: z.array(z.object({ target: z.string(), diff: z.string() }).strict()).max(S2_MAX_COEDIT_TARGETS).default([]),
    authorityEpoch: z.number().int().min(1),
    mandateFingerprint: Sha256HexSchema,
    status: z.enum(["suspended", "resumed", "rejected", "stale"]).default("suspended"),
    ownership: BatchCoEditOwnershipSchema,
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type S2SuspendedFiberState = z.infer<typeof S2SuspendedFiberStateSchema>;

export const S2ToolCallTraceSchema = z
  .object({
    stepIndex: z.number().int().nonnegative(),
    callId: z.string().trim().min(1).max(128),
    toolName: z.string().trim().min(1).max(64),
    effectClass: z.enum(["pure_read", "reversible", "irreversible"]),
    status: z.enum(["ok", "error", "blocked", "suspended"]),
    durationMs: z.number().int().nonnegative(),
    vaultResultId: IdSchema.optional(),
    compacted: z.boolean().default(false),
    batchId: IdSchema.optional(),
    fiberId: IdSchema.optional(),
  })
  .strict();
export type S2ToolCallTrace = z.infer<typeof S2ToolCallTraceSchema>;

export const S2ExecutionTraceSchema = z
  .object({
    runId: IdSchema,
    stepsExecuted: z.number().int().nonnegative(),
    modelCalls: z.number().int().nonnegative(),
    compactionsTriggered: z.number().int().nonnegative(),
    compactedResultCount: z.number().int().nonnegative(),
    suspendedFiberId: IdSchema.nullable().default(null),
    batchIds: z.array(IdSchema).default([]),
    toolCalls: z.array(S2ToolCallTraceSchema).default([]),
    pcTaint: z.enum(["L_public", "L_secret"]).default("L_public"),
    remainingFuel: z.number().int().nonnegative(),
    promptBundleHash: Sha256HexSchema.optional(),
    policyHash: Sha256HexSchema.optional(),
    retriesExecuted: z.number().int().nonnegative().optional(),
    overflowRecoveries: z.number().int().nonnegative().optional(),
    l2CompactionsTriggered: z.number().int().nonnegative().optional(),
    steeringDeliveredCount: z.number().int().nonnegative().optional(),
    followUpsDeliveredCount: z.number().int().nonnegative().optional(),
  })
  .strict();
export type S2ExecutionTrace = z.infer<typeof S2ExecutionTraceSchema>;

export const S2_CONTROL_MESSAGE_MAX_BYTES = 32 * 1024;

const S2ControlMessageTextSchema = z
  .string()
  .trim()
  .min(1)
  .max(S2_CONTROL_MESSAGE_MAX_BYTES)
  .refine(
    (s) => Buffer.byteLength(s, "utf8") <= S2_CONTROL_MESSAGE_MAX_BYTES,
    `Message exceeds maximum UTF-8 byte ceiling (${S2_CONTROL_MESSAGE_MAX_BYTES} bytes)`,
  );

export const S2SteerRequestBodySchema = z
  .object({
    message: S2ControlMessageTextSchema,
    mode: z.enum(["all", "one-at-a-time"]).optional(),
  })
  .strict();
export type S2SteerRequestBody = z.infer<typeof S2SteerRequestBodySchema>;

export const S2FollowUpRequestBodySchema = z
  .object({
    message: S2ControlMessageTextSchema,
  })
  .strict();
export type S2FollowUpRequestBody = z.infer<typeof S2FollowUpRequestBodySchema>;

export const S2_MAX_PERSISTED_VAULT_ENTRIES = 128;
export const S2_MAX_PERSISTED_VAULT_BYTES = 4 * 1024 * 1024;
export const S2_PERSISTED_TRAJECTORY_MAX_TURNS = 4;
export const S2_PERSISTED_TRAJECTORY_MAX_TOKENS = 8_000;

export const S2PersistedToolCallSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    name: z.string().trim().min(1).max(128),
    arguments: z.record(z.string(), z.unknown()),
  })
  .strict();
export type S2PersistedToolCall = z.infer<typeof S2PersistedToolCallSchema>;

export const S2PersistedHistoryMessageSchema = z
  .object({
    role: z.enum(["system", "user", "assistant", "toolResult"]),
    content: z.string(),
    sections: z.record(z.string(), z.string().nullable()).optional(),
    toolsAddedNames: z.array(z.string().trim().min(1).max(128)).optional(),
    toolsRemovedNames: z.array(z.string().trim().min(1).max(128)).optional(),
    toolCalls: z.array(S2PersistedToolCallSchema).optional(),
    toolCallId: z.string().trim().min(1).max(128).optional(),
    toolName: z.string().trim().min(1).max(128).optional(),
    isError: z.boolean().optional(),
    timestampMs: NonNegativeEpochMsSchema.optional(),
    producerBotId: IdSchema.nullable().optional(),
    producerCompartmentId: CompartmentIdSchema.nullable().optional(),
    contributingBotIds: z.array(IdSchema).optional(),
    contributingCompartmentIds: z.array(CompartmentIdSchema).optional(),
    isCurrentTurn: z.boolean().optional(),
  })
  .strict();
export type S2PersistedHistoryMessage = z.infer<typeof S2PersistedHistoryMessageSchema>;

export const S2PersistedVaultEntrySchema = z
  .object({
    resultId: IdSchema,
    toolName: z.string().trim().min(1).max(128),
    rawContent: z.string(),
    inlineContent: z.string(),
    compacted: z.boolean(),
    totalChars: z.number().int().nonnegative(),
    totalLines: z.number().int().nonnegative(),
    recordedAtMs: NonNegativeEpochMsSchema,
    producerBotId: IdSchema.nullable().default(null),
    producerCompartmentId: CompartmentIdSchema.nullable().default(null),
  })
  .strict();
export type S2PersistedVaultEntry = z.infer<typeof S2PersistedVaultEntrySchema>;

export const S2PersistedVaultSnapshotSchema = z
  .object({
    version: z.literal(1),
    conversationId: IdSchema,
    spaceId: SpaceIdSchema.nullable().default(null),
    botId: IdSchema.nullable().default(null),
    compartmentId: CompartmentIdSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
    entries: z.array(S2PersistedVaultEntrySchema).max(S2_MAX_PERSISTED_VAULT_ENTRIES),
  })
  .strict();
export type S2PersistedVaultSnapshot = z.infer<typeof S2PersistedVaultSnapshotSchema>;

export const S2PersistedTurnTrajectorySchema = z
  .object({
    version: z.literal(1),
    turnId: IdSchema,
    runId: IdSchema,
    conversationId: IdSchema,
    spaceId: SpaceIdSchema.nullable().default(null),
    botId: IdSchema.nullable().default(null),
    botCompartmentId: CompartmentIdSchema.nullable().default(null),
    compartmentId: CompartmentIdSchema,
    actorId: IdSchema,
    promptBundleHash: Sha256HexSchema.optional(),
    policyHash: Sha256HexSchema.optional(),
    messages: z.array(S2PersistedHistoryMessageSchema),
    trace: S2ExecutionTraceSchema,
    createdAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type S2PersistedTurnTrajectory = z.infer<typeof S2PersistedTurnTrajectorySchema>;

export const S2ResumeWorkspaceSummarySchema = z
  .object({
    spaceName: z.string().optional(),
    mountedFolderCount: z.number().int().nonnegative().optional(),
    noteCount: z.number().int().nonnegative().optional(),
    connectorCount: z.number().int().nonnegative().optional(),
    capabilitiesSummary: z.array(z.string()).optional(),
  })
  .strict();

export const S2ResumeSnapshotSchema = z
  .object({
    version: z.literal(1),
    fiberId: IdSchema,
    runId: IdSchema,
    turnId: IdSchema,
    conversationId: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    botId: IdSchema.nullable().default(null),
    botCompartmentId: CompartmentIdSchema.nullable().default(null),
    actorId: IdSchema,
    actorScope: z.string().trim().min(1).max(160),
    provider: z.string().trim().min(1).max(128),
    modelId: z.string().trim().min(1).max(200),
    turnWeight: z.enum(["lightweight", "heavyweight"]),
    thinkingEffort: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]).optional(),
    maxTokens: z.number().int().positive().max(1_000_000).optional(),
    staticSystemPrefix: z.string(),
    staticSystemSections: z.record(z.string(), z.string()).optional(),
    dynamicContext: z.string().default(""),
    workspaceSummary: S2ResumeWorkspaceSummarySchema.optional(),
    spaceInstructions: z.string().optional(),
    pendingToolCallId: z.string().trim().min(1).max(128),
    pendingToolName: z.string().trim().min(1).max(128),
    history: z.array(S2PersistedHistoryMessageSchema),
    mountedToolNames: z.array(z.string().trim().min(1).max(128)),
    authorizedToolNames: z.array(z.string().trim().min(1).max(128)),
    promptBundleHash: Sha256HexSchema,
    policyHash: Sha256HexSchema,
    authorityEpoch: z.number().int().min(1),
    mandateFingerprint: Sha256HexSchema,
    priorStepsExecuted: z.number().int().nonnegative(),
    priorCostUsd: z.number().finite().nonnegative().default(0),
    maxSpendUsdPerTurn: z.number().finite().nonnegative().nullable().default(null),
    turnHistoryStartIndex: z.number().int().nonnegative().default(0),
    vaultSnapshot: z.array(S2PersistedVaultEntrySchema).max(S2_MAX_PERSISTED_VAULT_ENTRIES).default([]),
    createdAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type S2ResumeSnapshot = z.infer<typeof S2ResumeSnapshotSchema>;

export const UpdateTrustCellEnvelopeInputSchema = z
  .object({
    maxBytesChanged: z.number().int().positive().max(16 * 1024 * 1024).optional(),
    maxFilesPerAction: z.number().int().min(1).max(S2_MAX_COEDIT_TARGETS).optional(),
    maxCostUsdPerOp: z.number().finite().nonnegative().max(10).optional(),
    maxOpsPerHour: z.number().int().min(1).max(500).optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.maxBytesChanged !== undefined ||
      v.maxFilesPerAction !== undefined ||
      v.maxCostUsdPerOp !== undefined ||
      v.maxOpsPerHour !== undefined,
    "At least one envelope field must be provided",
  );
export type UpdateTrustCellEnvelopeInput = z.infer<typeof UpdateTrustCellEnvelopeInputSchema>;
