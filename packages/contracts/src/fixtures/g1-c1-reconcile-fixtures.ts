import type {
  ApiConflictError,
  CompartmentShreddedDaemonEvent,
  CompartmentShreddedError,
  DaemonEvent,
  S2RunStopResponse,
  ThreadLedgerEvent,
  ThreadLedgerReconcileResult,
  ThreadLedgerSnapshot,
} from "../index.ts";

// ============================================================================
// Silan G1 Deterministic Fixtures: C-1 Monotonic Cursor, 409/410 &
// Full 9/9 ThreadLedgerEvent × 9/9 THREAD_LEDGER_RULE_IDS Golden Matrix
// ============================================================================

export const G1_FIXTURE_T0 = 1_766_600_000_000;
const T0 = G1_FIXTURE_T0;

export interface ThreadLedgerGoldenCase {
  readonly id: string;
  readonly initialState: ThreadLedgerSnapshot;
  readonly event: ThreadLedgerEvent;
  readonly expectedResult: ThreadLedgerReconcileResult;
}

const C1_ACTIVE_STREAM_SNAPSHOT: ThreadLedgerSnapshot = {
  spaceId: "sp_winter_issue",
  conversationId: "conv_editorial_01",
  localAppliedCursor: 42,
  shreddedCompartmentIds: [],
  shreddedSpaceIds: [],
  deliveredOutboxThroughCursor: 35,
  tombstoned: false,
  entries: [
    {
      entryId: "entry_turn_01",
      spaceId: "sp_winter_issue",
      conversationId: "conv_editorial_01",
      turnId: "turn_01",
      runId: "run_turn_01",
      phase: "streaming",
      observerConnected: true,
      stopRequested: false,
      replayForbidden: false,
      suspendedFiberId: null,
      streamText: "正在核对冬季刊两篇稿件的打样日期",
      lastAppliedCursor: 42,
      lastUpdatedAtMs: T0 + 1_000,
      stopReason: null,
      appliedOutboxItemIds: [],
    },
  ],
};

const C1_SUSPENDED_FIBER_SNAPSHOT: ThreadLedgerSnapshot = {
  ...C1_ACTIVE_STREAM_SNAPSHOT,
  localAppliedCursor: 43,
  entries: [
    {
      ...C1_ACTIVE_STREAM_SNAPSHOT.entries[0]!,
      phase: "suspended",
      suspendedFiberId: "fiber_batch_01",
      fiberDecisionState: "in_flight",
      lastAppliedCursor: 43,
      lastUpdatedAtMs: T0 + 1_400,
    },
  ],
};

const C1_STOPPING_SNAPSHOT: ThreadLedgerSnapshot = {
  ...C1_ACTIVE_STREAM_SNAPSHOT,
  localAppliedCursor: 47,
  entries: [
    {
      ...C1_ACTIVE_STREAM_SNAPSHOT.entries[0]!,
      phase: "stopping",
      stopRequested: true,
      stopReason: "user_stop",
      lastAppliedCursor: 47,
      lastUpdatedAtMs: T0 + 3_000,
    },
  ],
};

const C1_STALE_HTTP_SNAPSHOT_EVENT: ThreadLedgerEvent = {
  kind: "http_snapshot",
  spaceId: "sp_winter_issue",
  conversationId: "conv_editorial_01",
  snapshotCursor: 38,
  requestedAtMs: T0 + 200,
  entries: [
    {
      ...C1_ACTIVE_STREAM_SNAPSHOT.entries[0]!,
      phase: "idle",
      streamText: "",
      lastAppliedCursor: 38,
      lastUpdatedAtMs: T0 + 200,
    },
  ],
};

const C1_STALE_HTTP_REJECTED_RESULT: ThreadLedgerReconcileResult = {
  nextState: C1_ACTIVE_STREAM_SNAPSHOT,
  applied: false,
  triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE", "R2_REJECT_STALE_HTTP_SNAPSHOT"],
  rejectedReason: "snapshotCursor (38) < localAppliedCursor (42) over active streaming turn",
  actions: ["none"],
};

