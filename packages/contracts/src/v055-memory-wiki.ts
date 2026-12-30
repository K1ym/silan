import { z } from "zod";
import { MemoryLayerSchema, MemoryScopeSchema } from "./cognition.ts";
import {
  CompartmentIdSchema,
  IdSchema,
  NonNegativeEpochMsSchema,
  ProvenanceTierSchema,
  SafeNameSchema,
  ShortHashSchema,
  SpaceIdSchema,
} from "./common.ts";
import { CommitmentDirectionSchema, CommitmentStatusSchema } from "./domain.ts";
import { NoteDocumentSchema } from "./v03-cognition.ts";
import { MemoryCallerModeSchema } from "./v04-bots.ts";
import { GatewayApiFormatSchema } from "./v04-web-live.ts";

export * from "./v055-memory-wiki-ports.ts";

// ============================================================================
// Silan v0.5.5-W2 (M2-W1): Memory 2.0 × Personal Wiki × Multi-Space Mounts
// ============================================================================

export const PERSONAL_KNOWLEDGE_SPACE_ID = "personal" as const;
export const PERSONAL_KNOWLEDGE_COMPARTMENT_ID = "cmp_personal" as const;
export const DAILY_COMPARTMENT_ID = "cmp_daily" as const;
export const WIKI_COMPILED_SOURCE_REF_PREFIX = "wiki:compiled:" as const;
export const COMMITMENT_DIRECTION_LABELS = { owed_by_me: "我来跟进", owed_to_me: "对方跟进" } as const;

export const DailyDateKeySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD")
  .refine((s) => {
    const y = Number(s.slice(0, 4));
    const m = Number(s.slice(5, 7));
    const d = Number(s.slice(8, 10));
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }, "Invalid calendar date");
export type DailyDateKey = z.infer<typeof DailyDateKeySchema>;
export const DailyMonthKeySchema = z
  .string()
  .regex(/^\d{4}-\d{2}$/, "Expected YYYY-MM")
  .refine((s) => {
    const m = Number(s.slice(5, 7));
    return m >= 1 && m <= 12;
  }, "Invalid calendar month");
export type DailyMonthKey = z.infer<typeof DailyMonthKeySchema>;

// --- M2-A: Vector Index & 4-Route RRF Hybrid Recall ---

export const VECTOR_ENTITY_KINDS = ["memory", "note_section", "wiki_page", "clip", "deliberation"] as const;
export const VectorEntityKindSchema = z.enum(VECTOR_ENTITY_KINDS);
export type VectorEntityKind = z.infer<typeof VectorEntityKindSchema>;

export const VECTOR_QUANT_KINDS = ["int8", "float32"] as const;
export const VectorQuantKindSchema = z.enum(VECTOR_QUANT_KINDS);
export type VectorQuantKind = z.infer<typeof VectorQuantKindSchema>;

export const RETRIEVAL_MODES = ["hybrid", "lexical_only"] as const;
export const RetrievalModeSchema = z.enum(RETRIEVAL_MODES);
export type RetrievalMode = z.infer<typeof RetrievalModeSchema>;

export const MemoryEmbeddingMetaSchema = z.object({
  entityKind: VectorEntityKindSchema,
  entityId: IdSchema,
  compartmentId: CompartmentIdSchema,
  spaceId: SpaceIdSchema.nullable(),
  scope: MemoryScopeSchema.default("space"),
  botId: IdSchema.nullable().default(null),
  modelId: z.string().trim().min(1).max(160),
  dims: z.number().int().min(1).max(4096),
  quantKind: VectorQuantKindSchema.default("int8"),
  normScale: z.number().finite().nonnegative(),
  contentHash: ShortHashSchema,
  updatedAtMs: NonNegativeEpochMsSchema,
}).strict();
export type MemoryEmbeddingMeta = z.infer<typeof MemoryEmbeddingMetaSchema>;

