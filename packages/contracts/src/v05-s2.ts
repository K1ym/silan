import { z } from "zod";
import {
  CompartmentIdSchema,
  IdSchema,
  NonNegativeEpochMsSchema,
  Sha256HexSchema,
  SpaceIdSchema,
} from "./common.ts";
import { NoteBlockKindSchema, NoteBlockSchema } from "./v03-cognition.ts";
import { EXPLICIT_TURN_SPEND_CAP_MAX_USD } from "./v04-bots.ts";
import { S2_HARD_KERNEL_CEILINGS } from "./v05-s2-policy.ts";
import {
  ApprovalTimeHorizonSchema,
  WorkspaceGrantMountRootSchema,
  WorkspaceGrantProposalSchema,
  WorkspaceGrantRequestedTermSchema,
  WorkspaceGrantRevokeProposalSchema,
  validateApprovalHorizonWithGrantTerm,
} from "./v055-workspace-grants.ts";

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
  "note_create",
  "note_patch_blocks",
  "canvas_create",
  "bot_create",
  "files_patch_batch",
  "spreadsheet_write",
  "verify_recipe",
  "request_confirmation",
] as const;

export const S2ToolNameSchema = z.enum(S2_TOOL_NAMES);
export type S2ToolName = z.infer<typeof S2ToolNameSchema>;

export const IsolationModeSchema = z.enum([
  "bwrap-minroot-seccomp",
  "bwrap-minroot-unshare-all",
  "windows-restricted",
  "degraded-audit-only",
]);
export type IsolationMode = z.infer<typeof IsolationModeSchema>;

export const S2NoteCreateBlockKindSchema = z.enum(["paragraph", "heading", "bullet", "todo", "quote", "code"]);
export type S2NoteCreateBlockKind = z.infer<typeof S2NoteCreateBlockKindSchema>;

export const S2NoteCreateBlockInputSchema = z
  .object({
    kind: S2NoteCreateBlockKindSchema.optional(),
    content: z.string().max(64_000),
    headingLevel: z.number().int().min(1).max(3).optional(),
  })
  .strict();
export type S2NoteCreateBlockInput = z.infer<typeof S2NoteCreateBlockInputSchema>;

export const S2NoteCreateArgsSchema = z
  .object({
    title: z.string().trim().min(1).max(300),
    blocks: z.array(S2NoteCreateBlockInputSchema).max(128).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  })
  .strict();
export type S2NoteCreateArgs = z.infer<typeof S2NoteCreateArgsSchema>;

export const S2CanvasCreateNodeInputSchema = z
  .object({
    id: IdSchema.optional(),
    label: z.string().trim().min(1).max(500),
    kind: z.string().trim().min(1).max(64).optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    content: z.string().max(16_000).optional(),
  })
  .strict();
export type S2CanvasCreateNodeInput = z.infer<typeof S2CanvasCreateNodeInputSchema>;

export const S2CanvasCreateEdgeInputSchema = z
  .object({
    from: IdSchema,
    to: IdSchema,
    label: z.string().max(500).optional(),
  })
  .strict();
export type S2CanvasCreateEdgeInput = z.infer<typeof S2CanvasCreateEdgeInputSchema>;

export const S2CanvasCreateArgsSchema = z
  .object({
    title: z.string().trim().min(1).max(300),
    nodes: z.array(S2CanvasCreateNodeInputSchema).max(128).optional(),
    edges: z.array(S2CanvasCreateEdgeInputSchema).max(256).optional(),
  })
  .strict();
export type S2CanvasCreateArgs = z.infer<typeof S2CanvasCreateArgsSchema>;

export const S2BotCreateArgsSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    roleSummary: z.string().trim().min(1).max(1000).optional(),
    systemInstructions: z.string().trim().min(1).max(16_000),
    bindCurrentSpace: z.boolean().optional(),
  })
  .strict();
export type S2BotCreateArgs = z.infer<typeof S2BotCreateArgsSchema>;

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

export const S2FileTextEditSchema = z
  .object({
    oldText: z.string().min(1).max(256 * 1024),
    newText: z.string().max(256 * 1024),
  })
  .strict();
export type S2FileTextEdit = z.infer<typeof S2FileTextEditSchema>;

