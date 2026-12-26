import type {
  AiSourceIconSpec,
  ApprovalDecisionState,
  ApprovalTermOverridePreset,
  ApprovalTimeHorizon,
  ArtifactCardKind,
  ArtifactRefKind,
  AuthorizedDeviceItem,
  DockableLiveActivityMode,
  HonestReceiptKind,
  LiveActivityStatus,
  LiveActivityStepItem,
  NoteCoAuthorSyncState,
  NoteCoAuthorTab,
  PyramidReportEvidenceBullet,
  RevokedDeviceReceipt,
  ThinkingChainStatus,
  ThreeWayConflictBlockItem,
  ToolProgressSourceChipItem,
  ToolProgressStepStatus,
} from "@silan/ui";
import type { AccentPresetId, MotionMode, ThemeMode } from "@silan/ui/foundation";

export type PrimaryNavTabId = "chat" | "feed" | "memory" | "tasks" | "spaces";
export type RightWorkbenchTabKind = "note" | "context" | "artifact" | "files" | "browser" | "live_view" | "canvas";
export type ThreadDensityKind = "main_inbox" | "sidechat" | "space_thread";
export type LiveViewLayer = "visual_steps" | "raw_terminal";
export type ConnectionMode = "checking" | "live" | "auth_required" | "offline_demo";

export interface RightWorkbenchTabItem {
  readonly id: string;
  readonly kind: RightWorkbenchTabKind;
  readonly title: string;
  readonly entityId?: string;
  readonly dirty?: boolean;
  readonly liveActive?: boolean;
  readonly closable?: boolean;
}

export interface ContextHumanItem {
  readonly id: string;
  readonly displayName: string;
  readonly initial: string;
  readonly roleLabel: string;
  readonly online?: boolean;
}

export interface ContextAgentItem {
  readonly id: string;
  readonly name: string;
  readonly roleSummary: string;
  readonly status: "thinking" | "working" | "waiting" | "idle";
}

export interface ContextGrantItem {
  readonly grantId: string;
  readonly spaceId: string;
  readonly scopeName: string;
  readonly mountRoot: string;
  readonly termLabel: string;
  readonly exclusionNote: string;
  readonly status: "active" | "revoked" | "expired";
}

export interface ContextSourceTouchItem {
  readonly id: string;
  readonly label: string;
  readonly timeLabel: string;
  readonly sourceIcon?: AiSourceIconSpec | null;
}

export interface ContextWindowSnapshot {
  readonly humans: readonly ContextHumanItem[];
  readonly isolationBoundaryNote: string;
  readonly agents: readonly ContextAgentItem[];
  readonly usagePercent: number;
  readonly memorySummary: string;
  readonly activeGrants: readonly ContextGrantItem[];
  readonly recentSourceTouches: readonly ContextSourceTouchItem[];
}

export interface ConnectedChannelItem {
  readonly id: string;
  readonly name: string;
  readonly statusLabel: string;
  readonly scopeSummary: string;
  readonly sourceIcon?: AiSourceIconSpec | null;
}

export interface WorkbenchSpaceItem {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly compartmentId: string;
  readonly kind: "personal" | "shared";
  readonly pinned?: boolean;
  readonly archived?: boolean;
  readonly mountedFolders: readonly string[];
  readonly members: readonly ContextHumanItem[];
  readonly isolationBoundaryNote: string;
}

export interface MessageThinkingStep {
  readonly id: string;
  readonly status: ToolProgressStepStatus;
  readonly title: string;
  readonly description?: string;
  readonly durationLabel?: string;
  readonly sourceIcon?: AiSourceIconSpec | null;
  readonly sourceChips?: readonly ToolProgressSourceChipItem[];
  readonly inputSummary?: string;
  readonly outputSummary?: string;
}

export interface MessageCitation {
  readonly id: string;
  readonly label: string;
  readonly sourceTitle: string;
  readonly evidenceQuote: string;
  readonly scopeLabel?: string;
  readonly targetTabId?: string;
}

export interface MessageHonestReceiptModel {
  readonly receiptKind: HonestReceiptKind;
  readonly committedLine: string;
  readonly remainingLine: string;
  readonly replayForbidden: boolean;
  readonly replayForbiddenReason?: string;
  readonly statusTag?: string;
  readonly targetTabId?: string;
  readonly artifactLabel?: string;
  readonly committedSourceIcon?: AiSourceIconSpec | null;
}

