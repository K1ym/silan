import { z } from "zod";
import { LivingSynthesisSchema, MemoryEntrySchema } from "./cognition.ts";
import { IdSchema, NonNegativeEpochMsSchema, SpaceIdSchema } from "./common.ts";
import { DeliberationSchema, MandateSchema, SpaceSchema } from "./domain.ts";
import { SecretMetadataSchema, SpendBudgetConfigSchema } from "./runtime.ts";
import {
  LedgerCommitmentSchema,
  MarginNoteSchema,
  MemoryConflictCandidateSchema,
  NoteDocumentSchema,
} from "./v03-cognition.ts";
import {
  BotSchema,
  SpaceBotSchema,
  SpeakerAttributionSchema,
  WorkstreamBindingSchema,
} from "./v04-bots.ts";
import { ContractDriftAlertSchema } from "./v04-waveB.ts";
import { RuntimeModelSettingsSchema } from "./v04-web-live.ts";

// ============================================================================
// v0.4 Workspace Bootstrap & On-Demand Space Snapshot Contracts (Domain-Neutral)
// ============================================================================

export const WorkspaceHealthSummarySchema = z
  .object({
    ok: z.boolean(),
    status: z.string().min(1).max(64),
    version: z.string().min(1).max(64),
    chainValid: z.boolean(),
    authorityEpoch: z.number().int().nonnegative(),
    latestCursor: z.number().int().nonnegative(),
    detachedRunsEnabled: z.boolean().optional(),
  })
  .strict();
export type WorkspaceHealthSummary = z.infer<typeof WorkspaceHealthSummarySchema>;

export const WorkspaceSessionSummarySchema = z
  .object({
    authenticated: z.literal(true),
    principal: z.string().min(1).max(256),
    isHuman: z.boolean(),
    spaceId: SpaceIdSchema.nullable(),
  })
  .strict();
export type WorkspaceSessionSummary = z.infer<typeof WorkspaceSessionSummarySchema>;

export const WorkspaceSpaceCountsSchema = z
  .object({
    notes: z.number().int().nonnegative(),
    deliberations: z.number().int().nonnegative(),
    mandates: z.number().int().nonnegative(),
    workstreams: z.number().int().nonnegative(),
    bots: z.number().int().nonnegative(),
    openCommitments: z.number().int().nonnegative(),
    conversations: z.number().int().nonnegative(),
    unackedDriftAlerts: z.number().int().nonnegative(),
  })
  .strict();
export type WorkspaceSpaceCounts = z.infer<typeof WorkspaceSpaceCountsSchema>;

export const WorkspaceSpaceSummarySchema = SpaceSchema.extend({
  counts: WorkspaceSpaceCountsSchema,
  mountedBotIds: z.array(IdSchema),
}).strict();
export type WorkspaceSpaceSummary = z.infer<typeof WorkspaceSpaceSummarySchema>;

export const WorkspaceBotSummarySchema = BotSchema.extend({
  mountedSpaceIds: z.array(SpaceIdSchema),
}).strict();
export type WorkspaceBotSummary = z.infer<typeof WorkspaceBotSummarySchema>;

export const WorkspaceEffectSummarySchema = z
  .object({
    effectId: z.string().min(1),
    spaceId: SpaceIdSchema.nullable(),
    portId: z.string().min(1),
    declaredClass: z.string().min(1),
    effectiveClass: z.string().min(1),
    state: z.string().min(1),
    sinkId: z.string().min(1),
    targetPath: z.string().nullable(),
    preHash: z.string().nullable(),
    postHash: z.string().nullable(),
    authorizeEpoch: z.number().int().nonnegative(),
    execExpiresWallMs: z.number().int().nonnegative(),
    outcomeDetail: z.string().nullable(),
  })
  .strict();
export type WorkspaceEffectSummary = z.infer<typeof WorkspaceEffectSummarySchema>;