export const S2FileLineEditSchema = z
  .object({
    startLine: z.number().int().min(1).max(1_000_000),
    endLine: z.number().int().min(1).max(1_000_000),
    newText: z.string().max(256 * 1024),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.endLine < v.startLine) {
      ctx.addIssue({ code: "custom", path: ["endLine"], message: "endLine must be >= startLine" });
    }
  });
export type S2FileLineEdit = z.infer<typeof S2FileLineEditSchema>;

export const S2BatchFilePatchSchema = z
  .object({
    path: z.string().trim().min(1).max(2048),
    newContent: z.string().max(4 * 1024 * 1024).optional(),
    edits: z.array(S2FileTextEditSchema).min(1).max(32).optional(),
    lineEdits: z.array(S2FileLineEditSchema).min(1).max(32).optional(),
    expectedPreState: S2FileExpectedPreStateSchema,
    createParents: z.boolean().default(true),
  })
  .strict()
  .superRefine((v, ctx) => {
    const modeCount = [
      v.newContent !== undefined,
      v.edits !== undefined,
      v.lineEdits !== undefined,
    ].filter(Boolean).length;
    if (modeCount !== 1) {
      ctx.addIssue({
        code: "custom",
        message: "Exactly one of 'newContent', 'edits', or 'lineEdits' must be provided",
      });
    }
    if (!v.expectedPreState.existed && v.newContent === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["newContent"],
        message: "Partial 'edits' or 'lineEdits' require an existing file (expectedPreState.existed=true)",
      });
    }
  });
export type S2BatchFilePatch = z.infer<typeof S2BatchFilePatchSchema>;

const ISO_8601_DATE_OR_TIMESTAMP_RX =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

const S2IsoDateTimeSchema = z
  .string()
  .trim()
  .min(10)
  .max(64)
  .refine(
    (v) => ISO_8601_DATE_OR_TIMESTAMP_RX.test(v) && Number.isFinite(Date.parse(v)),
    "Must be a valid ISO-8601 date or timestamp string",
  );

export const S2DocSearchSourceSchema = z.enum(["files", "notes", "memory", "history"]);
export type S2DocSearchSource = z.infer<typeof S2DocSearchSourceSchema>;

export const S2DocSearchArgsSchema = z
  .object({
    query: z.string().trim().min(1).max(500),
    sources: z.array(S2DocSearchSourceSchema).min(1).max(4).default(["files", "notes", "memory"]),
    limit: z.number().int().min(1).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocSearchLimit).default(15),
    mode: z.enum(["literal", "regex"]).default("literal"),
    ignoreCase: z.boolean().default(true),
    subdir: z.string().trim().min(1).max(1024).optional(),
    glob: z.string().trim().min(1).max(256).optional(),
    contextLines: z.number().int().min(0).max(5).default(0),
    excludeDirs: z.array(z.string().trim().min(1).max(128)).max(32).optional(),
    sinceIso: S2IsoDateTimeSchema.optional(),
    untilIso: S2IsoDateTimeSchema.optional(),
    validAtIso: S2IsoDateTimeSchema.optional(),
    targetRef: z.string().trim().min(2).max(48).optional(),
    conversationId: IdSchema.optional(),
    includeTraces: z.boolean().optional(),
    excludeSuperseded: z.boolean().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.sinceIso !== undefined && v.untilIso !== undefined && Date.parse(v.sinceIso) > Date.parse(v.untilIso)) {
      ctx.addIssue({ code: "custom", path: ["untilIso"], message: "untilIso must be >= sinceIso" });
    }
  });
export type S2DocSearchArgs = z.infer<typeof S2DocSearchArgsSchema>;

const S2_CONTRACT_UTF8_ENCODER = new TextEncoder();

export const S2SandboxComputeArgsSchema = z
  .object({
    language: z
      .enum(["node", "python", "python3"])
      .default("node")
      .transform((v): "node" | "python" => (v === "python3" ? "python" : v)),
    code: z.string().min(1).max(64_000),
    stdin: z
      .string()
      .refine(
        (v) => S2_CONTRACT_UTF8_ENCODER.encode(v).byteLength <= S2_HARD_KERNEL_CEILINGS.absoluteMaxSandboxStdinBytes,
        `stdin exceeds maximum ${S2_HARD_KERNEL_CEILINGS.absoluteMaxSandboxStdinBytes} UTF-8 bytes`,
      )
      .optional(),
    timeoutMs: z.number().int().min(100).max(S2_HARD_KERNEL_CEILINGS.absoluteMaxSandboxTimeoutMs).default(8_000),
    mountWorkspaceReadOnly: z.boolean().optional(),
  })
  .strict();