export const HybridMemorySearchInputSchema = z.object({
  query: z.string().trim().min(1).max(500),
  queryVector: z.array(z.number().finite()).min(1).max(4096).optional(),
  modelId: z.string().trim().min(1).max(160).optional(),
  spaceId: SpaceIdSchema.nullable().optional(),
  conversationId: IdSchema.nullable().optional(),
  botId: IdSchema.nullable().optional(),
  callerMode: MemoryCallerModeSchema.optional(),
  allowCrossSpace: z.boolean().default(false),
  includeArchived: z.boolean().default(false),
  targetSpaceIds: z.array(SpaceIdSchema).max(32).optional(),
  limit: z.number().int().min(1).max(100).default(20),
  layers: z.array(MemoryLayerSchema).max(3).optional(),
  scopes: z.array(MemoryScopeSchema).max(5).optional(),
  validAtMs: NonNegativeEpochMsSchema.optional(),
  targetRef: z.string().trim().min(2).max(48).optional(),
  rrfK: z.number().int().min(1).max(500).default(60),
  expandLinks: z.boolean().default(true),
}).strict();
export type HybridMemorySearchInput = z.infer<typeof HybridMemorySearchInputSchema>;

export const HybridMemorySearchHitSchema = z.object({
  memoryId: IdSchema,
  compartmentId: CompartmentIdSchema,
  spaceId: SpaceIdSchema.nullable(),
  scope: MemoryScopeSchema,
  layer: MemoryLayerSchema,
  title: z.string(),
  content: z.string(),
  provenance: ProvenanceTierSchema,
  evidenceQuote: z.string(),
  sourceRef: z.string().optional(),
  pinned: z.boolean(),
  confidence: z.number().min(0).max(1),
  decayScore: z.number().min(0).max(1),
  tags: z.array(z.string()),
  recordedAtMs: NonNegativeEpochMsSchema,
  rrfScore: z.number().finite().nonnegative(),
  lexicalRank: z.number().int().positive().nullable(),
  vectorRank: z.number().int().positive().nullable(),
  vectorSimilarity: z.number().finite().nullable(),
  linkRank: z.number().int().positive().nullable(),
  decayFactor: z.number().finite().nonnegative(),
  provenanceBoost: z.number().finite().positive(),
  matchSources: z.array(z.enum(["lexical", "vector", "link"])).min(1),
}).strict();
export type HybridMemorySearchHit = z.infer<typeof HybridMemorySearchHitSchema>;

export const HybridMemorySearchResultSchema = z.object({
  retrievalMode: RetrievalModeSchema,
  rrfK: z.number().int().positive(),
  modelId: z.string().nullable(),
  latencyMs: z.number().finite().nonnegative(),
  hits: z.array(HybridMemorySearchHitSchema),
}).strict();
export type HybridMemorySearchResult = z.infer<typeof HybridMemorySearchResultSchema>;

// --- M2-B: Multi-Space Note Mounts, Today Daily Notes, Surface Block & Wiki Links ---

export const NOTE_OWNERSHIP_MODES = ["space_exclusive", "personal_mountable", "shared_snapshot"] as const;
export const NoteOwnershipModeSchema = z.enum(NOTE_OWNERSHIP_MODES);
export type NoteOwnershipMode = z.infer<typeof NoteOwnershipModeSchema>;

export const NOTE_PAGE_KINDS = ["standard", "daily", "wiki"] as const;
export const NotePageKindSchema = z.enum(NOTE_PAGE_KINDS);
export type NotePageKind = z.infer<typeof NotePageKindSchema>;

export const WIKI_PAGE_STATUSES = ["seed", "growing", "evergreen", "active", "archived"] as const;
export const WikiPageStatusSchema = z.enum(WIKI_PAGE_STATUSES);
export type WikiPageStatus = z.infer<typeof WikiPageStatusSchema>;

export const NOTE_MOUNT_SCOPES = ["page", "block"] as const;
export const NoteMountScopeSchema = z.enum(NOTE_MOUNT_SCOPES);
export type NoteMountScope = z.infer<typeof NoteMountScopeSchema>;

/** Domain-neutral validated payload for `kind: "surface"` note blocks. */
export const SurfaceBlockPayloadSchema = z.object({
  version: z.literal(1),
  surfaceId: IdSchema,
  surfaceKind: z.string().trim().regex(/^[a-z][a-z0-9_.-]{1,63}$/, "surfaceKind must be a lowercase validated identifier"),
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().max(500).optional(),
  fallbackMarkdown: z.string().min(1).max(32_000),
  data: z.record(z.string(), z.unknown()).optional(),
}).strict();
export type SurfaceBlockPayload = z.infer<typeof SurfaceBlockPayloadSchema>;

