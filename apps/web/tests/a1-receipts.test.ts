import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { SilanApiError } from "../src/api/silanTransport.ts";
import { resumeS2Fiber, resumeS2FiberWithMeta } from "../src/api/s2Api.ts";
import { queryKeys } from "../src/lib/queryKeys.ts";
import { classifyS2ResumeError, describeS2ResumeReceipt } from "../src/lib/s2ResumeOutcome.ts";
import {
  getS2DecisionState,
  s2DecisionQueryKey,
  submitS2Decision,
  type S2DecisionSharedState,
} from "../src/hooks/useS2Decision.ts";
import type { BatchCoEditManifest, S2ExecutionTrace, S2FiberResumeOutcome } from "../src/lib/v05Contracts.ts";
import { S2ExecutionTimeline, describeTimelineResumeOutcome } from "../src/ui/ai/S2ExecutionTimeline.tsx";
import { S2BatchConfirmCard, S2TurnAttachment, describeBatchResumeOutcome } from "../src/ui/ai/S2BatchConfirmCard.tsx";
import { BANNED_BRAND_TERMS } from "../../../scripts/brand-terms.ts";

function makeBatch(overrides: Partial<BatchCoEditManifest> = {}): BatchCoEditManifest {
  return {
    manifestVersion: 1,
    batchId: "batch-1",
    spaceId: "sp-1",
    compartmentId: "cmp-1",
    summary: "统一两份稿件格式",
    fiberId: "fib-1",
    fiberGeneration: 1,
    programHash: "prog-hash",
    actorScope: "silan:brain",
    noteAuthor: "silan",
    actorId: "human",
    botId: null,
    botCompartmentId: null,
    targetScope: "space:sp-1",
    manifestDigestSha256: "digest-1",
    authorityEpoch: 1,
    mandateFingerprint: "fp-1",
    trustCellEligible: false,
    trustCellId: null,
    status: "staged",
    files: [
      {
        path: "intro.md",
        canonicalPath: "/work/intro.md",
        preassignedEffectId: "eff-1",
        expectedPreState: { existed: true, sha256: "h1" },
        newContent: "已校对",
        createParents: false,
        unifiedDiff: "@@ -1 +1 @@\n-初稿\n+已校对",
        bytesChanged: 9,
        commitState: "pending",
      },
    ],
    notes: [],
    priorNoteSnapshots: [],
    notesRestored: false,
    ambiguousEffectIds: [],
    conflictPaths: [],
    ownership: { ownerSpaceId: "sp-1", ownerBotId: null, runId: "run-1" },
    createdAtMs: 1000,
    updatedAtMs: 1000,
    ...overrides,
  };
}

function makeTrace(overrides: Partial<S2ExecutionTrace> = {}): S2ExecutionTrace {
  return {
    runId: "run-1",
    stepsExecuted: 2,
    modelCalls: 1,
    compactionsTriggered: 0,
    compactedResultCount: 0,
    suspendedFiberId: "fib-1",
    batchIds: ["batch-1"],
    pcTaint: "L_public",
    remainingFuel: 18,
    toolCalls: [
      { stepIndex: 0, callId: "c1", toolName: "doc_read_window", effectClass: "pure_read", status: "ok", durationMs: 12, compacted: false },
      { stepIndex: 1, callId: "c2", toolName: "files_patch_batch", effectClass: "reversible", status: "suspended", durationMs: 8, compacted: false, batchId: "batch-1", fiberId: "fib-1" },
    ],
    ...overrides,
  };
}

function createTestQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
}

function renderWithClient(qc: QueryClient, node: React.ReactElement): string {
  return renderToStaticMarkup(React.createElement(QueryClientProvider, { client: qc }, node));
}

function assertNoBannedBrandTerms(text: string): void {
  for (const term of BANNED_BRAND_TERMS) {
    assert.ok(!text.includes(term), `Output must not contain banned brand term "${term}": ${text}`);
  }
}

