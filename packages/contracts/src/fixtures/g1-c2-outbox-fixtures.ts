import type {
  ConversationTurnsResponse,
  DetachedRunStatusView,
  OutboxDeliveryBatch,
  OutboxDeliveryCursor,
  PyramidSummary,
  S2ResumeResponse,
} from "../index.ts";
import { G1_FIXTURE_T0 } from "./g1-c1-reconcile-fixtures.ts";

// ============================================================================
// Silan G1 Deterministic Fixtures: C-2 Detached Runs, Two-Line/Pyramid
// Receipts, Resume & Outbox Watermark Modes
// ============================================================================

const T0 = G1_FIXTURE_T0;

const C2_COMPLEX_PYRAMID_SUMMARY: PyramidSummary = {
  headline:
    "冬季刊两篇稿件、排版校对表与《冬季刊核对说明》均已统一为周一打样；纸张口径延续本期铜版纸例外并在下期说明中标注恢复哑光纸，所有人工手改段落保持原样未动。",
  artifactRefs: [
    { kind: "note", id: "note_winter_01", label: "冬季刊核对说明", revision: 4 },
    { kind: "file", id: "drafts/foreword.md", label: "卷首语初稿" },
    { kind: "file", id: "drafts/layout-checklist.md", label: "排版校对表" },
  ],
  evidenceBullets: [
    "已同步更新卷首语与排版校对表中的打样日期为周一上午 10:00，避免印厂排期冲突。",
    "《冬季刊核对说明》版本推进至 v4，原位保留你手改的印厂联系人与样张签收条款。",
    "明确记录本期铜版纸例外仅适用于冬季刊，同时在下期筹备项保留恢复哑光纸的提醒。",
    "本次后台整理未触发任何对外发信或付款操作，全部待发邮件保持本地草稿态等待确认。",
  ],
  pendingDecision: null,
};

const C2_COMPLETED_RUN_VIEW: DetachedRunStatusView = {
  runId: "run_turn_02",
  attemptId: "att_turn_02_a1",
  attemptCount: 1,
  spaceId: "sp_winter_issue",
  conversationId: "conv_editorial_01",
  turnId: "turn_02",
  clientRequestId: "creq_winter_02",
  attemptStatus: "completed",
  runStatus: "completed",
  stopReason: null,
  suspendedFiberId: null,
  replayForbidden: false,
  startedAtMs: T0 + 10_000,
  endedAtMs: T0 + 18_500,
  knownCostUsd: 0.014,
  costState: "reported",
  effectState: "confirmed",
  dispatchedEffectIds: ["batch:batch_winter_02", "note:note_winter_01"],
  unknownEffectIds: [],
  batches: [
    {
      batchId: "batch_winter_02",
      status: "committed",
      summary: "统一冬季刊卷首语与打样说明日期",
      fiberId: "fiber_batch_02",
      filesCount: 2,
      notesCount: 1,
      undoable: true,
      conflictPaths: [],
      ambiguousEffectIds: [],
    },
  ],
  notes: [{ noteId: "note_winter_01", title: "冬季刊核对说明", revision: 4, updatedAtMs: T0 + 18_000 }],
  touchedNotes: [{ noteId: "note_winter_01", title: "冬季刊核对说明", revision: 4, source: "batch_coedit" }],
  tools: [
    {
      callId: "call_patch_02",
      toolName: "files_patch_batch",
      status: "ok",
      stepIndex: 2,
      batchId: "batch_winter_02",
      noteIds: ["note_winter_01"],
    },
  ],
  hasCommittedTurn: true,
  replyText: "已更新冬季刊两篇稿件与核对说明，并保留人工手改段落。",
  turn: {
    id: "turn_02",
    conversationId: "conv_editorial_01",
    assistantReply: "已更新冬季刊两篇稿件与核对说明，并保留人工手改段落。",
    mode: "model",
    createdAtMs: T0 + 18_500,
  },
  snapshotCursor: 62,
  twoLineReceipt: {
    actionLine: "已落盘：更新 2 份稿件与《冬季刊核对说明》（版本 v4），未改动人工锁定段落。",
    remainingLine: "剩余任务：无未完成步骤，可直接点开原件核对。",
    pendingSuspension: null,
  },
  pyramidSummary: C2_COMPLEX_PYRAMID_SUMMARY,
};

