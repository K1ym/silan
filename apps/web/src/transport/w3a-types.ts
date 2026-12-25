import type {
  BackgroundCognitionBillingSource,
  BackgroundCognitionBudgetPolicy,
  BackgroundCognitionPromptState,
  BackgroundCognitionRouteMode,
  CommitmentDirection,
  CommitmentPosture,
  CommitmentStatus,
  CommitmentSurfaceReason,
  ConsolidationBatchSummary,
  DailyCalendarDaySummary,
  DailyCalendarMonthSummary,
  DailyDateKey,
  DailyFollowupItem,
  DailyMonthKey,
  DailySnapshot,
  HybridMemorySearchHit,
  HybridMemorySearchResult,
  LedgerCommitment,
  MarginNote,
  MemoryConflictCandidate,
  MemoryEntry,
  MemoryLayer,
  MemoryScope,
  NoteBacklinkSummary,
  NoteBlockKind,
  NoteDocument,
  PlaybookDefinitionV2,
  PreferenceDimension,
  PreferenceSampleSet,
  ReflectionDigest,
  ReflectionWindowKind,
  RetrievalMode,
  SharedSpace,
  SharedSpaceForgetReceipt,
  SharedSpaceMember,
  SharedSpacePrivateDraft,
  SharedSpaceSyncRecord,
  SharedSpaceWithdrawalReceipt,
  Space,
  TensionCard,
  TensionPredicate,
  WikiCompileBatchSummary,
  WikiLintReport,
  WikiPageStatus,
  WikiUndoResult,
  WithdrawSharedSpaceBody,
} from "@silan/contracts";

// ── Today & Commitments ──────────────────────────────────────────────────────

export interface DailyNoteBlockDraftInput {
  readonly id?: string;
  readonly kind: NoteBlockKind;
  readonly headingLevel?: number | null;
  readonly content: string;
  readonly sourceRef?: string;
}

export interface UpsertDailyNoteInput {
  readonly baseRevision?: number;
  readonly title?: string;
  readonly markdown?: string;
  readonly blocks?: readonly DailyNoteBlockDraftInput[];
  readonly tags?: readonly string[];
}

export interface SurfacingCommitmentItemView {
  readonly commitment: LedgerCommitment;
  readonly reason: CommitmentSurfaceReason;
}

export interface CreateCommitmentRequestInput {
  readonly spaceId: string;
  readonly direction: CommitmentDirection;
  readonly posture?: CommitmentPosture;
  readonly status?: CommitmentStatus;
  readonly title: string;
  readonly counterparty?: string;
  readonly description?: string;
  readonly dueAtMs?: number;
  readonly sourceRef?: string;
}

export interface PatchCommitmentRequestInput {
  readonly posture?: CommitmentPosture;
  readonly status?: CommitmentStatus;
  readonly title?: string;
  readonly counterparty?: string | null;
  readonly description?: string | null;
  readonly dueAtMs?: number | null;
  readonly sourceRef?: string | null;
}

// ── Personal Wiki, Margin Notes & Memory 2.0 ────────────────────────────────

export interface WikiCompileResponseView {
  readonly batch: WikiCompileBatchSummary;
  readonly lint: WikiLintReport;
  readonly budgetStatus?: string;
  readonly exemptFromMeteredRatioCap?: boolean;
  readonly reason?: string;
}

export interface HybridRetrievalAvailabilityView {
  readonly retrievalMode: RetrievalMode;
  readonly modelId: string | null;
  readonly availableModelIds: readonly string[];
  readonly vectorCount: number;
  readonly reason: string;
}

export interface BestEmbeddingResolutionView {
  readonly retrievalMode: RetrievalMode;
  readonly modelId: string | null;
  readonly providerMatched: string | null;
  readonly reason: string;
}

export interface MemoryListEntryView extends MemoryEntry {
  readonly lineageId?: string;
  readonly revision?: number;
  readonly isHead?: boolean;
}