test("A1-1: resumeS2Fiber preserves legacy return shape and only falls back on explicit unrecognized continueRun 400", async () => {
  const bodies: unknown[] = [];
  let attempt = 0;
  const legacyRes = await resumeS2FiberWithMeta("sp-1", "fib-1", { approved: true, continueRun: true }, {
    async request<T>(_m: string, _p: string, body?: unknown): Promise<T> {
      bodies.push(body);
      attempt += 1;
      if (attempt === 1) throw new SilanApiError(400, "ValidationError", "Unrecognized key(s) in object: 'continueRun'");
      return { status: "confirmed", fiberId: "fib-1", batchId: null } as T;
    },
  });
  assert.equal(legacyRes.requestedContinueRun, true);
  assert.equal(legacyRes.legacyFallback, true);
  assert.deepEqual(legacyRes.outcome, { status: "confirmed", fiberId: "fib-1", batchId: null });
  assert.deepEqual(bodies, [{ approved: true, continueRun: true }, { approved: true }]);

  // Legacy wrapper keeps exact original return shape
  const rawRes = await resumeS2Fiber("sp-1", "fib-1", { approved: true }, {
    async request<T>(): Promise<T> {
      return { status: "confirmed", fiberId: "fib-1", batchId: null } as T;
    },
  });
  assert.deepEqual(rawRes, { status: "confirmed", fiberId: "fib-1", batchId: null });

  // Must NOT fallback on invalid continueRun type, unrelated unrecognized key, or non-400 status
  const nonFallbackErrors = [
    new SilanApiError(400, "ValidationError", "Expected boolean for continueRun"),
    new SilanApiError(400, "ValidationError", "Unrecognized key(s) in object: 'bogusKey'"),
    new SilanApiError(409, "FiberAlreadySettled", "Unrecognized key continueRun"),
    new SilanApiError(410, "CompartmentShredded", "continueRun gone"),
  ];
  for (const err of nonFallbackErrors) {
    let calls = 0;
    await assert.rejects(
      () => resumeS2FiberWithMeta("sp-1", "fib-1", { approved: true, continueRun: true }, {
        async request<T>(): Promise<T> {
          calls += 1;
          throw err;
        },
      }),
      (caught) => caught === err,
    );
    assert.equal(calls, 1, `Must not blindly retry for ${err.status} ${err.message}`);
  }
});

