import type {
  ApprovalTimeHorizon,
  BatchCoEditManifest,
  CanvasDocument,
  GlobalSearchEntityKind,
  MemoryLayer,
  MemoryScope,
  NoteDocument,
  ParsedSpendBudgetConfig,
  ProjectedMemorySummary,
  S2ResumeResponse,
  SpaceCanvasRefSummary,
  SpaceContentsResponse,
  SpaceNoteRefSummary,
  SpendRecord,
  WorkspaceGrantDecision,
  WorkspaceGrantOutcome,
  WorkspaceGrantProposal,
  WorkspaceGrantRevokeOutcome,
  WorkspaceGrantRevokeProposal,
} from "@silan/contracts";

export interface AuthSessionStatus {
  readonly authenticated: boolean;
  readonly principal?: string;
  readonly isHuman?: boolean;
  readonly spaceId?: string | null;
}

export interface DaemonHealthStatus {
  readonly ok: boolean;
  readonly status: string;
  readonly version: string;
  readonly chainValid: boolean;
  readonly startupPhases?: Readonly<Record<string, unknown>>;
  readonly reconciledCount: number;
  readonly authorizationMode: "legacy_trust_cell" | "explicit_default_b";
  readonly enableDetachedRuns: boolean;
}

export interface SpaceMountRootView {
  readonly snapshotRef: string;
  readonly snapshotIndex?: number;
  readonly name: string;
  readonly duplicateNameOrdinal: number | null;
  readonly browseEndpoint: string | null;
  readonly idStability?: "ephemeral_snapshot_only";
  readonly usableForAuthorization?: false;
}

export interface SpaceMountEntryView {
  readonly name: string;
  readonly relativePath: string;
  readonly kind: "file" | "directory" | "other";
  readonly sizeBytes: number | null;
}

export interface SpaceContentsView {
  readonly source: "contents_api";
  readonly cursor: number;
  readonly authorityEpoch: number;
  readonly mounts: readonly SpaceMountRootView[];
  readonly browseAvailable: boolean;
  readonly unavailableMountCount: number;
  readonly hasUnavailableMounts: boolean;
  readonly noteRefs: readonly SpaceNoteRefSummary[];
  readonly canvasRefs: readonly SpaceCanvasRefSummary[];
  readonly notes: readonly NoteDocument[];
  readonly canvases: readonly CanvasDocument[];
  readonly counts: SpaceContentsResponse["counts"];
}

export interface SpaceActivityActor {
  readonly kind: "human" | "assistant" | "system" | "unknown";
  readonly actorId: string | null;
  readonly botId: string | null;
  readonly initiatedByActorId: string | null;
  readonly certainty: "verified" | "route_inferred" | "unknown";
}

export interface SpaceActivityTarget {
  readonly kind: string;
  readonly id: string;
  readonly label: string | null;
  readonly observedVersion: string | null;
  readonly currentVersion: string | null;
  readonly currentState: string | null;
  readonly superseded: boolean;
  readonly openEndpoint: string | null;
}

export interface SpaceActivityItem {
  readonly entryId: string;
  readonly cursor: number | null;
  readonly category: string;
  readonly action: string;
  readonly outcome: string;
  readonly actor: SpaceActivityActor;
  readonly target: SpaceActivityTarget;
  readonly runRef?: {
    readonly runId: string | null;
    readonly batchId: string | null;
    readonly fiberId: string | null;
    readonly effectId: string | null;
  };
  readonly occurredAtMs: number;
  readonly authorityEpoch: number;
}

export interface SpaceActivityItemView {
  readonly id: string;
  readonly actorKind: "human" | "assistant" | "collaborator" | "system" | "unknown";
  readonly label: string;
  readonly detail?: string;
  readonly outcome: "applied" | "pending_approval" | "approved_unverified" | "outcome_unknown" | "rejected";
  readonly updatedAtMs: number;
  readonly targetNoteId?: string;
  readonly targetCanvasId?: string;
  readonly fiberId?: string;
}

export interface SpaceActivityActiveRunView {
  readonly runId: string;
  readonly runStatus: string;
  readonly outcome: string;
  readonly actorKind: "human" | "assistant" | "system" | "unknown";
  readonly actorId: string | null;
  readonly suspendedFiberId: string | null;
  readonly replayForbidden: boolean;
  readonly unknownEffectCount: number;
  readonly touchedNoteCount: number;
  readonly startedAtMs: number;
  readonly endedAtMs: number | null;
}