export const NoteSpaceMountSchema = z.object({
  noteId: IdSchema,
  spaceId: SpaceIdSchema,
  spaceCompartmentId: CompartmentIdSchema,
  mountScope: NoteMountScopeSchema.default("page"),
  blockId: z.string().max(128).default(""),
  mountedBy: IdSchema,
  mountedAtMs: NonNegativeEpochMsSchema,
}).strict();
export type NoteSpaceMount = z.infer<typeof NoteSpaceMountSchema>;

export const NoteMountTargetInputSchema = z.object({
  spaceId: SpaceIdSchema,
  mountScope: NoteMountScopeSchema.default("page"),
  blockId: IdSchema.optional(),
}).strict();
export type NoteMountTargetInput = z.infer<typeof NoteMountTargetInputSchema>;

export const ReplaceNoteMountsInputSchema = z.object({
  mounts: z.array(NoteMountTargetInputSchema).max(32).optional(),
  sharedSnapshotTargetSpaceId: SpaceIdSchema.optional(),
  confirmSharedSnapshot: z.boolean().optional(),
}).strict();
export type ReplaceNoteMountsInput = z.infer<typeof ReplaceNoteMountsInputSchema>;

export const MountRecommendationSchema = z.object({
  spaceId: SpaceIdSchema,
  spaceName: z.string().trim().min(1).max(200),
  score: z.number().finite().nonnegative(),
  reason: z.string().trim().min(1).max(300),
  matchedTerms: z.array(z.string().trim().min(1).max(64)).max(12),
  alreadyMounted: z.boolean(),
}).strict();
export type MountRecommendation = z.infer<typeof MountRecommendationSchema>;

export const NoteWikiLinkSchema = z.object({
  id: IdSchema,
  srcNoteId: IdSchema,
  srcBlockId: IdSchema,
  srcCompartmentId: CompartmentIdSchema,
  rawTarget: z.string().trim().min(1).max(300),
  normalizedTarget: z.string().trim().min(1).max(300),
  targetHeading: z.string().trim().max(200).nullable(),
  displayAlias: z.string().trim().max(200).nullable(),
  relationKind: z.string().trim().min(1).max(64).default("references"),
  dstNoteId: IdSchema.nullable(),
  dstCompartmentId: CompartmentIdSchema.nullable(),
  resolved: z.boolean(),
  updatedAtMs: NonNegativeEpochMsSchema,
}).strict();
export type NoteWikiLink = z.infer<typeof NoteWikiLinkSchema>;

export const NoteBacklinkSummarySchema = z.object({
  noteId: IdSchema,
  incoming: z.array(NoteWikiLinkSchema),
  outgoing: z.array(NoteWikiLinkSchema),
  unresolvedTargets: z.array(z.string()),
}).strict();
export type NoteBacklinkSummary = z.infer<typeof NoteBacklinkSummarySchema>;

export const DailyNoteMonthDayIndexSchema = z.object({
  date: DailyDateKeySchema,
  noteId: IdSchema,
  hasNote: z.boolean(),
  blockCount: z.number().int().nonnegative(),
}).strict();
export type DailyNoteMonthDayIndex = z.infer<typeof DailyNoteMonthDayIndexSchema>;

export const DailyCalendarDaySummarySchema = z.object({
  date: DailyDateKeySchema,
  noteId: IdSchema.nullable(),
  hasNote: z.boolean(),
  blockCount: z.number().int().nonnegative(),
  memoryCount: z.number().int().nonnegative(),
  wikiUpdateCount: z.number().int().nonnegative(),
  followupCount: z.number().int().nonnegative(),
}).strict();
export type DailyCalendarDaySummary = z.infer<typeof DailyCalendarDaySummarySchema>;

export const DailyCalendarMonthSummarySchema = z.object({
  month: DailyMonthKeySchema,
  days: z.array(DailyCalendarDaySummarySchema),
}).strict();
export type DailyCalendarMonthSummary = z.infer<typeof DailyCalendarMonthSummarySchema>;