test("A1-2: action and continuation are strictly separated across not_requested, legacy, failed, suspended_again, no_reply, reply_received, confirmed, dispatched", () => {
  const manifest = makeBatch({ status: "committed" });
  const baseCommitted = {
    status: "committed" as const,
    batchId: "batch-1",
    fiberId: "fib-1",
    manifest,
    unifiedDiffs: [],
  };

  // 1. Not requested (default continueRun: false)
  const notReq = describeS2ResumeReceipt(baseCommitted, { approved: true, requestedContinueRun: false });
  assert.equal(notReq.action.kind, "batch_committed");
  assert.equal(notReq.action.canUndoBatch, true);
  assert.equal(notReq.continuation.kind, "not_requested");
  assert.equal(notReq.timelineBadgeStatus, "paused");
  assert.equal(notReq.declaresOverallComplete, false);
  assert.match(notReq.combinedText, /本轮批量改动已应用/);
  assert.match(notReq.combinedText, /未请求自动续跑/);
  assert.doesNotMatch(notReq.combinedText, /已按指示继续执行|整件事已完成/);
  assertNoBannedBrandTerms(notReq.combinedText);

  // 2. Legacy unsupported (400 fallback) vs legacy unknown (200 without continuationCompleted)
  const legUnsup = describeS2ResumeReceipt(baseCommitted, { approved: true, requestedContinueRun: true, legacyFallback: true });
  assert.equal(legUnsup.action.kind, "batch_committed");
  assert.equal(legUnsup.action.canUndoBatch, true);
  assert.equal(legUnsup.continuation.kind, "legacy_unsupported");
  assert.equal(legUnsup.timelineSettledStatus, "failed");
  assert.ok(legUnsup.failureNotice);
  assert.match(legUnsup.combinedText, /旧版服务不支持自动续跑/);

  const legUnk = describeS2ResumeReceipt(baseCommitted, { approved: true, requestedContinueRun: true, legacyFallback: false });
  assert.equal(legUnk.continuation.kind, "legacy_unknown");
  assert.equal(legUnk.timelineSettledStatus, "failed");
  assert.ok(legUnk.failureNotice);
  assert.match(legUnk.combinedText, /旧版服务|后续状态未知/);

  // 3. Continuation failed & budget exhausted (batch commit + undo still preserved)
  const contFail = describeS2ResumeReceipt(
    { ...baseCommitted, continuationCompleted: false, continuationError: "controlled model failure" },
    { approved: true, requestedContinueRun: true },
  );
  assert.equal(contFail.action.kind, "batch_committed");
  assert.equal(contFail.action.nextBatchStatus, "committed");
  assert.equal(contFail.action.canUndoBatch, true);
  assert.equal(contFail.continuation.kind, "failed");
  assert.equal(contFail.continuation.budgetExhausted, false);
  assert.equal(contFail.timelineSettledStatus, "failed");
  assert.match(contFail.failureNotice ?? "", /本轮批量改动已应用.*controlled model failure/);

  const budgetFail = describeS2ResumeReceipt(
    { ...baseCommitted, continuationCompleted: false, continuationError: "BudgetExceededError: remaining turn budget exhausted" },
    { approved: true, requestedContinueRun: true },
  );
  assert.equal(budgetFail.continuation.kind, "failed");
  assert.equal(budgetFail.continuation.budgetExhausted, true);
  assert.match(budgetFail.combinedText, /预算耗尽/);

  // 4. New pause point takes priority EVEN when continuationCompleted === true and replyText is non-empty
  const pausedAgain = describeS2ResumeReceipt(
    {
      ...baseCommitted,
      continuationCompleted: true,
      replyText: "请再确认日期",
      suspendedFiberId: "fib-2",
      batchIds: ["batch-2"],
    },
    { approved: true, requestedContinueRun: true },
  );
  assert.equal(pausedAgain.action.kind, "batch_committed");
  assert.equal(pausedAgain.action.canUndoBatch, true);
  assert.equal(pausedAgain.continuation.kind, "suspended_again");
  assert.equal(pausedAgain.continuation.nextSuspendedFiberId, "fib-2");
  assert.deepEqual(pausedAgain.continuation.nextBatchIds, ["batch-2"]);
  assert.equal(pausedAgain.timelineBadgeStatus, "suspended");
  assert.equal(pausedAgain.declaresOverallComplete, false);
  assert.match(pausedAgain.combinedText, /再次暂停/);

  // Also picks up new pause point from s2Trace.suspendedFiberId
  const pausedViaTrace = describeS2ResumeReceipt(
    { ...baseCommitted, continuationCompleted: true, s2Trace: makeTrace({ suspendedFiberId: "fib-trace-2" }) },
    { approved: true, requestedContinueRun: true },
  );
  assert.equal(pausedViaTrace.continuation.kind, "suspended_again");
  assert.equal(pausedViaTrace.continuation.nextSuspendedFiberId, "fib-trace-2");

  // 5. Continuation completed with empty reply -> no_reply (never complete)
  const noReply = describeS2ResumeReceipt(
    { ...baseCommitted, continuationCompleted: true, replyText: "   ", suspendedFiberId: null },
    { approved: true, requestedContinueRun: true },
  );
  assert.equal(noReply.continuation.kind, "no_reply");
  assert.equal(noReply.timelineSettledStatus, "failed");
  assert.ok(noReply.failureNotice);
  assert.match(noReply.combinedText, /未返回答复/);

  // 6. Continuation completed with reply -> reply_received, STILL never declares overall task complete
  const withReply = describeS2ResumeReceipt(
    {
      ...baseCommitted,
      continuationCompleted: true,
      replyText: "已更新报价表中的单价并补充说明",
      suspendedFiberId: null,
      s2Trace: makeTrace({ suspendedFiberId: null, remainingFuel: 0 }),
    },
    { approved: true, requestedContinueRun: true },
  );
  assert.equal(withReply.continuation.kind, "reply_received");
  assert.equal(withReply.continuation.replyText, "已更新报价表中的单价并补充说明");
  assert.equal(withReply.continuation.zeroRemainingFuel, true);
  assert.equal(withReply.declaresOverallComplete, false);
  assert.equal(withReply.timelineBadgeStatus, "paused");
  assert.match(withReply.combinedText, /已更新报价表中的单价并补充说明/);
  assert.match(withReply.combinedText, /勿仅凭答复判定完成/);
  assert.match(withReply.combinedText, /剩余步数已用尽/);
  assertNoBannedBrandTerms(withReply.combinedText);

  // 7. Confirmed and Dispatched NEVER claim file edits or undoability or task completion
  const confirmed = describeBatchResumeOutcome(
    { status: "confirmed", fiberId: "fib-c", batchId: null },
    { approved: true, requestedContinueRun: false },
  );
  assert.equal(confirmed.nextStatus, null);
  assert.equal(confirmed.receipt.action.kind, "confirmed");
  assert.equal(confirmed.receipt.action.canUndoBatch, false);
  assert.match(confirmed.toast, /已确认本次请求/);
  assert.doesNotMatch(confirmed.toast, /已批准并完成|文件已改/);

  const dispatched = describeBatchResumeOutcome(
    {
      status: "dispatched",
      fiberId: "fib-d",
      kind: "mcp_effect",
      effectId: "eff-9",
      connectorId: "mail-mcp",
      toolName: "draft_send",
      witnessSha256: "abc",
    },
    { approved: true, requestedContinueRun: false },
  );
  assert.equal(dispatched.nextStatus, null);
  assert.equal(dispatched.receipt.action.kind, "dispatched");
  assert.equal(dispatched.receipt.action.canUndoBatch, false);
  assert.match(dispatched.receipt.combinedText, /已派发外部工具调用/);
  assert.match(dispatched.receipt.combinedText, /外部结果需另行核对/);
  assert.doesNotMatch(dispatched.receipt.combinedText, /eff-9|外部成功|整件事已完成/);
  assertNoBannedBrandTerms(dispatched.receipt.combinedText);
});

