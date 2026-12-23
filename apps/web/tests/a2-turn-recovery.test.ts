import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SilanApiError } from "../src/api/silanTransport.ts";
import { resumeS2FiberWithMeta } from "../src/api/s2Api.ts";
import { loadPersistedThreadTurns } from "../src/hooks/daemonTurnDispatch.ts";
import { mapPersistedTurnsToConversation } from "../src/hooks/daemonMappers.ts";
import {
  getS2DecisionState,
  reconcileTurnsWithS2Decisions,
  s2DecisionQueryKey,
  submitS2Decision,
  subscribeS2DecisionFinalReplies,
} from "../src/hooks/useS2Decision.ts";
import { queryKeys } from "../src/lib/queryKeys.ts";
import type { BatchCoEditManifest, S2FiberResumeOutcome } from "../src/lib/v05Contracts.ts";
import type { ConversationTurn, SessionThreadSummary } from "../src/types/domain.ts";
import { S2BatchConfirmCard, S2TurnAttachment } from "../src/ui/ai/S2BatchConfirmCard.tsx";
import { S2ExecutionTimeline } from "../src/ui/ai/S2ExecutionTimeline.tsx";

function makeBatch(overrides: Partial<BatchCoEditManifest> = {}): BatchCoEditManifest {
  return {
    manifestVersion: 1,
    batchId: "batch-1",
    spaceId: "winter",
    compartmentId: "cmp-winter",
    summary: "统一冬季刊两份稿件格式",
    fiberId: "fiber-1",
    fiberGeneration: 1,
    programHash: "prog-hash",
    actorScope: "silan:brain",
    noteAuthor: "silan",
    actorId: "human",
    botId: null,
    botCompartmentId: null,
    targetScope: "space:winter",
    manifestDigestSha256: "digest-1",
    authorityEpoch: 1,
    mandateFingerprint: "fp-1",
    trustCellEligible: false,
    trustCellId: null,
    status: "staged",
    files: [
      {
        path: "cover.md",
        canonicalPath: "/work/cover.md",
        preassignedEffectId: "eff-1",
        expectedPreState: { existed: true, sha256: "h1" },
        newContent: "已核对正文内容",
        createParents: false,
        unifiedDiff: "@@ -1 +1 @@\n-初稿\n+已核对正文内容",
        bytesChanged: 21,
        commitState: "pending",
      },
    ],
    notes: [],
    priorNoteSnapshots: [],
    notesRestored: false,
    ambiguousEffectIds: [],
    conflictPaths: [],
    ownership: { ownerSpaceId: "winter", ownerBotId: null, runId: "run-1" },
    createdAtMs: 1000,
    updatedAtMs: 1000,
    ...overrides,
  };
}

function makeThread(spaceId = "winter", conversationId = "issue"): SessionThreadSummary {
  return {
    scopeKind: "space",
    id: `space:${spaceId}:${conversationId}`,
    title: "冬季刊",
    spaceId,
    conversationId,
    persisted: true,
    persona: { id: "main", name: "Silan", roleLabel: "Silan", isRole: false },
    updatedAtMs: 1,
    turns: [],
  };
}

function renderWithClient(qc: QueryClient, node: React.ReactElement): string {
  return renderToStaticMarkup(React.createElement(QueryClientProvider, { client: qc }, node));
}

function createQc(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
}

