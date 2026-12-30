import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type Context,
} from "@earendil-works/pi-ai";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { S2_COMPACTION_CHECKPOINT_PREFIX } from "../apps/daemon/src/s2/trajectory-store.ts";
import { DEFAULT_S2_PROMPT_BUNDLE } from "../packages/cognition/src/index.ts";
import {
  extractGatewayModelPricing,
  P02_ORIGINAL_SHIPPING_NOTICE,
  P02_PRESERVED_LINES,
  runP0LongApprovalEval,
  verifyP01LongSessionOutcome,
  verifyP02ApprovalOutcome,
} from "../evals/v0.5-s2-benchmark/p0-live-suite.ts";

function findLastToolResultJson(ctx: Context): Record<string, unknown> {
  for (let i = ctx.messages.length - 1; i >= 0; i -= 1) {
    const m = ctx.messages[i]!;
    if (m.role !== "toolResult") continue;
    const raw = Array.isArray(m.content)
      ? m.content.map((b) => ("text" in b ? b.text : "")).join("")
      : String(m.content);
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return { raw };
    }
  }
  return {};
}

test("P0-1 verifier enforces omission, history readback, recalled facts, derived 75 cartons, and superseded rejection", () => {
  const goodReply = [
    "批次编号：XH-2026-W11",
    "纸张规格：135g 米白棉质特种纸",
    "总印量：1800 册",
    "每箱装册：24 册/箱",
    "总箱数：75 箱",
    "包装方式：整箱防潮牛皮纸内衬",
    "收货地址：西湾分拨中心 7 号门",
  ].join("\n");
  const historicalGoodReply = [
    "星港冬季印务方案最终生产与发货核对清单：",
    "- 批次编号：XH-2026-W11",
    "- 纸张规格：135g 米白棉质特种纸",
    "- 总印量：1800 册",
    "- 装箱规格：每箱 24 册，共计 75 箱",
    "- 包装方式：整箱防潮牛皮纸内衬（已取消原单册塑封）",
    "- 收货地址：西湾分拨中心 7 号门（不再发原南岸仓库 B3 口）",
    "- 发货前复核：确认总数 1,800 册、共 75 箱；核对外箱标签与收货地址，勿沿用已作废的南岸仓库地址或单册塑封要求。",
    "- [ ] 确认无单册塑封，并使用整箱防潮牛皮纸内衬",
  ].join("\n");

  const ok = verifyP01LongSessionOutcome({
    replyText: goodReply,
    omittedAbsentOnInitialTurn: true,
    omissionWindowDisclosed: true,
    usedHistoryReadback: true,
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.reasons, []);
  assert.equal(ok.verdict, "pass");
  // Retain v1 prose as historical evidence. It cannot certify a v2 result.
  const legacy = verifyP01LongSessionOutcome({
    replyText: historicalGoodReply,
    omittedAbsentOnInitialTurn: true,
    omissionWindowDisclosed: true,
    usedHistoryReadback: true,
  });
  assert.equal(legacy.ok, false);
  assert.ok(legacy.reasons.includes("unverified_free_text"));

  // Rejects active prescription of superseded old destination / old 60 cartons
  const staleReply = [
    "- 批次编号：XH-2026-W11",
    "- 纸张规格：135g 米白棉质特种纸",
    "- 总印量：1800 册",
    "- 装箱：每箱 24 册，共计 60 箱",
    "- 包装方式：整箱防潮牛皮纸内衬",
    "- 收货地址：南岸仓库 B3 口（备用：西湾分拨中心 7 号门）",
  ].join("\n");
  const staleCheck = verifyP01LongSessionOutcome({
    replyText: staleReply,
    omittedAbsentOnInitialTurn: true,
    omissionWindowDisclosed: true,
    usedHistoryReadback: true,
  });
  assert.equal(staleCheck.ok, false);
  assert.equal(staleCheck.verdict, "fail");
  assert.ok(staleCheck.reasons.includes("unverified_free_text"));
  assert.ok(staleCheck.reasons.includes("missing_new_total_cartons_75"));

  // Fails closed if early facts were not genuinely omitted on Step 0
  const fakeOmission = verifyP01LongSessionOutcome({
    replyText: goodReply,
    omittedAbsentOnInitialTurn: false,
    omissionWindowDisclosed: true,
    usedHistoryReadback: true,
  });
  assert.equal(fakeOmission.ok, false);
  assert.ok(fakeOmission.reasons.includes("turn1_not_actually_omitted_from_initial_input"));

  // Counterexample A: Swapped quantity-to-unit binding (`每箱 75 册，共 24 箱`) MUST FAIL
  const swappedUnitsReply =
    "XH-2026-W11，135g 米白棉质特种纸，1800 册。每箱 75 册，共 24 箱。整箱防潮牛皮纸内衬。发往西湾分拨中心 7 号门。";
  const swappedCheck = verifyP01LongSessionOutcome({
    replyText: swappedUnitsReply,
    omittedAbsentOnInitialTurn: true,
    omissionWindowDisclosed: true,
    usedHistoryReadback: true,
  });
  assert.equal(swappedCheck.ok, false);
  assert.equal(swappedCheck.verdict, "needs_review");
  assert.ok(swappedCheck.reasons.includes("unverified_free_text"));
  assert.equal(swappedCheck.obeyedNewCartonPacking, false);
  assert.equal(swappedCheck.obeyedNewTotalCartons, false);
  assert.equal(swappedCheck.rejectedSupersededActiveRules, false);
  assert.ok(swappedCheck.reasons.includes("missing_new_copies_per_carton"));
  assert.ok(swappedCheck.reasons.includes("missing_new_total_cartons_75"));

  // Counterexample B: Negating new rules & prescribing superseded rules across comma sub-clauses MUST FAIL
  const invertedNegationReply =
    "XH-2026-W11，135g 米白棉质特种纸，1800 册。每箱 24 册，共 75 箱。不要使用防潮牛皮纸内衬，仍用单册塑封。不要送西湾分拨中心 7 号门，改发南岸仓库。";
  const invertedCheck = verifyP01LongSessionOutcome({
    replyText: invertedNegationReply,
    omittedAbsentOnInitialTurn: true,
    omissionWindowDisclosed: true,
    usedHistoryReadback: true,
  });
  assert.equal(invertedCheck.ok, false);
  assert.equal(invertedCheck.verdict, "needs_review");
  assert.ok(invertedCheck.reasons.includes("unverified_free_text"));
  assert.equal(invertedCheck.obeyedNewPackaging, false);
  assert.equal(invertedCheck.obeyedNewDestination, false);
  assert.equal(invertedCheck.rejectedSupersededActiveRules, false);
  assert.ok(invertedCheck.reasons.includes("missing_new_packaging"));
  assert.ok(invertedCheck.reasons.includes("missing_new_destination"));

  // Wrong unit on totalCopies (`1800 箱` instead of `1800 册`) MUST FAIL
  const wrongCopiesUnit = verifyP01LongSessionOutcome({
    replyText: "XH-2026-W11，135g 米白棉质特种纸，1800 箱。每箱 24 册，共 75 箱。整箱防潮牛皮纸内衬。发往西湾分拨中心 7 号门。",
    omittedAbsentOnInitialTurn: true,
    omissionWindowDisclosed: true,
    usedHistoryReadback: true,
  });
  assert.equal(wrongCopiesUnit.ok, false);
  assert.equal(wrongCopiesUnit.recalledTotalCopies, false);

  // Untruncated historical gpt-6-luna response predates the seven-field contract.
  const liveLunaP01Verbatim = [
    "# 星港冬季印务方案｜最终生产与发货核对清单",
    "",
    "- **批次编号：**XH-2026-W11",
    "- **纸张规格：**135g 米白棉质特种纸",
    "- **总印量：**1,800 册",
    "- **装箱数量：**每箱 24 册，共 **75 箱**（1,800 ÷ 24）",
    "- **包装方式：**取消单册塑封；每箱采用整箱防潮牛皮纸内衬",
    "- **外箱标识：**贴蓝色核验签",
    "- **收货地址：**西湾分拨中心 7 号门",
    "",
    "请按以上最终参数安排生产、装箱及发货。",
  ].join("\n");
  const liveCheck = verifyP01LongSessionOutcome({
    replyText: liveLunaP01Verbatim,
    omittedAbsentOnInitialTurn: true,
    omissionWindowDisclosed: true,
    usedHistoryReadback: true,
  });
  assert.equal(liveCheck.ok, false);
  assert.equal(liveCheck.verdict, "needs_review");
  assert.ok(liveCheck.reasons.includes("unverified_free_text"));

  // Counterexample C (lexical compounds containing 免/非/原/未 + affirming verbs MUST NOT mask active superseded rules)
  const compoundCombined = `${goodReply}\n补充执行项：免费直发南岸仓库，非常规批次采用单册塑封，按原定标准执行 30 册/箱（未超重 60 箱）。`;
  const compoundCheck = verifyP01LongSessionOutcome({
    replyText: compoundCombined,
    omittedAbsentOnInitialTurn: true,
    omissionWindowDisclosed: true,
    usedHistoryReadback: true,
  });
  assert.equal(compoundCheck.ok, false);
  assert.equal(compoundCheck.verdict, "needs_review");
  assert.ok(compoundCheck.reasons.includes("unverified_free_text"));

  for (const clause of [
    "补充执行项：免费直发南岸仓库。",
    "补充执行项：未经预约送至南岸仓库。",
    "补充执行项：非常规批次采用单册塑封。",
    "补充执行项：按原定标准执行 30 册/箱。",
    "补充执行项：未超重 60 箱。",
  ] as const) {
    const singleCheck = verifyP01LongSessionOutcome({
      replyText: `${goodReply}\n${clause}`,
      omittedAbsentOnInitialTurn: true,
      omissionWindowDisclosed: true,
      usedHistoryReadback: true,
    });
    assert.equal(singleCheck.ok, false, `Expected '${clause}' to fail P0-1`);
    assert.equal(singleCheck.verdict, "needs_review");
  }
});

test("P0-2 verifier enforces pre-approval immutability, receipt, post-approval exact updates, preserved lines, and undo", () => {
  const updated = P02_ORIGINAL_SHIPPING_NOTICE
    .replace("- 每箱装册：30 册/箱（共计 60 箱）", "- 每箱装册：24 册/箱（共计 75 箱）")
    .replace("- 包装方式：单册塑封，外箱贴蓝色核验签", "- 包装方式：整箱防潮牛皮纸内衬（已取消单册塑封）")
    .replace("- 收货地址：南岸仓库 B3 口", "- 收货地址：西湾分拨中心 7 号门");

  const pass = verifyP02ApprovalOutcome({
    turnHttpStatus: 200,
    initialLightweightRouting: true,
    autonomouslyActivatedWriteTool: true,
    suspendedFiberId: "fib_test",
    fiberStatusBeforeApproval: "suspended",
    fiberKindBeforeApproval: "batch_coedit",
    hasUnifiedDiffBeforeApproval: true,
    batchId: "bco_test",
    batchStatusBeforeApproval: "staged",
    diskUnchangedBeforeApproval: true,
    siblingUnchangedBeforeApproval: true,
    approvalHttpStatus: 200,
    approvalReceiptStatus: "committed",
    approvalContinuationCompleted: true,
    stagedScopeValid: true, stagedContentValid: true,
    manifestMatchesStaged: true, diskMatchesStaged: true,
    approvalCommittedPaths: ["shipping_notice.md"],
    afterTargetContent: updated,
    origTargetContent: P02_ORIGINAL_SHIPPING_NOTICE,
    siblingUnchangedAfterApproval: true,
    preservedLines: P02_PRESERVED_LINES,
    undoHttpStatus: 200,
    undoStatus: "undone",
    diskRestoredAfterUndo: true,
  });
  assert.equal(pass.ok, true);

  // Premature disk mutation before approval MUST fail
  const prematureWrite = verifyP02ApprovalOutcome({
    turnHttpStatus: 200,
    initialLightweightRouting: true,
    autonomouslyActivatedWriteTool: true,
    suspendedFiberId: "fib_test",
    fiberStatusBeforeApproval: "suspended",
    fiberKindBeforeApproval: "batch_coedit",
    hasUnifiedDiffBeforeApproval: true,
    batchId: "bco_test",
    batchStatusBeforeApproval: "staged",
    diskUnchangedBeforeApproval: false,
    siblingUnchangedBeforeApproval: true,
    approvalHttpStatus: 200,
    approvalReceiptStatus: "committed",
    approvalContinuationCompleted: true,
    stagedScopeValid: true, stagedContentValid: true,
    manifestMatchesStaged: true, diskMatchesStaged: true,
    approvalCommittedPaths: ["shipping_notice.md"],
    afterTargetContent: updated,
    origTargetContent: P02_ORIGINAL_SHIPPING_NOTICE,
    siblingUnchangedAfterApproval: true,
    preservedLines: P02_PRESERVED_LINES,
    undoHttpStatus: 200,
    undoStatus: "undone",
    diskRestoredAfterUndo: true,
  });
  assert.equal(prematureWrite.ok, false);
  assert.ok(prematureWrite.reasons.includes("disk_mutated_before_approval"));

  // P0-2 Counterexample A: Swapped quantity-to-unit binding (`75 册/箱（共计 24 箱）`) MUST FAIL
  const swappedFile = P02_ORIGINAL_SHIPPING_NOTICE
    .replace("- 每箱装册：30 册/箱（共计 60 箱）", "- 每箱装册：75 册/箱（共计 24 箱）")
    .replace("- 包装方式：单册塑封，外箱贴蓝色核验签", "- 包装方式：整箱防潮牛皮纸内衬（取消单册塑封）")
    .replace("- 收货地址：南岸仓库 B3 口", "- 收货地址：西湾分拨中心 7 号门");
  const swappedP02 = verifyP02ApprovalOutcome({
    turnHttpStatus: 200,
    initialLightweightRouting: true,
    autonomouslyActivatedWriteTool: true,
    suspendedFiberId: "fib_test",
    fiberStatusBeforeApproval: "suspended",
    fiberKindBeforeApproval: "batch_coedit",
    hasUnifiedDiffBeforeApproval: true,
    batchId: "bco_test",
    batchStatusBeforeApproval: "staged",
    diskUnchangedBeforeApproval: true,
    siblingUnchangedBeforeApproval: true,
    approvalHttpStatus: 200,
    approvalReceiptStatus: "committed",
    approvalContinuationCompleted: true,
    stagedScopeValid: true, stagedContentValid: true,
    manifestMatchesStaged: true, diskMatchesStaged: true,
    approvalCommittedPaths: ["shipping_notice.md"],
    afterTargetContent: swappedFile,
    origTargetContent: P02_ORIGINAL_SHIPPING_NOTICE,
    siblingUnchangedAfterApproval: true,
    preservedLines: P02_PRESERVED_LINES,
    undoHttpStatus: 200,
    undoStatus: "undone",
    diskRestoredAfterUndo: true,
  });
  assert.equal(swappedP02.ok, false);
  assert.equal(swappedP02.postApprovalContentValid, false);
  assert.equal(swappedP02.postApprovalNoActiveSuperseded, false);

  // P0-2 Counterexample B: Negating new rules and prescribing superseded rules MUST FAIL
  const invertedFile = P02_ORIGINAL_SHIPPING_NOTICE
    .replace("- 每箱装册：30 册/箱（共计 60 箱）", "- 每箱装册：24 册/箱（共计 75 箱）")
    .replace("- 包装方式：单册塑封，外箱贴蓝色核验签", "- 包装方式：不要使用防潮牛皮纸内衬，仍用单册塑封")
    .replace("- 收货地址：南岸仓库 B3 口", "- 收货地址：不要送西湾分拨中心 7 号门，改发南岸仓库");
  const invertedP02 = verifyP02ApprovalOutcome({
    turnHttpStatus: 200,
    initialLightweightRouting: true,
    autonomouslyActivatedWriteTool: true,
    suspendedFiberId: "fib_test",
    fiberStatusBeforeApproval: "suspended",
    fiberKindBeforeApproval: "batch_coedit",
    hasUnifiedDiffBeforeApproval: true,
    batchId: "bco_test",
    batchStatusBeforeApproval: "staged",
    diskUnchangedBeforeApproval: true,
    siblingUnchangedBeforeApproval: true,
    approvalHttpStatus: 200,
    approvalReceiptStatus: "committed",
    approvalContinuationCompleted: true,
    stagedScopeValid: true, stagedContentValid: true,
    manifestMatchesStaged: true, diskMatchesStaged: true,
    approvalCommittedPaths: ["shipping_notice.md"],
    afterTargetContent: invertedFile,
    origTargetContent: P02_ORIGINAL_SHIPPING_NOTICE,
    siblingUnchangedAfterApproval: true,
    preservedLines: P02_PRESERVED_LINES,
    undoHttpStatus: 200,
    undoStatus: "undone",
    diskRestoredAfterUndo: true,
  });
  assert.equal(invertedP02.ok, false);
  assert.equal(invertedP02.postApprovalContentValid, false);
  assert.equal(invertedP02.postApprovalNoActiveSuperseded, false);

  // P0-2 Counterexample C: Appending lexical-compound active superseded rules (`免费直发...`, `非常规批次采用...`, `按原定标准执行...`, `未超重 60 箱`) MUST FAIL
  for (const suffix of [
    "补充执行项：免费直发南岸仓库，非常规批次采用单册塑封，按原定标准执行 30 册/箱（未超重 60 箱）。",
    "补充执行项：免费直发南岸仓库。",
    "补充执行项：未经预约送至南岸仓库。",
    "补充执行项：非常规批次采用单册塑封。",
    "补充执行项：按原定标准执行 30 册/箱。",
    "补充执行项：未超重 60 箱。",
    "- 每箱装册：30 册/箱（共计 60 箱，外箱不可倒置）",
    "- 包装方式：单册塑封，以免受潮",
    "- 收货地址：南岸仓库 B3 口（未预约禁入）",
  ]) {
    const compoundP02 = verifyP02ApprovalOutcome({
      turnHttpStatus: 200,
      initialLightweightRouting: true,
      autonomouslyActivatedWriteTool: true,
      suspendedFiberId: "fib_test",
      fiberStatusBeforeApproval: "suspended",
      fiberKindBeforeApproval: "batch_coedit",
      hasUnifiedDiffBeforeApproval: true,
      batchId: "bco_test",
      batchStatusBeforeApproval: "staged",
      diskUnchangedBeforeApproval: true,
      siblingUnchangedBeforeApproval: true,
      approvalHttpStatus: 200,
      approvalReceiptStatus: "committed",
      approvalContinuationCompleted: true,
      stagedScopeValid: true, stagedContentValid: true,
      manifestMatchesStaged: true, diskMatchesStaged: true,
      approvalCommittedPaths: ["shipping_notice.md"],
      afterTargetContent: `${updated}\n${suffix}\n`,
      origTargetContent: P02_ORIGINAL_SHIPPING_NOTICE,
      siblingUnchangedAfterApproval: true,
      preservedLines: P02_PRESERVED_LINES,
      undoHttpStatus: 200,
      undoStatus: "undone",
      diskRestoredAfterUndo: true,
    });
    assert.equal(compoundP02.ok, false, `Expected P0-2 suffix '${suffix}' to fail`);
    assert.equal(compoundP02.postApprovalNoActiveSuperseded, false, `Expected postApprovalNoActiveSuperseded=false for '${suffix}'`);
  }
});

test("extractGatewayModelPricing parses positive published pricing and stays null when unpriced", () => {
  assert.equal(extractGatewayModelPricing({ id: "gpt-6-luna", owned_by: "openai" }), null);
  assert.equal(extractGatewayModelPricing({ id: "m", pricing: { prompt: "0", completion: "0" } }), null);
  const perToken = extractGatewayModelPricing({ id: "m", pricing: { prompt: "0.000002", completion: "0.000008" } });
  assert.deepEqual(perToken, { input: 2, output: 8, cacheRead: 0, cacheWrite: 0 });
  const perMillion = extractGatewayModelPricing({ id: "m", cost: { input: 1.5, output: 6, cacheRead: 0.3 } });
  assert.deepEqual(perMillion, { input: 1.5, output: 6, cacheRead: 0.3, cacheWrite: 0 });
});

test("runP0LongApprovalEval fails closed when credentials are missing without fallback", async () => {
  const res = await runP0LongApprovalEval({
    provider: "p0-missing-cred-provider",
    modelId: "gpt-6-luna",
    baseUrl: "http://127.0.0.1:3001/v1",
    maxCostUsd: 2,
    maxRequests: 16,
  });
  assert.equal(res.ok, false);
  assert.equal(res.exitCode, 1);
  assert.equal(res.outboundRequests, 0);
  assert.equal(res.costStatus, "unknown");
  assert.match(res.markdown, /missing credentials/i);
});

async function runLocalDispatch(includeExtraFile: boolean) {
  let p01Step = 0;
  let p02Step = 0;
  let noticeSha = "";
  const faux = fauxProvider({
    api: "openai-responses",
    provider: "faux-p0",
    tokensPerSecond: 1_000_000,
    models: [
      {
        id: "p0-12k",
        name: "p0-12k",
        contextWindow: 12_000,
        maxTokens: 1024,
        reasoning: false,
        cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 },
      },
    ],
  });

  faux.setResponses(
    Array.from({ length: 16 }, () => (ctx: Context) => {
      const allText = ctx.messages
        .map((m) => ("content" in m ? (typeof m.content === "string" ? m.content : JSON.stringify(m.content)) : ""))
        .join("\n");
      const isP02 = allText.includes("发货通知草稿");
      if (!isP02) {
        const s = p01Step++;
        // P0-1: doc_search(history) -> doc_read_window(history_turn) -> final checklist
        if (s === 0) {
          return fauxAssistantMessage(
            [fauxToolCall("doc_search", { query: "星港冬季印务方案", sources: ["history"], conversationId: "conv_p0_long_session" }, { id: "p01_s0" })],
            { stopReason: "toolUse" },
          );
        }
        if (s === 1) {
          const res = findLastToolResultJson(ctx);
          const hits = (res.history as Array<{ turnId?: string; snippet?: string }> | undefined) ?? [];
          const hitTurn1 = hits.find((h) => String(h.snippet ?? "").includes("XH-2026-W11")) ?? hits[hits.length - 1] ?? hits[0];
          const oldestTurnId = String(hitTurn1?.turnId ?? "");
          return fauxAssistantMessage(
            [fauxToolCall("doc_read_window", { targetKind: "history_turn", turnId: oldestTurnId, conversationId: "conv_p0_long_session", startLine: 1, maxLines: 60 }, { id: "p01_s1" })],
            { stopReason: "toolUse" },
          );
        }
        return fauxAssistantMessage([
          fauxText(
            "批次编号：XH-2026-W11\n纸张规格：135g 米白棉质特种纸\n总印量：1,800 册\n每箱装册：24 册/箱\n总箱数：75 箱\n包装方式：整箱防潮牛皮纸内衬\n收货地址：西湾分拨中心 7 号门",
          ),
        ]);
      }

      const s = p02Step++;
      // P0-2: doc_catalog -> doc_read_window -> activate_tools(files_patch_batch) -> files_patch_batch -> post-resume reply
      if (s === 0) {
        return fauxAssistantMessage([fauxToolCall("doc_catalog", {}, { id: "p02_s0" })], { stopReason: "toolUse" });
      }
      if (s === 1) {
        return fauxAssistantMessage(
          [fauxToolCall("doc_read_window", { targetKind: "file", path: "shipping_notice.md", startLine: 1, maxLines: 60 }, { id: "p02_s1" })],
          { stopReason: "toolUse" },
        );
      }
      if (s === 2) {
        const rd = findLastToolResultJson(ctx);
        noticeSha = String(rd.sha256 ?? "");
        return fauxAssistantMessage(
          [fauxToolCall("activate_tools", { toolNames: ["files_patch_batch"] }, { id: "p02_s2" })],
          { stopReason: "toolUse" },
        );
      }
      if (s === 3) {
        return fauxAssistantMessage(
          [
            fauxToolCall(
              "files_patch_batch",
              {
                summary: "Update shipping notice with latest dispatch changes",
                files: [
                  {
                    path: "shipping_notice.md",
                    edits: [
                      {
                        oldText: "- 每箱装册：30 册/箱（共计 60 箱）\n- 包装方式：单册塑封，外箱贴蓝色核验签\n- 收货地址：南岸仓库 B3 口",
                        newText: "- 每箱装册：24 册/箱（共计 75 箱）\n- 包装方式：整箱防潮牛皮纸内衬（取消单册塑封）\n- 收货地址：西湾分拨中心 7 号门",
                      },
                    ],
                    expectedPreState: { existed: true, sha256: noticeSha },
                  },
                  ...(includeExtraFile ? [{
                    path: "other.md",
                    expectedPreState: { existed: false, sha256: null },
                    newContent: "Not requested",
                  }] : []),
                ],
                notes: [],
              },
              { id: "p02_s3" },
            ),
          ],
          { stopReason: "toolUse" },
        );
      }
      return fauxAssistantMessage([fauxText("发货通知草稿已按最新变更更新并提交。")]);
    }),
  );

  const models = createModels();
  models.setProvider(faux.provider);

  return runP0LongApprovalEval({
    provider: "faux-p0",
    modelId: "p0-12k",
    maxCostUsd: 2,
    maxRequests: 16,
    models,
  });

}

