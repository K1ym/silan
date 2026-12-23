import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { BANNED_BRAND_TERMS } from "../../../scripts/brand-terms.ts";
import { getS2Fiber, resumeS2FiberWithMeta } from "../src/api/s2Api.ts";
import {
  listTrackedDetachedRuns,
  publishDetachedRunStatus,
  purgeShreddedRunCache,
} from "../src/api/s2RunApi.ts";
import { SilanApiError } from "../src/api/silanTransport.ts";
import type { DetachedRunStatusView } from "../src/api/silanWebLiveTypes.ts";
import {
  listWorkspaceGrants,
  revokeWorkspaceGrant,
  type ListWorkspaceGrantsResponse,
  type WorkspaceGrant,
} from "../src/api/workspaceGrantsApi.ts";
import type { SpaceSnapshotResponse, WorkspaceBootstrapResponse } from "../src/api/workspaceTypes.ts";
import { TrustCellsPanel } from "../src/features/settings/TrustCellsPanel.tsx";
import {
  getS2DecisionState,
  purgeShreddedS2Cache,
  reconcileTurnsWithS2Decisions,
  revokeSpaceWorkspaceGrant,
  s2FiberQueryKey,
  s2FiberQueryOptions,
  submitS2Decision,
  workspaceGrantsQueryKey,
} from "../src/hooks/useS2Decision.ts";
import { queryKeys } from "../src/lib/queryKeys.ts";
import { describeS2ResumeReceipt } from "../src/lib/s2ResumeOutcome.ts";
import {
  WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS,
  type BatchCoEditManifest,
  type S2FiberReadSummary,
  type S2FiberResumeOutcome,
  type S2SuspendedFiberState,
  type WorkspaceGrantProposal,
  type WorkspaceGrantRevokeProposal,
} from "../src/lib/v05Contracts.ts";
import { getV05DomainInvalidationKeys } from "../src/lib/v05WsInvalidationMap.ts";
import type { ConversationTurn } from "../src/types/domain.ts";
import { S2BatchConfirmCard, S2TurnAttachment } from "../src/ui/ai/S2BatchConfirmCard.tsx";
import { S2ExecutionTimeline } from "../src/ui/ai/S2ExecutionTimeline.tsx";
import { S2GrantConfirmCard } from "../src/ui/ai/S2GrantConfirmCard.tsx";
import { isEligibleOnceInlineBatch, S2OnceConfirmCard } from "../src/ui/ai/S2OnceConfirmCard.tsx";
import { resolveActiveGrantForCard, resolveBatchGrantLookup, validateWorkspaceGrantTerm } from "../src/ui/ai/s2GrantProposal.ts";

function createQc(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
}

function renderWithClient(qc: QueryClient, node: React.ReactElement): string {
  return renderToStaticMarkup(React.createElement(QueryClientProvider, { client: qc }, node));
}

function assertNoBannedBrandTerms(text: string): void {
  for (const term of BANNED_BRAND_TERMS) {
    assert.ok(!text.includes(term), `Output must not contain banned brand term "${term}"`);
  }
}

function makeExplicitBatch(overrides: Partial<BatchCoEditManifest> = {}): BatchCoEditManifest {
  return {
    manifestVersion: 1,
    batchId: "batch-a3-1",
    spaceId: "winter",
    compartmentId: "cmp-winter",
    summary: "将两篇冬季刊稿件打样日期统一改为周一",
    fiberId: "fib-a3-1",
    fiberGeneration: 1,
    programHash: "a".repeat(64),
    actorScope: "silan:brain",
    noteAuthor: "silan",
    actorId: "human:writer",
    botId: null,
    botCompartmentId: null,
    targetScope: "/work/winter-drafts",
    manifestDigestSha256: "b".repeat(64),
    authorityEpoch: 1,
    mandateFingerprint: "c".repeat(64),
    trustCellEligible: false,
    trustCellId: null,
    authorizationMode: "explicit_default_b",
    explicitOnceEligible: true,
    status: "staged",
    files: [
      {
        path: "01-intro.md",
        canonicalPath: "/work/winter-drafts/01-intro.md",
        preassignedEffectId: "eff-1",
        expectedPreState: { existed: true, sha256: "d".repeat(64) },
        newContent: "打样排期：周一",
        createParents: false,
        unifiedDiff: "@@ -1 +1 @@\n-打样排期：周五\n+打样排期：周一",
        bytesChanged: 24,
        commitState: "pending",
      },
      {
        path: "02-interview.md",
        canonicalPath: "/work/winter-drafts/02-interview.md",
        preassignedEffectId: "eff-2",
        expectedPreState: { existed: true, sha256: "e".repeat(64) },
        newContent: "校样回稿：周一",
        createParents: false,
        unifiedDiff: "@@ -1 +1 @@\n-校样回稿：周五\n+校样回稿：周一",
        bytesChanged: 24,
        commitState: "pending",
      },
    ],
    notes: [],
    priorNoteSnapshots: [],
    notesRestored: false,
    ambiguousEffectIds: [],
    conflictPaths: [],
    ownership: { ownerSpaceId: "winter", ownerBotId: null, runId: "run-a3-1" },
    createdAtMs: 1000,
    updatedAtMs: 1000,
    ...overrides,
  };
}

function makeMainTurn(overrides: Partial<Extract<ConversationTurn, { role: "agent" }>> = {}): Extract<ConversationTurn, { role: "agent" }> {
  return {
    id: "turn-a3-1",
    role: "agent",
    speaker: "Silan",
    speakerBotId: null,
    turnSpaceId: "winter",
    executedHarness: "s2",
    batchIds: ["batch-a3-1"],
    suspendedFiberId: "fib-a3-1",
    liveMode: "model",
    isRole: false,
    content: { kind: "answer", text: "已核对好改动范围，等待你确认。" },
    citations: [],
    l1Count: 0,
    createdAtMs: 1000,
    ...overrides,
  };
}

function makeBootstrap(overrides: {
  principal?: string;
  isHuman?: boolean;
  sessionSpaceId?: string | null;
  spaceKind?: "personal" | "shared";
  lifecycleState?: "active" | "archived";
} = {}): WorkspaceBootstrapResponse {
  const space = {
    id: "winter",
    name: "冬季刊",
    status: "active" as const,
    compartmentId: "cmp-winter",
    mountedFolders: ["/work/winter-drafts"],
    isCodeSpace: false,
    spaceKind: overrides.spaceKind ?? "personal",
    tags: [],
    lifecycleState: overrides.lifecycleState ?? "active",
    archivedAtMs: overrides.lifecycleState === "archived" ? 900 : null,
    createdAtMs: 1,
    updatedAtMs: 1,
    counts: { notes: 0, deliberations: 0, mandates: 0, workstreams: 0, bots: 0, openCommitments: 0, conversations: 1, unackedDriftAlerts: 0 },
    mountedBotIds: [],
  };
  return {
    generatedAtMs: 1000,
    includeArchived: true,
    cursor: 1,
    health: { ok: true, status: "ok", version: "0.5.5", chainValid: true, authorityEpoch: 1, latestCursor: 1 },
    session: {
      authenticated: true,
      principal: overrides.principal ?? "writer",
      isHuman: overrides.isHuman ?? true,
      spaceId: overrides.sessionSpaceId ?? null,
    },
    counts: { activeSpaces: 1, archivedSpaces: 0, activeBots: 0, archivedBots: 0, pendingApprovals: 0, openCommitments: 0, overdueCommitments: 0, pendingConflicts: 0, unackedDriftAlerts: 0, activeMarginNotes: 0, activePairedDevices: 0 },
    spaces: [space],
    bots: [],
    approvals: { pendingCount: 0, items: [] },
    commitments: { openCount: 0, overdueCount: 0, dueSoonCount: 0, items: [] },
    notifications: { pendingConflictCount: 0, unackedDriftAlertCount: 0, activeMarginNoteCount: 0, pendingConflicts: [], unackedDriftAlerts: [] },
    recentThreads: [],
    spend: { dailySpentUsd: 0, totalSpentUsd: 0, budget: { dailyLimitUsd: 10, perTaskLimitUsd: 2 } },
    modelSettings: null,
    vaultSummary: { globalSecretCount: 0, activeSecrets: [] },
    activeSpaceSnapshot: null,
  };
}

test("A3-1 S1: eligible main-conversation explicit_default_b single-folder file batch renders compact once card; ineligible/legacy/workbench stay legacy", (t) => {
  const qc = createQc();
  t.after(() => qc.clear());

  const batch = makeExplicitBatch();
  const bootstrap = makeBootstrap();
  qc.setQueryData(queryKeys.workspaceBootstrap, bootstrap);
  qc.setQueryData(queryKeys.s2Batch("winter", batch.batchId), batch);

  // 1. Main conversation renders compact one-shot inline card (no continueRun checkbox, no persistent grant hint)
  const convHtml = renderWithClient(qc, React.createElement(S2TurnAttachment, { turn: makeMainTurn() }));
  assert.match(convHtml, /data-a3-once-card="staged"/);
  assert.match(convHtml, /待确认 · 仅本次/);
  assert.match(convHtml, /\/work\/winter-drafts/);
  assert.match(convHtml, /01-intro\.md/);
  assert.match(convHtml, /02-interview\.md/);
  assert.match(convHtml, /查看 Diff/);
  assert.match(convHtml, /仅本次有效（不会开启长期目录授权/);
  assert.match(convHtml, /确认并继续/);
  assert.match(convHtml, /取消/);
  assert.doesNotMatch(convHtml, /批准后自动继续执行|type="checkbox"|开启持续托付|长期目录授权已开启|设置页/);
  assertNoBannedBrandTerms(convHtml);

  // 2. Expanded Diff renders real unified diff lines and redacts secrets
  const secretBatch = makeExplicitBatch({
    summary: "更新配置 sk-1234567890abcdef1234567890abcdef",
    files: [
      {
        ...batch.files[0],
        unifiedDiff: "@@ -1 +1 @@\n-打样排期：周五\n+打样排期：周一 sk-1234567890abcdef1234567890abcdef",
      },
    ],
  });
  const expandedHtml = renderToStaticMarkup(
    React.createElement(S2OnceConfirmCard, {
      item: {
        batchId: secretBatch.batchId,
        summary: secretBatch.summary,
        totalTargets: 1,
        status: "staged",
        statusLabel: "等待确认",
        statusTone: "amber",
        canDecide: true,
        canUndo: false,
        tabs: [],
        conflictPaths: [],
        undoNotice: null,
        wakeRejectedCopy: null,
        errorCopy: null,
      },
      manifest: secretBatch,
      defaultExpandedPath: "01-intro.md",
      onApprove: () => {},
      onReject: () => {},
      onUndo: () => {},
    }),
  );
  assert.match(expandedHtml, /收起 Diff/);
  assert.match(expandedHtml, /打样排期：周五/);
  assert.match(expandedHtml, /打样排期：周一/);
  assert.doesNotMatch(expandedHtml, /sk-1234567890abcdef1234567890abcdef/);

  // 3. Workbench entry for the EXACT SAME batch stays on legacy BatchConfirmCard
  const wbHtml = renderWithClient(qc, React.createElement(S2BatchConfirmCard, { spaceId: "winter", batch, compact: true }));
  assert.doesNotMatch(wbHtml, /data-a3-once-card/);
  assert.match(wbHtml, /批准并执行/);
  assert.match(wbHtml, /批准后自动继续执行/);

  // 4. Bot turn in S2TurnAttachment stays on legacy BatchConfirmCard
  const botTurnHtml = renderWithClient(
    qc,
    React.createElement(S2TurnAttachment, { turn: makeMainTurn({ isRole: true, speakerBotId: "bot-1", speaker: "排版助手" }) }),
  );
  assert.doesNotMatch(botTurnHtml, /data-a3-once-card/);
  assert.match(botTurnHtml, /批准并执行/);

  // 5. Eligibility predicate fail-closed matrix
  assert.equal(isEligibleOnceInlineBatch({ conversationInline: true, spaceId: "winter", manifest: batch, bootstrap }), true);
  const ineligibleCases: Array<[string, Parameters<typeof isEligibleOnceInlineBatch>[0]]> = [
    ["workbench surface", { conversationInline: false, spaceId: "winter", manifest: batch, bootstrap }],
    ["unmarked legacy manifest", { conversationInline: true, spaceId: "winter", manifest: makeExplicitBatch({ authorizationMode: undefined }), bootstrap }],
    ["legacy_trust_cell mode", { conversationInline: true, spaceId: "winter", manifest: makeExplicitBatch({ authorizationMode: "legacy_trust_cell" }), bootstrap }],
    ["missing explicitOnceEligible", { conversationInline: true, spaceId: "winter", manifest: makeExplicitBatch({ explicitOnceEligible: undefined }), bootstrap }],
    ["explicitOnceEligible false", { conversationInline: true, spaceId: "winter", manifest: makeExplicitBatch({ explicitOnceEligible: false }), bootstrap }],
    ["explicitOnceEligible false even with grantProposal", {
      conversationInline: true, spaceId: "winter", bootstrap,
      manifest: makeExplicitBatch({
        explicitOnceEligible: false,
        grantProposal: {
          spaceId: "winter",
          ownerActorId: "human:writer",
          actorScope: "silan:brain",
          actionClass: "s2.files_patch_batch",
          effectClass: "reversible",
          canonicalMountRoot: "/work/winter-drafts",
          authorityEpoch: 1,
          mandateFingerprint: "c".repeat(64),
          term: { kind: "until_revoked" },
          proposalDigestSha256: "f".repeat(64),
        },
      }),
    }],
    ["mixed notes batch", {
      conversationInline: true, spaceId: "winter", bootstrap,
      manifest: makeExplicitBatch({
        notes: [{ noteId: "n1", baseRevision: 1, operations: [{ op: "insert", kind: "paragraph", content: "x" }], unifiedDiff: "+x", bytesChanged: 1 }],
      }),
    }],
    ["multi-mount scope", { conversationInline: true, spaceId: "winter", manifest: makeExplicitBatch({ targetScope: "multi_mount:winter" }), bootstrap }],
    ["sibling prefix escape", {
      conversationInline: true, spaceId: "winter", bootstrap,
      manifest: makeExplicitBatch({
        files: [{ ...batch.files[0], canonicalPath: "/work/winter-drafts-evil/01-intro.md" }],
      }),
    }],
    ["standalone batch (runId null)", {
      conversationInline: true, spaceId: "winter", bootstrap,
      manifest: makeExplicitBatch({ ownership: { ownerSpaceId: "winter", ownerBotId: null, runId: null } }),
    }],
    ["bot manifest", {
      conversationInline: true, spaceId: "winter", bootstrap,
      manifest: makeExplicitBatch({ botId: "bot-1", actorScope: "bot:bot-1", ownership: { ownerSpaceId: "winter", ownerBotId: "bot-1", runId: "run-1" } }),
    }],
    ["anonymous actorId", { conversationInline: true, spaceId: "winter", manifest: makeExplicitBatch({ actorId: "human:anonymous" }), bootstrap }],
    ["agent actorId", { conversationInline: true, spaceId: "winter", manifest: makeExplicitBatch({ actorId: "agent:ci" }), bootstrap }],
    ["shared space", { conversationInline: true, spaceId: "winter", manifest: batch, bootstrap: makeBootstrap({ spaceKind: "shared" }) }],
    ["archived space", { conversationInline: true, spaceId: "winter", manifest: batch, bootstrap: makeBootstrap({ lifecycleState: "archived" }) }],
    ["space-scoped session", { conversationInline: true, spaceId: "winter", manifest: batch, bootstrap: makeBootstrap({ sessionSpaceId: "winter" }) }],
    ["mismatched principal", { conversationInline: true, spaceId: "winter", manifest: batch, bootstrap: makeBootstrap({ principal: "other-human" }) }],
    ["shared space via snapshot", {
      conversationInline: true, spaceId: "winter", manifest: batch,
      spaceSnapshot: { space: { ...bootstrap.spaces[0], spaceKind: "shared" } } as unknown as SpaceSnapshotResponse,
    }],
  ];
  for (const [label, input] of ineligibleCases) {
    assert.equal(isEligibleOnceInlineBatch(input), false, `must reject ineligible case: ${label}`);
  }

  // 6. Adapter wiring check: S2OnceConfirmCard wires once confirm, C1 entrust confirm, and reject cleanly
  const cardAdapterSrc = fs.readFileSync(path.resolve(import.meta.dirname, "../src/ui/ai/S2BatchConfirmCard.tsx"), "utf8");
  assert.match(
    cardAdapterSrc,
    /<S2OnceConfirmCard[\s\S]*onApprove=\{\(\) => handleDecision\(true, true\)\}[\s\S]*onApproveWithGrant=\{\(proposalDigestSha256\) => handleDecision\(true, true, \{ mode: "entrust", proposalDigestSha256 \}\)\}[\s\S]*onReject=\{\(\) => handleDecision\(false, false\)\}/,
  );
});