export const DailyFollowupItemSchema = z.object({
  id: IdSchema,
  spaceId: SpaceIdSchema,
  title: z.string().trim().min(1).max(240),
  direction: CommitmentDirectionSchema,
  directionLabel: z.enum(["我来跟进", "对方跟进"]),
  status: CommitmentStatusSchema,
  dueAtMs: NonNegativeEpochMsSchema.nullable().optional(),
}).strict();
export type DailyFollowupItem = z.infer<typeof DailyFollowupItemSchema>;

export const DailySnapshotSchema = z.object({
  date: DailyDateKeySchema,
  note: NoteDocumentSchema.nullable(),
  distilledMemories: z.array(z.object({
    id: IdSchema,
    title: z.string(),
    content: z.string(),
    provenance: ProvenanceTierSchema,
    sourceRef: z.string().optional(),
    recordedAtMs: NonNegativeEpochMsSchema,
  }).strict()),
  wikiUpdates: z.array(z.object({
    batchId: IdSchema,
    createdNoteIds: z.array(IdSchema),
    updatedNoteIds: z.array(IdSchema),
    receiptSummary: z.string(),
    createdAtMs: NonNegativeEpochMsSchema,
  }).strict()),
  followups: z.object({
    owedByMe: z.array(DailyFollowupItemSchema),
    owedToMe: z.array(DailyFollowupItemSchema),
  }).strict(),
  lastCompileReceipt: z.object({
    batchId: IdSchema,
    receiptSummary: z.string(),
    createdAtMs: NonNegativeEpochMsSchema,
  }).strict().nullable(),
}).strict();
export type DailySnapshot = z.infer<typeof DailySnapshotSchema>;

export const WikiLintIssueSchema = z.object({
  kind: z.enum(["unresolved_link", "orphan_page", "broken_source_ref"]),
  noteId: IdSchema,
  noteTitle: z.string(),
  detail: z.string().trim().min(1).max(400),
  target: z.string().trim().min(1).max(300).optional(),
}).strict();
export type WikiLintIssue = z.infer<typeof WikiLintIssueSchema>;

export const WikiLintReportSchema = z.object({
  scannedPages: z.number().int().nonnegative(),
  totalLinks: z.number().int().nonnegative(),
  unresolvedCount: z.number().int().nonnegative(),
  orphanCount: z.number().int().nonnegative(),
  brokenSourceRefCount: z.number().int().nonnegative(),
  issues: z.array(WikiLintIssueSchema),
}).strict();
export type WikiLintReport = z.infer<typeof WikiLintReportSchema>;

// --- M2-C: Built-in Model Capability Catalog & Gateway Embedding Auto-Detection ---

export const MODEL_CAPABILITY_TYPES = ["chat", "embedding", "rerank", "asr"] as const;
export const ModelCapabilityTypeSchema = z.enum(MODEL_CAPABILITY_TYPES);
export type ModelCapabilityType = z.infer<typeof ModelCapabilityTypeSchema>;

export const MODEL_QUALITY_TIERS = ["flagship", "strong", "balanced", "fast", "local"] as const;
export const ModelQualityTierSchema = z.enum(MODEL_QUALITY_TIERS);
export type ModelQualityTier = z.infer<typeof ModelQualityTierSchema>;

export const ModelCatalogEntrySchema = z.object({
  id: z.string().trim().min(1).max(160),
  providerFamily: z.string().trim().min(1).max(64),
  modelType: ModelCapabilityTypeSchema,
  displayName: z.string().trim().min(1).max(160),
  aliases: z.array(z.string().trim().min(1).max(160)).max(32).default([]),
  matchPatterns: z.array(z.string().trim().min(1).max(160)).max(16).default([]),
  contextWindow: z.number().int().min(128).max(10_000_000),
  defaultDims: z.number().int().min(1).max(8192).optional(),
  supportsMrl: z.boolean().default(false),
  recommendedDims: z.number().int().min(1).max(4096).optional(),
  pricePerMillionInputUsd: z.number().finite().nonnegative(),
  pricePerMillionOutputUsd: z.number().finite().nonnegative().optional(),
  zhRetrievalTier: z.enum(["sota", "strong", "good", "basic"]).optional(),
  multilingualTier: z.enum(["sota", "strong", "good", "basic"]).optional(),
  qualityTier: ModelQualityTierSchema,
  localOnly: z.boolean().default(false),
  notes: z.string().trim().max(300).optional(),
}).strict();
export type ModelCatalogEntry = z.infer<typeof ModelCatalogEntrySchema>;