export const WorkspaceConversationSummarySchema = z
  .object({
    conversationId: IdSchema,
    turnCount: z.number().int().nonnegative(),
    firstTurnAtMs: NonNegativeEpochMsSchema,
    lastTurnAtMs: NonNegativeEpochMsSchema,
    lastSpeaker: SpeakerAttributionSchema.nullable(),
    lastMode: z.string().nullable(),
    preview: z.string(),
  })
  .strict();
export type WorkspaceConversationSummary = z.infer<typeof WorkspaceConversationSummarySchema>;

export const WorkspaceThreadSummarySchema = WorkspaceConversationSummarySchema.extend({
  scopeKind: z.enum(["space", "bot"]),
  spaceId: SpaceIdSchema.nullable(),
  botId: IdSchema.nullable(),
}).strict();
export type WorkspaceThreadSummary = z.infer<typeof WorkspaceThreadSummarySchema>;

export const WorkspaceSpendSummarySchema = z
  .object({
    utcDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    budget: SpendBudgetConfigSchema,
    dailySpentUsd: z.number().finite().nonnegative(),
    remainingDailyUsd: z.number().finite().nonnegative(),
    totalSpentUsd: z.number().finite().nonnegative(),
  })
  .strict();
export type WorkspaceSpendSummary = z.infer<typeof WorkspaceSpendSummarySchema>;

export const ProjectedMemorySummarySchema = MemoryEntrySchema.extend({
  lineageId: IdSchema,
  revision: z.number().int().positive(),
  isHead: z.boolean(),
  expiresAtMs: NonNegativeEpochMsSchema.nullable(),
  truthRecordId: IdSchema.optional(),
  truthVerified: z.boolean(),
}).strict();
export type ProjectedMemorySummary = z.infer<typeof ProjectedMemorySummarySchema>;

