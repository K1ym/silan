import type {
  ApiConflictError,
  ApiConflictErrorCode,
  ApprovalConfirmationCardMeta,
  ApprovalTimeHorizon,
  CompartmentShreddedDaemonEvent,
  CompartmentShreddedError,
  ConversationTurnItem,
  ConversationTurnsResponse,
  DaemonEvent,
  DetachedAttemptToolSummary,
  DetachedPublicRunStatus,
  DetachedRunCostState,
  DetachedRunEffectState,
  DetachedRunStatusView,
  MonotonicCursor,
  NoteBlockConflictDiff,
  OutboxDeliveryBatch,
  OutboxDeliveryCursor,
  OutboxDeliveryDisposition,
  OutboxDeliveryItem,
  PyramidSummary,
  S2ResumeResponse,
  S2RunStopResponse,
  S2TouchedNoteRef,
  ThreadLedgerEffectAction,
  ThreadLedgerEntry,
  ThreadLedgerEvent,
  ThreadLedgerFiberDecisionState,
  ThreadLedgerPhase,
  ThreadLedgerReconcileResult,
  ThreadLedgerRuleId,
  ThreadLedgerSnapshot,
  TwoLineReceipt,
  WorkspaceGrantDecision,
  WorkspaceGrantTermOverridePreset,
} from "@silan/contracts";

// Re-export authoritative @silan/contracts types directly (zero hand-mirrored contract duplicates).
export type {
  ApiConflictError,
  ApiConflictErrorCode,
  ApprovalConfirmationCardMeta,
  ApprovalTimeHorizon,
  CompartmentShreddedDaemonEvent,
  CompartmentShreddedError,
  ConversationTurnItem,
  ConversationTurnsResponse,
  DaemonEvent,
  DetachedAttemptToolSummary,
  DetachedPublicRunStatus,
  DetachedRunCostState,
  DetachedRunEffectState,
  DetachedRunStatusView,
  MonotonicCursor,
  NoteBlockConflictDiff,
  OutboxDeliveryBatch,
  OutboxDeliveryCursor,
  OutboxDeliveryDisposition,
  OutboxDeliveryItem,
  PyramidSummary,
  S2ResumeResponse,
  S2RunStopResponse,
  S2TouchedNoteRef,
  ThreadLedgerEffectAction,
  ThreadLedgerEntry,
  ThreadLedgerEvent,
  ThreadLedgerFiberDecisionState,
  ThreadLedgerPhase,
  ThreadLedgerReconcileResult,
  ThreadLedgerRuleId,
  ThreadLedgerSnapshot,
  TwoLineReceipt,
  WorkspaceGrantDecision,
  WorkspaceGrantTermOverridePreset,
};

/** Composite thread identity key (`${spaceId}::${conversationId}`). */
export type ThreadId = string;

export interface ThreadKey {
  readonly spaceId: string;
  readonly conversationId: string;
}

export type ThreadSelector = ThreadId | ThreadKey;

/** Rule 6: Transport observation state decoupled from remote run execution lifecycle. */
export type ConnectionState = "connected" | "reconnecting" | "disconnected";

export type ObserverDetachReason = Extract<ThreadLedgerEvent, { kind: "observer_detached" }>["reason"];

/**
 * Honest terminal outcome projection (Rule 9):
 * interrupted, dirty, stopped, revoked, rejected, rolled_back, partial continuation,
 * or OutcomeUnknown states NEVER collapse into `"completed"`.
 */
export type TerminalRunOutcome =
  | "completed"
  | "stopped"
  | "revoked"
  | "interrupted"
  | "failed_clean"
  | "failed_dirty"
  | "rejected"
  | "rolled_back"
  | "compensation_incomplete"
  | "outcome_unknown"
  | "continuation_incomplete";

export type ReplayLockedReason =
  | "interrupted_daemon_restart"
  | "interrupted_daemon_shutdown"
  | "interrupted_run"
  | "outcome_unknown"
  | "compensation_incomplete"
  | "failed_dirty"
  | "replay_forbidden_by_server"
  | "run_in_progress"
  | "compartment_shredded";

export interface ReplayLockInfo {
  readonly canReplay: boolean;
  readonly replayLockedReason: ReplayLockedReason | null;
}

export interface ReplayGuardResult {
  readonly allowed: boolean;
  readonly triggeredRules: readonly ThreadLedgerRuleId[];
  readonly reason?: ReplayLockedReason;
  readonly actions: readonly ThreadLedgerEffectAction[];
}

export interface StreamProgressState {
  readonly thinkingText: string;
  readonly toolProgress: readonly DetachedAttemptToolSummary[];
  readonly lastSequenceNo: number;
}

/** Rule 4: Single shared decision lock state across timeline, chat card, and sidebar surfaces. */
export type FiberDecisionSurface = "timeline" | "chat_card" | "sidebar" | "unknown";