const C1_WS_OUT_OF_ORDER_STALE: DaemonEvent = {
  cursor: 41,
  type: "s2.run_updated",
  spaceId: "sp_winter_issue",
  entityId: "run_turn_01",
  authorityEpoch: 3,
  timestampMs: T0 + 900,
  payload: { runId: "run_turn_01", runStatus: "running", phase: "tool_read" },
};

const C1_WS_CATCHUP_VALID: DaemonEvent = {
  cursor: 43,
  type: "s2.run_updated",
  spaceId: "sp_winter_issue",
  entityId: "run_turn_01",
  authorityEpoch: 3,
  timestampMs: T0 + 1_400,
  payload: { runId: "run_turn_01", runStatus: "suspended", suspendedFiberId: "fiber_batch_01" },
};

const C1_WS_INTERRUPTED_RESTART: DaemonEvent = {
  cursor: 49,
  type: "s2.run_settled",
  spaceId: "sp_winter_issue",
  entityId: "run_turn_01",
  authorityEpoch: 3,
  timestampMs: T0 + 4_500,
  payload: {
    runId: "run_turn_01",
    runStatus: "interrupted",
    stopReason: "daemon_restart",
    replayForbidden: true,
  },
};

const C1_CONFLICT_409_ALREADY_SETTLED: ApiConflictError = {
  code: "already_settled",
  error: "FiberAlreadySettled: 'fiber_batch_01' is 'resumed'",
  status: "already_settled",
  spaceId: "sp_winter_issue",
  runId: "run_turn_01",
  fiberId: "fiber_batch_01",
  currentStatus: "resumed",
  snapshotCursor: 45,
};

/** Live daemon `wake_rejected` shape intentionally omits `error` (`tests/a3-once.test.ts:329`). */
const C1_CONFLICT_409_WAKE_REJECTED: ApiConflictError = {
  code: "wake_rejected",
  status: "wake_rejected",
  spaceId: "sp_winter_issue",
  runId: "run_turn_01",
  fiberId: "fiber_batch_01",
  wakeState: "NeedsReauthorization",
  reason: "MandateFingerprintChanged",
  snapshotCursor: 46,
};

const C1_CONFLICT_409_STALE_RUN_BASIS: ApiConflictError = {
  code: "stale_run_basis",
  error: "StaleRunBasis",
  stale: true,
  reason: "mandate_changed",
  compartmentShredded: false,
  capturedBasis: {
    spaceId: "sp_winter_issue",
    compartmentId: "cmp_winter_issue",
    authorityEpoch: 3,
    compartmentGeneration: 1,
  },
  currentAuthorityEpoch: 4,
};

const C1_CONFLICT_409_CANVAS_REVISION: ApiConflictError = {
  code: "revision_conflict",
  error: "RevisionConflict: expected revision 2, actual revision 3",
  canvasId: "canvas_winter_01",
  expectedRevision: 2,
  currentRevision: 3,
  actualRevision: 3,
  conflictingIds: ["node_cover_01"],
  conflicts: [
    {
      blockId: "node_cover_01",
      kind: "modified",
      currentAuthor: "user",
      currentContent: "封面打样：周一上午",
      attemptedContent: "封面打样：周五下午",
      reason: "Concurrent human edit on same canvas node",
    },
  ],
};

const C1_SHREDDED_410_ERROR: CompartmentShreddedError = {
  code: "compartment_shredded",
  error: "CompartmentShredded: space 'sp_winter_issue' was crypto-shredded",
  compartmentId: "cmp_winter_issue",
  shreddedSpaceId: "sp_winter_issue",
  shreddedAtMs: T0 + 5_000,
  snapshotCursor: 50,
};

const C1_SHREDDED_POST_EVENT: CompartmentShreddedDaemonEvent = {
  cursor: 50,
  type: "compartment.shredded",
  spaceId: null,
  entityId: "cmp_winter_issue",
  authorityEpoch: 4,
  timestampMs: T0 + 5_000,
  payload: {
    compartmentId: "cmp_winter_issue",
    shreddedSpaceId: "sp_winter_issue",
    shreddedAtMs: T0 + 5_000,
    reason: "user_forget_space",
  },
};