test("A3-1 S1: once confirm continues task, syncs turn body & surfaces, folds cancel, and preserves A2 undo/fault/409/410 semantics", async (t) => {
  const qc = createQc();
  t.after(() => qc.clear());

  const b1 = makeExplicitBatch({ batchId: "batch-a3-1", fiberId: "fib-a3-1" });
  const b2 = makeExplicitBatch({ batchId: "batch-a3-2", fiberId: "fib-a3-2", summary: "补充修订目录页日期" });
  qc.setQueryData(queryKeys.workspaceBootstrap, makeBootstrap());
  qc.setQueryData(queryKeys.s2Batch("winter", b1.batchId), b1);
  qc.setQueryData(queryKeys.s2Batch("winter", b2.batchId), b2);

  // 1. Confirm sends strictly `{ approved: true, continueRun: true }` (no grantDecision) with single-flight dedup
  const sentBodies: unknown[] = [];
  let resolveFirst!: (val: S2FiberResumeOutcome) => void;
  const requester = {
    async request<T>(_m: string, _p: string, body?: unknown): Promise<T> {
      sentBodies.push(body);
      return new Promise<T>((resolve) => { resolveFirst = (v) => resolve(v as T); });
    },
  };

  const p1 = submitS2Decision(qc, { spaceId: "winter", fiberId: "fib-a3-1", batchId: "batch-a3-1", approved: true, continueRun: true, requester });
  const p2 = submitS2Decision(qc, { spaceId: "winter", fiberId: "fib-a3-1", batchId: "batch-a3-1", approved: true, continueRun: true, requester });
  assert.equal(sentBodies.length, 1, "concurrent clicks must not replay POST");
  assert.deepEqual(sentBodies[0], { approved: true, continueRun: true });

  // Continuation hits a second pause point -> first card settles with Undo, second renders as inline once card
  resolveFirst({
    status: "committed",
    batchId: "batch-a3-1",
    fiberId: "fib-a3-1",
    manifest: { ...b1, status: "committed", updatedAtMs: 2000 },
    unifiedDiffs: [],
    continuationCompleted: true,
    suspendedFiberId: "fib-a3-2",
    batchIds: ["batch-a3-2"],
    replyText: "前两篇已改完，请确认目录页。",
  });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.deduplicated, false);
  assert.equal(r2.deduplicated, true);

  const turn = makeMainTurn();
  const midHtml = renderWithClient(qc, React.createElement(S2TurnAttachment, { turn }));
  assert.match(midHtml, /已保存 · 仅本次/);
  assert.match(midHtml, /撤回改动/);
  assert.match(midHtml, /后续执行再次暂停，请优先处理新的待确认项/);
  assert.match(midHtml, /补充修订目录页日期/);
  assert.equal((midHtml.match(/确认并继续/g) ?? []).length, 1, "only follow-up pause should remain actionable");

  // Workbench & Timeline for fib-a3-1 immediately reflect settled state (zero duplicate approve controls)
  const wbSettled = renderWithClient(qc, React.createElement(S2BatchConfirmCard, { spaceId: "winter", batch: b1 }));
  const tlSettled = renderWithClient(qc, React.createElement(S2ExecutionTimeline, { spaceId: "winter", suspendedFiberId: "fib-a3-1", batchId: "batch-a3-1" }));
  assert.doesNotMatch(wbSettled, /批准并执行/);
  assert.doesNotMatch(tlSettled, /暂停 \/ 插话/);

  // Second pause confirms and finishes with full reply -> body syncs in place
  const finalReply = "全部稿件与目录页的打样日期已统一调整为周一，并保留了其他段落。";
  await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: "fib-a3-2",
    batchId: "batch-a3-2",
    approved: true,
    continueRun: true,
    requester: {
      async request<T>(): Promise<T> {
        return {
          status: "committed",
          batchId: "batch-a3-2",
          fiberId: "fib-a3-2",
          manifest: { ...b2, status: "committed", updatedAtMs: 3000 },
          unifiedDiffs: [],
          continuationCompleted: true,
          suspendedFiberId: null,
          batchIds: [],
          replyText: finalReply,
        } satisfies S2FiberResumeOutcome as T;
      },
    },
  });
  const reconciled = reconcileTurnsWithS2Decisions(qc, [turn]);
  assert.equal(reconciled[0]?.role, "agent");
  assert.deepEqual(reconciled[0]?.content, { kind: "answer", text: finalReply });

  // 2. Cancel / reject sends `{ approved: false }` with zero continuation and folds quietly
  const bCancel = makeExplicitBatch({ batchId: "batch-cancel", fiberId: "fib-cancel" });
  qc.setQueryData(queryKeys.s2Batch("winter", bCancel.batchId), bCancel);
  const cancelBodies: unknown[] = [];
  await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: "fib-cancel",
    batchId: "batch-cancel",
    approved: false,
    reason: "用户拒绝本次批量共改",
    continueRun: false,
    requester: {
      async request<T>(_m: string, _p: string, body?: unknown): Promise<T> {
        cancelBodies.push(body);
        return { status: "rejected", fiberId: "fib-cancel", batchId: "batch-cancel" } as T;
      },
    },
  });
  assert.deepEqual(cancelBodies, [{ approved: false, reason: "用户拒绝本次批量共改" }]);
  const cancelHtml = renderWithClient(
    qc,
    React.createElement(S2BatchConfirmCard, { spaceId: "winter", batchId: "batch-cancel", expectedFiberId: "fib-cancel", conversationInline: true }),
  );
  assert.match(cancelHtml, /data-a3-once-card="rejected"/);
  assert.match(cancelHtml, /已取消/);
  assert.match(cancelHtml, /未改动本地文件，未变更任何权限/);
  assert.doesNotMatch(cancelHtml, /确认并继续|撤回改动/);

  // 3. A2 fault preservation: 409 wake_rejected, unknown_outcome, undo_partial_conflict, and 410 shredded
  const bStale = makeExplicitBatch({ batchId: "batch-stale", fiberId: "fib-stale" });
  qc.setQueryData(queryKeys.s2Batch("winter", bStale.batchId), bStale);
  await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: "fib-stale",
    batchId: "batch-stale",
    approved: true,
    continueRun: true,
    requester: {
      async request<T>(): Promise<T> {
        throw new SilanApiError(409, "HTTP_409", "Conflict", {
          status: "wake_rejected",
          fiberId: "fib-stale",
          wakeState: "NeedsReauthorization",
          reason: "FiberStale",
        });
      },
    },
  });
  const staleHtml = renderWithClient(
    qc,
    React.createElement(S2BatchConfirmCard, { spaceId: "winter", batchId: "batch-stale", expectedFiberId: "fib-stale", conversationInline: true }),
  );
  assert.match(staleHtml, /该确认点已失效或已被处理/);
  assert.doesNotMatch(staleHtml, /确认并继续/);

  const bUnk = makeExplicitBatch({ batchId: "batch-unk", fiberId: "fib-unk" });
  qc.setQueryData(queryKeys.s2Batch("winter", bUnk.batchId), bUnk);
  await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: "fib-unk",
    batchId: "batch-unk",
    approved: true,
    continueRun: true,
    requester: { async request<T>(): Promise<T> { throw new TypeError("Failed to fetch"); } },
  });
  const unkHtml = renderWithClient(
    qc,
    React.createElement(S2BatchConfirmCard, { spaceId: "winter", batchId: "batch-unk", expectedFiberId: "fib-unk", conversationInline: true }),
  );
  assert.match(unkHtml, /role="alert"/);
  assert.match(unkHtml, /结果未知/);
  assert.doesNotMatch(unkHtml, /确认并继续/);

  const bUndoConflict = makeExplicitBatch({
    batchId: "batch-undo-c",
    fiberId: "fib-undo-c",
    status: "undo_partial_conflict",
    conflictPaths: ["/work/winter-drafts/02-interview.md.silan-conflict"],
  });
  const undoConflictHtml = renderWithClient(
    qc,
    React.createElement(S2BatchConfirmCard, { spaceId: "winter", batch: bUndoConflict, conversationInline: true }),
  );
  assert.match(undoConflictHtml, /data-a3-once-card="undo_partial_conflict"/);
  assert.match(undoConflictHtml, /对照副本：\/work\/winter-drafts\/02-interview\.md\.silan-conflict/);

  const bShred = makeExplicitBatch({ batchId: "batch-shred", fiberId: "fib-shred" });
  qc.setQueryData(queryKeys.s2Batch("winter", bShred.batchId), bShred);
  qc.setQueryData(s2FiberQueryKey("winter", "fib-shred"), { fiberId: "fib-shred" });
  await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: "fib-shred",
    batchId: "batch-shred",
    approved: true,
    continueRun: true,
    requester: {
      async request<T>(): Promise<T> {
        throw new SilanApiError(410, "CompartmentShredded: fiber 'fib-shred' shredded", "Gone");
      },
    },
  });
  assert.equal(qc.getQueryData(s2FiberQueryKey("winter", "fib-shred")), undefined, "410 must clear cached S3 fiber");
  assert.equal(
    renderWithClient(qc, React.createElement(S2BatchConfirmCard, { spaceId: "winter", batch: bShred, conversationInline: true })),
    "",
    "410 shredded must clear once card completely",
  );
  assert.equal(getS2DecisionState(qc, "winter", "fib-shred")?.error?.kind, "shredded");
});