test("A2-1: re-entry requests only the named Space conversation and blocks invalid, cross-scope, bot, or legacy hints", async (t) => {
  const row = {
    id: "turn-1",
    conversationId: "issue",
    userPrompt: "核对",
    assistantReply: "等待确认",
    turnWeight: "heavyweight" as const,
    provider: "local",
    modelId: "one",
    mode: "model" as const,
    createdAtMs: 1,
    speaker: null,
    citations: [],
  };
  const recovery = { batchId: "  batch-1 ", suspendedFiberId: " fiber-1  " };
  let payload: Record<string, unknown> = { spaceId: "winter", conversationId: "issue", turns: [{ ...row, recovery }] };
  const saved = globalThis.fetch;
  t.after(() => { globalThis.fetch = saved; });
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), "http://localhost");
    assert.equal(url.pathname, "/api/spaces/winter/turns");
    assert.equal(url.searchParams.get("conversationId"), "issue");
    assert.equal(url.searchParams.get("includeRecovery"), "1");
    return Response.json(payload);
  };

  const [, pending] = await loadPersistedThreadTurns(makeThread("winter", "issue"), []);
  assert.equal(pending.role, "agent");
  assert.deepEqual(pending.batchIds, ["batch-1"]);
  assert.equal(pending.suspendedFiberId, "fiber-1");

  // Legacy server (no recovery field), malformed hints, mismatched space/conversation, and bot attribution all omit actions
  const blockedPayloads: Record<string, unknown>[] = [
    { turns: [row] },
    { turns: [{ ...row, recovery: { batchId: "batch-1" } }] },
    { turns: [{ ...row, recovery: { suspendedFiberId: "fiber-1" } }] },
    { turns: [{ ...row, recovery: { batchId: "  ", suspendedFiberId: "fiber-1" } }] },
    { spaceId: "other-space", conversationId: "issue", turns: [{ ...row, recovery }] },
    { spaceId: "winter", conversationId: "other-conv", turns: [{ ...row, recovery }] },
    { spaceId: "winter", conversationId: "issue", turns: [{ ...row, conversationId: "other-conv", recovery }] },
    {
      spaceId: "winter",
      conversationId: "issue",
      turns: [{ ...row, speaker: { kind: "main", botId: "bot-1" }, recovery }],
    },
  ];
  for (payload of blockedPayloads) {
    const [, plain] = await loadPersistedThreadTurns(makeThread("winter", "issue"), []);
    assert.equal(plain.role, "agent");
    assert.equal(plain.batchIds, undefined);
    assert.equal(plain.suspendedFiberId, undefined);
  }

  const [, botTurn] = mapPersistedTurnsToConversation([{ ...row, recovery }], { spaceId: null });
  assert.equal(botTurn.role, "agent");
  assert.equal(botTurn.suspendedFiberId, undefined);
});