export interface MessageApprovalModel {
  readonly fiberId: string;
  readonly entryId?: string;
  readonly kind: "grant_or_action" | "c3_revoke";
  readonly horizon: ApprovalTimeHorizon;
  readonly allowInPlaceTermOverride: boolean;
  readonly allowedTermOverridePresets?: readonly ApprovalTermOverridePreset[];
  readonly proposedPreset: ApprovalTermOverridePreset;
  readonly selectedPreset: ApprovalTermOverridePreset;
  readonly customExpiresAtMs?: number;
  readonly isTermEdited?: boolean;
  readonly question: string;
  readonly boundarySummary: string;
  readonly detailsLines: readonly string[];
  readonly sourceIcon?: AiSourceIconSpec | null;
  readonly folderDisplayName?: string;
  readonly currentTermSummary?: string;
  readonly activeRunCount?: number;
  readonly grantId?: string;
  readonly proposalDigestSha256?: string;
  readonly hasResumeSnapshot?: boolean;
}

export interface MessageAwayPyramidModel {
  readonly eyebrowLabel: string;
  readonly elapsedLabel: string;
  readonly headline: string;
  readonly evidenceBullets: readonly PyramidReportEvidenceBullet[];
  readonly immediateApprovalBypass?: boolean;
  readonly immediateApprovalPrompt?: string;
  readonly artifacts: ReadonlyArray<{
    readonly id: string;
    readonly tabId: string;
    readonly kind: ArtifactRefKind;
    readonly title: string;
    readonly metaLabel: string;
    readonly sourceIcon?: AiSourceIconSpec | null;
  }>;
}

export interface WorkbenchMessageItem {
  readonly id: string;
  readonly entryId?: string;
  readonly runId?: string | null;
  readonly kind: "separator" | "user_light" | "assistant_light" | "user_turn" | "assistant_deep";
  readonly timestampLabel?: string;
  readonly text?: string;
  readonly streaming?: boolean;
  readonly thinkingStatus?: ThinkingChainStatus;
  readonly thinkingSummary?: string;
  readonly thinkingElapsed?: string;
  readonly thinkingSteps?: readonly MessageThinkingStep[];
  readonly citations?: readonly MessageCitation[];
  readonly receipt?: MessageHonestReceiptModel;
  readonly awayReport?: MessageAwayPyramidModel;
  readonly approval?: MessageApprovalModel;
  readonly embedCard?: {
    readonly title: string;
    readonly summary: string;
    readonly metaLabel: string;
    readonly kind?: ArtifactCardKind;
    readonly statusLabel?: string;
    readonly targetTabId: string;
    readonly sourceIcon?: AiSourceIconSpec | null;
  };
}

export interface WorkbenchThreadItem {
  readonly id: string;
  readonly spaceId: string;
  readonly conversationId: string;
  readonly title: string;
  readonly kind: ThreadDensityKind;
  readonly status: "idle" | "thinking" | "working" | "waiting" | "done" | "error";
  readonly updatedLabel: string;
  readonly contextUsagePercent: number;
  readonly contextMemorySummary: string;
  readonly messages: readonly WorkbenchMessageItem[];
  readonly recentSourceTouches: readonly ContextSourceTouchItem[];
  readonly activeAgents: readonly ContextAgentItem[];
}

export interface WorkbenchNoteBlock {
  readonly id: string;
  readonly kind: "heading" | "paragraph" | "list" | "surface";
  readonly headingLevel?: 1 | 2 | 3 | null;
  readonly content: string;
  readonly surfaceMeta?: {
    readonly title: string;
    readonly formulaSummary: string;
    readonly unitPrice: number;
    readonly quantity: number;
    readonly lossRate?: number;
    readonly totalLabel: string;
    readonly offlineReady: boolean;
  };
}

export interface WorkbenchNoteItem {
  readonly id: string;
  readonly spaceId: string;
  readonly title: string;
  readonly revision: number;
  readonly updatedAtLabel: string;
  readonly activeTab: NoteCoAuthorTab;
  readonly syncState: NoteCoAuthorSyncState;
  readonly blocks: readonly WorkbenchNoteBlock[];
  readonly conflict409?: {
    readonly baseRevision: number;
    readonly currentRevision: number;
    readonly preservedCleanBlockCount: number;
    readonly blocks: readonly ThreeWayConflictBlockItem[];
  } | null;
  readonly history: ReadonlyArray<{
    readonly revision: number;
    readonly summary: string;
    readonly atLabel: string;
    readonly authorLabel: string;
  }>;
}

export interface WorkbenchArtifactItem {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly activeFilter: string;
  readonly filters: readonly string[];
  readonly columns: ReadonlyArray<{ readonly key: string; readonly label: string; readonly numeric?: boolean }>;
  readonly rows: ReadonlyArray<{
    readonly id: string;
    readonly filterTags: readonly string[];
    readonly recommended?: boolean;
    readonly cells: Readonly<Record<string, string>>;
  }>;
  readonly sourceCaption: string;
}

export interface WorkbenchFileItem {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly kind: "file" | "directory";
  readonly sizeLabel: string;
  readonly updatedLabel: string;
  readonly sourceIcon?: AiSourceIconSpec | null;
  readonly previewText: string;
}