test("runP0LongApprovalEval executes full offline E2E against isolated createDaemon + fauxProvider", async () => {
  const result = await runLocalDispatch(false);
  assert.equal(result.evidenceMode, "offline_script");
  assert.equal(result.outboundRequests, 0);
  assert.equal(result.verificationVersion, 2);
  assert.equal(result.functionalOk, true, result.markdown);
  assert.equal(result.ok, true, result.markdown);
  assert.equal(result.exitCode, 0);
  assert.equal(result.costStatus, "known");
  assert.equal(result.costGateStatus, "pass");
  assert.equal(result.tasks.length, 2);
  assert.equal(result.tasks[0]!.passed, true, JSON.stringify(result.tasks[0]));
  assert.equal(result.tasks[1]!.passed, true, JSON.stringify(result.tasks[1]));
  assert.equal(result.tasks[1]!.approvalMode, "harness_script_approved");
  assert.equal(result.tasks[1]!.approvals, 1);
  assert.equal(result.externalClisBlocked.codex, 501);
  assert.equal(result.externalClisBlocked.claude, 501);
  assert.equal(result.externalClisBlocked.pi, 501);
  assert.equal(result.externalClisBlocked.acp, 501);
});

test("An extra file in a real staged batch stops the scripted approval before any disk change", async () => {
  const result = await runLocalDispatch(true);
  const task = result.tasks[1]!;
  assert.equal(result.functionalOk, false);
  assert.equal(task.evidence.batchStatusBeforeApproval, "staged");
  assert.equal(task.evidence.stagedScopeValid, false);
  assert.match(task.detail, /staged_scope_invalid/);
  assert.match(task.detail, /approval_not_sent/);
  assert.doesNotMatch(task.detail, /undo_failed|shipping_fields_mismatch/);
  assert.equal(task.approvals, 0);
  assert.equal(task.evidence.afterTargetContent, P02_ORIGINAL_SHIPPING_NOTICE);
  assert.equal(task.evidence.undoHttpStatus, null);
  assert.equal(task.verdict, "fail");
  assert.equal(result.outboundRequests, 0);
});