export interface PaginatedMemoriesResponseView {
  readonly entries: readonly MemoryListEntryView[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export interface DeleteMemoryResponseView {
  readonly deleted: true;
  readonly lineageId: string;
  readonly deletedRevisions: number;
}

export interface IdleConsolidateResponseView {
  readonly skipped?: boolean;
  readonly status?: string;
  readonly requiresInquiry?: boolean;
  readonly inquiryKind?: "first_enable" | "threshold_reached";
  readonly reason?: string;
  readonly batch?: ConsolidationBatchSummary;
  readonly conflictCandidates?: readonly MemoryConflictCandidate[];
  readonly policy?: BackgroundCognitionBudgetPolicy;
  readonly spend?: BackgroundCognitionSpendSnapshotView;
}

export interface UndoConsolidationResponseView {
  readonly batchId: string;
  readonly restoredEntryIds: readonly string[];
  readonly removedEntryIds: readonly string[];
}

// ── Cognitive Growth: Preferences, Cross-Domain Tensions & Reflection ───────

export interface CreatePreferenceSamplesInput {
  readonly dimension?: PreferenceDimension;
  readonly feedbackText?: string;
  readonly promptContext: string;
  readonly topic?: string;
  readonly corePoint?: string;
  readonly sampleCount?: 2 | 3;
  readonly locale?: "zh" | "en";
}

export interface ChoosePreferenceSampleInput {
  readonly sampleSetId: string;
  readonly chosenSampleId: string;
  readonly userRemark?: string;
  readonly applicableConditions?: readonly string[];
  readonly exclusionBoundaries?: readonly string[];
  readonly explicitPermanentConfirm?: boolean;
  readonly promotionMode?: "trial" | "immediate";
  readonly layer?: "L0" | "L1";
}

export interface RecordPreferenceChoiceResponseView {
  readonly dimension: PreferenceDimension;
  readonly promotionStatus?: string;
  readonly chosenSample: {
    readonly id: string;
    readonly label: string;
    readonly level: string;
  };
  readonly memoryEntry: MemoryListEntryView;
}

export interface PromotePreferenceSampleInput {
  readonly dimension: PreferenceDimension;
  readonly level: string;
  readonly recurrenceCount?: number;
  readonly explicitPermanentConfirm?: boolean;
  readonly applicableConditions?: readonly string[];
  readonly exclusionBoundaries?: readonly string[];
  readonly userRemark?: string;
  readonly evidenceQuote?: string;
  readonly sourceRef?: string;
}

export interface PromotePreferenceSampleResponseView {
  readonly promoted: boolean;
  readonly status: "trial" | "promoted";
  readonly recurrenceCount: number;
  readonly memoryEntry: MemoryListEntryView;
  readonly synthesisRevision?: number;
}

export interface TensionHitView {
  readonly card: TensionCard;
  readonly score: number;
  readonly sharedKeywords: readonly string[];
  readonly crossSpace: boolean;
  readonly sourceDisclosed: boolean;
}

export interface TensionRetrieveResponseView {
  readonly hits: readonly TensionHitView[];
  readonly silent: boolean;
  readonly minScoreApplied: number;
  readonly inferredPredicates: readonly TensionPredicate[];
}

// ── Governance: D3③ Background Budget, Playbook V2 & S2 Policy Rollback ────

export interface BackgroundCognitionSpendSnapshotView {
  readonly dayKey: string;
  readonly monthKey: string;
  readonly dailySpentUsd: number;
  readonly monthlySpentUsd: number;
  readonly dailyMeteredSpentUsd: number;
  readonly monthlyMeteredSpentUsd: number;
}

export interface BackgroundBudgetResponseView {
  readonly policy: BackgroundCognitionBudgetPolicy;
  readonly customized: boolean;
  readonly spend: BackgroundCognitionSpendSnapshotView;
  readonly activeBackgroundTasks?: number;
}

export interface UpdateBackgroundBudgetInput {
  readonly enabled?: boolean;
  readonly paused?: boolean;
  readonly runSchedule?: "idle_auto" | "on_demand_only";
  readonly routeMode?: BackgroundCognitionRouteMode;
  readonly dailyReminderLimitUsd?: number | null;
  readonly monthlyReminderLimitUsd?: number | null;
  readonly exemptMeteredRatioCapForSubscriptionOrLocal?: boolean;
  readonly billingSource?: BackgroundCognitionBillingSource;
  readonly promptState?: BackgroundCognitionPromptState;
  readonly lastThresholdInquiryAtMs?: number | null;
  readonly allowSilentOverThresholdSpend?: false;
  readonly action?: "update" | "confirm_enable" | "pause" | "resume" | "acknowledge_threshold";
}

export interface PlaybookVersionInfoView {
  readonly id: string;
  readonly slug: string;
  readonly version: number;
  readonly status: string;
  readonly name: string;
  readonly isActive: boolean;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly playbook: PlaybookDefinitionV2;
}

export interface PlaybookVersionsResponseView {
  readonly slug: string;
  readonly activeVersion: number;
  readonly versions: readonly PlaybookVersionInfoView[];
}

export interface PlaybookRollbackResponseView {
  readonly slug: string;
  readonly previousVersion: number;
  readonly activeVersion: number;
  readonly playbook: PlaybookDefinitionV2;
  readonly versions: readonly PlaybookVersionInfoView[];
}

export interface S2PolicySnapshotMetaView {
  readonly snapshotId: string;
  readonly policyHash: string;
  readonly savedAtMs: number;
  readonly byteLength: number;
  readonly source: "override" | "default" | "fallback";
}

export interface S2PolicySnapshotsResponseView {
  readonly snapshots: readonly S2PolicySnapshotMetaView[];
  readonly activePolicyHash: string;
  readonly versionSeq: number;
}

export interface S2PolicyRollbackResponseView {
  readonly ok: boolean;
  readonly reloaded: boolean;
  readonly versionSeq: number;
  readonly promptBundleHash: string;
  readonly policyHash: string;
  readonly rolledBackToSnapshotId?: string;
  readonly previousPolicyHash?: string;
  readonly error?: string;
}

// ── Shared Spaces & Collaborations ──────────────────────────────────────────

export interface SharedSpaceSelfIdentityView {
  readonly pubId: string;
  readonly ed25519PubB64?: string;
  readonly x25519PubB64?: string;
}

export interface SharedSpacesFullListResponseView {
  readonly sharedSpaces: readonly SharedSpace[];
  readonly selfIdentity?: SharedSpaceSelfIdentityView;
}

export interface SharedSpaceDetailResponseView {
  readonly sharedSpace: SharedSpace;
  readonly records: readonly SharedSpaceSyncRecord[];
  readonly drafts: readonly SharedSpacePrivateDraft[];
  readonly selfIdentity?: SharedSpaceSelfIdentityView;
}

export interface CreateSharedSpaceRequestInput {
  readonly name: string;
  readonly description?: string;
  readonly displayName?: string;
  readonly maxMembers?: number;
}

export interface SharedSpaceInviteResponseView {
  readonly inviteId: string;
  readonly inviteToken: string;
  readonly expiresAtMs: number;
  readonly spaceId: string;
}

export interface SharedSpaceEvictResponseView {
  readonly sharedSpace: SharedSpace;
  readonly keyEpoch: number;
  readonly evictedWithoutRemoteRecall: readonly string[];
  readonly honestEvictionDisclosure: string;
}

export interface SharedSpaceForgetResponseView {
  readonly receipt: SharedSpaceForgetReceipt;
  readonly shredOutcome: Record<string, unknown>;
}

export interface WithdrawSharedSpaceResponseView {
  readonly receipt: SharedSpaceWithdrawalReceipt;
  readonly sharedSpace: SharedSpace;
}

export interface SpaceCollaborationSummaryItemView {
  readonly run: {
    readonly id: string;
    readonly spaceId: string;
    readonly goal: string;
    readonly status: string;
    readonly currentRound: number;
    readonly maxRounds: number;
    readonly createdAtMs: number;
    readonly updatedAtMs: number;
  };
  readonly participants: ReadonlyArray<{
    readonly botId: string;
    readonly roleLabel: string;
  }>;
  readonly summary: Record<string, unknown>;
}

export type {
  BackgroundCognitionBillingSource,
  BackgroundCognitionBudgetPolicy,
  BackgroundCognitionPromptState,
  BackgroundCognitionRouteMode,
  CommitmentDirection,
  CommitmentPosture,
  CommitmentStatus,
  DailyCalendarDaySummary,
  DailyCalendarMonthSummary,
  DailyDateKey,
  DailyFollowupItem,
  DailyMonthKey,
  DailySnapshot,
  HybridMemorySearchHit,
  HybridMemorySearchResult,
  LedgerCommitment,
  MarginNote,
  MemoryConflictCandidate,
  MemoryEntry,
  MemoryLayer,
  MemoryScope,
  NoteBacklinkSummary,
  NoteDocument,
  PlaybookDefinitionV2,
  PreferenceDimension,
  PreferenceSampleSet,
  ReflectionDigest,
  ReflectionWindowKind,
  RetrievalMode,
  SharedSpace,
  SharedSpaceForgetReceipt,
  SharedSpaceMember,
  SharedSpacePrivateDraft,
  SharedSpaceSyncRecord,
  SharedSpaceWithdrawalReceipt,
  Space,
  TensionCard,
  TensionPredicate,
  WikiCompileBatchSummary,
  WikiLintReport,
  WikiPageStatus,
  WikiUndoResult,
  WithdrawSharedSpaceBody,
};