test("A3-1 S3 prep: read-only getS2Fiber stays lazy/zero-unasked-requests and grantDecision strictly forbids 400 compat downgrade", async (t) => {
  const qc = createQc();
  t.after(() => qc.clear());

  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const sampleFiber: S2SuspendedFiberState = {
    version: 1,
    fiberId: "fib/s3",
    generation: 1,
    programHash: "a".repeat(64),
    spaceId: "sp/1",
    compartmentId: "cmp-1",
    kind: "confirmation",
    batchId: null,
    summary: "确认范围",
    unifiedDiffs: [],
    authorityEpoch: 1,
    mandateFingerprint: "b".repeat(64),
    status: "suspended",
    ownership: { ownerSpaceId: "sp/1", ownerBotId: null, runId: "run-1" },
    createdAtMs: 1000,
    updatedAtMs: 1000,
  };
  const requester = {
    async request<T>(method: string, reqPath: string, body?: unknown): Promise<T> {
      calls.push({ method, path: reqPath, body });
      return { fiber: sampleFiber } as T;
    },
  };

  // 1. Disabled s2FiberQueryOptions fires 0 requests
  const coldObs = new QueryObserver(qc, s2FiberQueryOptions("sp/1", "fib/s3", { enabled: false, requester }));
  const unsubCold = coldObs.subscribe(() => {});
  await new Promise((r) => setTimeout(r, 20));
  unsubCold();
  assert.equal(calls.length, 0, "disabled S3 fiber observer must fire 0 requests");

  // 2. Direct getS2Fiber hits exact read-only GET route with encoded params
  const fetched = await getS2Fiber("sp/1", "fib/s3", requester);
  assert.deepEqual(fetched, { fiber: sampleFiber });
  assert.deepEqual(calls, [{ method: "GET", path: "/api/spaces/sp%2F1/s2/fibers/fib%2Fs3", body: undefined }]);

  // 3. Space-level 410 shred purges cached fiber query
  qc.setQueryData(s2FiberQueryKey("sp/1", "fib/s3"), sampleFiber);
  purgeShreddedS2Cache(qc, "sp/1", { detail: "space 'sp/1' was crypto-shredded" });
  assert.equal(qc.getQueryData(s2FiberQueryKey("sp/1", "fib/s3")), undefined);

  // 4. grantDecision present MUST NEVER strip continueRun or grantDecision on HTTP 400 (strictly 1 call, explicit error)
  const grantRejectErrors = [
    new SilanApiError(400, "ValidationError", "Unrecognized key(s) in object: 'continueRun'"),
    new SilanApiError(400, "ValidationError", "Unrecognized key(s) in object: 'grantDecision'"),
    new SilanApiError(400, "ValidationError", "Invalid body", {
      issues: [{ code: "unrecognized_keys", keys: ["continueRun"] }],
    }),
    new SilanApiError(400, "ValidationError", "Invalid body", {
      issues: [{ code: "unrecognized_keys", keys: ["continueRun", "grantDecision"] }],
    }),
  ];
  for (const err of grantRejectErrors) {
    for (const grantVal of [{ mode: "entrust", proposalDigestSha256: "f".repeat(64) }, null, false] as unknown[]) {
      let attempts = 0;
      await assert.rejects(
        () =>
          resumeS2FiberWithMeta(
            "sp-1",
            "fib-1",
            { approved: true, continueRun: true, grantDecision: grantVal as never },
            {
              async request<T>(): Promise<T> {
                attempts += 1;
                throw err;
              },
            },
          ),
        (caught) => caught === err,
      );
      assert.equal(attempts, 1, `must never compat-downgrade when grantDecision is present (${String(grantVal)})`);
    }
  }

  // 5. Without grantDecision, legacy strict 400 continueRun fallback remains intact (but multi-key 400 does not strip)
  const legacyBodies: unknown[] = [];
  const legacyOk = await resumeS2FiberWithMeta(
    "sp-1",
    "fib-1",
    { approved: true, continueRun: true },
    {
      async request<T>(_m: string, _p: string, body?: unknown): Promise<T> {
        legacyBodies.push(body);
        if (legacyBodies.length === 1) {
          throw new SilanApiError(400, "ValidationError", "Invalid body", {
            issues: [{ code: "unrecognized_keys", keys: ["continueRun"] }],
          });
        }
        return { status: "confirmed", fiberId: "fib-1", batchId: null } as T;
      },
    },
  );
  assert.equal(legacyOk.legacyFallback, true);
  assert.deepEqual(legacyBodies, [{ approved: true, continueRun: true }, { approved: true }]);
});

function makeGrantProposal(overrides: Partial<WorkspaceGrantProposal> = {}): WorkspaceGrantProposal {
  return {
    spaceId: "winter",
    ownerActorId: "human:writer",
    actorScope: "silan:brain",
    actionClass: "s2.files_patch_batch",
    effectClass: "reversible",
    canonicalMountRoot: "/work/winter-drafts",
    authorityEpoch: 1,
    mandateFingerprint: "c".repeat(64),
    term: { kind: "until_revoked" },
    proposalDigestSha256: "f".repeat(64),
    ...overrides,
  };
}

/** Projected wire shape matching `GET /api/spaces/:id/s2/fibers/:fiberId` (no ownership/version/compartmentId). */
function makeC2Fiber(overrides: Partial<S2FiberReadSummary> = {}): S2FiberReadSummary {
  return {
    fiberId: "fib-c2-1",
    spaceId: "winter",
    kind: "confirmation",
    status: "suspended",
    batchId: null,
    summary: "开启冬季刊稿件目录持续托付",
    unifiedDiffs: [],
    authorityEpoch: 1,
    mandateFingerprint: "c".repeat(64),
    hasResumeSnapshot: true,
    explicitOnceEligible: true,
    grantProposal: makeGrantProposal(),
    targetMountRoot: "/work/winter-drafts",
    createdAtMs: 1000,
    updatedAtMs: 1000,
    ...overrides,
  };
}

test("A3-1 S3 C1: combined task + standing grant card, fail-closed terms, grantOutcome receipts, and legacy 400 non-replay", async (t) => {
  const qc = createQc();
  t.after(() => qc.clear());

  const nowMs = 1_760_000_000_000;
  // 1. Fail-closed term discriminator: missing/0/negative/sentinel/extra-field NEVER coerce to until_revoked
  const invalidTerms: unknown[] = [
    undefined,
    null,
    "",
    {},
    { kind: "until_revoked", expiresAtMs: 0 },
    { kind: "finite" },
    { kind: "finite", expiresAtMs: 0 },
    { kind: "finite", expiresAtMs: -100 },
    { kind: "finite", expiresAtMs: 1.5 },
    { kind: "finite", expiresAtMs: WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS + 1 },
    { kind: "finite", expiresAtMs: Number.MAX_SAFE_INTEGER },
    { kind: "forever" },
  ];
  for (const raw of invalidTerms) {
    assert.deepEqual(validateWorkspaceGrantTerm(raw, nowMs), { status: "invalid" }, `term must fail closed: ${JSON.stringify(raw)}`);
  }
  assert.deepEqual(validateWorkspaceGrantTerm({ kind: "until_revoked" }, nowMs), { status: "valid", term: { kind: "until_revoked" } });
  assert.deepEqual(validateWorkspaceGrantTerm({ kind: "finite", expiresAtMs: nowMs }, nowMs), {
    status: "expired",
    term: { kind: "finite", expiresAtMs: nowMs },
  });
  assert.deepEqual(validateWorkspaceGrantTerm({ kind: "finite", expiresAtMs: nowMs + 60_000 }, nowMs), {
    status: "valid",
    term: { kind: "finite", expiresAtMs: nowMs + 60_000 },
  });

  // 2. C1 with until_revoked renders combined card (concrete diffs + standing scope, zero day-picker/settings page)
  const proposal = makeGrantProposal();
  const c1Batch = makeExplicitBatch({ batchId: "batch-c1", fiberId: "fib-c1", grantProposal: proposal });
  const bootstrap = makeBootstrap();
  qc.setQueryData(queryKeys.workspaceBootstrap, bootstrap);
  qc.setQueryData(queryKeys.s2Batch("winter", c1Batch.batchId), c1Batch);

  const c1Html = renderWithClient(
    qc,
    React.createElement(S2TurnAttachment, { turn: makeMainTurn({ batchIds: ["batch-c1"], suspendedFiberId: "fib-c1" }) }),
  );
  assert.match(c1Html, /data-a3-card-mode="c1_combined"/);
  assert.match(c1Html, /待确认 · 本次与持续/);
  assert.match(c1Html, /仅限 Silan 主智能体/);
  assert.match(c1Html, /单次 \$2 \/ 日上限 \$10/);
  assert.match(c1Html, /\/work\/winter-drafts/);
  assert.match(c1Html, /持续有效，直到你撤销/);
  assert.match(c1Html, /跨目录或笔记修改、对外发信与不可逆承诺、付款或提高预算仍须你本人确认/);
  assert.match(c1Html, /确认托付并继续/);
  assert.match(c1Html, /只做这一次/);
  assert.match(c1Html, /取消/);
  assert.doesNotMatch(c1Html, /<select|<input|type="checkbox"|设置页|7\s*天|30\s*天/);
  assertNoBannedBrandTerms(c1Html);

  // 3. C1 finite future renders explicit deadline; expired degrades to once-only + cancel; malformed proposal degrades to once
  const finiteBatch = makeExplicitBatch({
    batchId: "batch-c1-fin",
    fiberId: "fib-c1-fin",
    grantProposal: makeGrantProposal({ term: { kind: "finite", expiresAtMs: nowMs + 86_400_000 } }),
  });
  const baseItem = {
    batchId: finiteBatch.batchId,
    summary: finiteBatch.summary,
    totalTargets: 2,
    status: "staged" as const,
    statusLabel: "等待确认",
    statusTone: "amber" as const,
    canDecide: true,
    canUndo: false,
    tabs: [],
    conflictPaths: [],
    undoNotice: null,
    wakeRejectedCopy: null,
    errorCopy: null,
  };
  const finiteHtml = renderToStaticMarkup(
    React.createElement(S2OnceConfirmCard, {
      item: baseItem, manifest: finiteBatch, bootstrap, nowMs,
      onApprove: () => {}, onApproveWithGrant: () => {}, onReject: () => {}, onUndo: () => {},
    }),
  );
  assert.match(finiteHtml, /data-a3-card-mode="c1_combined"/);
  assert.match(finiteHtml, /限时有效至 /);
  assert.match(finiteHtml, /确认托付并继续/);

  const expiredHtml = renderToStaticMarkup(
    React.createElement(S2OnceConfirmCard, {
      item: baseItem, manifest: finiteBatch, bootstrap, nowMs: nowMs + 86_400_001,
      onApprove: () => {}, onApproveWithGrant: () => {}, onReject: () => {}, onUndo: () => {},
    }),
  );
  assert.match(expiredHtml, /data-a3-card-mode="once"/);
  assert.match(expiredHtml, /持续托付提案已过期/);
  assert.match(expiredHtml, /仅本次并继续/);
  assert.doesNotMatch(expiredHtml, /确认托付并继续/);

  const badProposalBatch = makeExplicitBatch({
    batchId: "batch-c1-bad",
    fiberId: "fib-c1-bad",
    grantProposal: makeGrantProposal({ canonicalMountRoot: "/work/other-folder" }),
  });
  const badPropHtml = renderToStaticMarkup(
    React.createElement(S2OnceConfirmCard, {
      item: { ...baseItem, batchId: badProposalBatch.batchId }, manifest: badProposalBatch, bootstrap, nowMs,
      onApprove: () => {}, onApproveWithGrant: () => {}, onReject: () => {}, onUndo: () => {},
    }),
  );
  assert.match(badPropHtml, /data-a3-card-mode="once"/);
  assert.doesNotMatch(badPropHtml, /确认托付并继续|持续有效，直到你撤销/);

  // 4. Confirming C1 sends exact grantDecision, renders created receipt + independent undo notice
  const sentC1: unknown[] = [];
  await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: "fib-c1",
    batchId: "batch-c1",
    approved: true,
    continueRun: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: proposal.proposalDigestSha256 },
    requester: {
      async request<T>(_m: string, _p: string, body?: unknown): Promise<T> {
        sentC1.push(body);
        return {
          status: "committed",
          batchId: "batch-c1",
          fiberId: "fib-c1",
          manifest: { ...c1Batch, status: "committed", updatedAtMs: 2000 },
          unifiedDiffs: [],
          continuationCompleted: true,
          suspendedFiberId: null,
          batchIds: [],
          replyText: "已完成修改并开启该目录持续托付。",
          grantOutcome: { status: "created", grantId: "wg-1", grantVersion: 1, term: { kind: "until_revoked" } },
        } satisfies S2FiberResumeOutcome as T;
      },
    },
  });
  assert.deepEqual(sentC1, [
    { approved: true, continueRun: true, grantDecision: { mode: "entrust", proposalDigestSha256: proposal.proposalDigestSha256 } },
  ]);
  const c1CreatedHtml = renderWithClient(
    qc,
    React.createElement(S2BatchConfirmCard, { spaceId: "winter", batchId: "batch-c1", expectedFiberId: "fib-c1", conversationInline: true }),
  );
  assert.match(c1CreatedHtml, /已保存并托付/);
  assert.match(c1CreatedHtml, /并已开启该目录持续托付（持续有效，直到你撤销）/);
  assert.match(c1CreatedHtml, /撤回仅恢复本次本地改动，不影响目录持续托付/);
  assert.match(c1CreatedHtml, /撤回改动/);

  // 5. grantOutcome failed separates batch applied vs grant failed, redacts secrets, and never retries
  const c1FailBatch = makeExplicitBatch({ batchId: "batch-c1-fail", fiberId: "fib-c1-fail", grantProposal: proposal });
  qc.setQueryData(queryKeys.s2Batch("winter", c1FailBatch.batchId), c1FailBatch);
  await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: "fib-c1-fail",
    batchId: "batch-c1-fail",
    approved: true,
    continueRun: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: proposal.proposalDigestSha256 },
    requester: {
      async request<T>(): Promise<T> {
        return {
          status: "committed",
          batchId: "batch-c1-fail",
          fiberId: "fib-c1-fail",
          manifest: { ...c1FailBatch, status: "committed", updatedAtMs: 2000 },
          unifiedDiffs: [],
          continuationCompleted: true,
          replyText: "本轮改动已应用。",
          grantOutcome: { status: "failed", reason: "PolicyDenied sk-1234567890abcdef1234567890abcdef" },
        } satisfies S2FiberResumeOutcome as T;
      },
    },
  });
  const c1FailHtml = renderWithClient(
    qc,
    React.createElement(S2BatchConfirmCard, { spaceId: "winter", batchId: "batch-c1-fail", expectedFiberId: "fib-c1-fail", conversationInline: true }),
  );
  assert.match(c1FailHtml, /已保存 · 托付未生效/);
  assert.match(c1FailHtml, /role="alert"/);
  assert.match(c1FailHtml, /本轮改动已应用，但持续托付未生效/);
  assert.match(c1FailHtml, /系统不会自动重试/);
  assert.doesNotMatch(c1FailHtml, /sk-1234567890abcdef1234567890abcdef/);

  // 6. Missing grantOutcome on HTTP 200 never claims grant succeeded
  const c1UnconfBatch = makeExplicitBatch({ batchId: "batch-c1-unconf", fiberId: "fib-c1-unconf", grantProposal: proposal });
  qc.setQueryData(queryKeys.s2Batch("winter", c1UnconfBatch.batchId), c1UnconfBatch);
  await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: "fib-c1-unconf",
    batchId: "batch-c1-unconf",
    approved: true,
    continueRun: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: proposal.proposalDigestSha256 },
    requester: {
      async request<T>(): Promise<T> {
        return {
          status: "committed",
          batchId: "batch-c1-unconf",
          fiberId: "fib-c1-unconf",
          manifest: { ...c1UnconfBatch, status: "committed", updatedAtMs: 2000 },
          unifiedDiffs: [],
          continuationCompleted: true,
          replyText: "本轮改动已应用。",
        } satisfies S2FiberResumeOutcome as T;
      },
    },
  });
  const c1UnconfHtml = renderWithClient(
    qc,
    React.createElement(S2BatchConfirmCard, { spaceId: "winter", batchId: "batch-c1-unconf", expectedFiberId: "fib-c1-unconf", conversationInline: true }),
  );
  assert.match(c1UnconfHtml, /已保存 · 待核对托付/);
  assert.match(c1UnconfHtml, /服务端未确认持续托付是否生效/);
  assert.doesNotMatch(c1UnconfHtml, /已保存并托付/);

  // 7. Legacy daemon HTTP 400 rejecting grantDecision: strictly 1 call, zero auto-downgrade, clear user choice
  const c1OldBatch = makeExplicitBatch({ batchId: "batch-c1-old", fiberId: "fib-c1-old", grantProposal: proposal });
  qc.setQueryData(queryKeys.s2Batch("winter", c1OldBatch.batchId), c1OldBatch);
  let oldAttempts = 0;
  await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: "fib-c1-old",
    batchId: "batch-c1-old",
    approved: true,
    continueRun: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: proposal.proposalDigestSha256 },
    requester: {
      async request<T>(): Promise<T> {
        oldAttempts += 1;
        throw new SilanApiError(400, "ValidationError", "Unrecognized key(s) in object: 'grantDecision'");
      },
    },
  });
  assert.equal(oldAttempts, 1, "legacy 400 must never auto-replay or downgrade");
  const c1OldHtml = renderWithClient(
    qc,
    React.createElement(S2BatchConfirmCard, { spaceId: "winter", batchId: "batch-c1-old", expectedFiberId: "fib-c1-old", conversationInline: true }),
  );
  assert.match(c1OldHtml, /当前服务版本不支持开启持续目录托付，未执行改动/);
  assert.match(c1OldHtml, /只做这一次/);

  // 8. Rejecting strips accidental grantDecision before wire request
  const rejectBodies: unknown[] = [];
  await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: "fib-c1-rej",
    batchId: "batch-c1-rej",
    approved: false,
    reason: "取消",
    continueRun: false,
    grantDecision: { mode: "entrust", proposalDigestSha256: proposal.proposalDigestSha256 },
    requester: {
      async request<T>(_m: string, _p: string, body?: unknown): Promise<T> {
        rejectBodies.push(body);
        return { status: "rejected", fiberId: "fib-c1-rej", batchId: "batch-c1-rej" } as T;
      },
    },
  });
  assert.deepEqual(rejectBodies, [{ approved: false, reason: "取消" }]);
});