test("A2-2: recovered turn shows opt-in batch, handles final reply & new pause point, redacts cache, and clears buttons on re-entry", async (t) => {
  const qc = createQc();
  t.after(() => qc.clear());

  const b1 = makeBatch({ batchId: "batch-1", fiberId: "fiber-1", summary: "首轮批改稿件" });
  const b2 = makeBatch({ batchId: "batch-2", fiberId: "fiber-2", summary: "二轮补充说明" });
  qc.setQueryData(queryKeys.s2Batch("winter", "batch-1"), b1);
  qc.setQueryData(queryKeys.s2Batch("winter", "batch-2"), b2);

  const recoveredTurn: Extract<ConversationTurn, { role: "agent" }> = {
    id: "turn-1",
    role: "agent",
    speaker: "Silan",
    turnSpaceId: "winter",
    batchIds: ["batch-1"],
    suspendedFiberId: "fiber-1",
    liveMode: "model",
    isRole: false,
    content: { kind: "answer", text: "等待确认" },
    citations: [],
    l1Count: 0,
    createdAtMs: 1,
  };

  // Before decision: actionable with opt-in continue checkbox UNCHECKED by default
  const initialHtml = renderWithClient(qc, React.createElement(S2TurnAttachment, { turn: recoveredTurn }));
  assert.match(initialHtml, /首轮批改稿件/);
  assert.match(initialHtml, /批准并执行/);
  assert.match(initialHtml, /批准后自动继续执行/);
  assert.doesNotMatch(initialHtml, /type="checkbox"[^>]*checked/);

  // Explicit continue hits a NEW pause point (fiber-2 / batch-2): old controls disable, new pause renders immediately
  await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: "fiber-1",
    batchId: "batch-1",
    approved: true,
    continueRun: true,
    requester: {
      async request<T>(): Promise<T> {
        return {
          status: "committed",
          batchId: "batch-1",
          fiberId: "fiber-1",
          manifest: { ...b1, status: "committed", updatedAtMs: 2000 },
          unifiedDiffs: [{ target: "cover.md", diff: "secret-diff-should-not-pin-in-decision" }],
          continuationCompleted: true,
          suspendedFiberId: "fiber-2",
          batchIds: ["batch-2"],
          replyText: "请继续确认二轮改动",
        } satisfies S2FiberResumeOutcome as T;
      },
    },
  });

  const decisionAfterPause = getS2DecisionState(qc, "winter", "fiber-1");
  assert.equal(decisionAfterPause?.outcome, null, "decision cache must not retain raw manifest/diffs");
  assert.equal(qc.getQueryDefaults(["s2Decision"]).gcTime, undefined, "decision cache must not force gcTime: Infinity");

  const pausedAgainHtml = renderWithClient(qc, React.createElement(S2TurnAttachment, { turn: recoveredTurn }));
  assert.match(pausedAgainHtml, /后续执行再次暂停，请优先处理新的待确认项/);
  assert.match(pausedAgainHtml, /一键撤回本轮全部改动/);
  assert.match(pausedAgainHtml, /二轮补充说明/);
  assert.equal((pausedAgainHtml.match(/批准并执行/g) ?? []).length, 1, "only the new pause batch should be actionable");
  assert.equal((pausedAgainHtml.match(/暂停 \/ 插话/g) ?? []).length, 1, "only the new pause timeline should be actionable");

  // Explicit continue on fiber-2 finishes with final reply containing a raw secret -> redacted in cache
  const rawSecret = "sk-1234567890abcdef1234567890abcdef";
  await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: "fiber-2",
    batchId: "batch-2",
    approved: true,
    continueRun: true,
    requester: {
      async request<T>(): Promise<T> {
        return {
          status: "committed",
          batchId: "batch-2",
          fiberId: "fiber-2",
          manifest: { ...b2, status: "committed", updatedAtMs: 3000 },
          unifiedDiffs: [],
          continuationCompleted: true,
          suspendedFiberId: null,
          batchIds: [],
          replyText: `封面与目录均已核对完成（忽略 ${rawSecret}）`,
        } satisfies S2FiberResumeOutcome as T;
      },
    },
  });

  const settled2 = getS2DecisionState(qc, "winter", "fiber-2");
  assert.ok(!JSON.stringify(settled2).includes(rawSecret), "decision cache must redact secrets before storing");

  const finalHtml = renderWithClient(qc, React.createElement(S2TurnAttachment, { turn: recoveredTurn }));
  assert.doesNotMatch(finalHtml, /批准并执行/);
  assert.doesNotMatch(finalHtml, /暂停 \/ 插话/);
  assert.match(finalHtml, /封面与目录均已核对完成/);

  // Re-entry after completion: server omits recovery -> S2TurnAttachment renders empty (zero stale buttons from cache)
  const reenteredTurn: Extract<ConversationTurn, { role: "agent" }> = {
    ...recoveredTurn,
    batchIds: undefined,
    suspendedFiberId: undefined,
    content: { kind: "answer", text: "封面与目录均已核对完成" },
  };
  assert.equal(renderWithClient(qc, React.createElement(S2TurnAttachment, { turn: reenteredTurn })), "");
});