test("A1-3: negative actions stay preserved even with continuation reply, and unforwarded notes never claim adoption", () => {
  const manifest = makeBatch();

  // Rejected + replyText still keeps rejected status & fact
  const rejWithReply = describeTimelineResumeOutcome(
    { status: "rejected", fiberId: "fib-1", batchId: "batch-1", continuationCompleted: true, replyText: "已收到拒绝意见" },
    "请改用周一打样",
    { approved: false, requestedContinueRun: true },
  );
  assert.equal(rejWithReply.status, "rejected");
  assert.equal(rejWithReply.receipt.action.kind, "rejected");
  assert.equal(rejWithReply.receipt.continuation.kind, "reply_received");
  assert.equal(rejWithReply.receipt.noteStatus, "forwarded_to_rejection_continuation");
  assert.match(rejWithReply.text, /已拒绝本轮改动/);
  assert.match(rejWithReply.text, /是否采纳请核对/);
  assert.doesNotMatch(rejWithReply.text, /已按插话|已按指示|已采纳/);

  // Rejected without continuation -> note recorded for rejection only
  const rejNoCont = describeTimelineResumeOutcome(
    { status: "rejected", fiberId: "fib-1", batchId: null },
    "先停一下",
    { approved: false, requestedContinueRun: false },
  );
  assert.equal(rejNoCont.status, "rejected");
  assert.equal(rejNoCont.receipt.noteStatus, "recorded_for_rejection_only");
  assert.match(rejNoCont.text, /未透传到后续执行/);
  assert.doesNotMatch(rejNoCont.text, /已按插话|已按指示|已采纳/);

  // Approved with note -> daemon never forwards reason, so noteStatus MUST be not_forwarded
  const appWithNote = describeTimelineResumeOutcome(
    { status: "committed", batchId: "batch-1", fiberId: "fib-1", manifest: { ...manifest, status: "committed" }, unifiedDiffs: [] },
    "顺便改一下报价单价",
    { approved: true, requestedContinueRun: false },
  );
  assert.equal(appWithNote.receipt.noteStatus, "not_forwarded");
  assert.match(appWithNote.text, /附言未透传/);
  assert.doesNotMatch(appWithNote.text, /已按指示|已采纳/);

  // Rolled back & compensation_incomplete + replyText still stay failed and preserve failure line
  const rbWithReply = describeBatchResumeOutcome(
    {
      status: "rolled_back",
      batchId: "batch-1",
      fiberId: "fib-1",
      manifest: { ...manifest, status: "rolled_back" },
      unifiedDiffs: [],
      error: "disk conflict",
      continuationCompleted: true,
      replyText: "我会重新准备",
    },
    { approved: true, requestedContinueRun: true },
  );
  assert.equal(rbWithReply.nextStatus, "rolled_back");
  assert.equal(rbWithReply.receipt.timelineSettledStatus, "failed");
  assert.match(rbWithReply.failureNotice ?? "", /执行回滚，未提交改动.*disk conflict.*我会重新准备/);

  const ciWithReply = describeBatchResumeOutcome(
    {
      status: "compensation_incomplete",
      batchId: "batch-1",
      fiberId: "fib-1",
      manifest: { ...manifest, status: "compensation_incomplete" },
      unifiedDiffs: [],
      error: "partial restore",
      continuationCompleted: true,
      replyText: "后续建议重跑",
    },
    { approved: true, requestedContinueRun: true },
  );
  assert.equal(ciWithReply.nextStatus, "compensation_incomplete");
  assert.equal(ciWithReply.receipt.action.requiresManualFileCheck, true);
  assert.equal(ciWithReply.receipt.timelineSettledStatus, "failed");
  assert.match(ciWithReply.failureNotice ?? "", /补偿未完成，请核查文件状态.*partial restore/);
});