export type S2SandboxComputeArgs = z.infer<typeof S2SandboxComputeArgsSchema>;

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
    proposeDirectoryGrant: z.boolean().optional(),
    requestedTerm: WorkspaceGrantRequestedTermSchema.optional(),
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

export const S2AuthorizationModeSchema = z.enum(["legacy_trust_cell", "explicit_default_b"]);
export type S2AuthorizationMode = z.infer<typeof S2AuthorizationModeSchema>;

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
    authorizationMode: S2AuthorizationModeSchema.optional(),
    explicitOnceEligible: z.boolean().optional(),
    grantId: IdSchema.nullable().optional(),
    grantVersion: z.number().int().min(1).nullable().optional(),
    grantProposal: WorkspaceGrantProposalSchema.nullable().optional(),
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
    staleReason: z.string().trim().min(1).max(500).nullable().optional(),
    explicitOnceEligible: z.boolean().optional(),
    grantId: IdSchema.nullable().optional(),
    grantVersion: z.number().int().min(1).nullable().optional(),
    grantProposal: WorkspaceGrantProposalSchema.nullable().optional(),
    grantRevokeProposal: WorkspaceGrantRevokeProposalSchema.nullable().optional(),
    approvalHorizon: ApprovalTimeHorizonSchema.nullable().optional(),
    targetMountRoot: WorkspaceGrantMountRootSchema.nullable().optional(),
    ownership: BatchCoEditOwnershipSchema,
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.grantProposal != null && v.grantRevokeProposal != null) {
      ctx.addIssue({
        code: "custom",
        path: ["grantRevokeProposal"],
        message: "grantProposal and grantRevokeProposal are mutually exclusive",
      });
    }
    if (v.grantRevokeProposal != null && (v.kind !== "confirmation" || v.batchId !== null)) {
      ctx.addIssue({
        code: "custom",
        path: ["grantRevokeProposal"],
        message: "grantRevokeProposal is only valid on confirmation fibers with batchId === null",
      });
    }
    if (v.approvalHorizon != null && v.grantProposal != null) {
      validateApprovalHorizonWithGrantTerm(v.approvalHorizon, v.grantProposal.term, ctx, ["approvalHorizon"]);
    }
  });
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
    noteId: IdSchema.optional(),
    noteRevision: z.number().int().min(1).optional(),
  })
  .strict();
export type S2ToolCallTrace = z.infer<typeof S2ToolCallTraceSchema>;

export const S2TouchedNoteSourceSchema = z.enum(["note_create", "note_patch_blocks", "batch_coedit"]);
export type S2TouchedNoteSource = z.infer<typeof S2TouchedNoteSourceSchema>;

export const S2TouchedNoteRefSchema = z
  .object({
    noteId: IdSchema,
    title: z.string().trim().min(1).max(300).optional(),
    spaceId: SpaceIdSchema.optional(),
    spaceName: z.string().trim().min(1).max(200).optional(),
    revision: z.number().int().min(1).optional(),
    source: S2TouchedNoteSourceSchema,
  })
  .strict();
export type S2TouchedNoteRef = z.infer<typeof S2TouchedNoteRefSchema>;

export const S2_TAINT_CONFIDENTIALITY_LEVELS = ["public", "space_private"] as const;
export const S2TaintConfidentialitySchema = z.enum(S2_TAINT_CONFIDENTIALITY_LEVELS);
export type S2TaintConfidentiality = z.infer<typeof S2TaintConfidentialitySchema>;

export const S2_TAINT_INTEGRITY_LEVELS = ["trusted", "external_untrusted"] as const;
export const S2TaintIntegritySchema = z.enum(S2_TAINT_INTEGRITY_LEVELS);
export type S2TaintIntegrity = z.infer<typeof S2TaintIntegritySchema>;

/**
 * Ring-1.5 2D orthogonal taint lattice state (`B-02`):
 * cleanly represents simultaneous `space_private` + `external_untrusted` superposition while
 * preserving frozen Ring-1 two-state `pcTaint` (`L_public` | `L_secret`).
 */