const C1_SHREDDED_PURGE_RESULT: ThreadLedgerReconcileResult = {
  nextState: {
    spaceId: "sp_winter_issue",
    conversationId: "conv_editorial_01",
    localAppliedCursor: 50,
    shreddedCompartmentIds: ["cmp_winter_issue"],
    shreddedSpaceIds: ["sp_winter_issue"],
    entries: [],
    deliveredOutboxThroughCursor: 50,
    tombstoned: true,
  },
  applied: true,
  triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
  actions: ["purge_local_cache"],
};

const C1_EXPLICIT_STOP_RESPONSE: S2RunStopResponse = {
  ok: true,
  runId: "run_turn_01",
  spaceId: "sp_winter_issue",
  state: "stop_requested",
  stopRequested: true,
  alreadyTerminal: false,
  attemptStatus: "running",
  abortReason: "user_stop",
  snapshotCursor: 47,
};

const C1_EXPLICIT_STOP_EVENT: ThreadLedgerEvent = {
  kind: "explicit_stop",
  entryId: "entry_turn_01",
  runId: "run_turn_01",
  cursor: 47,
  occurredAtMs: T0 + 3_000,
};

const C1_LATE_STREAM_CHUNK_EVENT: ThreadLedgerEvent = {
  kind: "stream_chunk",
  entryId: "entry_turn_01",
  runId: "run_turn_01",
  turnId: "turn_01",
  cursor: 47,
  sequenceNo: 19,
  delta: "（停止后迟到的流式尾部片段，必须丢弃）",
  receivedAtMs: T0 + 3_200,
};

const C1_OBSERVER_DETACH_EVENT: ThreadLedgerEvent = {
  kind: "observer_detached",
  entryId: "entry_turn_01",
  reason: "tab_hidden",
  occurredAtMs: T0 + 1_800,
};

const C1_DUPLICATE_FIBER_DECISION_EVENT: ThreadLedgerEvent = {
  kind: "fiber_decision_started",
  entryId: "entry_turn_01",
  fiberId: "fiber_batch_01",
  approved: true,
  occurredAtMs: T0 + 1_600,
};

const C1_CONFLICT_ALREADY_SETTLED_EVENT: ThreadLedgerEvent = {
  kind: "conflict_409",
  entryId: "entry_turn_01",
  error: C1_CONFLICT_409_ALREADY_SETTLED,
  occurredAtMs: T0 + 2_100,
};

const C1_CONFLICT_WAKE_REJECTED_EVENT: ThreadLedgerEvent = {
  kind: "conflict_409",
  entryId: "entry_turn_01",
  error: C1_CONFLICT_409_WAKE_REJECTED,
  occurredAtMs: T0 + 2_300,
};

const C1_SHREDDED_410_EVENT: ThreadLedgerEvent = {
  kind: "shredded_410",
  error: C1_SHREDDED_410_ERROR,
  occurredAtMs: T0 + 5_000,
};

const C1_OUTBOX_BATCH_EVENT: ThreadLedgerEvent = {
  kind: "outbox_batch",
  batchId: "outbox_batch_coalesced_01",
  deliveredThroughCursor: 64,
  itemIds: ["ob_item_01", "ob_item_02"],
  disposition: "coalesced",
  hasPendingApproval: false,
  receivedAtMs: T0 + 70_000,
};