test("A2-3: cross-client settlement, 410/404 query errors, Timeline-originated 410, and space switching never resurrect stale actions", async (t) => {
  const qc = createQc();
  t.after(() => qc.clear());

  // 1. Another client settled batch-other -> Timeline + Card both disable without any local POST
  const settledElsewhere = makeBatch({ batchId: "batch-other", fiberId: "fib-other", status: "committed", updatedAtMs: 2000 });
  qc.setQueryData(queryKeys.s2Batch("winter", "batch-other"), settledElsewhere);
  const tlOther = renderWithClient(
    qc,
    React.createElement(S2ExecutionTimeline, { spaceId: "winter", suspendedFiberId: "fib-other", batchId: "batch-other" }),
  );
  const cardOther = renderWithClient(
    qc,
    React.createElement(S2BatchConfirmCard, { spaceId: "winter", batchId: "batch-other", expectedFiberId: "fib-other" }),
  );
  assert.doesNotMatch(tlOther, /暂停 \/ 插话/);
  assert.match(tlOther, /已在其他位置处理/);
  assert.doesNotMatch(cardOther, /批准并执行/);
  assert.match(cardOther, /一键撤回本轮全部改动/);

  // 2. Stale cached staged batch whose refetch fails with 410 -> card hides completely (zero leaked diff/buttons) & timeline disables
  const staleSensitive = makeBatch({ batchId: "batch-shred", fiberId: "fib-shred", summary: "敏感保密草稿" });
  qc.setQueryData(queryKeys.s2Batch("winter", "batch-shred"), staleSensitive);
  qc.getQueryCache().find({ queryKey: queryKeys.s2Batch("winter", "batch-shred") })?.setState({
    status: "error",
    error: new SilanApiError(410, "CompartmentShredded", "Gone"),
  });
  const cardShredErr = renderWithClient(
    qc,
    React.createElement(S2BatchConfirmCard, { spaceId: "winter", batchId: "batch-shred", expectedFiberId: "fib-shred" }),
  );
  const tlShredErr = renderWithClient(
    qc,
    React.createElement(S2ExecutionTimeline, { spaceId: "winter", suspendedFiberId: "fib-shred", batchId: "batch-shred" }),
  );
  assert.equal(cardShredErr, "");
  assert.doesNotMatch(tlShredErr, /暂停 \/ 插话/);
  assert.match(tlShredErr, /彻底遗忘/);

  // 3. Timeline-originated 410 (no batchId arg) purges matching s2Batch by fiberId, and space-level 410 purges sibling space decisions
  const bSp = makeBatch({ spaceId: "sp-wipe", batchId: "b-wipe", fiberId: "f-wipe" });
  qc.setQueryData(queryKeys.s2Batch("sp-wipe", "b-wipe"), bSp);
  qc.setQueryData(queryKeys.s2Batches("sp-wipe"), [bSp]);
  qc.setQueryData(s2DecisionQueryKey("sp-wipe", "f-old"), {
    spaceId: "sp-wipe",
    fiberId: "f-old",
    batchId: "b-old",
    phase: "settled",
    pendingAction: null,
    requestedContinueRun: false,
    legacyFallback: false,
    outcome: null,
    nextTrace: null,
    receipt: null,
    error: null,
    updatedAtMs: 1,
  });
  // Unrelated space remains untouched
  const otherSpaceBatch = makeBatch({ spaceId: "sp-other", batchId: "b-keep", fiberId: "f-wipe" });
  qc.setQueryData(queryKeys.s2Batch("sp-other", "b-keep"), otherSpaceBatch);

  await submitS2Decision(qc, {
    spaceId: "sp-wipe",
    fiberId: "f-wipe",
    approved: true,
    requester: {
      async request<T>(): Promise<T> {
        throw new SilanApiError(410, "CompartmentShredded: space 'sp-wipe' was crypto-shredded", "Gone");
      },
    },
  });
  assert.equal(qc.getQueryData(queryKeys.s2Batch("sp-wipe", "b-wipe")), undefined);
  assert.equal(qc.getQueryData(queryKeys.s2Batches("sp-wipe")), undefined);
  assert.equal(qc.getQueryData(s2DecisionQueryKey("sp-wipe", "f-old")), undefined);
  assert.ok(qc.getQueryData(queryKeys.s2Batch("sp-other", "b-keep")), "switching/shredding sp-wipe must not affect sp-other");
});

