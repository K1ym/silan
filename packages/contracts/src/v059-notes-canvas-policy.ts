import { z } from "zod";
import { CompartmentIdSchema, IdSchema, NonNegativeEpochMsSchema, ShortHashSchema, SpaceIdSchema } from "./common.ts";
import {
  NoteBlockAuthorSchema,
  NoteBlockKindSchema,
  NoteBlockSchema,
  NoteDocumentSchema,
} from "./v03-cognition.ts";
import { S2AuthorizationModeSchema } from "./v05-s2.ts";

// ============================================================================
// Silan v0.5.9: Note Revisions Timeline, Cross-Canvas Block Transclusion,
// and Sovereign Execution Policy Settings
// ============================================================================

export const NOTE_REVISION_SOURCE_KINDS = [
  "create",
  "edit",
  "import_markdown",
  "batch_commit",
  "batch_undo",
  "block_transclusion_edit",
  "restore",
  "sync",
] as const;
export const NoteRevisionSourceKindSchema = z.enum(NOTE_REVISION_SOURCE_KINDS);
export type NoteRevisionSourceKind = z.infer<typeof NoteRevisionSourceKindSchema>;

export const NOTE_REVISION_ACTOR_KINDS = ["human", "assistant", "system"] as const;
export const NoteRevisionActorKindSchema = z.enum(NOTE_REVISION_ACTOR_KINDS);
export type NoteRevisionActorKind = z.infer<typeof NoteRevisionActorKindSchema>;

export const NoteRevisionBlockSnapshotSchema = z
  .object({
    id: IdSchema,
    kind: NoteBlockKindSchema,
    headingLevel: z.number().int().min(1).max(6).nullable().default(null),
    content: z.string().max(64_000),
    contentHash: ShortHashSchema,
    author: NoteBlockAuthorSchema,
    actorId: IdSchema,
    sourceRef: z.string().trim().min(1).max(512).optional(),
    blockRevision: z.number().int().min(1),
    createdAtMs: NonNegativeEpochMsSchema.optional(),
    updatedAtMs: NonNegativeEpochMsSchema.optional(),
  })
  .strict();
export type NoteRevisionBlockSnapshot = z.infer<typeof NoteRevisionBlockSnapshotSchema>;