test("A1-4: classifyS2ResumeError distinguishes 409 wake_rejected, 409 already_settled, other 409 conflicts, 410 shredded, and generic errors", () => {
  const wake = classifyS2ResumeError(
    new SilanApiError(409, "HTTP_409", "Conflict", {
      status: "wake_rejected",
      fiberId: "fib-1",
      wakeState: "NeedsReauthorization",
      reason: "MandateFingerprintChanged",
    }),
  );
  assert.equal(wake.kind, "wake_rejected");
  assert.equal(wake.shouldRefresh, true);
  assert.equal(wake.shouldDisableDecision, true);
  assert.equal(wake.shouldClearStaleDisplay, false);
  assert.ok(wake.wakeRejected);

  const settled = classifyS2ResumeError(
    new SilanApiError(409, "FiberAlreadySettled: 'fib-1' is 'resumed'", "Conflict"),
  );
  assert.equal(settled.kind, "already_settled");
  assert.equal(settled.shouldRefresh, true);
  assert.equal(settled.shouldDisableDecision, true);
  assert.equal(settled.shouldClearStaleDisplay, false);
  assert.match(settled.notice, /已在其他位置处理/);

  // Non-duplicate 409 conflicts MUST NOT be mislabeled as duplicate reply
  const preState = classifyS2ResumeError(new SilanApiError(409, "PreStateMismatch: intro.md changed", "Conflict"));
  assert.equal(preState.kind, "conflict");
  assert.equal(preState.shouldRefresh, true);
  assert.match(preState.notice, /目标文件在确认前已变化/);
  assert.doesNotMatch(preState.notice, /已在其他位置处理|重复答复/);

  const noteConflict = classifyS2ResumeError(new SilanApiError(409, "NoteRevisionConflict: rev 2 != 1", "Conflict"));
  assert.equal(noteConflict.kind, "conflict");
  assert.match(noteConflict.notice, /版本冲突/);
  assert.doesNotMatch(noteConflict.notice, /已在其他位置处理|重复答复/);

  const archived = classifyS2ResumeError(new SilanApiError(409, "SpaceArchived: space 'sp-1' is archived", "Conflict"));
  assert.equal(archived.kind, "conflict");
  assert.match(archived.notice, /已归档/);

  const shredded = classifyS2ResumeError(
    new SilanApiError(410, "CompartmentShredded: originating compartment for fiber 'fib-1' was crypto-shredded", "Gone"),
  );
  assert.equal(shredded.kind, "shredded");
  assert.equal(shredded.shouldRefresh, false);
  assert.equal(shredded.shouldDisableDecision, true);
  assert.equal(shredded.shouldClearStaleDisplay, true);
  assert.match(shredded.notice, /彻底遗忘/);
  assertNoBannedBrandTerms(shredded.notice);

  const badReqErr = classifyS2ResumeError(new SilanApiError(400, "ValidationError", "invalid payload"));
  assert.equal(badReqErr.kind, "error");
  assert.equal(badReqErr.shouldRefresh, false);
  assert.equal(badReqErr.shouldDisableDecision, false);
  assert.equal(badReqErr.shouldClearStaleDisplay, false);

  const forbiddenErr = classifyS2ResumeError(new SilanApiError(403, "SovereignGateDenied", "Forbidden"));
  assert.equal(forbiddenErr.kind, "error");
  assert.equal(forbiddenErr.shouldRefresh, false);
  assert.equal(forbiddenErr.shouldDisableDecision, true);
  assert.equal(forbiddenErr.shouldClearStaleDisplay, false);

  for (const err of [
    new SilanApiError(500, "InternalError", "db busy"),
    new SilanApiError(504, "HTTP_504", "Gateway Timeout"),
    new SilanApiError(200, "InvalidResponseEnvelope", "Expected JSON object response"),
    new TypeError("Failed to fetch"),
  ]) {
    const unknown = classifyS2ResumeError(err);
    assert.equal(unknown.kind, "unknown_outcome");
    assert.equal(unknown.shouldRefresh, true);
    assert.equal(unknown.shouldDisableDecision, true);
    assert.equal(unknown.shouldClearStaleDisplay, false);
    assert.match(unknown.notice, /结果未知/);
    assertNoBannedBrandTerms(unknown.notice);
  }
});