test("A2-4: unknown request outcome, ambiguous manifest, and structured legacy 400 never auto-replay and keep UI honest", async (t) => {
  const qc = createQc();
  t.after(() => qc.clear());

  const bUnk = makeBatch({ batchId: "b-unk", fiberId: "f-unk", status: "staged" });
  qc.setQueryData(queryKeys.s2Batch("winter", "b-unk"), bUnk);
  qc.setQueryData(queryKeys.s2Batches("winter"), [bUnk]);

  const invalidated: string[] = [];
  const origInvalidate = qc.invalidateQueries.bind(qc);
  qc.invalidateQueries = ((filters?: { queryKey?: readonly unknown[] }) => {
    if (filters?.queryKey) invalidated.push(JSON.stringify(filters.queryKey));
    return origInvalidate(filters);
  }) as typeof qc.invalidateQueries;

  let postCount = 0;
  const unkRes = await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: "f-unk",
    batchId: "b-unk",
    approved: true,
    continueRun: true,
    requester: {
      async request<T>(): Promise<T> {
        postCount += 1;
        throw new TypeError("Failed to fetch");
      },
    },
  });
  assert.equal(postCount, 1, "unknown outcome must never auto-replay POST");
  assert.equal(unkRes.error?.kind, "unknown_outcome");
  assert.ok(invalidated.includes(JSON.stringify(queryKeys.s2Batch("winter", "b-unk"))));
  assert.ok(invalidated.includes(JSON.stringify(queryKeys.s2Batches("winter"))));

  // Second click is blocked locally with zero extra POSTs
  const retryBlocked = await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: "f-unk",
    batchId: "b-unk",
    approved: true,
    requester: {
      async request<T>(): Promise<T> {
        postCount += 1;
        return {} as T;
      },
    },
  });
  assert.equal(retryBlocked.deduplicated, true);
  assert.equal(postCount, 1);

  // Both Card and Timeline disable actions and display unknown-outcome alert
  const cardUnk = renderWithClient(qc, React.createElement(S2BatchConfirmCard, { spaceId: "winter", batchId: "b-unk", expectedFiberId: "f-unk" }));
  const tlUnk = renderWithClient(qc, React.createElement(S2ExecutionTimeline, { spaceId: "winter", suspendedFiberId: "f-unk", batchId: "b-unk" }));
  assert.doesNotMatch(cardUnk, /批准并执行/);
  assert.match(cardUnk, /role="alert"/);
  assert.match(cardUnk, /结果未知/);
  assert.doesNotMatch(tlUnk, /暂停 \/ 插话/);
  assert.match(tlUnk, /role="alert"/);
  assert.match(tlUnk, /结果未知/);

  // After read-only refresh reveals server actually committed b-unk, Undo appears while unknown-outcome warning stays visible
  qc.setQueryData(queryKeys.s2Batch("winter", "b-unk"), { ...bUnk, status: "committed", updatedAtMs: 2500 });
  const cardRefreshed = renderWithClient(qc, React.createElement(S2BatchConfirmCard, { spaceId: "winter", batchId: "b-unk", expectedFiberId: "f-unk" }));
  assert.doesNotMatch(cardRefreshed, /批准并执行/);
  assert.match(cardRefreshed, /一键撤回本轮全部改动/);
  assert.match(cardRefreshed, /结果未知/);

  // Malformed HTTP 200 status never falls back to still_staged or re-enables buttons
  const malformedRes = await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: "f-malformed",
    batchId: "b-malformed",
    approved: true,
    requester: { async request<T>(): Promise<T> { return { status: "unexpected_status" } as T; } },
  });
  assert.equal(malformedRes.receipt?.action.kind, "outcome_unknown");
  assert.equal(malformedRes.receipt?.action.nextBatchStatus, null);
  assert.equal(getS2DecisionState(qc, "winter", "f-malformed")?.phase, "settled");
  const blockedMalformed = await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: "f-malformed",
    approved: true,
    requester: { async request<T>(): Promise<T> { throw new Error("must not call"); } },
  });
  assert.equal(blockedMalformed.deduplicated, true);

  // Ambiguous manifest (outcome_unknown file commitState) disables both decide and undo
  const ambiguous = makeBatch({
    batchId: "b-amb",
    fiberId: "f-amb",
    ambiguousEffectIds: ["eff-1"],
    files: [{ ...bUnk.files[0], commitState: "outcome_unknown" }],
  });
  qc.setQueryData(queryKeys.s2Batch("winter", "b-amb"), ambiguous);
  const cardAmb = renderWithClient(qc, React.createElement(S2BatchConfirmCard, { spaceId: "winter", batchId: "b-amb" }));
  const tlAmb = renderWithClient(qc, React.createElement(S2ExecutionTimeline, { spaceId: "winter", suspendedFiberId: "f-amb", batchId: "b-amb" }));
  assert.doesNotMatch(cardAmb, /批准并执行|一键撤回/);
  assert.match(cardAmb, /结果未知/);
  assert.doesNotMatch(tlAmb, /暂停 \/ 插话/);

  // Structured Zod unrecognized_keys 400 triggers single legacy fallback cleanly
  const sentBodies: unknown[] = [];
  const legacyRes = await resumeS2FiberWithMeta("winter", "f-legacy", { approved: true, continueRun: true }, {
    async request<T>(_m: string, _p: string, body?: unknown): Promise<T> {
      sentBodies.push(body);
      if (sentBodies.length === 1) {
        throw new SilanApiError(400, "ValidationError", "Invalid body", {
          issues: [{ code: "unrecognized_keys", keys: ["continueRun"] }],
        });
      }
      return { status: "confirmed", fiberId: "f-legacy", batchId: null } as T;
    },
  });
  assert.equal(legacyRes.legacyFallback, true);
  assert.deepEqual(sentBodies, [{ approved: true, continueRun: true }, { approved: true }]);
});