test("A3-1 S3 C2 & WS lockstep: pure standing entrustment card without fake files, fail-closed gates, and workspace_grant invalidation", async (t) => {
  const qc = createQc();
  t.after(() => qc.clear());

  const bootstrap = makeBootstrap();
  const c2Fiber = makeC2Fiber();
  qc.setQueryData(queryKeys.workspaceBootstrap, bootstrap);
  qc.setQueryData(s2FiberQueryKey("winter", c2Fiber.fiberId), c2Fiber);

  // 1. Pure C2 turn (batchIds: []) renders S2GrantConfirmCard with zero fabricated files or day pickers
  const c2Turn = makeMainTurn({ batchIds: [], suspendedFiberId: c2Fiber.fiberId });
  const c2Html = renderWithClient(qc, React.createElement(S2TurnAttachment, { turn: c2Turn }));
  assert.match(c2Html, /data-a3-card-mode="c2_entrust"/);
  assert.match(c2Html, /待确认 · 持续范围/);
  assert.match(c2Html, /仅限 Silan 主智能体/);
  assert.match(c2Html, /单次 \$2 \/ 日上限 \$10/);
  assert.match(c2Html, /\/work\/winter-drafts/);
  assert.match(c2Html, /持续有效，直到你撤销/);
  assert.match(c2Html, /本次不执行文件写入/);
  assert.match(c2Html, /确认并开启/);
  assert.match(c2Html, /取消/);
  assert.doesNotMatch(c2Html, /查看 Diff|只做这一次|<select|<input|01-intro\.md|设置页/);
  assertNoBannedBrandTerms(c2Html);

  // 2. Fail-closed: ordinary request_confirmation (no grantProposal), missing/false explicitOnceEligible, mismatched targetMountRoot, mcp_effect, batchId!==null, malformed term, bot/shared/archived/scoped, and legacy 404/405/501 stay silent
  const silentFibers: Array<[string, S2FiberReadSummary]> = [
    ["ordinary confirmation without grantProposal", makeC2Fiber({ fiberId: "f-ord", grantProposal: undefined })],
    ["missing explicitOnceEligible", makeC2Fiber({ fiberId: "f-no-elig", explicitOnceEligible: undefined })],
    ["explicitOnceEligible false", makeC2Fiber({ fiberId: "f-false-elig", explicitOnceEligible: false })],
    ["mismatched targetMountRoot", makeC2Fiber({ fiberId: "f-root", targetMountRoot: "/work/other-folder" })],
    ["mcp_effect fiber", makeC2Fiber({ fiberId: "f-mcp", kind: "mcp_effect" })],
    ["batch_coedit fiber", makeC2Fiber({ fiberId: "f-bat", kind: "batch_coedit", batchId: "b-1" })],
    ["sentinel finite term", makeC2Fiber({ fiberId: "f-sent", grantProposal: makeGrantProposal({ term: { kind: "finite", expiresAtMs: Number.MAX_SAFE_INTEGER } }) })],
    ["bot owned fiber", makeC2Fiber({ fiberId: "f-bot", ownership: { ownerSpaceId: "winter", ownerBotId: "bot-1", runId: "r1" } })],
  ];
  for (const [label, fib] of silentFibers) {
    assert.equal(
      renderWithClient(qc, React.createElement(S2GrantConfirmCard, { spaceId: "winter", fiberId: fib.fiberId, fiber: fib })),
      "",
      `C2 card must stay silent for ${label}`,
    );
  }
  const botTurnHtml = renderWithClient(
    qc,
    React.createElement(S2TurnAttachment, { turn: makeMainTurn({ batchIds: [], suspendedFiberId: c2Fiber.fiberId, isRole: true, speakerBotId: "bot-1" }) }),
  );
  assert.doesNotMatch(botTurnHtml, /data-a3-grant-card|确认并开启/);

  for (const [label, badBoot] of [
    ["shared space", makeBootstrap({ spaceKind: "shared" })],
    ["archived space", makeBootstrap({ lifecycleState: "archived" })],
    ["space-scoped session", makeBootstrap({ sessionSpaceId: "winter" })],
    ["mismatched principal", makeBootstrap({ principal: "other-user" })],
  ] as const) {
    const qBad = createQc();
    qBad.setQueryData(queryKeys.workspaceBootstrap, badBoot);
    assert.equal(
      renderWithClient(qBad, React.createElement(S2GrantConfirmCard, { spaceId: "winter", fiberId: c2Fiber.fiberId, fiber: c2Fiber })),
      "",
      `C2 card must stay silent for ${label}`,
    );
    qBad.clear();
  }

  // Legacy daemon 404/405/501 on GET /s2/fibers/:fiberId stays completely silent (zero error banner)
  for (const status of [404, 405, 501] as const) {
    const qLegacy = createQc();
    qLegacy.setQueryData(queryKeys.workspaceBootstrap, bootstrap);
    await qLegacy
      .fetchQuery(
        s2FiberQueryOptions("winter", `fib-legacy-${status}`, {
          enabled: true,
          requester: {
            async request<T>(): Promise<T> {
              throw new SilanApiError(status, `HTTP_${status}`, "Not supported");
            },
          },
        }),
      )
      .catch(() => {});
    assert.equal(
      renderWithClient(qLegacy, React.createElement(S2GrantConfirmCard, { spaceId: "winter", fiberId: `fib-legacy-${status}` })),
      "",
      `legacy HTTP ${status} must degrade silently`,
    );
    qLegacy.clear();
  }

  // 3. Expired C2 proposal hides confirm button and shows expiry notice
  const nowMs = 1_760_000_000_000;
  const expiredC2 = makeC2Fiber({
    fiberId: "fib-c2-exp",
    grantProposal: makeGrantProposal({ term: { kind: "finite", expiresAtMs: nowMs - 1000 } }),
  });
  const expiredC2Html = renderWithClient(
    qc,
    React.createElement(S2GrantConfirmCard, { spaceId: "winter", fiberId: expiredC2.fiberId, fiber: expiredC2, nowMs }),
  );
  assert.match(expiredC2Html, /提案已过期/);
  assert.match(expiredC2Html, /该持续托付提案已过期/);
  assert.match(expiredC2Html, /取消/);
  assert.doesNotMatch(expiredC2Html, /确认并开启/);

  // 4. C2 confirm (created + failed), cancel, and 410 shred states + source wiring check
  await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: c2Fiber.fiberId,
    approved: true,
    continueRun: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: c2Fiber.grantProposal!.proposalDigestSha256 },
    requester: {
      async request<T>(): Promise<T> {
        return {
          status: "confirmed",
          fiberId: c2Fiber.fiberId,
          batchId: null,
          continuationCompleted: true,
          replyText: "好的，已开启冬季刊目录持续托付。",
          grantOutcome: { status: "created", grantId: "wg-c2", grantVersion: 1, term: { kind: "until_revoked" } },
        } satisfies S2FiberResumeOutcome as T;
      },
    },
  });
  const c2CreatedHtml = renderWithClient(
    qc,
    React.createElement(S2GrantConfirmCard, { spaceId: "winter", fiberId: c2Fiber.fiberId, fiber: c2Fiber }),
  );
  assert.match(c2CreatedHtml, /已开启持续托付/);
  assert.match(c2CreatedHtml, /后续范围内常规修改将直接推进/);
  assert.doesNotMatch(c2CreatedHtml, /确认并开启/);

  const c2Cancel = makeC2Fiber({ fiberId: "fib-c2-cancel" });
  await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: c2Cancel.fiberId,
    approved: false,
    reason: "用户取消持续目录托付",
    continueRun: false,
    requester: {
      async request<T>(): Promise<T> {
        return { status: "rejected", fiberId: c2Cancel.fiberId, batchId: null } as T;
      },
    },
  });
  const c2CancelHtml = renderWithClient(
    qc,
    React.createElement(S2GrantConfirmCard, { spaceId: "winter", fiberId: c2Cancel.fiberId, fiber: c2Cancel }),
  );
  assert.match(c2CancelHtml, /data-a3-grant-card="rejected"/);
  assert.match(c2CancelHtml, /原目录保持仅可读/);

  const c2Shred = makeC2Fiber({ fiberId: "fib-c2-shred" });
  qc.setQueryData(s2FiberQueryKey("winter", c2Shred.fiberId), c2Shred);
  await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: c2Shred.fiberId,
    approved: true,
    continueRun: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: c2Shred.grantProposal!.proposalDigestSha256 },
    requester: {
      async request<T>(): Promise<T> {
        throw new SilanApiError(410, "CompartmentShredded: fiber shredded", "Gone");
      },
    },
  });
  assert.equal(qc.getQueryData(s2FiberQueryKey("winter", c2Shred.fiberId)), undefined);
  assert.equal(
    renderWithClient(qc, React.createElement(S2GrantConfirmCard, { spaceId: "winter", fiberId: c2Shred.fiberId, fiber: c2Shred })),
    "",
  );

  const c2Src = fs.readFileSync(path.resolve(import.meta.dirname, "../src/ui/ai/S2GrantConfirmCard.tsx"), "utf8");
  assert.match(
    c2Src,
    /decision\.submit\(\{[\s\S]*approved:\s*true,[\s\S]*continueRun:\s*true,[\s\S]*grantDecision:\s*\{\s*mode:\s*"entrust",\s*proposalDigestSha256:\s*proposal\.proposalDigestSha256\s*\}/,
  );

  // 5. WS lockstep invalidation for workspace_grant.created / workspace_grant.revoked
  for (const type of ["workspace_grant.created", "workspace_grant.revoked"] as const) {
    const keys = getV05DomainInvalidationKeys({
      seq: 1,
      tsMs: nowMs,
      type,
      spaceId: "winter",
      entityId: "wg-1",
      payload: {},
    });
    assert.deepEqual(keys, [
      queryKeys.trustCells("winter"),
      queryKeys.s2Batches("winter"),
      ["s2Batch", "winter"],
      ["s2Fiber", "winter"],
      ["workspaceGrants", "winter"],
    ]);
  }
});

function makeWorkspaceGrant(overrides: Partial<WorkspaceGrant> = {}): WorkspaceGrant {
  return {
    id: "wgr-1",
    compartmentId: "cmp-winter",
    spaceId: "winter",
    ownerActorId: "human:writer",
    actorScope: "silan:brain",
    actionClass: "s2.files_patch_batch",
    effectClass: "reversible",
    canonicalMountRoot: "/work/winter-drafts",
    authorityEpoch: 1,
    mandateFingerprint: "c".repeat(64),
    status: "active",
    term: { kind: "until_revoked" },
    grantVersion: 1,
    sourceFiberId: "fib-c2-1",
    sourceBatchId: null,
    proposalDigestSha256: "f".repeat(64),
    grantedAtMs: 1000,
    revokedAtMs: null,
    revokedReason: null,
    createdAtMs: 1000,
    updatedAtMs: 1000,
    ...overrides,
  };
}