test("A1-5: shared Query decision chain enforces single-flight and synchronizes all 3 entry points without cross-session leakage", async () => {
  const qc = createTestQueryClient();
  const stagedBatch = makeBatch({ status: "staged" });
  const committedBatch = makeBatch({ status: "committed", updatedAtMs: 2000 });
  const trace = makeTrace();

  qc.setQueryData(queryKeys.s2Batch("sp-1", "batch-1"), stagedBatch);
  qc.setQueryData(queryKeys.s2Batches("sp-1"), [stagedBatch]);

  // Verify all 3 entry points are actionable before decision
  const tlBefore = renderWithClient(qc, React.createElement(S2ExecutionTimeline, { spaceId: "sp-1", trace, suspendedFiberId: "fib-1" }));
  const convCardBefore = renderWithClient(qc, React.createElement(S2BatchConfirmCard, { spaceId: "sp-1", batchId: "batch-1", compact: true }));
  const wbCardBefore = renderWithClient(qc, React.createElement(S2BatchConfirmCard, { spaceId: "sp-1", batch: stagedBatch, compact: true }));
  assert.match(tlBefore, /暂停 \/ 插话/);
  assert.match(convCardBefore, /批准并执行/);
  assert.match(wbCardBefore, /批准并执行/);

  // Observe Query cache transitions reactively
  const observedPhases: Array<string | null> = [];
  const obs = new QueryObserver<S2DecisionSharedState | null>(qc, {
    queryKey: s2DecisionQueryKey("sp-1", "fib-1"),
    queryFn: () => getS2DecisionState(qc, "sp-1", "fib-1"),
    enabled: false,
  });
  const unsub = obs.subscribe((res) => {
    observedPhases.push(res.data?.phase ?? null);
  });

  // Concurrent double submit across two entry points fires STRICTLY ONE POST
  let resolvePost!: (val: S2FiberResumeOutcome) => void;
  let postCount = 0;
  const requester = {
    async request<T>(): Promise<T> {
      postCount += 1;
      return new Promise<T>((resolve) => {
        resolvePost = (val) => resolve(val as T);
      });
    },
  };

  const p1 = submitS2Decision(qc, {
    spaceId: "sp-1",
    fiberId: "fib-1",
    batchId: "batch-1",
    approved: true,
    continueRun: true,
    requester,
  });
  const p2 = submitS2Decision(qc, {
    spaceId: "sp-1",
    fiberId: "fib-1",
    batchId: "batch-1",
    approved: false,
    requester,
  });

  assert.equal(postCount, 1, "Concurrent clicks across entry points must emit strictly 1 POST");
  assert.equal(getS2DecisionState(qc, "sp-1", "fib-1")?.phase, "submitting");

  // While submitting, all 3 entry points disable actions
  const tlBusy = renderWithClient(qc, React.createElement(S2ExecutionTimeline, { spaceId: "sp-1", trace, suspendedFiberId: "fib-1" }));
  assert.doesNotMatch(tlBusy, /暂停 \/ 插话/);

  resolvePost({
    status: "committed",
    batchId: "batch-1",
    fiberId: "fib-1",
    manifest: committedBatch,
    unifiedDiffs: [],
    continuationCompleted: false,
    continuationError: "controlled model failure",
  });

  const [r1, r2] = await Promise.all([p1, p2]);
  unsub();
  assert.equal(r1.deduplicated, false);
  assert.equal(r2.deduplicated, true);
  assert.equal(r1.receipt?.action.kind, "batch_committed");
  assert.equal(r1.receipt?.continuation.kind, "failed");
  assert.ok(observedPhases.includes("submitting"));
  assert.ok(observedPhases.includes("settled"));

  // A 3rd post-settled click is also blocked with 0 extra network calls
  const r3 = await submitS2Decision(qc, {
    spaceId: "sp-1",
    fiberId: "fib-1",
    batchId: "batch-1",
    approved: true,
    requester,
  });
  assert.equal(r3.deduplicated, true);
  assert.equal(postCount, 1);

  // All 3 entry points immediately disable old controls, preserve undo on batch cards, and show the honest failure receipt
  const tlAfter = renderWithClient(qc, React.createElement(S2ExecutionTimeline, { spaceId: "sp-1", trace, suspendedFiberId: "fib-1" }));
  const convCardAfter = renderWithClient(qc, React.createElement(S2BatchConfirmCard, { spaceId: "sp-1", batchId: "batch-1", compact: true }));
  const wbCardAfter = renderWithClient(qc, React.createElement(S2BatchConfirmCard, { spaceId: "sp-1", batch: stagedBatch, compact: true }));

  assert.doesNotMatch(tlAfter, /暂停 \/ 插话/);
  assert.match(tlAfter, /未完成/);
  assert.match(tlAfter, /本轮批量改动已应用/);
  assert.match(tlAfter, /controlled model failure/);

  for (const html of [convCardAfter, wbCardAfter]) {
    assert.doesNotMatch(html, /批准并执行/);
    assert.doesNotMatch(html, /拒绝改动/);
    assert.match(html, /一键撤回本轮全部改动/);
    assert.match(html, /role="alert"/);
    assert.match(html, /controlled model failure/);
  }

  // New pause point (`fib-2`) on same space is independent and actionable
  const tlNewPause = renderWithClient(qc, React.createElement(S2ExecutionTimeline, { spaceId: "sp-1", suspendedFiberId: "fib-2" }));
  assert.match(tlNewPause, /暂停 \/ 插话/);

  // Separate QueryClient (new session) has ZERO persisted/cross-session state
  const freshQc = createTestQueryClient();
  assert.equal(getS2DecisionState(freshQc, "sp-1", "fib-1"), null);
  const freshTl = renderWithClient(freshQc, React.createElement(S2ExecutionTimeline, { spaceId: "sp-1", trace, suspendedFiberId: "fib-1" }));
  assert.match(freshTl, /暂停 \/ 插话/);
  qc.clear();
  freshQc.clear();
});