const C2_OUTBOX_COALESCED_BATCH: OutboxDeliveryBatch = {
  batchId: "outbox_batch_coalesced_01",
  spaceId: "sp_winter_issue",
  conversationId: "conv_editorial_01",
  deliveredThroughCursor: 64,
  lastBatchDeliveredAtMs: T0 + 70_000,
  coalesceWindowMs: 60_000,
  disposition: "coalesced",
  snapshotCursor: 64,
  items: [
    {
      itemId: "ob_item_01",
      runId: "run_turn_02",
      attemptId: "att_turn_02_a1",
      spaceId: "sp_winter_issue",
      conversationId: "conv_editorial_01",
      turnId: "turn_02",
      runStatus: "completed",
      disposition: "coalesced",
      eventCursor: 62,
      enqueuedAtMs: T0 + 18_500,
      deliveredAtMs: T0 + 70_000,
      suspendedFiberId: null,
      replayForbidden: false,
      twoLineReceipt: C2_COMPLETED_RUN_VIEW.twoLineReceipt,
      pyramidSummary: C2_COMPLEX_PYRAMID_SUMMARY,
      touchedNotes: C2_COMPLETED_RUN_VIEW.touchedNotes ?? [],
    },
    {
      itemId: "ob_item_02",
      runId: "run_turn_03",
      attemptId: "att_turn_03_a1",
      spaceId: "sp_winter_issue",
      conversationId: "conv_editorial_01",
      turnId: "turn_03",
      runStatus: "completed",
      disposition: "coalesced",
      eventCursor: 64,
      enqueuedAtMs: T0 + 42_000,
      deliveredAtMs: T0 + 70_000,
      suspendedFiberId: null,
      replayForbidden: false,
      touchedNotes: [],
    },
  ],
};

const C2_OUTBOX_IMMEDIATE_APPROVAL_BATCH: OutboxDeliveryBatch = {
  batchId: "outbox_batch_immediate_01",
  spaceId: "sp_winter_issue",
  conversationId: "conv_editorial_01",
  deliveredThroughCursor: 66,
  lastBatchDeliveredAtMs: T0 + 72_000,
  coalesceWindowMs: 0,
  disposition: "immediate_approval",
  snapshotCursor: 66,
  items: [
    {
      itemId: "ob_item_approval_01",
      runId: "run_turn_04",
      attemptId: "att_turn_04_a1",
      spaceId: "sp_winter_issue",
      conversationId: "conv_editorial_01",
      turnId: "turn_04",
      runStatus: "suspended",
      disposition: "immediate_approval",
      eventCursor: 66,
      enqueuedAtMs: T0 + 72_000,
      deliveredAtMs: T0 + 72_000,
      suspendedFiberId: "fiber_confirm_04",
      replayForbidden: false,
      twoLineReceipt: {
        actionLine: "已暂存：冬季刊外发邮件草稿，尚未向印厂发出。",
        remainingLine: "等待你确认是否立即发出或继续保留本地草稿。",
        pendingSuspension: {
          fiberId: "fiber_confirm_04",
          kind: "mcp_effect",
          summary: "对外发送冬季刊打样确认邮件",
          batchId: null,
          approvalHorizon: {
            kind: "irreversible_immediate",
            actionKind: "external_send",
            revocable: false,
            recipientOrTarget: "proof@printshop.example",
            recurrence: "one_time",
            taintedByExternalInput: false,
          },
        },
      },
      touchedNotes: [],
    },
  ],
};

const C2_OUTBOX_SUPPRESSED_CURSOR: OutboxDeliveryCursor = {
  spaceId: "sp_winter_issue",
  conversationId: "conv_editorial_01",
  deliveredThroughCursor: 68,
  lastBatchDeliveredAtMs: T0 + 130_000,
  coalesceWindowMs: 60_000,
  disposition: "suppressed_no_new_finding",
  items: [],
};