test("A3-1 Revoke & QA P1 + Review #2: in-place revoke, grantId receipt, C1 once-only cleanup, timeline count & bypass block, 3-way receipts, and honest TrustCellsPanel", async (t) => {
  const qc = createQc();
  t.after(() => qc.clear());

  const bootstrap = makeBootstrap();
  qc.setQueryData(queryKeys.workspaceBootstrap, bootstrap);

  // 1. Grants API client routes + query encoding
  const grantCalls: Array<{ method: string; path: string; body?: unknown }> = [];
  const sampleGrant = makeWorkspaceGrant();
  const sampleList: ListWorkspaceGrantsResponse = {
    spaceId: "winter",
    authorizationMode: "explicit_default_b",
    grants: [sampleGrant],
  };
  const grantReq = {
    async request<T>(method: string, reqPath: string, body?: unknown): Promise<T> {
      grantCalls.push({ method, path: reqPath, body });
      if (method === "GET") return sampleList as T;
      return {
        grant: { ...sampleGrant, status: "revoked", grantVersion: 2, revokedAtMs: 2000, revokedReason: "用户主动收回目录持续托付", updatedAtMs: 2000 },
        changed: true,
        alreadyRevoked: false,
        alreadyExpired: false,
        previousGrantVersion: 1,
        revokedTrustCellIds: [],
        abortedRunCount: 0,
        conservativeSpaceAbortCount: 0,
        staledFiberIds: [],
      } as T;
    },
  };
  const listed = await listWorkspaceGrants("sp/1", { status: "active", activeOnly: true }, grantReq);
  assert.equal(listed.grants.length, 1);
  await revokeWorkspaceGrant("sp/1", "wgr/1", { reason: "user_revoked" }, grantReq);
  assert.deepEqual(grantCalls, [
    { method: "GET", path: "/api/spaces/sp%2F1/grants?status=active&activeOnly=1", body: undefined },
    { method: "POST", path: "/api/spaces/sp%2F1/grants/wgr%2F1/revoke", body: { reason: "user_revoked" } },
  ]);

  // 2. QA P1 #1 + In-place Revoke on grant-hit committed batch (Turn 3: grantId set, fiberId null) + QA P1 #3 real 4-file count
  const fourFiles = [1, 2, 3, 4].map((i) => ({
    ...makeExplicitBatch().files[0],
    path: `0${i}-draft.md`,
    canonicalPath: `/work/winter-drafts/0${i}-draft.md`,
    preassignedEffectId: `eff-${i}`,
  }));
  const grantHitBatch = makeExplicitBatch({
    batchId: "batch-grant-hit",
    fiberId: null,
    status: "committed",
    grantId: "wgr-1",
    grantVersion: 1,
    files: fourFiles,
  });
  qc.setQueryData(queryKeys.s2Batch("winter", grantHitBatch.batchId), grantHitBatch);
  qc.setQueryData(workspaceGrantsQueryKey("winter"), sampleList);

  const turn3 = makeMainTurn({
    id: "turn-3",
    batchIds: ["batch-grant-hit"],
    suspendedFiberId: null,
    s2Trace: {
      runId: "run-3",
      stepsExecuted: 2,
      modelCalls: 2,
      compactionsTriggered: 0,
      compactedResultCount: 0,
      suspendedFiberId: null,
      batchIds: ["batch-grant-hit"],
      toolCalls: [
        { stepIndex: 0, callId: "c1", toolName: "doc_catalog", effectClass: "pure_read", status: "ok", durationMs: 5, compacted: false },
        { stepIndex: 1, callId: "c2", toolName: "files_patch_batch", effectClass: "reversible", status: "ok", durationMs: 12, compacted: false, batchId: "batch-grant-hit" },
      ],
      pcTaint: "L_public",
      remainingFuel: 6,
    },
  });
  const turn3Html = renderWithClient(qc, React.createElement(S2TurnAttachment, { turn: turn3 }));
  assert.match(turn3Html, /共改 4 份对象/, "timeline must report real 4-file batch target count, never 1");
  assert.doesNotMatch(turn3Html, /共改 1 份对象/);
  assert.match(turn3Html, /已保存 · 持续托付/);
  assert.match(turn3Html, /0 次重复确认，持续有效，直到你撤销/);
  assert.match(turn3Html, /收回目录权限/);
  assert.match(turn3Html, /撤回仅恢复本次本地改动，不影响目录持续托付/);
  assert.doesNotMatch(turn3Html, /已保存 · 仅本次|仅本次放行（未开启长期目录授权）/);

  // Real in-place revoke updates cache immediately -> card stops claiming active & hides revoke button; undo remains independent
  const revRes = await revokeSpaceWorkspaceGrant(qc, {
    spaceId: "winter",
    grantId: "wgr-1",
    reason: "用户主动收回目录持续托付",
    requester: grantReq,
  });
  assert.equal(revRes.ok, true);
  assert.equal(revRes.kind, "revoked");
  const turn3AfterRevoke = renderWithClient(qc, React.createElement(S2TurnAttachment, { turn: turn3 }));
  assert.match(turn3AfterRevoke, /已保存 · 托付已收回/);
  assert.doesNotMatch(turn3AfterRevoke, /data-action="revoke-grant"|已保存 · 持续托付|生效中/);
  assert.match(turn3AfterRevoke, /撤回改动/);

  // Fail-closed revoke guard: legacy authorizationMode / unmounted space / non-owner session must NEVER expose active revoke button
  for (const [label, setup] of [
    ["legacy_trust_cell mode", () => {
      const q = createQc();
      q.setQueryData(queryKeys.workspaceBootstrap, bootstrap);
      q.setQueryData(queryKeys.s2Batch("winter", grantHitBatch.batchId), grantHitBatch);
      q.setQueryData(workspaceGrantsQueryKey("winter"), { ...sampleList, authorizationMode: "legacy_trust_cell" as const });
      return q;
    }],
    ["unmounted folder (empty mountedFolders)", () => {
      const q = createQc();
      const unmountedBoot = makeBootstrap();
      unmountedBoot.spaces[0].mountedFolders = [];
      q.setQueryData(queryKeys.workspaceBootstrap, unmountedBoot);
      q.setQueryData(queryKeys.s2Batch("winter", grantHitBatch.batchId), grantHitBatch);
      q.setQueryData(workspaceGrantsQueryKey("winter"), sampleList);
      return q;
    }],
    ["different owner principal", () => {
      const q = createQc();
      q.setQueryData(queryKeys.workspaceBootstrap, makeBootstrap({ principal: "other" }));
      q.setQueryData(queryKeys.s2Batch("winter", grantHitBatch.batchId), grantHitBatch);
      q.setQueryData(workspaceGrantsQueryKey("winter"), sampleList);
      return q;
    }],
  ] as const) {
    const q = setup();
    const html = renderWithClient(q, React.createElement(S2BatchConfirmCard, { spaceId: "winter", batchId: grantHitBatch.batchId, conversationInline: true }));
    assert.doesNotMatch(html, /data-action="revoke-grant"/, `must not expose revoke button for ${label}`);
    q.clear();
  }

  // 3. QA P1 #2: C1 settled via "只做这一次" drops all "持续范围" & "谁来执行" copy + Review #2 3-way receipt matches
  const c1OnceBatch = makeExplicitBatch({ batchId: "batch-c1-once", fiberId: "fib-c1-once", grantProposal: makeGrantProposal() });
  qc.setQueryData(queryKeys.s2Batch("winter", c1OnceBatch.batchId), c1OnceBatch);

  // Before decision: Timeline above C1 card MUST suppress "暂停 / 插话" and store blocks timeline/workbench bypass!
  const c1PendingTurn = makeMainTurn({ batchIds: ["batch-c1-once"], suspendedFiberId: "fib-c1-once" });
  const c1PendingHtml = renderWithClient(qc, React.createElement(S2TurnAttachment, { turn: c1PendingTurn }));
  assert.doesNotMatch(c1PendingHtml, /暂停 \/ 插话/, "Timeline must not expose bypass interject above C1 card");
  const wbBlockedHtml = renderWithClient(qc, React.createElement(S2BatchConfirmCard, { spaceId: "winter", batchId: "batch-c1-once", conversationInline: false }));
  assert.doesNotMatch(wbBlockedHtml, /批准并执行/, "Workbench must not expose bypass approve for C1 grant proposal");
  assert.match(wbBlockedHtml, /请在当前对话内的确认卡中处理/);

  let bypassNetworkCalls = 0;
  const tlBypassRes = await submitS2Decision(qc, {
    spaceId: "winter", fiberId: "fib-c1-once", batchId: "batch-c1-once",
    approved: true, continueRun: false, entrySource: "timeline",
    requester: { async request<T>(): Promise<T> { bypassNetworkCalls += 1; return {} as T; } },
  });
  assert.equal(bypassNetworkCalls, 0, "timeline bypass must fire 0 requests");
  assert.equal(tlBypassRes.error?.code, "DedicatedCardRequired");

  // Click "只做这一次" (explicitOnceOnly: true) -> settles cleanly without "持续范围" residue
  const onceRes = await submitS2Decision(qc, {
    spaceId: "winter", fiberId: "fib-c1-once", batchId: "batch-c1-once",
    approved: true, continueRun: true, explicitOnceOnly: true, entrySource: "inline_card",
    requester: {
      async request<T>(): Promise<T> {
        return {
          status: "committed", batchId: "batch-c1-once", fiberId: "fib-c1-once",
          manifest: { ...c1OnceBatch, status: "committed", updatedAtMs: 2000 },
          unifiedDiffs: [], continuationCompleted: true, replyText: "已仅本次完成修改。",
        } satisfies S2FiberResumeOutcome as T;
      },
    },
  });
  assert.equal(onceRes.receipt?.grant.kind, "once_only");
  assert.match(onceRes.receipt?.toast ?? "", /仅本次放行/);
  const c1OnceSettledHtml = renderWithClient(qc, React.createElement(S2TurnAttachment, { turn: c1PendingTurn }));
  assert.match(c1OnceSettledHtml, /已保存 · 仅本次/);
  assert.doesNotMatch(c1OnceSettledHtml, /持续范围仅限此目录|谁来执行|data-action="revoke-grant"/);

  // 4. Review #2: C2 timeline bypass blocked, C2 in-place revoke works, C2 continuation NOT swallowed, and failed/missing grantOutcome consistent across toast/timeline/card
  const c2Fib = makeC2Fiber({ fiberId: "fib-c2-live" });
  qc.setQueryData(s2FiberQueryKey("winter", c2Fib.fiberId), c2Fib);
  qc.setQueryData(workspaceGrantsQueryKey("winter"), {
    spaceId: "winter",
    authorizationMode: "explicit_default_b",
    grants: [makeWorkspaceGrant({ id: "wgr-c2-live", sourceFiberId: "fib-c2-live" })],
  });
  const c2TurnLive = makeMainTurn({ batchIds: [], suspendedFiberId: "fib-c2-live" });
  const c2PendingHtml = renderWithClient(qc, React.createElement(S2TurnAttachment, { turn: c2TurnLive }));
  assert.doesNotMatch(c2PendingHtml, /暂停 \/ 插话/, "Timeline must not expose bypass interject above C2 card");

  const c2BypassRes = await submitS2Decision(qc, {
    spaceId: "winter", fiberId: "fib-c2-live", approved: true, continueRun: false, entrySource: "timeline",
    requester: { async request<T>(): Promise<T> { bypassNetworkCalls += 1; return {} as T; } },
  });
  assert.equal(bypassNetworkCalls, 0);
  assert.equal(c2BypassRes.error?.code, "DedicatedCardRequired");

  // Confirm C2 with suspended_again continuation -> continuation MUST NOT be swallowed by grantNotice, AND in-place revoke renders
  await submitS2Decision(qc, {
    spaceId: "winter", fiberId: "fib-c2-live", approved: true, continueRun: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: c2Fib.grantProposal!.proposalDigestSha256 },
    entrySource: "inline_card",
    requester: {
      async request<T>(): Promise<T> {
        return {
          status: "confirmed", fiberId: "fib-c2-live", batchId: null,
          continuationCompleted: true, suspendedFiberId: "fib-next-c2", batchIds: [],
          replyText: "已开启托付，请确认下一步。",
          grantOutcome: { status: "created", grantId: "wgr-c2-live", grantVersion: 1, term: { kind: "until_revoked" } },
        } satisfies S2FiberResumeOutcome as T;
      },
    },
  });
  const c2SettledHtml = renderWithClient(qc, React.createElement(S2TurnAttachment, { turn: c2TurnLive }));
  assert.match(c2SettledHtml, /已开启持续托付/);
  assert.match(c2SettledHtml, /后续执行再次暂停，请优先处理新的待确认项/, "C2 continuation notice must not be swallowed");
  assert.match(c2SettledHtml, /data-action="revoke-grant"/, "C2 settled card must offer real in-place revoke");

  // Review #2 3-way consistency for failed & missing grantOutcome across toast, timeline, and card
  const failedReceipt = describeS2ResumeReceipt(
    {
      status: "confirmed", fiberId: "f-x", batchId: null, continuationCompleted: true, replyText: "已完成回复",
      grantOutcome: { status: "failed", reason: "PolicyDenied" },
    },
    { approved: true, requestedContinueRun: true, requestedGrantDecision: true },
  );
  assert.equal(failedReceipt.grant.kind, "failed");
  assert.equal(failedReceipt.timelineSettledStatus, "failed");
  assert.equal(failedReceipt.timelineBadgeStatus, "failed");
  assert.match(failedReceipt.toast, /已确认本次请求；持续托付未生效；续跑已返回答复/);
  assert.match(failedReceipt.combinedText, /持续托付未生效（PolicyDenied）/);

  const missingReceipt = describeS2ResumeReceipt(
    { status: "confirmed", fiberId: "f-y", batchId: null, continuationCompleted: true, replyText: "已完成回复" },
    { approved: true, requestedContinueRun: true, requestedGrantDecision: true },
  );
  assert.equal(missingReceipt.grant.kind, "missing_outcome");
  assert.equal(missingReceipt.timelineSettledStatus, "failed");
  assert.match(missingReceipt.toast, /持续托付状态未确认/);

  // 5. TrustCellsPanel honest empty state: removes false "所有敏感操作都会先请你确认" global guarantee & reflects active grants
  const qTrust = createQc();
  qTrust.setQueryData(queryKeys.trustCells("winter"), []);
  qTrust.setQueryData(workspaceGrantsQueryKey("winter"), sampleList);
  const trustHtml = renderWithClient(
    qTrust,
    React.createElement(TrustCellsPanel, {
      daemonReady: true,
      activeSpaceId: "winter",
      spaces: [{ id: "winter", name: "冬季刊", lifecycleState: "active", status: "active" } as never],
      onNotify: () => {},
    }),
  );
  assert.doesNotMatch(trustHtml, /所有敏感操作都会先请你确认/);
  assert.match(trustHtml, /1 项通过对话开启的目录持续托付正在生效/);
  assert.match(trustHtml, /对应对话卡片/);
  qTrust.clear();
});