/** Golden 9/9 `ThreadLedgerEvent.kind` × 9/9 `THREAD_LEDGER_RULE_IDS` (`R1..R9`) matrix. */
const C1_GOLDEN_CASES: readonly ThreadLedgerGoldenCase[] = [
  {
    id: "r1_ws_out_of_order_rejected",
    initialState: C1_ACTIVE_STREAM_SNAPSHOT,
    event: { kind: "ws_event", event: C1_WS_OUT_OF_ORDER_STALE },
    expectedResult: {
      nextState: C1_ACTIVE_STREAM_SNAPSHOT,
      applied: false,
      triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
      rejectedReason: "WS event cursor (41) <= localAppliedCursor (42)",
      actions: ["none"],
    },
  },
  {
    id: "r1_r2_stale_http_snapshot_rejected",
    initialState: C1_ACTIVE_STREAM_SNAPSHOT,
    event: C1_STALE_HTTP_SNAPSHOT_EVENT,
    expectedResult: C1_STALE_HTTP_REJECTED_RESULT,
  },
  {
    id: "r3_shredded_410_purges_cache",
    initialState: C1_ACTIVE_STREAM_SNAPSHOT,
    event: C1_SHREDDED_410_EVENT,
    expectedResult: C1_SHREDDED_PURGE_RESULT,
  },
  {
    id: "r4_duplicate_fiber_decision_blocked",
    initialState: C1_SUSPENDED_FIBER_SNAPSHOT,
    event: C1_DUPLICATE_FIBER_DECISION_EVENT,
    expectedResult: {
      nextState: C1_SUSPENDED_FIBER_SNAPSHOT,
      applied: false,
      triggeredRules: ["R4_SINGLE_DECISION_PER_FIBER"],
      rejectedReason: "Decision already in_flight for suspendedFiberId 'fiber_batch_01'",
      actions: ["none"],
    },
  },
  {
    id: "r5_409_already_settled_refreshes_terminal",
    initialState: C1_SUSPENDED_FIBER_SNAPSHOT,
    event: C1_CONFLICT_ALREADY_SETTLED_EVENT,
    expectedResult: {
      nextState: {
        ...C1_SUSPENDED_FIBER_SNAPSHOT,
        localAppliedCursor: 45,
        entries: [
          {
            ...C1_SUSPENDED_FIBER_SNAPSHOT.entries[0]!,
            phase: "settled",
            fiberDecisionState: "settled",
            suspendedFiberId: null,
            lastAppliedCursor: 45,
            lastUpdatedAtMs: T0 + 2_100,
          },
        ],
      },
      applied: true,
      triggeredRules: ["R4_SINGLE_DECISION_PER_FIBER", "R5_CONFLICT_409_ROUTING"],
      actions: ["refresh_terminal_status"],
    },
  },
  {
    id: "r5_409_wake_rejected_invalidates_card",
    initialState: C1_SUSPENDED_FIBER_SNAPSHOT,
    event: C1_CONFLICT_WAKE_REJECTED_EVENT,
    expectedResult: {
      nextState: {
        ...C1_SUSPENDED_FIBER_SNAPSHOT,
        localAppliedCursor: 46,
        entries: [
          {
            ...C1_SUSPENDED_FIBER_SNAPSHOT.entries[0]!,
            fiberDecisionState: "stale",
            suspendedFiberId: null,
            lastAppliedCursor: 46,
            lastUpdatedAtMs: T0 + 2_300,
          },
        ],
      },
      applied: true,
      triggeredRules: ["R5_CONFLICT_409_ROUTING"],
      actions: ["invalidate_fiber_card"],
    },
  },
  {
    id: "r6_observer_detach_never_stops_run",
    initialState: C1_ACTIVE_STREAM_SNAPSHOT,
    event: C1_OBSERVER_DETACH_EVENT,
    expectedResult: {
      nextState: {
        ...C1_ACTIVE_STREAM_SNAPSHOT,
        entries: [
          {
            ...C1_ACTIVE_STREAM_SNAPSHOT.entries[0]!,
            phase: "detached_running",
            observerConnected: false,
            stopRequested: false,
            lastUpdatedAtMs: T0 + 1_800,
          },
        ],
      },
      applied: true,
      triggeredRules: ["R6_DISCONNECT_DETACH_ONLY"],
      actions: ["none"],
    },
  },
  {
    id: "r7_explicit_stop_latches_stopping_state",
    initialState: C1_ACTIVE_STREAM_SNAPSHOT,
    event: C1_EXPLICIT_STOP_EVENT,
    expectedResult: {
      nextState: C1_STOPPING_SNAPSHOT,
      applied: true,
      triggeredRules: ["R7_DROP_LATE_STREAM_AFTER_STOP"],
      actions: ["none"],
    },
  },
  {
    id: "r7_late_stream_chunk_dropped_after_stop",
    initialState: C1_STOPPING_SNAPSHOT,
    event: C1_LATE_STREAM_CHUNK_EVENT,
    expectedResult: {
      nextState: C1_STOPPING_SNAPSHOT,
      applied: false,
      triggeredRules: ["R7_DROP_LATE_STREAM_AFTER_STOP"],
      rejectedReason: "Dropped late stream chunk after explicit user stop",
      actions: ["none"],
    },
  },
  {
    id: "r8_outbox_batch_idempotent_merge",
    initialState: {
      ...C1_ACTIVE_STREAM_SNAPSHOT,
      localAppliedCursor: 62,
      deliveredOutboxThroughCursor: 62,
      entries: [
        {
          ...C1_ACTIVE_STREAM_SNAPSHOT.entries[0]!,
          phase: "settled",
          lastAppliedCursor: 62,
          appliedOutboxItemIds: ["ob_item_01"],
        },
      ],
    },
    event: C1_OUTBOX_BATCH_EVENT,
    expectedResult: {
      nextState: {
        ...C1_ACTIVE_STREAM_SNAPSHOT,
        localAppliedCursor: 64,
        deliveredOutboxThroughCursor: 64,
        entries: [
          {
            ...C1_ACTIVE_STREAM_SNAPSHOT.entries[0]!,
            phase: "settled",
            lastAppliedCursor: 64,
            lastUpdatedAtMs: T0 + 70_000,
            appliedOutboxItemIds: ["ob_item_01", "ob_item_02"],
          },
        ],
      },
      applied: true,
      triggeredRules: ["R8_IDEMPOTENT_OUTBOX_MERGE"],
      actions: ["none"],
    },
  },
  {
    id: "r9_interrupted_restart_locks_replay",
    initialState: C1_ACTIVE_STREAM_SNAPSHOT,
    event: { kind: "ws_event", event: C1_WS_INTERRUPTED_RESTART },
    expectedResult: {
      nextState: {
        ...C1_ACTIVE_STREAM_SNAPSHOT,
        localAppliedCursor: 49,
        entries: [
          {
            ...C1_ACTIVE_STREAM_SNAPSHOT.entries[0]!,
            phase: "settled",
            replayForbidden: true,
            stopReason: "daemon_restart",
            lastAppliedCursor: 49,
            lastUpdatedAtMs: T0 + 4_500,
          },
        ],
      },
      applied: true,
      triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE", "R9_NO_BLIND_REPLAY_ON_INTERRUPTED"],
      actions: ["disable_replay_control"],
    },
  },
];