export const S2TaintStateSchema = z
  .object({
    confidentiality: S2TaintConfidentialitySchema,
    integrity: S2TaintIntegritySchema,
    sources: z.array(z.string().trim().min(1).max(256)).max(128).default([]),
  })
  .strict();
export type S2TaintState = z.infer<typeof S2TaintStateSchema>;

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
    s2TaintState: S2TaintStateSchema.optional(),
    remainingFuel: z.number().int().nonnegative(),
    promptBundleHash: Sha256HexSchema.optional(),
    policyHash: Sha256HexSchema.optional(),
    retriesExecuted: z.number().int().nonnegative().optional(),
    overflowRecoveries: z.number().int().nonnegative().optional(),
    l2CompactionsTriggered: z.number().int().nonnegative().optional(),
    steeringDeliveredCount: z.number().int().nonnegative().optional(),
    followUpsDeliveredCount: z.number().int().nonnegative().optional(),
    thinkingDurationMs: z.number().int().nonnegative().optional(),
  })
  .strict();
export type S2ExecutionTrace = z.infer<typeof S2ExecutionTraceSchema>;

export const S2_CONTROL_MESSAGE_MAX_BYTES = 32 * 1024;

export const S2ControlMessageTextSchema = z
  .string()
  .trim()
  .min(1)
  .max(S2_CONTROL_MESSAGE_MAX_BYTES)
  .refine(
    (s) => S2_CONTRACT_UTF8_ENCODER.encode(s).byteLength <= S2_CONTROL_MESSAGE_MAX_BYTES,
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
    thinking: z.string().optional(),
    thinkingSignature: z.string().optional(),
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
    taskId: z.string().trim().min(1).max(128).nullable().optional(),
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
    maxCostUsdPerOp: z.number().finite().nonnegative().max(EXPLICIT_TURN_SPEND_CAP_MAX_USD).optional(),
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

export const WorkQueueRunKindSchema = z.enum(["chat", "subagent", "collaboration"]);
export type WorkQueueRunKind = z.infer<typeof WorkQueueRunKindSchema>;

export const WorkQueueActiveRunStatusSchema = z.enum(["running", "queued", "waiting_confirmation"]);
export type WorkQueueActiveRunStatus = z.infer<typeof WorkQueueActiveRunStatusSchema>;

export const WorkQueueActiveRunItemSchema = z
  .object({
    id: IdSchema,
    kind: WorkQueueRunKindSchema,
    title: z.string().max(400),
    status: WorkQueueActiveRunStatusSchema,
    startedAtMs: NonNegativeEpochMsSchema,
    spaceId: SpaceIdSchema,
    spaceName: z.string().max(200),
    agentLabel: z.string().max(160),
    detail: z.string().max(500),
  })
  .strict();
export type WorkQueueActiveRunItem = z.infer<typeof WorkQueueActiveRunItemSchema>;

export const WorkQueuePendingConfirmationItemSchema = z
  .object({
    id: IdSchema,
    label: z.string().max(500),
    spaceId: SpaceIdSchema,
    spaceName: z.string().max(200),
    createdAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type WorkQueuePendingConfirmationItem = z.infer<typeof WorkQueuePendingConfirmationItemSchema>;

export const WorkQueueCompletedItemSchema = z
  .object({
    id: IdSchema,
    kind: WorkQueueRunKindSchema,
    title: z.string().max(400),
    status: z.string().trim().min(1).max(64),
    completedAtMs: NonNegativeEpochMsSchema,
    spaceId: SpaceIdSchema,
    spaceName: z.string().max(200),
    agentLabel: z.string().max(160),
    detail: z.string().max(500),
  })
  .strict();
export type WorkQueueCompletedItem = z.infer<typeof WorkQueueCompletedItemSchema>;

export const WorkQueueResponseSchema = z
  .object({
    activeRuns: z.array(WorkQueueActiveRunItemSchema),
    pendingConfirmations: z.array(WorkQueuePendingConfirmationItemSchema),
    recentCompleted: z.array(WorkQueueCompletedItemSchema).max(10),
  })
  .strict();
export type WorkQueueResponse = z.infer<typeof WorkQueueResponseSchema>;