export interface WorkbenchBrowserModel {
  readonly sessionId: string | null;
  readonly url: string;
  readonly title: string;
  readonly takenOver: boolean;
  readonly taintNotice: string;
  readonly items: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly price: string;
    readonly note: string;
  }>;
}

export interface WorkbenchLiveActivityState {
  readonly visible: boolean;
  readonly spaceId: string | null;
  readonly conversationId: string | null;
  readonly runId: string | null;
  readonly threadId: string | null;
  readonly status: LiveActivityStatus;
  readonly paused: boolean;
  readonly takenOver?: boolean;
  readonly title: string;
  readonly stepLabel: string;
  readonly elapsedLabel: string;
  readonly scopeLabel: string;
  readonly deviceName: string;
  readonly steps: readonly LiveActivityStepItem[];
  readonly terminalLines: readonly string[];
  readonly artifactTabId?: string;
}

export interface FeedReceiptItem {
  readonly id: string;
  readonly threadId: string;
  readonly spaceName: string;
  readonly title: string;
  readonly summary: string;
  readonly timeLabel: string;
  readonly status: "done" | "waiting" | "partial";
  readonly targetTabId?: string;
}

export interface MemoryInsightItem {
  readonly id: string;
  readonly spaceId: string;
  readonly title: string;
  readonly detail: string;
  readonly basisLabel: string;
  readonly kind: "preference" | "premise_alert" | "convention";
  readonly updatedLabel: string;
}

export interface TaskCommitmentItem {
  readonly id: string;
  readonly spaceId: string;
  readonly title: string;
  readonly owner: "mine" | "theirs";
  readonly dueLabel: string;
  readonly completed: boolean;
}

export interface FiberRevokeProposalMeta {
  readonly grantId: string;
  readonly canonicalMountRoot: string;
  readonly term: { readonly kind: "until_revoked" } | { readonly kind: "finite"; readonly expiresAtMs: number };
  readonly proposalDigestSha256: string;
}

export interface WorkbenchState {
  readonly connectionMode: ConnectionMode;
  readonly connectionMessage: string | null;
  readonly connectionError: string | null;
  readonly detachedRunsEnabled: boolean;
  readonly daemonUrl: string;
  readonly lastBatchId: string | null;
  readonly sessionPrincipal: string | null;
  readonly theme: ThemeMode;
  readonly accent: AccentPresetId;
  readonly motion: MotionMode;
  readonly activeExecutorId: string;
  readonly craftInspectorOpen: boolean;
  readonly activePrimaryTab: PrimaryNavTabId;
  readonly leftListOpen: boolean;
  readonly searchQuery: string;
  readonly channelsExpanded: boolean;
  readonly activeSpaceId: string;
  readonly activeThreadId: string;
  readonly rightWorkbenchOpen: boolean;
  readonly rightWorkbenchWidthPx: number;
  readonly rightTabs: readonly RightWorkbenchTabItem[];
  readonly activeRightTabId: string | null;
  readonly rightTabMruOrder: readonly string[];
  readonly liveDockMode: DockableLiveActivityMode;
  readonly liveViewLayer: LiveViewLayer;
  readonly liveTerminalExpanded: boolean;
  readonly contextPopoverOpen: boolean;
  readonly commandPaletteOpen: boolean;
  readonly settingsOpen: boolean;
  readonly forgetDialogSpaceId: string | null;
  readonly authModalOpen: boolean;
  readonly promptDraft: string;
  readonly promptModeLabel: string;
  readonly promptRouteLabel: string;
  readonly toastMessage: string | null;
  readonly toastSeq?: number;
  readonly spaces: readonly WorkbenchSpaceItem[];
  readonly threads: readonly WorkbenchThreadItem[];
  readonly channels: readonly ConnectedChannelItem[];
  readonly grants: readonly ContextGrantItem[];
  readonly notes: Readonly<Record<string, WorkbenchNoteItem>>;
  readonly artifact: WorkbenchArtifactItem;
  readonly files: readonly WorkbenchFileItem[];
  readonly selectedFileId: string | null;
  readonly browser: WorkbenchBrowserModel;
  readonly liveActivity: WorkbenchLiveActivityState;
  readonly fiberDecisions: Readonly<Record<string, ApprovalDecisionState>>;
  readonly fiberRevokeProposals?: Readonly<Record<string, FiberRevokeProposalMeta>>;
  readonly fiberSnapshotFlags?: Readonly<Record<string, boolean>>;
  readonly feedReceipts: readonly FeedReceiptItem[];
  readonly memories: readonly MemoryInsightItem[];
  readonly commitments: readonly TaskCommitmentItem[];
  readonly devices: readonly AuthorizedDeviceItem[];
  readonly revokedDeviceReceipt: RevokedDeviceReceipt | null;
  readonly observerDisconnected: boolean;
  readonly spendSummaryMonthlyLabel: string;
}