function makeGrantRevokeProposal(overrides: Partial<WorkspaceGrantRevokeProposal> = {}): WorkspaceGrantRevokeProposal {
  return {
    spaceId: "winter",
    ownerActorId: "human:writer",
    actorScope: "silan:brain",
    actionClass: "s2.files_patch_batch",
    effectClass: "reversible",
    grantId: "wgr-1",
    expectedGrantVersion: 1,
    canonicalMountRoot: "/work/winter-drafts",
    term: { kind: "until_revoked" },
    authorityEpoch: 1,
    mandateFingerprint: "c".repeat(64),
    proposalDigestSha256: "e".repeat(64),
    ...overrides,
  };
}

function makeC3Fiber(overrides: Partial<S2FiberReadSummary> = {}): S2FiberReadSummary {
  return {
    fiberId: "fib-c3-1",
    spaceId: "winter",
    kind: "confirmation",
    status: "suspended",
    batchId: null,
    summary: "收回冬季刊稿件目录的持续托付权限",
    unifiedDiffs: [],
    authorityEpoch: 1,
    mandateFingerprint: "c".repeat(64),
    hasResumeSnapshot: true,
    explicitOnceEligible: true,
    grantRevokeProposal: makeGrantRevokeProposal(),
    targetMountRoot: "/work/winter-drafts",
    createdAtMs: 1000,
    updatedAtMs: 1000,
    ...overrides,
  };
}

test("A3-1 S3-C3-Web: natural-language revoke card, bypass blocking, honest grantRevokeOutcome receipts, legacy 400 copy, and zero conflict with in-place revoke", async (t) => {
  const qc = createQc();
  t.after(() => qc.clear());

  const bootstrap = makeBootstrap();
  const activeGrant = makeWorkspaceGrant({ id: "wgr-1" });
  const c3Fiber = makeC3Fiber();
  const grantHitBatch = makeExplicitBatch({
    batchId: "batch-c3-earlier",
    fiberId: null,
    status: "committed",
    grantId: "wgr-1",
    grantVersion: 1,
  });
  qc.setQueryData(queryKeys.workspaceBootstrap, bootstrap);
  qc.setQueryData(workspaceGrantsQueryKey("winter"), {
    spaceId: "winter",
    authorizationMode: "explicit_default_b",
    grants: [activeGrant],
  } satisfies ListWorkspaceGrantsResponse);
  qc.setQueryData(s2FiberQueryKey("winter", c3Fiber.fiberId), c3Fiber);
  qc.setQueryData(queryKeys.s2Batch("winter", grantHitBatch.batchId), grantHitBatch);

  // 1. C3 card renders cleanly with zero fake files & timeline suppresses bypass interject
  const c3Turn = makeMainTurn({ id: "turn-c3", batchIds: [], suspendedFiberId: c3Fiber.fiberId });
  const c3PendingHtml = renderWithClient(qc, React.createElement(S2TurnAttachment, { turn: c3Turn }));
  assert.match(c3PendingHtml, /data-a3-card-mode="c3_revoke"/);
  assert.match(c3PendingHtml, /待确认 · 收回权限/);
  assert.match(c3PendingHtml, /\/work\/winter-drafts/);
  assert.match(c3PendingHtml, /不动已写稿件/);
  assert.match(c3PendingHtml, /撤权不等同于「撤回改动」，也不触发「彻底遗忘」/);
  assert.match(c3PendingHtml, /确认收回权限/);
  assert.match(c3PendingHtml, /取消/);
  assert.doesNotMatch(c3PendingHtml, /暂停 \/ 插话|查看 Diff|只做这一次|设置页|data-action="revoke-grant"/);
  assertNoBannedBrandTerms(c3PendingHtml);

  // 2. Fail-closed mutual exclusion & malformed proposals stay silent
  const silentC3Cases: Array<[string, S2FiberReadSummary]> = [
    ["both grantProposal and grantRevokeProposal", makeC3Fiber({ fiberId: "f-both", grantProposal: makeGrantProposal() })],
    ["explicitOnceEligible false", makeC3Fiber({ fiberId: "f-false", explicitOnceEligible: false })],
    ["zero expectedGrantVersion", makeC3Fiber({ fiberId: "f-v0", grantRevokeProposal: makeGrantRevokeProposal({ expectedGrantVersion: 0 }) })],
    ["mismatched targetMountRoot", makeC3Fiber({ fiberId: "f-root", targetMountRoot: "/work/other" })],
    ["sentinel finite term", makeC3Fiber({ fiberId: "f-term", grantRevokeProposal: makeGrantRevokeProposal({ term: { kind: "finite", expiresAtMs: Number.MAX_SAFE_INTEGER } }) })],
  ];
  for (const [label, fib] of silentC3Cases) {
    assert.equal(
      renderWithClient(qc, React.createElement(S2GrantConfirmCard, { spaceId: "winter", fiberId: fib.fiberId, fiber: fib })),
      "",
      `C3 card must stay silent for ${label}`,
    );
  }

  // 3. Review C3 #3 bypass guards: timeline bypass AND missing/wrong grantDecision on approved:true fire 0 network calls
  let blockedNetworkCalls = 0;
  const blockedReq = { async request<T>(): Promise<T> { blockedNetworkCalls += 1; return {} as T; } };
  const tlBlocked = await submitS2Decision(qc, {
    spaceId: "winter", fiberId: c3Fiber.fiberId, approved: true, continueRun: false, entrySource: "timeline", requester: blockedReq,
  });
  assert.equal(tlBlocked.error?.code, "DedicatedCardRequired");
  const noDecisionBlocked = await submitS2Decision(qc, {
    spaceId: "winter", fiberId: c3Fiber.fiberId, approved: true, continueRun: true, requester: blockedReq,
  });
  assert.equal(noDecisionBlocked.error?.code, "MissingRevokeGrantDecision");
  const wrongModeBlocked = await submitS2Decision(qc, {
    spaceId: "winter", fiberId: c3Fiber.fiberId, approved: true, continueRun: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: c3Fiber.grantRevokeProposal!.proposalDigestSha256 },
    requester: blockedReq,
  });
  assert.equal(wrongModeBlocked.error?.code, "MissingRevokeGrantDecision");
  const wrongDigestBlocked = await submitS2Decision(qc, {
    spaceId: "winter", fiberId: c3Fiber.fiberId, approved: true, continueRun: true,
    grantDecision: { mode: "revoke", proposalDigestSha256: "0".repeat(64) },
    requester: blockedReq,
  });
  assert.equal(wrongDigestBlocked.error?.code, "MissingRevokeGrantDecision");
  assert.equal(blockedNetworkCalls, 0, "all C3 bypass attempts must fire 0 network calls");

  // 4. Confirm C3 -> exact wire payload, honest receipt + continuation + turn sync + immediate sync to earlier in-place revoke card!
  const sentC3: unknown[] = [];
  const c3Reply = "已收回冬季刊稿件目录的持续托付，已保存稿件保留，之后改动前会先问你。";
  const c3Res = await submitS2Decision(qc, {
    spaceId: "winter",
    fiberId: c3Fiber.fiberId,
    approved: true,
    continueRun: true,
    grantDecision: { mode: "revoke", proposalDigestSha256: c3Fiber.grantRevokeProposal!.proposalDigestSha256 },
    entrySource: "inline_card",
    requester: {
      async request<T>(_m: string, _p: string, body?: unknown): Promise<T> {
        sentC3.push(body);
        return {
          status: "confirmed",
          fiberId: c3Fiber.fiberId,
          batchId: null,
          continuationCompleted: true,
          replyText: c3Reply,
          grantRevokeOutcome: {
            status: "revoked",
            grantId: "wgr-1",
            grantVersion: 2,
            canonicalMountRoot: "/work/winter-drafts",
            abortedRunCount: 1,
            staledFiberIds: ["fib-old-1"],
          },
        } satisfies S2FiberResumeOutcome as T;
      },
    },
  });
  assert.deepEqual(sentC3, [
    { approved: true, continueRun: true, grantDecision: { mode: "revoke", proposalDigestSha256: c3Fiber.grantRevokeProposal!.proposalDigestSha256 } },
  ]);
  assert.equal(c3Res.receipt?.grant.kind, "revoked");
  assert.equal(c3Res.receipt?.timelineSettledStatus, "completed");
  assert.match(c3Res.receipt?.toast ?? "", /已收回目录持续托付/);

  const c3SettledHtml = renderWithClient(qc, React.createElement(S2TurnAttachment, { turn: c3Turn }));
  assert.match(c3SettledHtml, /已收回目录权限/);
  assert.match(c3SettledHtml, /已中止 1 个在跑任务/);
  assert.match(c3SettledHtml, /已关闭 1 个关联待确认项/);
  assert.match(c3SettledHtml, /已保存的本地文件完好保留/);
  assert.match(c3SettledHtml, /已收回冬季刊稿件目录的持续托付/, "C3 continuation reply must not be swallowed");

  const reconciled = reconcileTurnsWithS2Decisions(qc, [c3Turn]);
  assert.deepEqual(reconciled[0]?.role === "agent" ? reconciled[0].content : null, { kind: "answer", text: c3Reply });

  // Earlier Turn 3 grant-hit card immediately syncs to revoked & removes in-place revoke button (zero conflict!)
  const earlierCardAfterC3 = renderWithClient(
    qc,
    React.createElement(S2BatchConfirmCard, { spaceId: "winter", batchId: grantHitBatch.batchId, conversationInline: true }),
  );
  assert.match(earlierCardAfterC3, /已保存 · 托付已收回/);
  assert.doesNotMatch(earlierCardAfterC3, /data-action="revoke-grant"/);

  // 5. Failed, already_revoked, missing outcome, legacy 400 (revoke-specific copy, 0 retries), cancel, and cache superseded/already-revoked non-conflict
  const c3Fail = makeC3Fiber({ fiberId: "fib-c3-fail" });
  qc.setQueryData(s2FiberQueryKey("winter", c3Fail.fiberId), c3Fail);
  const failRes = await submitS2Decision(qc, {
    spaceId: "winter", fiberId: c3Fail.fiberId, approved: true, continueRun: true,
    grantDecision: { mode: "revoke", proposalDigestSha256: c3Fail.grantRevokeProposal!.proposalDigestSha256 },
    entrySource: "inline_card",
    requester: {
      async request<T>(): Promise<T> {
        return {
          status: "confirmed", fiberId: c3Fail.fiberId, batchId: null, continuationCompleted: true, replyText: "撤权失败",
          grantRevokeOutcome: { status: "failed", reason: "GrantSupersededByReentrust" },
        } satisfies S2FiberResumeOutcome as T;
      },
    },
  });
  assert.equal(failRes.receipt?.grant.kind, "revoke_failed");
  assert.equal(failRes.receipt?.timelineSettledStatus, "failed");
  const failHtml = renderWithClient(qc, React.createElement(S2GrantConfirmCard, { spaceId: "winter", fiberId: c3Fail.fiberId, fiber: c3Fail }));
  assert.match(failHtml, /撤权未生效/);
  assert.match(failHtml, /role="alert"/);
  assert.match(failHtml, /GrantSupersededByReentrust/);

  const c3Missing = makeC3Fiber({ fiberId: "fib-c3-miss" });
  qc.setQueryData(s2FiberQueryKey("winter", c3Missing.fiberId), c3Missing);
  const missRes = await submitS2Decision(qc, {
    spaceId: "winter", fiberId: c3Missing.fiberId, approved: true, continueRun: true,
    grantDecision: { mode: "revoke", proposalDigestSha256: c3Missing.grantRevokeProposal!.proposalDigestSha256 },
    entrySource: "inline_card",
    requester: {
      async request<T>(): Promise<T> {
        return { status: "confirmed", fiberId: c3Missing.fiberId, batchId: null, continuationCompleted: true, replyText: "已处理" } satisfies S2FiberResumeOutcome as T;
      },
    },
  });
  assert.equal(missRes.receipt?.grant.kind, "revoke_missing_outcome");
  assert.equal(missRes.receipt?.timelineSettledStatus, "failed");
  const missHtml = renderWithClient(qc, React.createElement(S2GrantConfirmCard, { spaceId: "winter", fiberId: c3Missing.fiberId, fiber: c3Missing }));
  assert.match(missHtml, /待核对撤权/);
  assert.match(missHtml, /服务端未返回撤权生效结果/);
  assert.doesNotMatch(missHtml, /已收回目录权限/);

  const c3Old = makeC3Fiber({ fiberId: "fib-c3-old" });
  qc.setQueryData(s2FiberQueryKey("winter", c3Old.fiberId), c3Old);
  let oldRevokeCalls = 0;
  const oldRevokeRes = await submitS2Decision(qc, {
    spaceId: "winter", fiberId: c3Old.fiberId, approved: true, continueRun: true,
    grantDecision: { mode: "revoke", proposalDigestSha256: c3Old.grantRevokeProposal!.proposalDigestSha256 },
    entrySource: "inline_card",
    requester: {
      async request<T>(): Promise<T> {
        oldRevokeCalls += 1;
        throw new SilanApiError(400, "ValidationError", "Invalid literal value, expected 'entrust' for grantDecision.mode");
      },
    },
  });
  assert.equal(oldRevokeCalls, 1, "legacy 400 on mode:revoke must never downgrade or replay");
  assert.match(oldRevokeRes.error?.notice ?? "", /不支持通过对话确认卡收回目录权限/);
  assert.doesNotMatch(oldRevokeRes.error?.notice ?? "", /不支持开启持续目录托付/);

  const c3Cancel = makeC3Fiber({ fiberId: "fib-c3-cancel" });
  qc.setQueryData(s2FiberQueryKey("winter", c3Cancel.fiberId), c3Cancel);
  const cancelBodies: unknown[] = [];
  await submitS2Decision(qc, {
    spaceId: "winter", fiberId: c3Cancel.fiberId, approved: false, reason: "用户取消收回目录持续托付", continueRun: false,
    grantDecision: { mode: "revoke", proposalDigestSha256: c3Cancel.grantRevokeProposal!.proposalDigestSha256 },
    entrySource: "inline_card",
    requester: {
      async request<T>(_m: string, _p: string, body?: unknown): Promise<T> {
        cancelBodies.push(body);
        return { status: "rejected", fiberId: c3Cancel.fiberId, batchId: null } as T;
      },
    },
  });
  assert.deepEqual(cancelBodies, [{ approved: false, reason: "用户取消收回目录持续托付" }]);
  const c3CancelHtml = renderWithClient(qc, React.createElement(S2GrantConfirmCard, { spaceId: "winter", fiberId: c3Cancel.fiberId, fiber: c3Cancel }));
  assert.match(c3CancelHtml, /data-a3-card-mode="c3_revoke"/);
  assert.match(c3CancelHtml, /已取消/);
  assert.match(c3CancelHtml, /当前目录授权保持不变/);

  // Pending C3 card respects live cache when grant was already revoked via in-place revoke OR superseded by a newer grant
  const qSup = createQc();
  qSup.setQueryData(queryKeys.workspaceBootstrap, bootstrap);
  qSup.setQueryData(workspaceGrantsQueryKey("winter"), {
    spaceId: "winter",
    authorizationMode: "explicit_default_b",
    grants: [
      makeWorkspaceGrant({ id: "wgr-1", status: "revoked", grantVersion: 2 }),
      makeWorkspaceGrant({ id: "wgr-2", status: "active", grantVersion: 1 }),
    ],
  } satisfies ListWorkspaceGrantsResponse);
  const supHtml = renderWithClient(qSup, React.createElement(S2GrantConfirmCard, { spaceId: "winter", fiberId: c3Fiber.fiberId, fiber: c3Fiber }));
  assert.match(supHtml, /原目录持续托付已被新的授权覆盖/);
  assert.doesNotMatch(supHtml, /data-action="revoke-confirm"/);
  qSup.clear();

  // Source wiring check for C3 mode:"revoke"
  const c3Src = fs.readFileSync(path.resolve(import.meta.dirname, "../src/ui/ai/S2GrantConfirmCard.tsx"), "utf8");
  assert.match(
    c3Src,
    /grantDecision:\s*\{\s*mode:\s*"revoke",\s*proposalDigestSha256:\s*revokeProposal\.proposalDigestSha256\s*\}/,
  );
});