export const ModelCatalogDocumentSchema = z.object({
  version: z.number().int().min(1),
  updatedAt: DailyDateKeySchema,
  entries: z.array(ModelCatalogEntrySchema).min(1).max(512),
}).strict();
export type ModelCatalogDocument = z.infer<typeof ModelCatalogDocumentSchema>;

export const DetectedEmbeddingCandidateSchema = z.object({
  gatewayModelId: z.string().trim().min(1).max(160),
  matchedCatalogId: z.string().trim().min(1).max(160).nullable(),
  matchedBy: z.enum(["exact", "alias", "pattern", "heuristic"]),
  displayName: z.string().trim().min(1).max(160),
  providerFamily: z.string().trim().min(1).max(64),
  defaultDims: z.number().int().min(1).max(8192).nullable(),
  recommendedDims: z.number().int().min(1).max(4096),
  supportsMrl: z.boolean(),
  pricePerMillionInputUsd: z.number().finite().nonnegative().nullable(),
  zhRetrievalTier: z.enum(["sota", "strong", "good", "basic", "unknown"]),
  recommendedScore: z.number().finite(),
  recommendedRank: z.number().int().positive(),
  reason: z.string().trim().min(1).max(300),
}).strict();
export type DetectedEmbeddingCandidate = z.infer<typeof DetectedEmbeddingCandidateSchema>;

export const DetectEmbeddingsInputSchema = z.object({
  baseUrl: z.string().trim().min(1).max(2048),
  apiFormat: GatewayApiFormatSchema.default("openai-completions"),
  apiKey: z.string().trim().min(1).max(1024).optional(),
  secretName: SafeNameSchema.optional(),
  providerId: z.string().trim().min(1).max(64).optional(),
  probeUnknownDims: z.boolean().default(false),
}).strict();
export type DetectEmbeddingsInput = z.infer<typeof DetectEmbeddingsInputSchema>;

export const DetectEmbeddingsResultSchema = z.object({
  retrievalMode: RetrievalModeSchema,
  recommended: DetectedEmbeddingCandidateSchema.nullable(),
  candidates: z.array(DetectedEmbeddingCandidateSchema),
  totalGatewayModels: z.number().int().nonnegative(),
  fetchedAtMs: NonNegativeEpochMsSchema,
}).strict();
export type DetectEmbeddingsResult = z.infer<typeof DetectEmbeddingsResultSchema>;

export const EmbeddingBatchResultSchema = z.object({
  retrievalMode: RetrievalModeSchema,
  modelId: z.string().nullable(),
  dims: z.number().int().nonnegative(),
  quantKind: VectorQuantKindSchema,
  vectors: z.array(z.object({
    textIndex: z.number().int().nonnegative(),
    dims: z.number().int().positive(),
    normScale: z.number().finite().nonnegative(),
    int8Base64: z.string(),
  }).strict()),
  usageTokens: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().finite().nonnegative(),
  reason: z.string().trim().max(240).optional(),
}).strict();
export type EmbeddingBatchResult = z.infer<typeof EmbeddingBatchResultSchema>;

// --- M2-D: MemCell Distiller & Sleep-Time Personal Wiki Compiler ---

export const MEMCELL_SOURCE_KINDS = [
  "chat_turn",
  "daily_note",
  "web_clip",
  "audio_memo",
  "ime_event",
  "mounted_file",
] as const;
export const MemCellSourceKindSchema = z.enum(MEMCELL_SOURCE_KINDS);
export type MemCellSourceKind = z.infer<typeof MemCellSourceKindSchema>;