export interface FiberLockRecord {
  readonly fiberId: string;
  readonly spaceId: string;
  readonly conversationId: string;
  readonly entryId: string | null;
  readonly botId: string | null;
  readonly botCompartmentId: string | null;
  readonly state: ThreadLedgerFiberDecisionState;
  readonly approved: boolean | null;
  readonly sourceSurface: FiberDecisionSurface | null;
  readonly lockedAtMs: number | null;
  readonly settledAtMs: number | null;
  readonly invalidationReason: string | null;
  readonly cardMeta: ApprovalConfirmationCardMeta | null;
}

export interface ReleaseFiberDecisionOptions {
  readonly reason?: string;
  readonly occurredAtMs?: number;
}

export interface Shredded410Context {
  readonly spaceId?: string | null;
  readonly compartmentId?: string | null;
  readonly occurredAtMs?: number;
}

/** Rule 5: Deterministic client routing table for structured HTTP 409 conflicts. */
export type Conflict409Route =
  | "refresh_terminal"
  | "invalidate_fiber_card"
  | "reread_stale_basis"
  | "preserve_revision_diff"
  | "attach_existing_run"
  | "space_archived"
  | "shredded_purge";

export interface Conflict409Record {
  readonly id: string;
  readonly code: ApiConflictErrorCode;
  readonly route: Conflict409Route;
  readonly entryId: string | null;
  readonly occurredAtMs: number;
  readonly error: ApiConflictError;
}

/** Rule 8: Deduplicated off-page Outbox delivery receipt (never created for `suppressed_no_new_finding`). */
export interface OutboxReceiptRecord {
  readonly itemId: string;
  readonly batchId: string;
  readonly runId: string;
  readonly turnId: string | null;
  readonly runStatus: DetachedPublicRunStatus;
  readonly disposition: Exclude<OutboxDeliveryDisposition, "suppressed_no_new_finding">;
  readonly eventCursor: MonotonicCursor;
  readonly enqueuedAtMs: number;
  readonly deliveredAtMs: number | null;
  readonly suspendedFiberId: string | null;
  readonly replayForbidden: boolean;
  readonly twoLineReceipt: TwoLineReceipt | null;
  readonly pyramidSummary: PyramidSummary | null;
  readonly touchedNotes: readonly S2TouchedNoteRef[];
}

export interface NoteRevisionRecord {
  readonly noteId: string;
  readonly revision: number;
  readonly updatedAtMs: number;
  readonly source: string | null;
}

/** Rich immutable view of a single entry combining canonical ledger state with Rules 2/4/7/8/9 projections. */
export interface ThreadEntryView {
  readonly entry: ThreadLedgerEntry;
  readonly canReplay: boolean;
  readonly replayLockedReason: ReplayLockedReason | null;
  readonly terminalOutcome: TerminalRunOutcome | null;
  readonly runStatus: DetachedPublicRunStatus | null;
  readonly costState: DetachedRunCostState;
  readonly effectState: DetachedRunEffectState | null;
  readonly unknownEffectIds: readonly string[];
  readonly twoLineReceipt: TwoLineReceipt | null;
  readonly pyramidSummary: PyramidSummary | null;
  readonly touchedNotes: readonly S2TouchedNoteRef[];
  readonly approvalNoteApplied: boolean | null;
  readonly streamProgress: StreamProgressState;
}

/** Immutable per-thread snapshot suitable for React 19 `useSyncExternalStore`. */
export interface ThreadViewSnapshot {
  readonly threadId: ThreadId;
  readonly spaceId: string;
  readonly conversationId: string;
  readonly compartmentId: string | null;
  readonly ledger: ThreadLedgerSnapshot;
  readonly entries: readonly ThreadEntryView[];
  readonly turns: readonly ConversationTurnItem[];
  readonly outboxReceipts: readonly OutboxReceiptRecord[];
  readonly pendingApprovals: readonly FiberLockRecord[];
  readonly conflicts: readonly Conflict409Record[];
  readonly drafts: Readonly<Record<string, string>>;
  readonly noteRevisions: Readonly<Record<string, NoteRevisionRecord>>;
  readonly basisStale: boolean;
  readonly lastSnapshotRequestedAtMs: number;
  readonly tombstoned: boolean;
}

/** Immutable root store snapshot suitable for React 19 `useSyncExternalStore`. */
export interface LedgerStoreSnapshot {
  readonly connectionState: ConnectionState;
  readonly highWaterCursor: MonotonicCursor;
  readonly lastSyncedAtMs: number | null;
  readonly lastTransportError: string | null;
  readonly threads: Readonly<Record<ThreadId, ThreadViewSnapshot>>;
  readonly shreddedCompartmentIds: readonly string[];
  readonly shreddedSpaceIds: readonly string[];
  readonly shreddedBotIds: readonly string[];
  readonly fiberLocks: Readonly<Record<string, FiberLockRecord>>;
}

