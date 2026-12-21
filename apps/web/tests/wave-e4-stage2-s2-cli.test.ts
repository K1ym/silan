import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ts from "typescript";
import type { BatchCoEditManifest, S2ExecutionTrace } from "../src/lib/v05Contracts.ts";
import type { SpaceItem } from "../src/types/domain.ts";

const srcRoot = path.resolve(import.meta.dirname, "../src");

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = path.join(srcRoot, specifier.slice(2));
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".tsx")) {
      const filePath = fileURLToPath(url);
      const raw = fs.readFileSync(filePath, "utf8");
      const out = ts.transpileModule(raw, {
        fileName: filePath,
        compilerOptions: {
          jsx: ts.JsxEmit.ReactJSX,
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
      });
      return { format: "module", source: out.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const {
  describeBatchUndoOutcome,
  describeS2Status,
  formatHarnessLabel,
  formatS2ToolLabel,
  isS2ToolName,
  parseUnifiedDiffLines,
  summarizeS2Trace,
} = await import("../src/lib/s2TimelineSummary.ts");
const { S2ExecutionTimeline, describeTimelineResumeOutcome } = await import("../src/ui/ai/S2ExecutionTimeline.tsx");
const { S2BatchConfirmCard, describeBatchResumeOutcome } = await import("../src/ui/ai/S2BatchConfirmCard.tsx");
const { ExecutorFailoverNotice } = await import("../src/ui/ai/ExecutorFailoverNotice.tsx");
const { SpaceWorktreeFallbackControl, mergeCapabilities } = await import("../src/features/space/SpaceWorktreeFallbackControl.tsx");
const { deriveAsciiSpaceSlug, runCreateSpace } = await import("../src/hooks/daemonActions.ts");

function renderWithQuery(node: React.ReactElement): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(React.createElement(QueryClientProvider, { client: qc }, node));
}

test("Wave E4-S2-1: s2TimelineSummary pure helpers (harnesses, trace summary, canonical statuses, undo receipts)", () => {
  assert.equal(formatHarnessLabel("s2"), "S2");
  assert.equal(formatHarnessLabel("codex"), "Codex");
  assert.equal(formatHarnessLabel("claude"), "Claude");
  assert.equal(formatHarnessLabel("pi"), "Pi");
  assert.equal(formatHarnessLabel("antigravity"), "Antigravity");
  assert.equal(formatHarnessLabel(null), "内置引擎");

  assert.equal(isS2ToolName("doc_read_window"), true);
  assert.equal(isS2ToolName("sandbox_compute"), true);
  assert.equal(isS2ToolName("files_patch_batch"), true);
  assert.equal(isS2ToolName("read_file"), false);
  assert.equal(formatS2ToolLabel("sandbox_compute"), "沙箱确定性复算");

  const trace: S2ExecutionTrace = {
    runId: "run-1",
    stepsExecuted: 4,
    modelCalls: 2,
    compactionsTriggered: 0,
    compactedResultCount: 0,
    suspendedFiberId: "fib-1",
    batchIds: ["batch-1"],
    pcTaint: "L_public",
    remainingFuel: 20,
    toolCalls: [
      { stepIndex: 0, callId: "c1", toolName: "doc_read_window", effectClass: "pure_read", status: "ok", durationMs: 14, compacted: false },
      { stepIndex: 1, callId: "c2", toolName: "doc_search", effectClass: "pure_read", status: "ok", durationMs: 9, compacted: false },
      { stepIndex: 2, callId: "c3", toolName: "sandbox_compute", effectClass: "pure_read", status: "ok", durationMs: 32, compacted: false },
      { stepIndex: 3, callId: "c4", toolName: "files_patch_batch", effectClass: "reversible", status: "suspended", durationMs: 8, compacted: false, batchId: "batch-1", fiberId: "fib-1" },
    ],
  };
  assert.equal(summarizeS2Trace(trace), "读取 2 份资料 → 沙箱复算 1 项 → 共改 1 份对象");

  // Canonical Chinese statuses
  assert.equal(describeS2Status("thinking").label, "思考中");
  assert.equal(describeS2Status("running").label, "处理中");
  assert.equal(describeS2Status("suspended").label, "等待确认");
  assert.equal(describeS2Status("staged").label, "等待确认");
  assert.equal(describeS2Status("committed").label, "已完成");
  assert.equal(describeS2Status("rejected").label, "未完成");

  // Both batch undo outcomes
  const undone = describeBatchUndoOutcome({
    status: "undone",
    alreadyUndone: false,
    batchId: "batch-1",
    conflictPaths: [],
    revokedCellIds: ["cell-1"],
  });
  assert.equal(undone.kind, "undone");
  assert.equal(undone.title, "全部已安全撤回");
  assert.deepEqual(undone.revokedCellIds, ["cell-1"]);
  assert.match(undone.detail, /1 条关联自动规则/);

  const conflict = describeBatchUndoOutcome({
    status: "undo_partial_conflict",
    alreadyUndone: false,
    batchId: "batch-2",
    conflictPaths: ["notes/report.silan-conflict-undo.md"],
    revokedCellIds: ["cell-2", "cell-3"],
  });
  assert.equal(conflict.kind, "conflict");
  assert.equal(conflict.title, "检测到手工修改冲突：已保留你的改动并保存对照副本");
  assert.deepEqual(conflict.conflictPaths, ["notes/report.silan-conflict-undo.md"]);
  assert.deepEqual(conflict.revokedCellIds, ["cell-2", "cell-3"]);

  const parsedDiff = parseUnifiedDiffLines("@@ -1,2 +1,2 @@\n keep\n-old\n+new");
  assert.deepEqual(
    parsedDiff.map((l) => [l.kind, l.text]),
    [
      ["hunk", "@@ -1,2 +1,2 @@"],
      ["ctx", "keep"],
      ["del", "old"],
      ["add", "new"],
    ],
  );
});

test("Wave E4-S2-2: SpaceWorktreeFallbackControl progressive disclosure returns null for personal non-code spaces", () => {
  const writingSpace: SpaceItem = {
    id: "sp-write",
    name: "写作与研报空间",
    monogram: "写",
    mountedFolders: [],
    compartmentId: "cmp-1",
    lifecycleState: "active",
    isCode: false,
    updatedAtMs: 1000,
  };
  assert.equal(SpaceWorktreeFallbackControl({ space: null }), null);
  assert.equal(SpaceWorktreeFallbackControl({ space: writingSpace }), null);
  assert.equal(renderWithQuery(React.createElement(SpaceWorktreeFallbackControl, { space: writingSpace })), "");

  // B-1: Non-code personal space WITH a mounted document folder must STILL return null (never show 代码工作区 / 隔离分支写入)
  const mountedWritingSpace: SpaceItem = { ...writingSpace, id: "sp-write-folder", mountedFolders: ["/Users/demo/notes"] };
  assert.equal(SpaceWorktreeFallbackControl({ space: mountedWritingSpace }), null);
  assert.equal(renderWithQuery(React.createElement(SpaceWorktreeFallbackControl, { space: mountedWritingSpace })), "");

  // B-1: Keyed remount on space.id + mergeCapabilities must NOT inject worktreeIsolation when only toggling fallback providers
  const ctrlSrc = fs.readFileSync(path.join(srcRoot, "features/space/SpaceWorktreeFallbackControl.tsx"), "utf8");
  assert.match(ctrlSrc, /<SpaceWorktreeFallbackControlInner\s+key=\{space\.id\}/);
  const onlyProviders = mergeCapabilities(undefined, { allowedFallbackProviders: ["anthropic"] });
  assert.deepEqual(onlyProviders.allowedFallbackProviders, ["anthropic"]);
  assert.equal(onlyProviders.worktreeIsolation, undefined);
  const withWorktree = mergeCapabilities(onlyProviders, { allowNativeCliWorktreeWrite: true });
  assert.equal(withWorktree.worktreeIsolation?.allowNativeCliWorktreeWrite, true);
  assert.deepEqual(withWorktree.allowedFallbackProviders, ["anthropic"]);

  const codeSpace: SpaceItem = {
    ...writingSpace,
    id: "sp-code",
    name: "全栈工程空间",
    isCode: true,
    mountedFolders: ["/repo/demo"],
  };
  const html = renderWithQuery(React.createElement(SpaceWorktreeFallbackControl, { space: codeSpace }));
  assert.match(html, /允许自动切换的备用供应商/);
  assert.match(html, /默认拒绝/);
  assert.match(html, /允许外部执行器在隔离分支写入/);
  assert.doesNotMatch(html, /Ring-0|effectId/);
});

test("Wave E4-S2-3: S2ExecutionTimeline uses @base-ui/react Collapsible, rAF coalescing & renders collapsed summary + batch card", () => {
  const uiSrcRoot = path.resolve(srcRoot, "../../../packages/ui/src");
  const uiTimelineSrc = fs.readFileSync(path.join(uiSrcRoot, "ai/ExecutionTimeline.tsx"), "utf8");
  const timelineSrc = fs.readFileSync(path.join(srcRoot, "ui/ai/S2ExecutionTimeline.tsx"), "utf8");
  assert.match(uiTimelineSrc, /@base-ui\/react\/collapsible/);
  assert.match(uiTimelineSrc, /Collapsible\.Root/);
  assert.match(uiTimelineSrc, /Collapsible\.Trigger/);
  assert.match(uiTimelineSrc, /Collapsible\.Panel/);
  assert.match(uiTimelineSrc, /useSilanReducedMotion/);
  assert.match(uiTimelineSrc, /requestAnimationFrame/);
  assert.match(timelineSrc, /extractS2WakeRejected/);

  const timelineHtml = renderWithQuery(
    React.createElement(S2ExecutionTimeline, {
      spaceId: "sp-1",
      suspendedFiberId: "fib-1",
      harness: "s2",
      liveTools: [
        { id: "t1", name: "doc_read_window", status: "completed" },
        { id: "t2", name: "sandbox_compute", status: "completed", resultPreview: "OK" },
      ],
    }),
  );
  assert.match(timelineHtml, /读取 1 份资料 → 沙箱复算 1 项/);
  assert.match(timelineHtml, /等待确认/);
  assert.match(timelineHtml, /暂停 \/ 插话/);
  assert.match(timelineHtml, />S2</);

  const sampleBatch: BatchCoEditManifest = {
    manifestVersion: 1,
    batchId: "batch-1",
    spaceId: "sp-1",
    compartmentId: "cmp-1",
    summary: "同步修订 2 份动态笔记",
    fiberId: "fib-1",
    fiberGeneration: 1,
    programHash: "abc",
    actorScope: "silan:brain",
    noteAuthor: "silan",
    actorId: "human",
    botId: null,
    botCompartmentId: null,
    targetScope: "space:sp-1",
    manifestDigestSha256: "deadbeef",
    authorityEpoch: 1,
    mandateFingerprint: "fp",
    trustCellEligible: false,
    trustCellId: null,
    status: "staged",
    files: [
      {
        path: "rates.json",
        canonicalPath: "/repo/rates.json",
        preassignedEffectId: "eff-1",
        expectedPreState: { existed: true, sha256: "h1" },
        newContent: "{}",
        createParents: false,
        unifiedDiff: "@@ -1 +1 @@\n-oldVal\n+newVal",
        bytesChanged: 12,
        commitState: "pending",
      },
    ],
    notes: [],
    priorNoteSnapshots: [],
    notesRestored: false,
    ambiguousEffectIds: [],
    conflictPaths: [],
    ownership: { ownerSpaceId: "sp-1", ownerBotId: null, runId: null },
    createdAtMs: 1000,
    updatedAtMs: 1000,
  };
  const stagedHtml = renderWithQuery(
    React.createElement(S2BatchConfirmCard, { spaceId: "sp-1", batch: sampleBatch }),
  );
  assert.match(stagedHtml, /批准并执行/);
  assert.match(stagedHtml, /拒绝改动/);
  assert.match(stagedHtml, /rates\.json/);

  const committedHtml = renderWithQuery(
    React.createElement(S2BatchConfirmCard, {
      spaceId: "sp-1",
      batch: { ...sampleBatch, status: "committed" },
    }),
  );
  assert.match(committedHtml, /一键撤回本轮全部改动/);

  // B-5: Honest status handling for rolled_back / compensation_incomplete / rejected + localStatus reset on manifest updates
  const rbOut = describeBatchResumeOutcome({ status: "rolled_back", batchId: "batch-1", fiberId: "fib-1", manifest: sampleBatch, unifiedDiffs: [], error: "disk full" });
  assert.equal(rbOut.nextStatus, "rolled_back");
  assert.match(rbOut.toast, /执行回滚/);
  assert.doesNotMatch(rbOut.toast, /已批准并完成/);
  assert.match(rbOut.failureNotice ?? "", /disk full/);

  const ciOut = describeBatchResumeOutcome({ status: "compensation_incomplete", batchId: "batch-1", fiberId: "fib-1", manifest: sampleBatch, unifiedDiffs: [], error: "partial restore" });
  assert.equal(ciOut.nextStatus, "compensation_incomplete");
  assert.match(ciOut.toast, /补偿未完成/);
  assert.doesNotMatch(ciOut.toast, /已批准并完成/);

  const rejOut = describeBatchResumeOutcome({ status: "rejected", batchId: "batch-1", fiberId: "fib-1" });
  assert.equal(rejOut.nextStatus, "rejected");
  assert.match(rejOut.toast, /已拒绝/);

  const rbHtml = renderWithQuery(React.createElement(S2BatchConfirmCard, { spaceId: "sp-1", batch: { ...sampleBatch, status: "rolled_back" } }));
  assert.match(rbHtml, /role="alert"/);
  assert.match(rbHtml, /执行回滚，未提交改动/);

  const tlRej = describeTimelineResumeOutcome({ status: "rejected", fiberId: "fib-1", batchId: null }, "先停一下");
  assert.equal(tlRej.status, "rejected");
  const tlRb = describeTimelineResumeOutcome({ status: "rolled_back", batchId: "batch-1", fiberId: "fib-1", manifest: sampleBatch, unifiedDiffs: [], error: "conflict" });
  assert.equal(tlRb.status, "failed");
  assert.match(tlRb.text, /执行回滚/);
  const tlCi = describeTimelineResumeOutcome({ status: "compensation_incomplete", batchId: "batch-1", fiberId: "fib-1", manifest: sampleBatch, unifiedDiffs: [] });
  assert.equal(tlCi.status, "failed");
  assert.match(tlCi.text, /补偿未完成/);

  const batchCardSrc = fs.readFileSync(path.join(srcRoot, "ui/ai/S2BatchConfirmCard.tsx"), "utf8");
  assert.match(batchCardSrc, /setLocalStatus\(null\).*manifest\?\.batchId,\s*manifest\?\.status,\s*manifest\?\.updatedAtMs/s);
  assert.match(uiTimelineSrc, /useEffect\(\(\)\s*=>\s*\(\)\s*=>\s*\{[\s\S]*cancelAnimationFrame\(rafRef\.current\)/);

  const failoverHtml = renderToStaticMarkup(
    React.createElement(ExecutorFailoverNotice, {
      event: {
        id: "fo-1",
        spaceId: "sp-1",
        fromHarness: "codex",
        toHarness: "claude",
        reason: "quota_exhausted",
        tsMs: 2000,
      },
    }),
  );
  assert.match(failoverHtml, /Codex → Claude/);
  assert.match(failoverHtml, /当前通道额度已用尽/);
});

test("Wave E4-S2-4: Exact LOC caps, zero unsafe HTML / static CodeMirror / banned UI tokens across all owned files", () => {
  const caps: Record<string, number> = {
    "lib/s2TimelineSummary.ts": 100,
    "ui/ai/S2ExecutionTimeline.tsx": 240,
    "ui/ai/S2BatchConfirmCard.tsx": 240,
    "ui/ai/ExecutorFailoverNotice.tsx": 110,
    "features/space/SpaceWorktreeFallbackControl.tsx": 180,
    "components/workbench/S2WorkbenchSection.tsx": 160,
    "components/stream/StreamingTurnRow.tsx": 200,
    "components/ConversationStream.tsx": 320,
    "components/workbench/ExecutionSurface.tsx": 270,
    "features/bots/BotStudioWorkspace.tsx": 470,
    "components/AppOverlays.tsx": 230,
  };

  const uiSrcRoot = path.resolve(srcRoot, "../../../packages/ui/src");
  const uiCaps: Record<string, number> = {
    "ai/ExecutionTimeline.tsx": 240,
    "ai/BatchConfirmCard.tsx": 240,
    "ai/ChannelFailoverNotice.tsx": 110,
  };
  for (const [rel, maxLoc] of Object.entries(uiCaps)) {
    const raw = fs.readFileSync(path.join(uiSrcRoot, rel), "utf8");
    const rawLines = raw.split("\n").length;
    const trimLines = raw.trimEnd().split("\n").length;
    assert.ok(rawLines <= maxLoc, `packages/ui/src/${rel} exceeded raw LOC cap: ${rawLines} > ${maxLoc}`);
    assert.ok(trimLines <= maxLoc, `packages/ui/src/${rel} exceeded trim LOC cap: ${trimLines} > ${maxLoc}`);
    assert.doesNotMatch(raw, /dangerouslySetInnerHTML|\.innerHTML\s*=/, `packages/ui/src/${rel} must never use innerHTML`);
    assert.doesNotMatch(raw, /from\s+["']@codemirror\//, `packages/ui/src/${rel} must not statically import @codemirror/*`);
    assert.doesNotMatch(raw, /\b(?:Robot|Sparkle)\b/, `packages/ui/src/${rel} must not use banned Robot/Sparkle icons`);
  }

  for (const [rel, maxLoc] of Object.entries(caps)) {
    const raw = fs.readFileSync(path.join(srcRoot, rel), "utf8");
    const rawLines = raw.split("\n").length;
    const trimLines = raw.trimEnd().split("\n").length;
    assert.ok(rawLines <= maxLoc, `${rel} exceeded raw LOC cap: ${rawLines} > ${maxLoc}`);
    assert.ok(trimLines <= maxLoc, `${rel} exceeded trim LOC cap: ${trimLines} > ${maxLoc}`);
    assert.doesNotMatch(raw, /dangerouslySetInnerHTML|\.innerHTML\s*=/, `${rel} must never use innerHTML`);
    assert.doesNotMatch(raw, /from\s+["']@codemirror\//, `${rel} must not statically import @codemirror/*`);
    assert.doesNotMatch(raw, /\b(?:Robot|Sparkle)\b/, `${rel} must not use banned Robot/Sparkle icons`);
  }

  // Wiring checks across edited files
  const overlaysSrc = fs.readFileSync(path.join(srcRoot, "components/AppOverlays.tsx"), "utf8");
  assert.match(overlaysSrc, /executorFailover\?:/);
  assert.match(overlaysSrc, /onDismissExecutorFailover\?:/);
  assert.match(overlaysSrc, /<ExecutorFailoverNotice/);

  const botStudioSrc = fs.readFileSync(path.join(srcRoot, "features/bots/BotStudioWorkspace.tsx"), "utf8");
  assert.match(botStudioSrc, /WELL_KNOWN_BOT_HARNESSES/);
  assert.match(botStudioSrc, /S2 自有执行核/);
  assert.match(botStudioSrc, /allowedFallbackProviders/);

  const workbenchSrc = fs.readFileSync(path.join(srcRoot, "components/workbench/S2WorkbenchSection.tsx"), "utf8");
  assert.match(workbenchSrc, /useS2BatchesQuery/);
  assert.match(workbenchSrc, /SpaceWorktreeFallbackControl/);

  const execSrc = fs.readFileSync(path.join(srcRoot, "components/workbench/ExecutionSurface.tsx"), "utf8");
  assert.match(execSrc, /<S2WorkbenchSection/);

  const convSrc = fs.readFileSync(path.join(srcRoot, "components/ConversationStream.tsx"), "utf8");
  assert.match(convSrc, /<S2TurnAttachment/);
});

test("Wave E4-S2-5 (QA B3-FE): runCreateSpace derives strictly ASCII-safe space id for CJK space names", async () => {
  const SAFE_SEGMENT_RX = /^[A-Za-z0-9._:+-]{1,128}$/;
  assert.equal(deriveAsciiSpaceSlug("代码重构工作区"), "space");
  assert.equal(deriveAsciiSpaceSlug("My Project 2026!"), "my-project-2026");

  let sentId = "";
  const fakeClient = {
    createSpace: async (payload: { id: string; name: string }) => {
      sentId = payload.id;
      return {
        space: {
          id: payload.id,
          name: payload.name,
          compartmentId: `cmp_${payload.id}`,
          lifecycleState: "active",
          mountedFolders: [],
          updatedAtMs: 1000,
        },
      };
    },
  } as never;
  const outcome = await runCreateSpace(fakeClient, { name: "代码重构工作区" }, async () => true);
  assert.equal(outcome.ok, true);
  assert.match(sentId, /^space-[a-z0-9]{1,4}$/);
  assert.match(`cmp_${sentId}`, SAFE_SEGMENT_RX);
});