export interface SpaceActivityViewModel {
  readonly source: "activity_api";
  readonly spaceId: string;
  readonly authorityEpoch: number;
  readonly generatedAtMs: number;
  readonly cursor: {
    readonly requestedAfterCursor: number | null;
    readonly nextCursor: number;
    readonly latestCursor: number;
    readonly hasMore: boolean;
    readonly truncatedOlder: boolean;
    readonly status: "ok" | "cursor_ahead_of_latest";
    readonly reconcileRequired: boolean;
  };
  readonly items: readonly SpaceActivityItem[];
  readonly pendingApprovals: readonly SpaceActivityItemView[];
  readonly unverifiedEffects: readonly SpaceActivityItemView[];
  readonly activeRuns: readonly SpaceActivityActiveRunView[];
  readonly recentEntries: readonly SpaceActivityItemView[];
}

export interface CommitmentItem {
  readonly id: string;
  readonly spaceId: string;
  readonly title: string;
  readonly direction: "owed_by_me" | "owed_to_me";
  readonly status:
    | "proposed"
    | "acknowledged"
    | "accepted"
    | "in_progress"
    | "fulfilled"
    | "released"
    | "disputed"
    | "cancelled";
  readonly dueAtMs?: number | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface TodayWidgetItem {
  readonly id: string;
  readonly title: string;
  readonly spaceId: string;
  readonly noteId?: string;
  readonly canvasId?: string;
  readonly summary?: string;
}

export interface PrivacyDeviceView {
  readonly entryKey: string;
  readonly sourceId: string;
  readonly role: "ime_session" | "compute_node";
  readonly label: string;
  readonly authorizationStatus: "active" | "revoked" | "expired" | "inactive";
  readonly liveConnectionState: "direct_ws_connected" | "not_connected" | "unobservable";
  readonly visibleSpaceNames: readonly string[];
  readonly activeLeaseCount: number | null;
  readonly lastActivityAtMs: number | null;
  readonly createdAtMs?: number;
  readonly revokedAtMs?: number | null;
}

export interface ModelCatalogEntry {
  readonly id: string;
  readonly providerFamily: string;
  readonly modelType: "chat" | "embedding" | "rerank" | "asr";
  readonly displayName: string;
  readonly contextWindow: number | null;
  readonly pricePerMillionInputUsd: number | null;
  readonly pricePerMillionOutputUsd: number | null;
  readonly qualityTier?: string;
  readonly localOnly?: boolean;
}

export interface ResolvedModelProfileView {
  readonly provider?: string;
  readonly modelId: string;
  readonly contextWindow: number;
  readonly contextWindowKnown: boolean;
  readonly source: string;
  readonly maxTokens?: number;
  readonly maxTokensSource?: string;
  readonly workingContext: {
    readonly tokens: number;
    readonly basis: string;
    readonly evidenceKind: string;
    readonly source: string;
    readonly hasEvidence: boolean;
    readonly rationale: string;
  };
  readonly pricing: {
    readonly status: "known" | "unknown";
    readonly source: string;
    readonly currency: "USD";
    readonly unit: "usd_per_1m_tokens";
    readonly isFree: boolean;
    readonly inputUsdPerMillion: number | null;
    readonly outputUsdPerMillion: number | null;
    readonly cacheReadUsdPerMillion: number | null;
    readonly cacheWriteUsdPerMillion: number | null;
  };
}

export interface SpendSummaryResponse {
  readonly utcDay: string;
  readonly budget: ParsedSpendBudgetConfig;
  readonly dailySpentUsd: number;
  readonly remainingDailyUsd: number;
  readonly totalSpentUsd: number;
  readonly records: readonly SpendRecord[];
  readonly unpricedRecordCount: number;
  readonly hasUnpricedUsage: boolean;
  readonly costKnown: boolean;
}

export interface TurnCitationView {
  readonly id: string;
  readonly title: string;
  readonly scope?: string;
  readonly evidenceQuote?: string;
}

export interface TurnToolCallView {
  readonly callId: string;
  readonly toolName: string;
  readonly status: "running" | "ok" | "error" | "blocked" | "suspended";
  readonly effectClass?: "pure_read" | "reversible" | "irreversible";
  readonly durationMs?: number;
  readonly arguments?: Record<string, unknown>;
  readonly outputPreview?: string;
  readonly errorText?: string;
}

export type TurnStreamEvent =
  | { readonly type: "meta"; readonly conversationId?: string; readonly runId?: string; readonly citations?: readonly TurnCitationView[] }
  | { readonly type: "thinking_delta"; readonly delta: string }
  | { readonly type: "text_delta"; readonly delta: string }
  | { readonly type: "tool_start"; readonly callId: string; readonly toolName: string }
  | { readonly type: "tool_call"; readonly callId: string; readonly toolName: string; readonly arguments?: Record<string, unknown> }
  | { readonly type: "tool_update"; readonly callId: string; readonly toolName: string; readonly delta: string }
  | { readonly type: "tool_end"; readonly callId: string; readonly toolName: string; readonly status: TurnToolCallView["status"]; readonly durationMs?: number }
  | { readonly type: "s2_status"; readonly detail: string };

export interface TurnTouchedArtifactView {
  readonly id: string;
  readonly kind: "note" | "canvas" | "bot";
  readonly title: string;
  readonly spaceId?: string;
  readonly spaceName?: string;
}

export interface TurnExecutionResult {
  readonly turnId?: string;
  readonly runId?: string;
  readonly conversationId: string;
  readonly reply: string;
  readonly thinking?: string;
  readonly thinkingDurationMs?: number;
  readonly toolCalls: readonly TurnToolCallView[];
  readonly provider?: string;
  readonly modelLabel?: string;
  readonly isLocalFallback: boolean;
  readonly costUsd: number | null;
  readonly costKnown: boolean;
  readonly costLabel: string;
  readonly citations: readonly TurnCitationView[];
  readonly suspendedFiberId: string | null;
  readonly suspendedFiber?: {
    readonly fiberId: string;
    readonly summary: string;
    readonly scopeText: string;
  } | null;
  readonly modifiedNoteIds: readonly string[];
  readonly touchedArtifacts?: readonly TurnTouchedArtifactView[];
  readonly batchIds: readonly string[];
  readonly batchId?: string;
  readonly status: "done" | "waiting" | "interrupted" | "unknown";
}

export interface S2FiberDetail {
  readonly fiberId: string;
  readonly spaceId: string;
  readonly kind: "batch_coedit" | "confirmation" | "mcp_effect";
  readonly status: "suspended" | "resumed" | "rejected" | "stale";
  readonly batchId: string | null;
  readonly summary: string;
  readonly scopeText: string;
  readonly unifiedDiffs: readonly { readonly target: string; readonly diff: string }[];
  readonly authorityEpoch: number;
  readonly mandateFingerprint: string;
  readonly hasResumeSnapshot: boolean;
  readonly staleReason?: string | null;
  readonly explicitOnceEligible?: boolean;
  readonly approvalHorizon?: ApprovalTimeHorizon | null;
  readonly grantProposal?: WorkspaceGrantProposal | null;
  readonly grantRevokeProposal?: WorkspaceGrantRevokeProposal | null;
  readonly entrustmentScopeCandidate?: Readonly<Record<string, unknown>> | null;
  readonly allowInPlaceTermOverride?: boolean;
  readonly allowedTermOverridePresets?: readonly string[];
  readonly targetMountRoot?: string | null;
  readonly conversationId?: string | null;
  readonly turnId?: string | null;
  readonly toolName?: string | null;
  readonly nodeProposal?: Readonly<Record<string, unknown>> | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface ResumeFiberInput {
  readonly approved: boolean;
  readonly reason?: string;
  /** @deprecated Backward-compatible alias for `reason`; sent on wire strictly as `reason`. */
  readonly note?: string;
  readonly continueRun?: boolean;
  readonly stream?: boolean;
  readonly grantDecision?: WorkspaceGrantDecision;
  readonly detachOnDisconnect?: boolean;
}

export interface S2ResumeResult {
  readonly status: S2ResumeResponse["status"] | "resumed" | "completed";
  readonly applied: boolean;
  readonly actionStatus?: S2ResumeResponse["actionStatus"];
  readonly approvalStatus?: S2ResumeResponse["approvalStatus"];
  readonly actionExecuted?: boolean;
  readonly actionDispatched?: boolean;
  readonly actionError?: string;
  readonly fiberId?: string | null;
  readonly batchId?: string | null;
  readonly batchIds?: readonly string[];
  readonly manifest?: BatchCoEditManifest;
  readonly grantOutcome?: WorkspaceGrantOutcome;
  readonly grantRevokeOutcome?: WorkspaceGrantRevokeOutcome;
  readonly resumedRunId?: string;
  readonly continuationRunId?: string;
  readonly continuationStatus?: S2ResumeResponse["continuationStatus"];
  readonly continuationCompleted?: boolean;
  readonly continuationError?: string;
  readonly suspendedFiberId?: string | null;
  readonly touchedNotes?: S2ResumeResponse["touchedNotes"];
  readonly replyText?: string;
  readonly twoLineReceipt?: S2ResumeResponse["twoLineReceipt"];
  readonly message?: string;
  readonly reason?: string;
  readonly error?: string;
  readonly raw: S2ResumeResponse & Record<string, unknown>;
}

export interface ReadFileView {
  readonly path: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly content: string;
}

export interface GlobalSearchHit {
  readonly entityId: string;
  readonly entityKind: GlobalSearchEntityKind;
  /** @deprecated Alias for `entityId` retained for Wave B transition. */
  readonly id: string;
  /** @deprecated Alias for `entityKind` retained for Wave B transition. */
  readonly kind: GlobalSearchEntityKind;
  readonly spaceId: string | null;
  readonly isGlobalScope?: boolean;
  readonly compartmentId?: string;
  readonly title: string;
  readonly snippet: string;
  readonly score: number;
  readonly updatedAtMs?: number;
  readonly crossSpace?: boolean;
  readonly redacted?: boolean;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface GlobalSearchOptions {
  readonly spaceId?: string;
  readonly kinds?: readonly GlobalSearchEntityKind[];
  readonly limit?: number;
  readonly allowCrossSpace?: boolean;
  readonly discloseCrossSpace?: boolean;
  readonly includeArchived?: boolean;
}

export interface BotItem {
  readonly id: string;
  readonly name: string;
  readonly handle: string;
  readonly description?: string;
  readonly discipline?: string;
  readonly defaultProvider?: string;
  readonly defaultModel?: string;
  readonly defaultHarness?: string;
  readonly lifecycleState?: "active" | "archived";
  readonly tags?: readonly string[];
  readonly capPreset?: {
    readonly allowedRights?: readonly string[];
    readonly allowFileWrite?: boolean;
    readonly allowBrowser?: boolean;
    readonly allowExternalEgress?: boolean;
  };
}

export interface WikiPageItem {
  readonly id: string;
  readonly title: string;
  readonly spaceId: string;
  readonly status?: string;
  readonly summary?: string;
  readonly updatedAtMs?: number;
}

export interface MemoryItemView {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly scope: MemoryScope;
  readonly layer: MemoryLayer;
  readonly spaceId: string | null;
  readonly evidenceQuote: string;
  readonly provenance: ProjectedMemorySummary["provenance"];
  readonly lifecycleState: ProjectedMemorySummary["lifecycleState"];
  readonly pinned: boolean;
  readonly updatedAtMs: number;
  /** @deprecated Alias for `updatedAtMs`/`recordedAtMs` retained for Wave B transition. */
  readonly createdAtMs: number;
  readonly recordedAtMs: number;
  readonly lineageId?: string;
  readonly revision?: number;
  readonly tags?: readonly string[];
  readonly confidence?: number;
  readonly sourceRef?: string;
  readonly botId?: string | null;
  readonly conversationId?: string | null;
  readonly truthVerified?: boolean;
}

export interface ListMemoriesParams {
  readonly spaceId?: string;
  readonly scope?: MemoryScope | readonly MemoryScope[];
  readonly layer?: MemoryLayer | readonly MemoryLayer[];
  readonly limit?: number;
  readonly offset?: number;
  readonly includeArchived?: boolean;
  readonly allowCrossSpace?: boolean;
  readonly botId?: string;
  readonly conversationId?: string;
}

export interface MemoryListPage {
  readonly entries: MemoryItemView[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export interface CanvasRefNoteSummary {
  readonly id: string;
  readonly spaceId: string;
  readonly title: string;
  readonly revision: number;
  readonly blockCount: number;
  readonly tags: readonly string[];
  readonly updatedAtMs: number;
}

export interface WsTicketResponse {
  readonly ticket: string;
  readonly expiresAtMs: number;
}