export const SpaceMountEntrySummarySchema = z
  .object({
    name: z.string().min(1),
    path: z.string().min(1),
    kind: z.enum(["file", "directory", "other"]),
    sizeBytes: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type SpaceMountEntrySummary = z.infer<typeof SpaceMountEntrySummarySchema>;

export const SpaceMountSnapshotSchema = z
  .object({
    mountId: z.string().min(1),
    name: z.string().min(1),
    path: z.string().min(1),
    entries: z.array(SpaceMountEntrySummarySchema),
    truncated: z.boolean(),
    error: z.string().optional(),
  })
  .strict();
export type SpaceMountSnapshot = z.infer<typeof SpaceMountSnapshotSchema>;

export const SpaceFilesSnapshotSchema = z
  .object({
    mountedFolders: z.array(z.string()),
    included: z.boolean(),
    available: z.boolean(),
    multiMount: z.boolean(),
    mounts: z.array(SpaceMountSnapshotSchema),
  })
  .strict();
export type SpaceFilesSnapshot = z.infer<typeof SpaceFilesSnapshotSchema>;

export const SpaceBotWithDetailsSchema = SpaceBotSchema.extend({
  bot: BotSchema.nullable(),
}).strict();
export type SpaceBotWithDetails = z.infer<typeof SpaceBotWithDetailsSchema>;

export const SpaceSnapshotCountsSchema = z
  .object({
    notes: z.number().int().nonnegative(),
    memories: z.number().int().nonnegative(),
    deliberations: z.number().int().nonnegative(),
    mandates: z.number().int().nonnegative(),
    commitments: z.number().int().nonnegative(),
    openCommitments: z.number().int().nonnegative(),
    marginNotes: z.number().int().nonnegative(),
    workstreams: z.number().int().nonnegative(),
    unackedDriftAlerts: z.number().int().nonnegative(),
    spaceBots: z.number().int().nonnegative(),
    conversations: z.number().int().nonnegative(),
    secrets: z.number().int().nonnegative(),
  })
  .strict();
export type SpaceSnapshotCounts = z.infer<typeof SpaceSnapshotCountsSchema>;

export const SpaceSnapshotResponseSchema = z
  .object({
    cursor: z.number().int().nonnegative(),
    authorityEpoch: z.number().int().nonnegative(),
    includeArchived: z.boolean(),
    space: SpaceSchema,
    notes: z.array(NoteDocumentSchema),
    files: SpaceFilesSnapshotSchema,
    memories: z
      .object({
        entries: z.array(ProjectedMemorySummarySchema),
        total: z.number().int().nonnegative(),
        limit: z.number().int().positive(),
        offset: z.number().int().nonnegative(),
        hasMore: z.boolean(),
      })
      .strict(),
    synthesis: LivingSynthesisSchema.nullable(),
    deliberations: z.array(DeliberationSchema),
    mandates: z.array(MandateSchema),
    commitments: z.array(LedgerCommitmentSchema),
    marginNotes: z.array(MarginNoteSchema),
    workstreams: z.array(WorkstreamBindingSchema),
    driftAlerts: z.array(ContractDriftAlertSchema),
    spaceBots: z.array(SpaceBotWithDetailsSchema),
    conversations: z.array(WorkspaceConversationSummarySchema),
    secrets: z.array(SecretMetadataSchema),
    counts: SpaceSnapshotCountsSchema,
  })
  .strict();
export type SpaceSnapshotResponse = z.infer<typeof SpaceSnapshotResponseSchema>;

export const WorkspaceBootstrapCountsSchema = z
  .object({
    activeSpaces: z.number().int().nonnegative(),
    archivedSpaces: z.number().int().nonnegative(),
    activeBots: z.number().int().nonnegative(),
    archivedBots: z.number().int().nonnegative(),
    pendingApprovals: z.number().int().nonnegative(),
    openCommitments: z.number().int().nonnegative(),
    overdueCommitments: z.number().int().nonnegative(),
    pendingConflicts: z.number().int().nonnegative(),
    unackedDriftAlerts: z.number().int().nonnegative(),
    activeMarginNotes: z.number().int().nonnegative(),
    activePairedDevices: z.number().int().nonnegative(),
  })
  .strict();
export type WorkspaceBootstrapCounts = z.infer<typeof WorkspaceBootstrapCountsSchema>;

export const WorkspaceBootstrapResponseSchema = z
  .object({
    generatedAtMs: NonNegativeEpochMsSchema,
    includeArchived: z.boolean(),
    cursor: z.number().int().nonnegative(),
    health: WorkspaceHealthSummarySchema,
    session: WorkspaceSessionSummarySchema,
    counts: WorkspaceBootstrapCountsSchema,
    spaces: z.array(WorkspaceSpaceSummarySchema),
    bots: z.array(WorkspaceBotSummarySchema),
    approvals: z
      .object({
        pendingCount: z.number().int().nonnegative(),
        items: z.array(WorkspaceEffectSummarySchema),
      })
      .strict(),
    commitments: z
      .object({
        openCount: z.number().int().nonnegative(),
        overdueCount: z.number().int().nonnegative(),
        dueSoonCount: z.number().int().nonnegative(),
        items: z.array(LedgerCommitmentSchema),
      })
      .strict(),
    notifications: z
      .object({
        pendingConflictCount: z.number().int().nonnegative(),
        unackedDriftAlertCount: z.number().int().nonnegative(),
        activeMarginNoteCount: z.number().int().nonnegative(),
        pendingConflicts: z.array(MemoryConflictCandidateSchema),
        unackedDriftAlerts: z.array(ContractDriftAlertSchema),
      })
      .strict(),
    recentThreads: z.array(WorkspaceThreadSummarySchema),
    spend: WorkspaceSpendSummarySchema,
    modelSettings: z
      .object({
        settings: RuntimeModelSettingsSchema,
        activeDefaultModel: z
          .object({
            provider: z.string().min(1),
            modelId: z.string().min(1),
          })
          .strict()
          .nullable(),
      })
      .strict()
      .nullable(),
    vaultSummary: z
      .object({
        globalSecretCount: z.number().int().nonnegative(),
        activeSecrets: z.array(SecretMetadataSchema),
      })
      .strict(),
    activeSpaceSnapshot: SpaceSnapshotResponseSchema.nullable(),
  })
  .strict();
export type WorkspaceBootstrapResponse = z.infer<typeof WorkspaceBootstrapResponseSchema>;