export const NoteRevisionSummarySchema = z
  .object({
    noteId: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema.optional(),
    revision: z.number().int().min(1),
    title: z.string().trim().min(1).max(300),
    author: NoteBlockAuthorSchema,
    actorId: IdSchema,
    actorKind: NoteRevisionActorKindSchema,
    sourceKind: NoteRevisionSourceKindSchema,
    changeSummary: z.string().max(500),
    batchId: IdSchema.nullable().default(null),
    restoredFromRevision: z.number().int().min(1).nullable().default(null),
    blockCount: z.number().int().nonnegative(),
    createdAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type NoteRevisionSummary = z.infer<typeof NoteRevisionSummarySchema>;

export const NoteRevisionSnapshotSchema = NoteRevisionSummarySchema.extend({
  tags: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
  blocks: z.array(NoteRevisionBlockSnapshotSchema).max(2048),
}).strict();
export type NoteRevisionSnapshot = z.infer<typeof NoteRevisionSnapshotSchema>;

export const NoteRevisionAddedBlockDiffSchema = z
  .object({
    blockId: IdSchema,
    position: z.number().int().nonnegative(),
    kind: NoteBlockKindSchema,
    headingLevel: z.number().int().min(1).max(6).nullable(),
    content: z.string().max(64_000),
    author: NoteBlockAuthorSchema,
  })
  .strict();

export const NoteRevisionRemovedBlockDiffSchema = z
  .object({
    blockId: IdSchema,
    previousPosition: z.number().int().nonnegative(),
    kind: NoteBlockKindSchema,
    headingLevel: z.number().int().min(1).max(6).nullable(),
    content: z.string().max(64_000),
    author: NoteBlockAuthorSchema,
  })
  .strict();

export const NoteRevisionModifiedBlockDiffSchema = z
  .object({
    blockId: IdSchema,
    previousPosition: z.number().int().nonnegative(),
    position: z.number().int().nonnegative(),
    previousKind: NoteBlockKindSchema,
    kind: NoteBlockKindSchema,
    previousHeadingLevel: z.number().int().min(1).max(6).nullable(),
    headingLevel: z.number().int().min(1).max(6).nullable(),
    previousContent: z.string().max(64_000),
    content: z.string().max(64_000),
    previousAuthor: NoteBlockAuthorSchema,
    author: NoteBlockAuthorSchema,
  })
  .strict();

export const NoteRevisionMovedBlockDiffSchema = z
  .object({
    blockId: IdSchema,
    fromPosition: z.number().int().nonnegative(),
    toPosition: z.number().int().nonnegative(),
    kind: NoteBlockKindSchema,
    content: z.string().max(64_000),
  })
  .strict();

export const NoteRevisionDiffSchema = z
  .object({
    fromRevision: z.number().int().min(1),
    toRevision: z.number().int().min(1),
    titleChanged: z.boolean(),
    previousTitle: z.string().trim().min(1).max(300).optional(),
    nextTitle: z.string().trim().min(1).max(300).optional(),
    tagsChanged: z.boolean(),
    added: z.array(NoteRevisionAddedBlockDiffSchema),
    removed: z.array(NoteRevisionRemovedBlockDiffSchema),
    modified: z.array(NoteRevisionModifiedBlockDiffSchema),
    moved: z.array(NoteRevisionMovedBlockDiffSchema),
  })
  .strict();
export type NoteRevisionDiff = z.infer<typeof NoteRevisionDiffSchema>;

export const ListNoteRevisionsResponseSchema = z
  .object({
    noteId: IdSchema,
    spaceId: SpaceIdSchema,
    currentRevision: z.number().int().min(1),
    revisions: z.array(NoteRevisionSummarySchema),
    nextBeforeRevision: z.number().int().min(1).nullable(),
    hasMore: z.boolean(),
  })
  .strict();
export type ListNoteRevisionsResponse = z.infer<typeof ListNoteRevisionsResponseSchema>;

export const GetNoteRevisionResponseSchema = z
  .object({
    revision: NoteRevisionSnapshotSchema,
    diff: NoteRevisionDiffSchema.nullable(),
  })
  .strict();
export type GetNoteRevisionResponse = z.infer<typeof GetNoteRevisionResponseSchema>;

export const RestoreNoteRevisionBodySchema = z
  .object({
    baseRevision: z.number().int().min(1),
    changeSummary: z.string().trim().min(1).max(300).optional(),
  })
  .strict();
export type RestoreNoteRevisionBody = z.infer<typeof RestoreNoteRevisionBodySchema>;

export const RestoreNoteRevisionResponseSchema = z
  .object({
    note: NoteDocumentSchema,
    restoredFromRevision: z.number().int().min(1),
    revision: NoteRevisionSummarySchema,
  })
  .strict();
export type RestoreNoteRevisionResponse = z.infer<typeof RestoreNoteRevisionResponseSchema>;

// ============================================================================
// Cross-Canvas Live Block Transclusion
// ============================================================================

export const CANVAS_BLOCK_TRANSCLUSION_STATUSES = [
  "resolved",
  "missing_note",
  "missing_block",
  "access_denied",
] as const;
export const CanvasBlockTransclusionStatusSchema = z.enum(CANVAS_BLOCK_TRANSCLUSION_STATUSES);
export type CanvasBlockTransclusionStatus = z.infer<typeof CanvasBlockTransclusionStatusSchema>;

export const ResolvedCanvasBlockTransclusionSchema = z
  .object({
    nodeId: IdSchema,
    refNoteId: IdSchema,
    refBlockId: IdSchema,
    status: z.literal("resolved"),
    noteSpaceId: SpaceIdSchema,
    noteTitle: z.string().trim().min(1).max(300),
    noteRevision: z.number().int().min(1),
    blockId: IdSchema,
    kind: NoteBlockKindSchema,
    headingLevel: z.number().int().min(1).max(6).nullable(),
    content: z.string().max(64_000),
    contentHash: ShortHashSchema,
    author: NoteBlockAuthorSchema,
    actorId: IdSchema,
    blockRevision: z.number().int().min(1),
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type ResolvedCanvasBlockTransclusion = z.infer<typeof ResolvedCanvasBlockTransclusionSchema>;

export const DegradedCanvasBlockTransclusionSchema = z
  .object({
    nodeId: IdSchema,
    refNoteId: IdSchema,
    refBlockId: IdSchema,
    status: z.enum(["missing_note", "missing_block", "access_denied"]),
  })
  .strict();
export type DegradedCanvasBlockTransclusion = z.infer<typeof DegradedCanvasBlockTransclusionSchema>;

export const CanvasBlockTransclusionSchema = z.discriminatedUnion("status", [
  ResolvedCanvasBlockTransclusionSchema,
  DegradedCanvasBlockTransclusionSchema,
]);
export type CanvasBlockTransclusion = z.infer<typeof CanvasBlockTransclusionSchema>;

export const BlockCanvasReferenceSchema = z
  .object({
    canvasId: IdSchema,
    canvasTitle: z.string().trim().min(1).max(300),
    spaceId: SpaceIdSchema,
    nodeId: IdSchema,
    nodeType: z.enum(["text", "file", "link", "group"]),
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
    nodeRevision: z.number().int().min(1),
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type BlockCanvasReference = z.infer<typeof BlockCanvasReferenceSchema>;

export const ListBlockCanvasReferencesResponseSchema = z
  .object({
    noteId: IdSchema,
    blockId: IdSchema,
    spaceId: SpaceIdSchema,
    references: z.array(BlockCanvasReferenceSchema),
  })
  .strict();
export type ListBlockCanvasReferencesResponse = z.infer<typeof ListBlockCanvasReferencesResponseSchema>;

export const PatchNoteBlockBodySchema = z
  .object({
    baseBlockRevision: z.number().int().min(1).optional(),
    baseNoteRevision: z.number().int().min(1).optional(),
    content: z.string().max(64_000),
    kind: NoteBlockKindSchema.optional(),
    headingLevel: z.number().int().min(1).max(6).nullable().optional(),
    sourceRef: z.string().trim().min(1).max(512).optional(),
    changeSummary: z.string().trim().min(1).max(300).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.baseBlockRevision === undefined && val.baseNoteRevision === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["baseBlockRevision"],
        message: "Provide baseBlockRevision and/or baseNoteRevision for optimistic concurrency control",
      });
    }
  });
export type PatchNoteBlockBody = z.infer<typeof PatchNoteBlockBodySchema>;

export const PatchNoteBlockResponseSchema = z
  .object({
    note: NoteDocumentSchema,
    block: NoteBlockSchema,
    updatedBlockIds: z.array(IdSchema),
    affectedCanvasIds: z.array(IdSchema),
  })
  .strict();
export type PatchNoteBlockResponse = z.infer<typeof PatchNoteBlockResponseSchema>;

// ============================================================================
// Sovereign Execution Policy Settings & Live Health Capabilities
// ============================================================================

export const EXECUTION_POLICY_SOURCES = ["cli_or_env", "persisted_setting", "default"] as const;
export const ExecutionPolicySourceSchema = z.enum(EXECUTION_POLICY_SOURCES);
export type ExecutionPolicySource = z.infer<typeof ExecutionPolicySourceSchema>;

export const ExecutionPolicySettingsSchema = z
  .object({
    authorizationMode: S2AuthorizationModeSchema,
    enableDetachedRuns: z.boolean(),
  })
  .strict();
export type ExecutionPolicySettings = z.infer<typeof ExecutionPolicySettingsSchema>;

export const PersistedExecutionPolicySettingsSchema = z
  .object({
    authorizationMode: S2AuthorizationModeSchema.optional(),
    enableDetachedRuns: z.boolean().optional(),
    updatedAtMs: NonNegativeEpochMsSchema.optional(),
  })
  .strict();
export type PersistedExecutionPolicySettings = z.infer<typeof PersistedExecutionPolicySettingsSchema>;

export const UpdateExecutionPolicyBodySchema = z
  .object({
    authorizationMode: S2AuthorizationModeSchema.optional(),
    enableDetachedRuns: z.boolean().optional(),
  })
  .strict()
  .refine(
    (v) => v.authorizationMode !== undefined || v.enableDetachedRuns !== undefined,
    "Provide at least one of authorizationMode or enableDetachedRuns",
  );
export type UpdateExecutionPolicyBody = z.infer<typeof UpdateExecutionPolicyBodySchema>;

export const ExecutionPolicyFieldSourcesSchema = z
  .object({
    authorizationMode: ExecutionPolicySourceSchema,
    enableDetachedRuns: ExecutionPolicySourceSchema,
  })
  .strict();
export type ExecutionPolicyFieldSources = z.infer<typeof ExecutionPolicyFieldSourcesSchema>;

export const ExecutionPolicyTransitionReceiptSchema = z
  .object({
    authorizationModeChanged: z.boolean(),
    detachedRunsChanged: z.boolean(),
    rolledBackFromDefaultB: z.boolean(),
    revokedGrantCount: z.number().int().nonnegative(),
    revokedGrantIds: z.array(IdSchema),
    authorityEpochBumped: z.boolean(),
    authorityEpoch: z.number().int().min(1),
    staledFiberCount: z.number().int().nonnegative(),
    abortedRunCount: z.number().int().nonnegative(),
    requiresRestart: z.boolean(),
  })
  .strict();
export type ExecutionPolicyTransitionReceipt = z.infer<typeof ExecutionPolicyTransitionReceiptSchema>;

export const ExecutionPolicyStateResponseSchema = z
  .object({
    policy: ExecutionPolicySettingsSchema,
    persisted: PersistedExecutionPolicySettingsSchema.nullable(),
    defaults: ExecutionPolicySettingsSchema,
    source: ExecutionPolicySourceSchema,
    fieldSources: ExecutionPolicyFieldSourcesSchema,
    lockedFields: z
      .object({
        authorizationMode: z.boolean(),
        enableDetachedRuns: z.boolean(),
      })
      .strict(),
    runtime: z
      .object({
        workspaceGrantsSchemaReady: z.boolean(),
        detachedStorageEnabled: z.boolean(),
        outboxSchedulerRunning: z.boolean(),
      })
      .strict(),
    transition: ExecutionPolicyTransitionReceiptSchema.optional(),
  })
  .strict();
export type ExecutionPolicyStateResponse = z.infer<typeof ExecutionPolicyStateResponseSchema>;

export const DaemonHealthCapabilitiesSchema = z
  .object({
    noteRevisions: z.boolean(),
    canvasBlockTransclusion: z.boolean(),
    workspaceGrantsEnabled: z.boolean(),
    detachedStorageEnabled: z.boolean(),
    eventsSse: z.boolean(),
    cloudConnect: z.boolean().optional(),
    cloudConnectLinked: z.boolean().optional(),
  })
  .strict();
export type DaemonHealthCapabilities = z.infer<typeof DaemonHealthCapabilitiesSchema>;