test("A1-6: 409 already_settled refreshes queries while 410 shredded stops and clears stale cache/display across all entry points", async () => {
  // --- 409 already_settled ---
  const qc409 = createTestQueryClient();
  const batch409 = makeBatch({ batchId: "b-409", fiberId: "f-409", status: "staged" });
  qc409.setQueryData(queryKeys.s2Batch("sp-1", "b-409"), batch409);
  qc409.setQueryData(queryKeys.s2Batches("sp-1"), [batch409]);

  const invalidatedKeys: string[] = [];
  const origInvalidate = qc409.invalidateQueries.bind(qc409);
  qc409.invalidateQueries = ((filters?: { queryKey?: readonly unknown[] }) => {
    if (filters?.queryKey) invalidatedKeys.push(JSON.stringify(filters.queryKey));
    return origInvalidate(filters);
  }) as typeof qc409.invalidateQueries;

  const res409 = await submitS2Decision(qc409, {
    spaceId: "sp-1",
    fiberId: "f-409",
    batchId: "b-409",
    approved: true,
    requester: {
      async request<T>(): Promise<T> {
        throw new SilanApiError(409, "FiberAlreadySettled: 'f-409' is 'resumed'", "Conflict");
      },
    },
  });
  assert.equal(res409.error?.kind, "already_settled");
  assert.ok(invalidatedKeys.includes(JSON.stringify(queryKeys.s2Batches("sp-1"))));
  assert.ok(invalidatedKeys.includes(JSON.stringify(queryKeys.s2Batch("sp-1", "b-409"))));
  assert.ok(invalidatedKeys.includes(JSON.stringify(queryKeys.spaceSnapshot("sp-1"))));

  const card409 = renderWithClient(qc409, React.createElement(S2BatchConfirmCard, { spaceId: "sp-1", batch: batch409 }));
  const tl409 = renderWithClient(qc409, React.createElement(S2ExecutionTimeline, { spaceId: "sp-1", suspendedFiberId: "f-409" }));
  assert.doesNotMatch(card409, /批准并执行/);
  assert.match(card409, /已在其他位置处理/);
  assert.doesNotMatch(tl409, /暂停 \/ 插话/);
  assert.match(tl409, /已在其他位置处理/);

  // --- 410 shredded ---
  const qc410 = createTestQueryClient();
  const batch410 = makeBatch({ batchId: "b-410", fiberId: "f-410", summary: "敏感草稿修订", status: "staged" });
  const unrelatedBatch = makeBatch({ batchId: "b-keep", fiberId: "f-keep", summary: "另一条正常批次", status: "staged" });
  qc410.setQueryData(queryKeys.s2Batch("sp-1", "b-410"), batch410);
  qc410.setQueryData(queryKeys.s2Batches("sp-1"), [batch410, unrelatedBatch]);

  let invalidateCount410 = 0;
  qc410.invalidateQueries = (() => {
    invalidateCount410 += 1;
    return Promise.resolve();
  }) as typeof qc410.invalidateQueries;

  const res410 = await submitS2Decision(qc410, {
    spaceId: "sp-1",
    fiberId: "f-410",
    batchId: "b-410",
    approved: true,
    requester: {
      async request<T>(): Promise<T> {
        throw new SilanApiError(410, "CompartmentShredded: originating compartment for fiber 'f-410' was crypto-shredded", "Gone");
      },
    },
  });
  assert.equal(res410.error?.kind, "shredded");
  assert.equal(invalidateCount410, 0, "410 shredded must clear stale cache instead of blindly refetching");
  assert.equal(qc410.getQueryData(queryKeys.s2Batch("sp-1", "b-410")), undefined);
  assert.deepEqual(
    (qc410.getQueryData<BatchCoEditManifest[]>(queryKeys.s2Batches("sp-1")) ?? []).map((b) => b.batchId),
    ["b-keep"],
  );

  // BatchConfirmCard clears stale display completely (zero leaked diffs/summary/buttons); Timeline disables interject & shows 410 notice
  const card410 = renderWithClient(qc410, React.createElement(S2BatchConfirmCard, { spaceId: "sp-1", batch: batch410 }));
  const tl410 = renderWithClient(qc410, React.createElement(S2ExecutionTimeline, { spaceId: "sp-1", suspendedFiberId: "f-410" }));
  assert.equal(card410, "");
  assert.doesNotMatch(tl410, /暂停 \/ 插话/);
  assert.match(tl410, /彻底遗忘/);
  qc409.clear();
  qc410.clear();
});

test("A1-7: S2TurnAttachment preserves existing ConversationTurn batchIds/suspendedFiberId mapping untouched", () => {
  const qc = createTestQueryClient();
  const b1 = makeBatch({ batchId: "b-quote", fiberId: "f-quote", summary: "更新小店报价表" });
  qc.setQueryData(queryKeys.s2Batch("sp-shop", "b-quote"), b1);

  const html = renderWithClient(
    qc,
    React.createElement(S2TurnAttachment, {
      turn: {
        id: "t-1",
        role: "agent",
        speaker: "Silan",
        text: "已准备好报价改动",
        citations: [],
        ts: "10:00",
        turnSpaceId: "sp-shop",
        executedHarness: "s2",
        suspendedFiberId: "f-quote",
        batchIds: ["b-quote"],
      },
    }),
  );
  assert.match(html, /暂停 \/ 插话/);
  assert.match(html, /更新小店报价表/);
  assert.match(html, /批准并执行/);
  qc.clear();
});