export const G1_C1_RECONCILE_FIXTURES = {
  activeStreamSnapshot: C1_ACTIVE_STREAM_SNAPSHOT,
  staleHttpSnapshotEvent: C1_STALE_HTTP_SNAPSHOT_EVENT,
  staleHttpRejectedResult: C1_STALE_HTTP_REJECTED_RESULT,
  wsOutOfOrderStaleEvent: C1_WS_OUT_OF_ORDER_STALE,
  wsCatchUpValidEvent: C1_WS_CATCHUP_VALID,
  wsInterruptedRestartEvent: C1_WS_INTERRUPTED_RESTART,
  conflict409AlreadySettled: C1_CONFLICT_409_ALREADY_SETTLED,
  conflict409WakeRejected: C1_CONFLICT_409_WAKE_REJECTED,
  conflict409StaleRunBasis: C1_CONFLICT_409_STALE_RUN_BASIS,
  conflict409CanvasRevision: C1_CONFLICT_409_CANVAS_REVISION,
  shredded410Error: C1_SHREDDED_410_ERROR,
  shreddedPostEvent: C1_SHREDDED_POST_EVENT,
  shreddedPurgeResult: C1_SHREDDED_PURGE_RESULT,
  explicitStopResponse: C1_EXPLICIT_STOP_RESPONSE,
  explicitStopEvent: C1_EXPLICIT_STOP_EVENT,
  lateStreamChunkEvent: C1_LATE_STREAM_CHUNK_EVENT,
  observerDetachEvent: C1_OBSERVER_DETACH_EVENT,
  duplicateFiberDecisionEvent: C1_DUPLICATE_FIBER_DECISION_EVENT,
  outboxBatchEvent: C1_OUTBOX_BATCH_EVENT,
  goldenCases: C1_GOLDEN_CASES,
} as const;