export const MemCellSourceItemSchema = z.object({
  sourceKind: MemCellSourceKindSchema,
  sourceId: IdSchema,
  compartmentId: CompartmentIdSchema,
  spaceId: SpaceIdSchema.nullable().optional(),
  conversationId: IdSchema.nullable().optional(),
  title: z.string().trim().max(200).optional(),
  text: z.string().min(1).max(64_000),
  createdAtMs: NonNegativeEpochMsSchema.optional(),
  tags: z.array(z.string().trim().min(1).max(64)).max(16).optional(),
}).strict();
export type MemCellSourceItem = z.infer<typeof MemCellSourceItemSchema>;

export const MemCellDistillInputSchema = z.object({
  items: z.array(MemCellSourceItemSchema).min(1).max(100),
  spaceId: SpaceIdSchema.nullable().optional(),
  compartmentId: CompartmentIdSchema.optional(),
  maxItems: z.number().int().min(1).max(100).default(50),
}).strict();
export type MemCellDistillInput = z.infer<typeof MemCellDistillInputSchema>;

export const MemCellDistillResultSchema = z.object({
  processedItems: z.number().int().nonnegative(),
  createdMemoryIds: z.array(IdSchema),
  deduplicatedCount: z.number().int().nonnegative(),
  skippedLowEntropyCount: z.number().int().nonnegative(),
  skippedSecretCount: z.number().int().nonnegative(),
  skippedSuppressedCount: z.number().int().nonnegative(),
  conflictCandidateIds: z.array(IdSchema),
  proposedCommitments: z.array(z.object({
    id: IdSchema,
    title: z.string(),
    direction: CommitmentDirectionSchema,
    directionLabel: z.enum(["我来跟进", "对方跟进"]),
    status: z.literal("proposed"),
    spaceId: SpaceIdSchema,
  }).strict()),
}).strict();
export type MemCellDistillResult = z.infer<typeof MemCellDistillResultSchema>;

export const WikiCompileInputSchema = z.object({
  spaceId: SpaceIdSchema.optional(),
  compartmentId: CompartmentIdSchema.optional(),
  dailyBudgetUsd: z.number().finite().positive().max(1000).optional(),
  maxItems: z.number().int().min(1).max(100).default(50),
  targetDate: DailyDateKeySchema.optional(),
  autoTriggered: z.boolean().default(true),
}).strict();
export type WikiCompileInput = z.infer<typeof WikiCompileInputSchema>;

export const WikiCompileBatchSummarySchema = z.object({
  batchId: IdSchema,
  compartmentId: CompartmentIdSchema,
  dayKey: DailyDateKeySchema,
  status: z.enum(["applied", "undone"]),
  createdNoteIds: z.array(IdSchema),
  updatedNoteIds: z.array(IdSchema),
  createdMarginNoteIds: z.array(IdSchema),
  touchedHumanBlocks: z.literal(0),
  estimatedCostUsd: z.number().finite().nonnegative(),
  dailyBudgetCapUsd: z.number().finite().nonnegative(),
  stoppedReason: z.enum(["completed", "budget_cap", "item_cap", "nothing_to_compile"]),
  receiptSummary: z.string().max(600),
  createdAtMs: NonNegativeEpochMsSchema,
  undoneAtMs: NonNegativeEpochMsSchema.nullable(),
}).strict();
export type WikiCompileBatchSummary = z.infer<typeof WikiCompileBatchSummarySchema>;

export const WikiCompileResultSchema = z.object({
  batch: WikiCompileBatchSummarySchema,
  lint: WikiLintReportSchema,
}).strict();
export type WikiCompileResult = z.infer<typeof WikiCompileResultSchema>;

export const WikiUndoResultSchema = z.object({
  batchId: IdSchema,
  status: z.enum(["Restored", "ConflictPreservedUserEdit", "AlreadyUndone"]),
  restoredNoteIds: z.array(IdSchema),
  deletedSeedNoteIds: z.array(IdSchema),
  dismissedMarginNoteIds: z.array(IdSchema),
  conflicts: z.array(z.object({
    noteId: IdSchema,
    expectedRevision: z.number().int().min(1),
    actualRevision: z.number().int().min(1),
  }).strict()),
}).strict();
export type WikiUndoResult = z.infer<typeof WikiUndoResultSchema>;