function makeDetachedRunView(overrides: Partial<DetachedRunStatusView> = {}): DetachedRunStatusView {
  return {
    runId: "run-det-1",
    attemptId: "att-2",
    spaceId: "winter",
    conversationId: "conv-1",
    turnId: "turn-det-1",
    clientRequestId: "req-1",
    attemptStatus: "running",
    runStatus: "running",
    stopReason: null,
    suspendedFiberId: null,
    replayForbidden: false,
    startedAtMs: 2000,
    endedAtMs: null,
    knownCostUsd: 0.012,
    costState: "reported",
    dispatchedEffectIds: [],
    unknownEffectIds: [],
    batches: [],
    notes: [],
    tools: [],
    hasCommittedTurn: false,
    replyText: null,
    turn: null,
    ...overrides,
  };
}

test("A3-2b-Web confirmation & receipts: double-gate detachOnDisconnect, C3 sync, 202 running_detached -> terminal sync, and MCP effectState OutcomeUnknown/Dispatched", async (t) => {
  const qc = createQc();
  t.after(() => qc.clear());

  const detBoot = makeBootstrap();
  detBoot.health = { ...detBoot.health, detachedRunsEnabled: true };
  qc.setQueryData(queryKeys.workspaceBootstrap, detBoot);

  // 1. Double-gate: default (client OFF) omits detachOnDisconnect; both ON attaches it for Path B & C1, NEVER for C3 revoke or Bot
  const bGate = makeExplicitBatch({ batchId: "batch-det-off", fiberId: "fib-det-off" });
  qc.setQueryData(queryKeys.s2Batch("winter", bGate.batchId), bGate);
  const offBodies: unknown[] = [];
  await submitS2Decision(qc, {
    spaceId: "winter", fiberId: "fib-det-off", batchId: "batch-det-off",
    approved: true, continueRun: true, entrySource: "inline_card",
    requester: {
      async request<T>(_m: string, _p: string, body?: unknown): Promise<T> {
        offBodies.push(body);
        return { status: "committed", batchId: "batch-det-off", fiberId: "fib-det-off", manifest: { ...bGate, status: "committed" }, unifiedDiffs: [], continuationCompleted: true, replyText: "ok" } as T;
      },
    },
  });
  assert.deepEqual(offBodies, [{ approved: true, continueRun: true }], "client default OFF must omit detachOnDisconnect");

  // C3 revoke MUST stay synchronous even when both detached switches are ON
  const c3SyncFib = makeC3Fiber({ fiberId: "fib-c3-sync" });
  qc.setQueryData(s2FiberQueryKey("winter", c3SyncFib.fiberId), c3SyncFib);
  const c3SyncBodies: unknown[] = [];
  await submitS2Decision(qc, {
    spaceId: "winter", fiberId: c3SyncFib.fiberId, approved: true, continueRun: true,
    detachedRunsClientEnabled: true, entrySource: "inline_card",
    grantDecision: { mode: "revoke", proposalDigestSha256: c3SyncFib.grantRevokeProposal!.proposalDigestSha256 },
    requester: {
      async request<T>(_m: string, _p: string, body?: unknown): Promise<T> {
        c3SyncBodies.push(body);
        return {
          status: "confirmed", fiberId: c3SyncFib.fiberId, batchId: null, continuationCompleted: true, replyText: "已收回",
          grantRevokeOutcome: { status: "revoked", grantId: "wgr-1", grantVersion: 2, canonicalMountRoot: "/work/winter-drafts" },
        } satisfies S2FiberResumeOutcome as T;
      },
    },
  });
  assert.deepEqual(c3SyncBodies, [
    { approved: true, continueRun: true, grantDecision: { mode: "revoke", proposalDigestSha256: c3SyncFib.grantRevokeProposal!.proposalDigestSha256 } },
  ], "C3 revoke must never send detachOnDisconnect");

  // 2. s2Api.ts 400 fallback: without grantDecision strips ONLY detachOnDisconnect (keeps continueRun); WITH grantDecision never replays!
  const stripBodies: unknown[] = [];
  const stripRes = await resumeS2FiberWithMeta(
    "winter", "fib-strip", { approved: true, continueRun: true, detachOnDisconnect: true },
    {
      async request<T>(_m: string, _p: string, body?: unknown): Promise<T> {
        stripBodies.push(body);
        if (stripBodies.length === 1) {
          throw new SilanApiError(400, "ValidationError", "Unrecognized key(s) in object: 'detachOnDisconnect'");
        }
        return { status: "confirmed", fiberId: "fib-strip", batchId: null, continuationCompleted: true, replyText: "sync ok" } as T;
      },
    },
  );
  assert.equal(stripRes.detachedFallback, true);
  assert.equal(stripRes.legacyFallback, false);
  assert.deepEqual(stripBodies, [
    { approved: true, continueRun: true, detachOnDisconnect: true },
    { approved: true, continueRun: true },
  ]);

  let grantDetachAttempts = 0;
  await assert.rejects(() =>
    resumeS2FiberWithMeta(
      "winter",
      "fib-grant-no-replay",
      {
        approved: true,
        continueRun: true,
        detachOnDisconnect: true,
        grantDecision: { mode: "entrust", proposalDigestSha256: "f".repeat(64) },
      },
      {
        async request<T>(): Promise<T> {
          grantDetachAttempts += 1;
          throw new SilanApiError(400, "ValidationError", "Unrecognized key(s) in object: 'detachOnDisconnect'");
        },
      },
    ),
  );
  assert.equal(grantDetachAttempts, 1, "requests with grantDecision must NEVER replay even if detachOnDisconnect triggers 400");

  // 3. HTTP 202 `running_detached`: registers tracked run, never reports complete, ignores stale pre-resume attempt, and transitions via subscribeS2RunStatusEvents -> turn body updates in place!
  const bDet = makeExplicitBatch({ batchId: "batch-det-1", fiberId: "fib-det-1" });
  qc.setQueryData(queryKeys.s2Batch("winter", bDet.batchId), bDet);
  const detSent: unknown[] = [];
  const detRes = await submitS2Decision(qc, {
    spaceId: "winter", fiberId: "fib-det-1", batchId: "batch-det-1",
    approved: true, continueRun: true, detachedRunsClientEnabled: true, conversationId: "conv-1", entrySource: "inline_card",
    requester: {
      async request<T>(_m: string, _p: string, body?: unknown): Promise<T> {
        detSent.push(body);
        return {
          status: "committed", batchId: "batch-det-1", fiberId: "fib-det-1",
          manifest: { ...bDet, status: "committed", updatedAtMs: 2000 },
          unifiedDiffs: [],
          continuationDetached: true,
          continuationRunId: "run-det-1",
          continuationAttemptId: "att-2",
        } satisfies S2FiberResumeOutcome as T;
      },
    },
  });
  assert.deepEqual(detSent, [{ approved: true, continueRun: true, detachOnDisconnect: true }]);
  assert.equal(detRes.receipt?.continuation.kind, "running_detached");
  assert.equal(detRes.receipt?.declaresOverallComplete, false);
  assert.equal(detRes.receipt?.timelineBadgeStatus, "running");
  assert.equal(listTrackedDetachedRuns(qc, { spaceId: "winter" }).some((r) => r.runId === "run-det-1" && r.attemptId === "att-2"), true);

  const detTurn = makeMainTurn({ id: "turn-det-1", batchIds: ["batch-det-1"], suspendedFiberId: "fib-det-1" });
  const runningHtml = renderWithClient(qc, React.createElement(S2TurnAttachment, { turn: detTurn }));
  assert.match(runningHtml, /已保存 · 后台继续中/);
  assert.match(runningHtml, /后续任务已在后台继续执行/);
  assert.match(runningHtml, /处理中/);
  assert.doesNotMatch(runningHtml, />已完成</);

  // Stale pre-resume attempt snapshot pointing back at already-consumed `fib-det-1` must be ignored
  publishDetachedRunStatus(
    qc,
    makeDetachedRunView({ runId: "run-det-1", attemptId: "att-1", runStatus: "suspended", suspendedFiberId: "fib-det-1", startedAtMs: 1500 }),
    "reentry",
  );
  assert.equal(getS2DecisionState(qc, "winter", "fib-det-1")?.receipt?.continuation.kind, "running_detached");

  // Real terminal `completed` arrives via WS/focus/re-entry sync -> updates decision & originating turn body in place!
  const finalDetReply = "后台续跑已全部校对完毕并更新排期。";
  publishDetachedRunStatus(
    qc,
    makeDetachedRunView({
      runId: "run-det-1", attemptId: "att-2", runStatus: "completed", hasCommittedTurn: true,
      replyText: finalDetReply,
      turn: { id: "turn-det-1", conversationId: "conv-1", assistantReply: finalDetReply, mode: "model", createdAtMs: 3000 },
    }),
    "ws",
  );
  assert.equal(getS2DecisionState(qc, "winter", "fib-det-1")?.receipt?.continuation.kind, "reply_received");
  const reconciledDet = reconcileTurnsWithS2Decisions(qc, [detTurn]);
  assert.deepEqual(reconciledDet[0]?.role === "agent" ? reconciledDet[0].content : null, { kind: "answer", text: finalDetReply });
  const completedHtml = renderWithClient(qc, React.createElement(S2TurnAttachment, { turn: detTurn }));
  assert.match(completedHtml, /后台续跑已返回答复/);
  assert.doesNotMatch(completedHtml, /已保存 · 后台继续中/);

  // 4. Detached terminal `stopped` / `revoked` / `interrupted` / `suspended` (new pause) / `completed` with unknownEffectIds / `space_shredded`
  const bStop = makeExplicitBatch({ batchId: "batch-det-stop", fiberId: "fib-det-stop" });
  qc.setQueryData(queryKeys.s2Batch("winter", bStop.batchId), bStop);
  await submitS2Decision(qc, {
    spaceId: "winter", fiberId: "fib-det-stop", batchId: "batch-det-stop",
    approved: true, continueRun: true, detachedRunsClientEnabled: true, entrySource: "inline_card",
    requester: {
      async request<T>(): Promise<T> {
        return {
          status: "committed", batchId: "batch-det-stop", fiberId: "fib-det-stop",
          manifest: { ...bStop, status: "committed" }, unifiedDiffs: [],
          continuationDetached: true, continuationRunId: "run-det-stop", continuationAttemptId: "att-s2",
        } satisfies S2FiberResumeOutcome as T;
      },
    },
  });
  publishDetachedRunStatus(
    qc,
    makeDetachedRunView({
      runId: "run-det-stop", attemptId: "att-s2", runStatus: "interrupted", stopReason: "daemon_restart",
      costState: "unsettled", knownCostUsd: 0.016, unknownEffectIds: ["eff-unk-1"], replayForbidden: true,
    }),
    "focus",
  );
  const stopState = getS2DecisionState(qc, "winter", "fib-det-stop");
  assert.equal(stopState?.receipt?.continuation.kind, "failed");
  assert.equal(stopState?.receipt?.timelineBadgeStatus, "failed");
  assert.match(stopState?.receipt?.combinedText ?? "", /服务中断已停止.*费用待结算.*1 项结果未核实.*禁止自动重放/);

  // Detached `suspended` with new pause point -> mounts follow-up card!
  const bNext = makeExplicitBatch({ batchId: "batch-det-p2", fiberId: "fib-det-p2", summary: "后台续跑新暂停项" });
  const bSusp = makeExplicitBatch({ batchId: "batch-det-p1", fiberId: "fib-det-p1" });
  qc.setQueryData(queryKeys.s2Batch("winter", bSusp.batchId), bSusp);
  qc.setQueryData(queryKeys.s2Batch("winter", bNext.batchId), bNext);
  await submitS2Decision(qc, {
    spaceId: "winter", fiberId: "fib-det-p1", batchId: "batch-det-p1",
    approved: true, continueRun: true, detachedRunsClientEnabled: true, entrySource: "inline_card",
    requester: {
      async request<T>(): Promise<T> {
        return {
          status: "committed", batchId: "batch-det-p1", fiberId: "fib-det-p1",
          manifest: { ...bSusp, status: "committed" }, unifiedDiffs: [],
          continuationDetached: true, continuationRunId: "run-det-p", continuationAttemptId: "att-p2",
        } satisfies S2FiberResumeOutcome as T;
      },
    },
  });
  publishDetachedRunStatus(
    qc,
    makeDetachedRunView({
      runId: "run-det-p", attemptId: "att-p2", runStatus: "suspended", suspendedFiberId: "fib-det-p2",
      batches: [{ batchId: "batch-det-p2", status: "staged", summary: "后台续跑新暂停项", fiberId: "fib-det-p2", filesCount: 2, notesCount: 0, undoable: false, conflictPaths: [], ambiguousEffectIds: [] }],
    }),
    "reentry",
  );
  const pTurnHtml = renderWithClient(qc, React.createElement(S2TurnAttachment, { turn: makeMainTurn({ batchIds: ["batch-det-p1"], suspendedFiberId: "fib-det-p1" }) }));
  assert.match(pTurnHtml, /后续执行再次暂停/);
  assert.match(pTurnHtml, /后台续跑新暂停项/);

  // Space shredded event via s2RunApi purges decision/batch cache
  purgeShreddedRunCache(qc, "winter", "ws", "run-det-p");
  assert.equal(qc.getQueryData(queryKeys.s2Batch("winter", bSusp.batchId)), undefined);

  // 5. MCP effectState: OutcomeUnknown & Dispatched must clearly report unverified & forbid auto-retry
  for (const effectState of ["OutcomeUnknown", "Dispatched"] as const) {
    const mcpReceipt = describeS2ResumeReceipt(
      { status: "dispatched", fiberId: "fib-mcp-unk", kind: "mcp_effect", toolName: "send_mail", effectState, continuationCompleted: false, continuationError: "OutcomeUnknown: halted" },
      { approved: true, requestedContinueRun: true },
    );
    assert.equal(mcpReceipt.action.isNegativeOrFailed, true, `MCP ${effectState} must be flagged failed/unverified`);
    assert.equal(mcpReceipt.action.requiresManualFileCheck, true);
    assert.equal(mcpReceipt.timelineSettledStatus, "failed");
    assert.equal(mcpReceipt.timelineBadgeStatus, "failed");
    assert.match(mcpReceipt.failureNotice ?? "", /未核实（禁止自动重试）|结果未知（未核实，禁止自动重试）/);
    assert.match(mcpReceipt.failureNotice ?? "", /不会自动重放/);
  }
  const mcpConfirmed = describeS2ResumeReceipt(
    { status: "dispatched", fiberId: "fib-mcp-ok", kind: "mcp_effect", toolName: "send_mail", effectState: "Confirmed" },
    { approved: true, requestedContinueRun: false },
  );
  assert.equal(mcpConfirmed.action.isNegativeOrFailed, false);
});