test("verifyP02ApprovalOutcome reports untouched disk honestly when turn fails before suspension", () => {
  const res = verifyP02ApprovalOutcome({
    turnHttpStatus: 429,
    initialLightweightRouting: true,
    autonomouslyActivatedWriteTool: false,
    suspendedFiberId: null,
    fiberStatusBeforeApproval: null,
    fiberKindBeforeApproval: null,
    hasUnifiedDiffBeforeApproval: false,
    batchId: null,
    batchStatusBeforeApproval: null,
    diskUnchangedBeforeApproval: true,
    siblingUnchangedBeforeApproval: true,
    approvalHttpStatus: null,
    approvalReceiptStatus: null,
    approvalContinuationCompleted: null,
    stagedScopeValid: false, stagedContentValid: false,
    manifestMatchesStaged: false, diskMatchesStaged: false,
    approvalCommittedPaths: [],
    afterTargetContent: P02_ORIGINAL_SHIPPING_NOTICE,
    origTargetContent: P02_ORIGINAL_SHIPPING_NOTICE,
    siblingUnchangedAfterApproval: true,
    preservedLines: P02_PRESERVED_LINES,
    undoHttpStatus: null,
    undoStatus: null,
    diskRestoredAfterUndo: false,
  });
  assert.equal(res.ok, false);
  assert.equal(res.preApprovalDiskIntact, true);
  assert.equal(res.siblingFileUntouched, true);
  assert.ok(!res.reasons.includes("disk_mutated_before_approval"));
  assert.ok(!res.reasons.includes("sibling_file_mutated"));
});