test("A2-5: explicit continuation updates only the originating turn body with full reply and blocks forgery or cross-thread overwrite", async (t) => {
  const qc = createQc();
  t.after(() => qc.clear());

  const notified: Array<{ spaceId: string; fiberId: string }> = [];
  const unsubscribe = subscribeS2DecisionFinalReplies(qc, (spaceId, fiberId) => {
    notified.push({ spaceId, fiberId });
  });
  t.after(unsubscribe);

  const makeAgentTurn = (overrides: Partial<Extract<ConversationTurn, { role: "agent" }>> = {}): Extract<ConversationTurn, { role: "agent" }> => ({
    id: "turn-orig",
    role: "agent",
    speaker: "Silan",
    turnSpaceId: "winter",
    batchIds: ["batch-1"],
    suspendedFiberId: "fiber-1",
    liveMode: "model",
    isRole: false,
    content: { kind: "answer", text: "已暂停等待你的确认（待确认卡片已生成）。" },
    citations: [],
    l1Count: 0,
    createdAtMs: 1,
    ...overrides,
  });

  const userTurn: ConversationTurn = { id: "u-1", role: "user", text: "统一两份稿件", createdAtMs: 1 };
  const pausedTurn = makeAgentTurn();
  const otherConvTurns: ConversationTurn[] = [
    { id: "u-other", role: "user", text: "另一段会话", createdAtMs: 2 },
    makeAgentTurn({ id: "turn-other", suspendedFiberId: "fiber-other", batchIds: ["batch-other"], content: { kind: "answer", text: "另一段会话正文" } }),
  ];
  const otherSpaceTurns: ConversationTurn[] = [
    makeAgentTurn({ id: "turn-other-space", turnSpaceId: "other-space", suspendedFiberId: "fiber-1", content: { kind: "answer", text: "别空间正文" } }),
  ];

  // 1. Default approve without continueRun, continuation failure, and empty reply never notify or overwrite body
  for (const [fiberId, outcome, continueRun] of [
    ["f-nocont", { status: "committed", batchId: "b-nc", fiberId: "f-nocont", unifiedDiffs: [] } as S2FiberResumeOutcome, false],
    ["f-fail", { status: "committed", batchId: "b-fl", fiberId: "f-fail", unifiedDiffs: [], continuationCompleted: false, continuationError: "model fail", replyText: "partial" } as S2FiberResumeOutcome, true],
    ["f-empty", { status: "committed", batchId: "b-em", fiberId: "f-empty", unifiedDiffs: [], continuationCompleted: true, replyText: "   " } as S2FiberResumeOutcome, true],
  ] as const) {
    await submitS2Decision(qc, {
      spaceId: "winter",
      fiberId,
      approved: true,
      continueRun,
      requester: { async request<T>(): Promise<T> { return outcome as T; } },
    });
    const turns = [makeAgentTurn({ id: `t-${fiberId}`, suspendedFiberId: fiberId })];
    assert.equal(reconcileTurnsWithS2Decisions(qc, turns), turns);
  }
  assert.deepEqual(notified, []);

  // 2. Chained pause: first pause hits suspended_again (must NOT overwrite yet); second pause returns full >140-char reply
  const fullMultiLineReply = [
    "已完成两份合成稿件的最终核对。",
    "",
    "- `cover.md` 与 `contents.md` 均已落盘并复核结构。",
    `- 尾部校验标记：${"段落补充".repeat(25)}::FULL_BODY_END_MARKER`,
  ].join("\n");

  await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: "fiber-1",
    batchId: "batch-1",
    approved: true,
    continueRun: true,
    requester: {
      async request<T>(): Promise<T> {
        return {
          status: "committed",
          batchId: "batch-1",
          fiberId: "fiber-1",
          unifiedDiffs: [],
          continuationCompleted: true,
          suspendedFiberId: "fiber-2",
          batchIds: ["batch-2"],
          replyText: "请先确认二轮改动",
        } satisfies S2FiberResumeOutcome as T;
      },
    },
  });
  const activeTurns: ConversationTurn[] = [userTurn, pausedTurn];
  assert.equal(reconcileTurnsWithS2Decisions(qc, activeTurns), activeTurns, "suspended_again must not overwrite turn body prematurely");
  assert.deepEqual(notified, []);

  await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: "fiber-2",
    batchId: "batch-2",
    approved: true,
    continueRun: true,
    requester: {
      async request<T>(): Promise<T> {
        return {
          status: "committed",
          batchId: "batch-2",
          fiberId: "fiber-2",
          unifiedDiffs: [],
          continuationCompleted: true,
          suspendedFiberId: null,
          batchIds: [],
          replyText: fullMultiLineReply,
        } satisfies S2FiberResumeOutcome as T;
      },
    },
  });
  assert.deepEqual(notified, [{ spaceId: "winter", fiberId: "fiber-2" }]);

  // Updates ONLY the originating turn with full multi-line body (not the 140-char receipt excerpt)
  const reconciled = reconcileTurnsWithS2Decisions(qc, activeTurns);
  assert.notEqual(reconciled, activeTurns);
  assert.equal(reconciled[0], userTurn);
  assert.equal(reconciled[1].role, "agent");
  assert.deepEqual(reconciled[1].content, { kind: "answer", text: fullMultiLineReply });
  assert.ok(reconciled[1].content.kind === "answer" && reconciled[1].content.text.includes("FULL_BODY_END_MARKER"));
  assert.equal(reconcileTurnsWithS2Decisions(qc, reconciled), reconciled, "idempotent once body matches");

  // Late response / switched conversation / other space are never overwritten
  assert.equal(reconcileTurnsWithS2Decisions(qc, otherConvTurns), otherConvTurns);
  assert.equal(reconcileTurnsWithS2Decisions(qc, otherSpaceTurns), otherSpaceTurns);
  const emptyTurns: ConversationTurn[] = [];
  assert.equal(reconcileTurnsWithS2Decisions(qc, emptyTurns), emptyTurns);
});