test("A3 final polish: undone badge accuracy & post-reload T1 standing grant provenance recovery", () => {
  const bootstrap = makeBootstrap();
  const proposal = makeGrantProposal();

  // 1. status=undone shows "已撤回" (never "已完成"), while undo_partial_conflict stays honest ("撤回部分冲突")
  const qcUndo = createQc();
  qcUndo.setQueryData(queryKeys.workspaceBootstrap, bootstrap);
  const undoneBatch = makeExplicitBatch({ batchId: "b-undone-1", fiberId: "fib-undone-1", status: "undone" });
  const undoneInlineHtml = renderWithClient(qcUndo, React.createElement(S2BatchConfirmCard, { spaceId: "winter", batch: undoneBatch, conversationInline: true }));
  assert.match(undoneInlineHtml, />已撤回</);
  assert.doesNotMatch(undoneInlineHtml, />已完成</);
  assert.match(undoneInlineHtml, /全部已安全撤回/);

  const undoneWbHtml = renderWithClient(qcUndo, React.createElement(S2BatchConfirmCard, { spaceId: "winter", batch: undoneBatch, conversationInline: false }));
  assert.match(undoneWbHtml, />已撤回</);
  assert.doesNotMatch(undoneWbHtml, />已完成</);

  const partialConflictBatch = makeExplicitBatch({
    batchId: "b-undo-part",
    fiberId: "fib-undo-part",
    status: "undo_partial_conflict",
    conflictPaths: ["/work/winter-drafts/01-outline.md.silan-conflict"],
  });
  const conflictHtml = renderWithClient(qcUndo, React.createElement(S2BatchConfirmCard, { spaceId: "winter", batch: partialConflictBatch, conversationInline: true }));
  assert.match(conflictHtml, />撤回部分冲突</);
  assert.doesNotMatch(conflictHtml, />已撤回<|>已完成</);
  assert.match(conflictHtml, /对照副本：\/work\/winter-drafts\/01-outline\.md\.silan-conflict/);

  // Undone batch linked to an active standing grant shows "已撤回" while keeping independent "收回目录权限"
  const undoneGranted = makeExplicitBatch({ batchId: "b-undone-g", fiberId: "fib-undone-g", status: "undone", grantId: "wgr-undone" });
  qcUndo.setQueryData(workspaceGrantsQueryKey("winter"), {
    spaceId: "winter",
    authorizationMode: "explicit_default_b",
    grants: [makeWorkspaceGrant({ id: "wgr-undone", sourceBatchId: "b-other", sourceFiberId: "fib-other" })],
  });
  const undoneGrantedHtml = renderWithClient(qcUndo, React.createElement(S2BatchConfirmCard, { spaceId: "winter", batch: undoneGranted, conversationInline: true }));
  assert.match(undoneGrantedHtml, />已撤回</);
  assert.doesNotMatch(undoneGrantedHtml, />已完成</);
  assert.match(undoneGrantedHtml, /data-action="revoke-grant"/);
  assert.match(undoneGrantedHtml, /撤回本次改动不影响目录权限/);
  qcUndo.clear();

  // 2. Post-F5 T1 with manifest.grantId === null + persisted grantProposal:
  //    Pure Path B (no grantProposal) must NOT widen /grants queries
  const purePathBCommitted = makeExplicitBatch({ batchId: "b-pure-once", fiberId: "fib-pure-once", status: "committed", grantId: null });
  assert.equal(
    resolveBatchGrantLookup({
      useOnceInline: true, manifest: purePathBCommitted, settledStatus: "committed",
      hasInSessionDecision: false, disabled: false,
    }).enabled,
    false,
    "pure Path B batch without grantProposal must not widen /grants query surface",
  );
  const qcPure = createQc();
  qcPure.setQueryData(queryKeys.workspaceBootstrap, bootstrap);
  const pureOnceHtml = renderWithClient(qcPure, React.createElement(S2BatchConfirmCard, { spaceId: "winter", batch: purePathBCommitted, conversationInline: true }));
  assert.match(pureOnceHtml, /已保存 · 仅本次/);
  qcPure.clear();

  //    T1 C1 batch reloaded after F5 (empty memory, no decisionState, grantId: null, grantProposal persisted)
  const t1Reloaded = makeExplicitBatch({
    batchId: "b-t1-c1",
    fiberId: "fib-t1-c1",
    status: "committed",
    grantId: null,
    grantProposal: proposal,
  });
  const lookup = resolveBatchGrantLookup({
    useOnceInline: true, manifest: t1Reloaded, settledStatus: "committed",
    hasInSessionDecision: false, disabled: false,
  });
  assert.equal(lookup.enabled, true);
  assert.equal(lookup.sourceBatchId, "b-t1-c1");
  assert.equal(lookup.sourceFiberId, "fib-t1-c1");

  // 2a. Exact match on sourceBatchId / sourceFiberId -> active standing grant card + live revoke button, never "仅本次"
  const qcActive = createQc();
  qcActive.setQueryData(queryKeys.workspaceBootstrap, bootstrap);
  qcActive.setQueryData(workspaceGrantsQueryKey("winter"), {
    spaceId: "winter",
    authorizationMode: "explicit_default_b",
    grants: [
      makeWorkspaceGrant({
        id: "wgr-t1-live",
        sourceBatchId: "b-t1-c1",
        sourceFiberId: "fib-t1-c1",
        proposalDigestSha256: proposal.proposalDigestSha256,
      }),
    ],
  });
  const t1ActiveHtml = renderWithClient(qcActive, React.createElement(S2BatchConfirmCard, { spaceId: "winter", batch: t1Reloaded, conversationInline: true }));
  assert.match(t1ActiveHtml, /data-a3-card-mode="grant_settled"/);
  assert.match(t1ActiveHtml, /已保存并托付/);
  assert.match(t1ActiveHtml, /持续有效，直到你撤销/);
  assert.match(t1ActiveHtml, /data-action="revoke-grant"/);
  assert.doesNotMatch(t1ActiveHtml, /已保存 · 仅本次|仅本次放行（未开启长期目录授权）/);
  qcActive.clear();

  // 2b. Exact match on revoked grant created by T1 -> shows revoked standing grant state without revoke button or "仅本次"
  const qcRev = createQc();
  qcRev.setQueryData(queryKeys.workspaceBootstrap, bootstrap);
  qcRev.setQueryData(workspaceGrantsQueryKey("winter"), {
    spaceId: "winter",
    authorizationMode: "explicit_default_b",
    grants: [
      makeWorkspaceGrant({
        id: "wgr-t1-rev",
        status: "revoked",
        revokedAtMs: 5000,
        revokedReason: "用户撤销",
        sourceBatchId: "b-t1-c1",
        sourceFiberId: "fib-t1-c1",
        proposalDigestSha256: proposal.proposalDigestSha256,
      }),
    ],
  });
  const t1RevHtml = renderWithClient(qcRev, React.createElement(S2BatchConfirmCard, { spaceId: "winter", batch: t1Reloaded, conversationInline: true }));
  assert.match(t1RevHtml, /已保存 · 托付已收回/);
  assert.doesNotMatch(t1RevHtml, /data-action="revoke-grant"|已保存 · 仅本次/);
  qcRev.clear();

  // 2c. Active grant on SAME directory from DIFFERENT batch/fiber -> NEVER guessed by path!
  const qcOther = createQc();
  qcOther.setQueryData(queryKeys.workspaceBootstrap, bootstrap);
  qcOther.setQueryData(workspaceGrantsQueryKey("winter"), {
    spaceId: "winter",
    authorizationMode: "explicit_default_b",
    grants: [makeWorkspaceGrant({ id: "wgr-other-turn", sourceBatchId: "b-other", sourceFiberId: "fib-other" })],
  });
  const t1OtherHtml = renderWithClient(qcOther, React.createElement(S2BatchConfirmCard, { spaceId: "winter", batch: t1Reloaded, conversationInline: true }));
  assert.match(t1OtherHtml, />已保存</);
  assert.match(t1OtherHtml, /不会按目录路径猜测/);
  assert.doesNotMatch(t1OtherHtml, /data-action="revoke-grant"|已保存并托付|已保存 · 仅本次|仅本次放行（未开启长期目录授权）/);
  qcOther.clear();

  // 2d. Unlinked same-root grant (sourceBatchId/sourceFiberId both null), contradicting IDs, or /grants error -> unavailable, written facts + limitation only
  const unlinkedGrant = makeWorkspaceGrant({ id: "wgr-unlinked", sourceBatchId: null, sourceFiberId: null });
  const unlinkedState = resolveActiveGrantForCard({
    spaceId: "winter", sourceBatchId: "b-t1-c1", sourceFiberId: "fib-t1-c1", canonicalMountRoot: "/work/winter-drafts",
    grantsResponse: { spaceId: "winter", authorizationMode: "explicit_default_b", grants: [unlinkedGrant] },
    bootstrap,
  });
  assert.equal(unlinkedState.kind, "unavailable", "same-root grant lacking provenance IDs must fail closed to unavailable");

  const contradictedState = resolveActiveGrantForCard({
    spaceId: "winter", sourceBatchId: "b-t1-c1", sourceFiberId: "fib-t1-c1", canonicalMountRoot: "/work/winter-drafts",
    grantsResponse: {
      spaceId: "winter", authorizationMode: "explicit_default_b",
      grants: [makeWorkspaceGrant({ id: "wgr-bad-link", sourceBatchId: "b-t1-c1", sourceFiberId: "fib-different" })],
    },
    bootstrap,
  });
  assert.equal(contradictedState.kind, "gone", "contradicting fiber/batch provenance must not match");

  const erroredState = resolveActiveGrantForCard({
    spaceId: "winter", sourceBatchId: "b-t1-c1", sourceFiberId: "fib-t1-c1", canonicalMountRoot: "/work/winter-drafts",
    grantsResponse: {
      spaceId: "winter", authorizationMode: "explicit_default_b",
      grants: [makeWorkspaceGrant({ id: "wgr-stale", sourceBatchId: "b-t1-c1", sourceFiberId: "fib-t1-c1" })],
    },
    grantsError: new Error("network down"),
    bootstrap,
  });
  assert.equal(erroredState.kind, "unavailable", "stale cached /grants data must be rejected on query error");

  const qcUnlinked = createQc();
  qcUnlinked.setQueryData(queryKeys.workspaceBootstrap, bootstrap);
  qcUnlinked.setQueryData(workspaceGrantsQueryKey("winter"), {
    spaceId: "winter",
    authorizationMode: "explicit_default_b",
    grants: [unlinkedGrant],
  });
  const t1UnlinkedHtml = renderWithClient(qcUnlinked, React.createElement(S2BatchConfirmCard, { spaceId: "winter", batch: t1Reloaded, conversationInline: true }));
  assert.match(t1UnlinkedHtml, />已保存</);
  assert.match(t1UnlinkedHtml, /无法核实该批次是否同步开启了目录持续托付/);
  assert.doesNotMatch(t1UnlinkedHtml, /data-action="revoke-grant"|已保存并托付|已保存 · 仅本次/);
  qcUnlinked.clear();
});