const C2_INTERRUPTED_RESTART_VIEW: DetachedRunStatusView = {
  runId: "run_turn_05",
  attemptId: "att_turn_05_a1",
  attemptCount: 1,
  spaceId: "sp_winter_issue",
  conversationId: "conv_editorial_01",
  turnId: "turn_05",
  clientRequestId: "creq_winter_05",
  attemptStatus: "interrupted",
  runStatus: "interrupted",
  stopReason: "daemon_restart",
  suspendedFiberId: null,
  replayForbidden: true,
  startedAtMs: T0 + 140_000,
  endedAtMs: T0 + 148_000,
  knownCostUsd: 0.008,
  costState: "unsettled",
  effectState: "outcome_unknown",
  dispatchedEffectIds: ["eff_file_write_05"],
  unknownEffectIds: ["eff_file_write_05"],
  batches: [],
  notes: [],
  tools: [{ callId: "call_write_05", toolName: "files_patch_batch", status: "error", stepIndex: 1 }],
  hasCommittedTurn: false,
  replyText: null,
  turn: null,
  snapshotCursor: 70,
  twoLineReceipt: {
    actionLine: "已中断（服务重启）：存在 1 项结果未知的写入（eff_file_write_05），已禁止自动重放。",
    remainingLine: "请先核对原件实际状态，再决定是否发起新任务。",
    pendingSuspension: null,
  },
};

const C2_RESUME_RESPONSE_WITH_NOTE: S2ResumeResponse = {
  status: "committed",
  fiberId: "fiber_batch_02",
  batchId: "batch_winter_02",
  continuationCompleted: true,
  continuationDetached: true,
  continuationRunId: "run_turn_02",
  continuationAttemptId: "att_turn_02_a2",
  replyText: "已采纳你补充的“保留周一上午窗口”附言并完成续跑。",
  batchIds: ["batch_winter_02"],
  suspendedFiberId: null,
  touchedNotes: C2_COMPLETED_RUN_VIEW.touchedNotes,
  approvalNoteApplied: true,
  snapshotCursor: 62,
  twoLineReceipt: C2_COMPLETED_RUN_VIEW.twoLineReceipt,
};

const C2_CONVERSATION_TURNS_SNAPSHOT: ConversationTurnsResponse = {
  spaceId: "sp_winter_issue",
  conversationId: "conv_editorial_01",
  snapshotCursor: 70,
  turns: [
    {
      id: "turn_02",
      conversationId: "conv_editorial_01",
      turnWeight: "heavyweight",
      userPrompt: "把两篇初稿和核对说明都统一到周一打样。",
      assistantReply: "已更新冬季刊两篇稿件与核对说明，并保留人工手改段落。",
      provider: "openai",
      modelId: "gpt-5.4",
      speaker: { kind: "silan", harness: "s2" },
      mode: "model",
      citations: [],
      createdAtMs: T0 + 18_500,
      touchedNotes: C2_COMPLETED_RUN_VIEW.touchedNotes,
    },
  ],
  runs: [C2_COMPLETED_RUN_VIEW, C2_INTERRUPTED_RESTART_VIEW],
  touchedNotes: C2_COMPLETED_RUN_VIEW.touchedNotes,
};

export const G1_C2_DETACHED_OUTBOX_FIXTURES = {
  completedRunView: C2_COMPLETED_RUN_VIEW,
  complexPyramidSummary: C2_COMPLEX_PYRAMID_SUMMARY,
  outboxCoalescedBatch: C2_OUTBOX_COALESCED_BATCH,
  outboxImmediateApprovalBatch: C2_OUTBOX_IMMEDIATE_APPROVAL_BATCH,
  outboxSuppressedCursor: C2_OUTBOX_SUPPRESSED_CURSOR,
  interruptedRestartView: C2_INTERRUPTED_RESTART_VIEW,
  resumeResponseWithNote: C2_RESUME_RESPONSE_WITH_NOTE,
  conversationTurnsSnapshot: C2_CONVERSATION_TURNS_SNAPSHOT,
} as const;