/** Exact inbound wire frames emitted by `apps/daemon/src/runtime/ws-hub.ts`. */
export type WsHubInboundFrame =
  | { readonly type: "event"; readonly event: DaemonEvent }
  | { readonly type: "synced"; readonly cursor: MonotonicCursor }
  | { readonly type: "pong"; readonly cursor: MonotonicCursor }
  | { readonly type: "error"; readonly message: string };

/** Rich streaming fragment supporting text deltas, thinking deltas, and tool progress (Rules 1/2/3/7). */
export type StreamFragmentInput =
  | {
      readonly kind: "text";
      readonly entryId: string;
      readonly runId?: string | null;
      readonly turnId?: string | null;
      readonly cursor?: MonotonicCursor;
      readonly sequenceNo: number;
      readonly delta: string;
      readonly receivedAtMs: number;
    }
  | {
      readonly kind: "thinking";
      readonly entryId: string;
      readonly runId?: string | null;
      readonly turnId?: string | null;
      readonly cursor?: MonotonicCursor;
      readonly sequenceNo: number;
      readonly delta: string;
      readonly receivedAtMs: number;
    }
  | {
      readonly kind: "tool";
      readonly entryId: string;
      readonly runId?: string | null;
      readonly turnId?: string | null;
      readonly cursor?: MonotonicCursor;
      readonly sequenceNo: number;
      readonly tool: DetachedAttemptToolSummary;
      readonly receivedAtMs: number;
    };

export interface RegisterThreadOptions {
  readonly compartmentId?: string | null;
  readonly initialCursor?: MonotonicCursor;
  readonly initialSnapshot?: ThreadLedgerSnapshot;
}

export interface BeginFiberDecisionInput {
  readonly spaceId: string;
  readonly conversationId: string;
  readonly entryId: string;
  readonly fiberId: string;
  readonly approved: boolean;
  readonly occurredAtMs: number;
  readonly sourceSurface?: FiberDecisionSurface;
}

export interface LedgerMutationOutcome {
  readonly applied: boolean;
  readonly triggeredRules: readonly ThreadLedgerRuleId[];
  readonly rejectedReason?: string;
  readonly actions: readonly ThreadLedgerEffectAction[];
}

export interface ThreadStateLedger {
  getSnapshot(): LedgerStoreSnapshot;
  getThreadSnapshot(selector: ThreadSelector): ThreadViewSnapshot | null;
  subscribe(listener: () => void): () => void;
  subscribeThread(selector: ThreadSelector, listener: () => void): () => void;
  registerThread(spaceId: string, conversationId: string, options?: RegisterThreadOptions): ThreadViewSnapshot;
  dispatch(selector: ThreadSelector, event: ThreadLedgerEvent): ThreadLedgerReconcileResult;
  applyWsHubFrame(frame: WsHubInboundFrame, receivedAtMs?: number): LedgerMutationOutcome;
  reconcileConversationTurns(response: ConversationTurnsResponse, requestedAtMs: number): LedgerMutationOutcome;
  reconcileRunStatus(view: DetachedRunStatusView, requestedAtMs: number): LedgerMutationOutcome;
  reconcileStopResponse(
    spaceId: string,
    conversationId: string,
    response: S2RunStopResponse,
    occurredAtMs: number,
  ): LedgerMutationOutcome;
  reconcileResumeResponse(
    spaceId: string,
    conversationId: string,
    entryId: string,
    fiberId: string,
    response: S2ResumeResponse,
    occurredAtMs: number,
  ): LedgerMutationOutcome;
  applyOutboxBatch(batch: OutboxDeliveryBatch): LedgerMutationOutcome;
  applyOutboxCursor(cursor: OutboxDeliveryCursor): LedgerMutationOutcome;
  applyStreamFragment(spaceId: string, conversationId: string, fragment: StreamFragmentInput): LedgerMutationOutcome;
  beginFiberDecision(input: BeginFiberDecisionInput): ThreadLedgerReconcileResult;
  releaseFiberDecision(fiberId: string, options?: ReleaseFiberDecisionOptions): LedgerMutationOutcome;
  reconcileShredded410(error: CompartmentShreddedError, context?: Shredded410Context): LedgerMutationOutcome;
  registerApprovalCard(
    spaceId: string,
    conversationId: string,
    card: ApprovalConfirmationCardMeta,
    occurredAtMs?: number,
  ): LedgerMutationOutcome;
  setDraft(spaceId: string, conversationId: string, draftKey: string, content: string): LedgerMutationOutcome;
  setConnectionState(
    nextState: ConnectionState,
    reason?: ObserverDetachReason,
    occurredAtMs?: number,
  ): LedgerMutationOutcome;
  requestReplay(selector: ThreadSelector, entryOrRunId: string): ReplayGuardResult;
  getFiberLock(fiberId: string): FiberLockRecord | null;
}