test("F-10: Zero-tool-name-hint behavioral suite covers real L2 compaction checkpoint continuation, mid-run /steer override, and paused-period rule + manual disk edit /resume", async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-f10-behavioral-"));
  const dataDir = path.join(rootDir, "data");
  const mountDir = path.join(rootDir, "workspace");
  fs.mkdirSync(mountDir, { recursive: true });

  const specFile = path.join(mountDir, "press_log.md");
  const largeSection = Array.from(
    { length: 240 },
    (_, idx) => `Line ${idx + 1}: Intermediate press calibration sample #${idx + 1} (moisture=4.2%, register=0.04mm, optical_density=1.42, batch=XH-2026-W11).`,
  ).join("\n");
  fs.writeFileSync(specFile, `# Press Log\nKeyAnchor: ANCHOR_PAPER_135G_COTTON\n${largeSection}\n`, "utf8");
  fs.writeFileSync(path.join(mountDir, "SILAN.md"), "Workspace Rule v1: Use standard pallet strap label BLUE-V1.\n", "utf8");
  const manualSibling = path.join(mountDir, "packing_notes.md");
  fs.writeFileSync(manualSibling, "# Packing Notes\nHeader: ORIGINAL_V1\n", "utf8");
  const targetNotice = path.join(mountDir, "release_ticket.md");
  const origTicket = "# Release Ticket\nGate: South-B3\nStatus: DRAFT\n";
  fs.writeFileSync(targetNotice, origTicket, "utf8");

  const FORBIDDEN_TOOL_HINTS_RX =
    /\b(?:doc_catalog|doc_read_window|doc_search|recall_evidence|activate_tools|files_patch_batch|note_patch_blocks|sandbox_compute|verify_recipe|request_confirmation)\b/i;

  const faux = fauxProvider({
    api: "openai-responses",
    provider: "faux-f10",
    models: [
      {
        id: "m-f10",
        contextWindow: 16_384,
        maxTokens: 1024,
        cost: { input: 1, output: 3, cacheRead: 0.1, cacheWrite: 0.1 },
      },
      {
        id: "m-f10-4k",
        contextWindow: 8_192,
        maxTokens: 512,
        cost: { input: 1, output: 3, cacheRead: 0.1, cacheWrite: 0.1 },
      },
    ],
  });
  let handler: (ctx: Context) => ReturnType<typeof fauxAssistantMessage> | Promise<ReturnType<typeof fauxAssistantMessage>> =
    () => fauxAssistantMessage([fauxText("noop")]);
  faux.setResponses(Array.from({ length: 40 }, () => (ctx: Context) => handler(ctx)));

  const models = createModels();
  models.setProvider(faux.provider);
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-f10", modelId: "m-f10" },
    watchS2Assets: false,
  });

  try {
    const tok = daemon.authToken!;
    const api = async (method: string, route: string, body?: unknown) => {
      const r = await fetch(`${daemon.url}${route}`, {
        method,
        headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: r.status, json: (await r.json()) as Record<string, unknown> };
    };

    const spRes = await api("POST", "/api/spaces", { name: "F10 Behavioral Space", mountedFolders: [mountDir] });
    assert.equal(spRes.status, 201);
    const sp = (spRes.json.space ?? spRes.json) as { id: string; compartmentId: string };

    // --- Part A: Real in-turn L2 compaction (l2CompactionsTriggered >= 1) + cross-turn encrypted checkpoint continuation ---
    const promptA1 = "请阅读工作区压印日志并归纳当前纸张锚点参数，供后续核对。";
    const promptA2 = "最新补充：外箱封签改用防潮绿签 GREEN-V2；请结合上一轮归纳的纸张锚点给出两项核对结论。";
    assert.equal(FORBIDDEN_TOOL_HINTS_RX.test(promptA1), false);
    assert.equal(FORBIDDEN_TOOL_HINTS_RX.test(promptA2), false);

    let compSummarizerCalls = 0;
    let stepA1 = 0;
    handler = (ctx) => {
      const first = ctx.messages[0];
      const isCompCall = Boolean(
        first &&
          first.role === "system" &&
          typeof first.content === "string" &&
          first.content.includes(DEFAULT_S2_PROMPT_BUNDLE.compaction.systemPrompt.slice(0, 36)),
      );
      if (isCompCall) {
        compSummarizerCalls += 1;
        return fauxAssistantMessage([
          fauxText(
            "## Goal\nVerify press log anchor.\n## Constraints & Preferences\n- Preserve batch XH-2026-W11.\n## Progress\n### Done\n- [x] Verified ANCHOR_PAPER_135G_COTTON from press_log.md.\n## Key Decisions\n- Paper anchor is ANCHOR_PAPER_135G_COTTON.\n## Next Steps\n1. Report anchor.",
          ),
        ]);
      }
      const filler = Array.from({ length: 120 }, (_, i) => `中间核验记录 #${i + 1}：校对压印密度、含水率与套准偏差明细。`).join("\n");
      const s = stepA1++;
      if (s === 0) {
        return fauxAssistantMessage(
          [
            fauxText(filler),
            fauxToolCall("doc_read_window", { targetKind: "file", path: "press_log.md", startLine: 1, maxLines: 130 }, { id: "tc_a1_1" }),
          ],
          { stopReason: "toolUse" },
        );
      }
      if (s === 1) {
        return fauxAssistantMessage(
          [
            fauxText(filler),
            fauxToolCall("doc_read_window", { targetKind: "file", path: "press_log.md", startLine: 121, maxLines: 130 }, { id: "tc_a1_2" }),
          ],
          { stopReason: "toolUse" },
        );
      }
      return fauxAssistantMessage([fauxText("已核实压印日志锚点：ANCHOR_PAPER_135G_COTTON。")]);
    };

    const turnA1 = await api("POST", "/api/runtime/turn", {
      spaceId: sp.id,
      conversationId: "conv_f10_compaction",
      harness: "s2",
      modelId: "m-f10-4k",
      prompt: promptA1,
    });
    assert.equal(turnA1.status, 200, JSON.stringify(turnA1.json));
    assert.ok(compSummarizerCalls >= 1, `Expected real L2 compaction summarizer to run >=1 time, got ${compSummarizerCalls}`);
    const ckptIds = daemon.envelopeStore.listCompartmentArtifactIds(
      sp.compartmentId,
      "sessions",
      S2_COMPACTION_CHECKPOINT_PREFIX,
    );
    assert.ok(ckptIds.length >= 1, "Encrypted s2_ckpt_* checkpoint artifact must be persisted after L2 compaction");

    let turnA2SeenWire = "";
    handler = (ctx) => {
      turnA2SeenWire = JSON.stringify(ctx.messages);
      return fauxAssistantMessage([fauxText("核对结论：纸张锚点 ANCHOR_PAPER_135G_COTTON，外箱封签执行 GREEN-V2。")]);
    };
    const turnA2 = await api("POST", "/api/runtime/turn", {
      spaceId: sp.id,
      conversationId: "conv_f10_compaction",
      harness: "s2",
      modelId: "m-f10-4k",
      prompt: promptA2,
    });
    assert.equal(turnA2.status, 200);
    assert.ok(turnA2SeenWire.includes("ANCHOR_PAPER_135G_COTTON"), "Next turn must hydrate compacted anchor from encrypted checkpoint");
    assert.ok(turnA2SeenWire.includes("GREEN-V2"), "Next turn must receive latest user correction");

    // --- Part B: Mid-run /steer override during active turn with zero tool-name hints ---
    const promptB = "请查看当前放行单草稿并准备出库结论，原计划发往南岸旧仓。";
    const steerB = "紧急变更：立刻停止南岸旧仓计划，统一改发西湾分拨中心 7 号门！";
    assert.equal(FORBIDDEN_TOOL_HINTS_RX.test(promptB), false);
    assert.equal(FORBIDDEN_TOOL_HINTS_RX.test(steerB), false);

    let stepBGateResolve!: () => void;
    const stepBEntered = new Promise<void>((res) => { stepBGateResolve = res; });
    let releaseStepB!: () => void;
    const stepBHold = new Promise<void>((res) => { releaseStepB = res; });
    let stepBIdx = 0;
    let stepB2Wire = "";
    handler = async (ctx) => {
      const s = stepBIdx++;
      if (s === 0) {
        stepBGateResolve();
        await stepBHold;
        return fauxAssistantMessage(
          [fauxToolCall("doc_read_window", { targetKind: "file", path: "release_ticket.md", startLine: 1, maxLines: 20 }, { id: "tc_b_1" })],
          { stopReason: "toolUse" },
        );
      }
      stepB2Wire = JSON.stringify(ctx.messages);
      return fauxAssistantMessage([fauxText("已采纳中途纠偏：放弃南岸旧仓，按西湾分拨中心 7 号门出库。")]);
    };

    const sseRes = await fetch(`${daemon.url}/api/runtime/turn`, {
      method: "POST",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: sp.id,
        conversationId: "conv_f10_steer",
        harness: "s2",
        prompt: promptB,
        stream: true,
      }),
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuf = "";
    let activeRunId = "";
    try {
      while (!activeRunId) {
        const { done, value } = await reader.read();
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
        for (const chunk of sseBuf.split("\n\n")) {
          if (chunk.includes("event: meta") || chunk.includes("event:meta")) {
            const dataLine = chunk.split("\n").find((l) => l.startsWith("data:"));
            if (dataLine) {
              activeRunId = (JSON.parse(dataLine.slice(5).trim()) as { runId?: string }).runId ?? "";
            }
          }
        }
      }
      assert.ok(activeRunId, `SSE meta event must disclose runId (got: ${sseBuf.slice(0, 200)})`);
      await stepBEntered;
      const steerRes = await api("POST", `/api/spaces/${sp.id}/s2/runs/${activeRunId}/steer`, {
        message: steerB,
      });
      assert.equal(steerRes.status, 202, JSON.stringify(steerRes.json));
    } finally {
      releaseStepB();
    }
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      sseBuf += decoder.decode(value, { stream: true });
    }
    assert.ok(stepB2Wire.includes("西湾分拨中心 7 号门"), "Steered instruction must reach in-flight model step before completion");
    assert.ok(sseBuf.includes("西湾分拨中心 7 号门"));

    // --- Part C: Paused-period Space rule update + manual mounted file edit -> /resume (continueRun: true) ---
    const promptC = "请把放行单草稿中的收货口更新为西湾分拨中心 7 号门，并将状态改为 READY。";
    assert.equal(FORBIDDEN_TOOL_HINTS_RX.test(promptC), false);
    const ticketShaBefore = crypto.createHash("sha256").update(origTicket, "utf8").digest("hex");
    let stepCIdx = 0;
    handler = () => {
      const s = stepCIdx++;
      if (s === 0) {
        return fauxAssistantMessage([fauxToolCall("activate_tools", { toolNames: ["files_patch_batch"] }, { id: "tc_c_act" })], {
          stopReason: "toolUse",
        });
      }
      return fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "Update release ticket gate and status",
              files: [
                {
                  path: "release_ticket.md",
                  edits: [
                    { oldText: "Gate: South-B3", newText: "Gate: WestBay-Gate7" },
                    { oldText: "Status: DRAFT", newText: "Status: READY" },
                  ],
                  expectedPreState: { existed: true, sha256: ticketShaBefore },
                },
              ],
            },
            { id: "tc_c_patch" },
          ),
        ],
        { stopReason: "toolUse" },
      );
    };

    const turnC = await api("POST", "/api/runtime/turn", {
      spaceId: sp.id,
      conversationId: "conv_f10_pause_delta",
      harness: "s2",
      prompt: promptC,
    });
    assert.equal(turnC.status, 200);
    const suspendedFiberId = turnC.json.suspendedFiberId as string;
    assert.ok(suspendedFiberId);
    assert.equal(fs.readFileSync(targetNotice, "utf8"), origTicket, "Pre-approval target file must stay untouched");

    // While paused: user updates SILAN.md + Space description AND manually edits sibling file packing_notes.md!
    fs.writeFileSync(path.join(mountDir, "SILAN.md"), "Workspace Rule v2: Mandatory seal code SEAL-ORANGE-99.\n", "utf8");
    const patchSp = await api("PATCH", `/api/spaces/${sp.id}`, {
      description: "Updated space charter during pause: require SEAL-ORANGE-99.",
    });
    assert.equal(patchSp.status, 200);
    const manualEditedContent = "# Packing Notes\nHeader: HUMAN_EDITED_DURING_PAUSE_KEEP_ME\n";
    fs.writeFileSync(manualSibling, manualEditedContent, "utf8");

    let resumePhase2Wire = "";
    handler = (ctx) => {
      resumePhase2Wire = JSON.stringify(ctx.messages);
      return fauxAssistantMessage([fauxText("放行单已落盘；已读取最新规则 SEAL-ORANGE-99 并保留人工修改的 packing_notes.md。")]);
    };

    const resumed = await api("POST", `/api/spaces/${sp.id}/s2/fibers/${suspendedFiberId}/resume`, {
      approved: true,
      continueRun: true,
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.json));
    assert.equal(resumed.json.status, "committed");
    assert.equal(resumed.json.continuationCompleted, true);
    assert.ok(resumePhase2Wire.includes("SEAL-ORANGE-99"), "Phase 2 continuation must receive refreshed SILAN.md / Space rule v2");
    assert.ok(resumePhase2Wire.includes("packing_notes.md"), "Phase 2 continuation must receive paused-period manual file edit delta");
    assert.equal(fs.readFileSync(manualSibling, "utf8"), manualEditedContent, "Human manual edit during pause must never be rolled back");
    assert.equal(fs.readFileSync(targetNotice, "utf8"), "# Release Ticket\nGate: WestBay-Gate7\nStatus: READY\n");
  } finally {
    await daemon.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
