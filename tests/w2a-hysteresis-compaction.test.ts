import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall,
  type Context, type SystemMessage,
} from "@earendil-works/pi-ai";
import {
  buildExternalActiveConstraintsTailBlock,
  buildExternalActiveConstraintsTailBlockWithStats,
  buildResumeContext,
  buildSituationFrame,
  computeHysteresisCompactionPlan,
  createLivingSynthesis,
  DEFAULT_S2_PROMPT_BUNDLE,
  estimateS2MixedTokens,
  mergeS2HarnessPolicy,
  renderSituationFrameDynamicSlot,
  resolveScopedS2Policy,
  reviseSynthesis,
  runS2ExecutionLoop,
  S2_CHECKPOINT_MARKER,
  S2_EXTERNAL_CONSTRAINTS_MARKER,
  SynthesisProtectedLineError,
  type S2HistoryMessage,
  type S2ToolBackend,
} from "../packages/cognition/src/index.ts";
import {
  S2SoftCompactionPolicySchema,
  S2SoftHarnessPolicyOverrideSchema,
  S2SoftHarnessPolicySchema,
  SITUATION_FRAME_MAX_BYTES,
  type Commitment, type Deliberation, type Mandate, type PlanRun, type PlanStep,
} from "../packages/contracts/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import {
  estimateMemoryTokens,
  MemoryProjectionStore,
  type L1CatalogItem,
  type ProjectedMemoryEntry,
} from "../packages/memory/src/index.ts";
import { S2ExecutorAdapter } from "../packages/ports/src/executor/index.ts";
import type { ExecutorStepRequest } from "../packages/ports/src/executor/types.ts";
import { createModelPort } from "../packages/ports/src/model/index.ts";
import { PreSendSecretScanner } from "../packages/secrets/src/index.ts";
import {
  buildTurnExternalActiveConstraints,
  collectSpaceActiveBlockers,
} from "../apps/daemon/src/s2/active-blockers.ts";
import type { ActiveWorkState } from "../apps/daemon/src/s2/active-work-store.ts";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

type StepRequestWithTail = ExecutorStepRequest & { externalActiveConstraintsBlock?: string };

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSpaceCap(kernel: Microkernel, spaceId: string, compartmentId: string) {
  const now = kernel.clock.bootNowMs();
  const target = `space:${spaceId}`;
  return {
    id: `cap_w2a_${Math.random().toString(36).slice(2, 8)}`,
    issuer: "test", subject: "brain", compartment: compartmentId,
    allowedActions: [
      { right: "ReadPlain" as const, target, purpose: "*", worldScope: "real" as const },
      { right: "Propose" as const, target, purpose: "*", worldScope: "real" as const },
      { right: "Commit" as const, target, purpose: "*", worldScope: "real" as const },
    ],
    issuedEpoch: kernel.getAuthorityEpoch(),
    execExpiresBootMs: now + 600_000, kekExpiresBootMs: now + 600_000,
    worldScope: "real" as const, maxDisclosureBits: 0,
  };
}

function createReadBackend(overrides: Partial<S2ToolBackend> = {}): S2ToolBackend {
  return {
    docCatalog: async () => ({ files: [], notes: [] }),
    docReadWindow: async (args) => ({
      target: args.path ?? args.noteId ?? "doc.md", existed: true, sha256: "a".repeat(64),
      content: `content(${args.path ?? "doc"}): ${"segment_data ".repeat(260)}`,
    }),
    docSearch: async () => ({ hits: [] }),
    sandboxCompute: async () => ({ ok: true, stdout: "ok", stderr: "", exitCode: 0 }),
    notePatchBlocks: async () => ({ ok: true }),
    filesPatchBatch: async () => ({ status: "committed", batchId: "b_1", summary: "ok" }),
    verifyRecipe: async () => ({ ok: true }),
    requestConfirmation: async () => ({ suspended: true, fiberId: "fib_1", summary: "confirm" }),
    ...overrides,
  };
}

function makeMemoryEntry(
  overrides: Partial<ProjectedMemoryEntry> & Pick<ProjectedMemoryEntry, "id" | "spaceId" | "compartmentId" | "title" | "content">,
): ProjectedMemoryEntry {
  const now = overrides.recordedAtMs ?? 1_770_000_000_000;
  return {
    lineageId: `lin_${overrides.id}`, revision: 1, isHead: true, scope: "space", layer: "L0",
    validFromMs: now - 86_400_000, validToMs: null, expiresAtMs: null, recordedAtMs: now - 86_400_000,
    supersededAtMs: null, provenance: "stated", worldScope: "real", evidenceQuote: overrides.title,
    confidence: 0.95, pinned: false, decayScore: 1, lifecycleState: "active", archivedAtMs: null,
    tags: [], truthVerified: true, ...overrides,
  };
}

function assertStrictToolPairing(history: readonly S2HistoryMessage[], label: string): void {
  let pendingCallIds = new Set<string>();
  for (let i = 0; i < history.length; i += 1) {
    const m = history[i]!;
    if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
      pendingCallIds = new Set(m.toolCalls.map((tc) => tc.id));
    } else if (m.role === "toolResult") {
      assert.ok(m.toolCallId && pendingCallIds.has(m.toolCallId), `${label}: orphan toolResult '${m.toolCallId}' at ${i}`);
      pendingCallIds.delete(m.toolCallId);
    } else if (m.role === "user") {
      assert.equal(pendingCallIds.size, 0, `${label}: unmatched toolCalls before user message at ${i}`);
      pendingCallIds = new Set();
    }
  }
  assert.equal(pendingCallIds.size, 0, `${label}: trailing unmatched toolCalls`);
}

test("W2A-1: Hysteresis soft-line thresholds (200k & 1M), schema fail-closed, cross-tier clamp, rollback, & history prompts", () => {
  const diskPolicy = S2SoftHarnessPolicySchema.parse(
    JSON.parse(fs.readFileSync(path.join(ROOT, "config/s2/harness-policy.json"), "utf8")) as unknown,
  );
  assert.equal(diskPolicy.compaction.softCompactionRatio, 0.65);
  assert.equal(diskPolicy.compaction.hysteresisTargetRatio, 0.35);
  assert.equal(diskPolicy.compaction.externalConstraintsMaxTokens, 500);

  const emptyParsed = S2SoftHarnessPolicySchema.parse({});
  assert.equal(emptyParsed.compaction.softCompactionRatio, undefined);
  assert.equal(emptyParsed.compaction.hysteresisTargetRatio, undefined);
  assert.equal(emptyParsed.compaction.externalConstraintsMaxTokens, undefined);

  // Fail-closed schema validation when hysteresisTargetRatio >= softCompactionRatio
  assert.throws(
    () => S2SoftHarnessPolicySchema.parse({ compaction: { softCompactionRatio: 0.45, hysteresisTargetRatio: 0.45 } }),
    /hysteresisTargetRatio.*must be < softCompactionRatio/,
  );
  assert.throws(
    () => S2SoftCompactionPolicySchema.parse({ softCompactionRatio: 0.45, hysteresisTargetRatio: 0.52 }),
    /hysteresisTargetRatio.*must be < softCompactionRatio/,
  );
  assert.throws(
    () => S2SoftHarnessPolicyOverrideSchema.parse({ compaction: { softCompactionRatio: 0.42, hysteresisTargetRatio: 0.5 } }),
    /hysteresisTargetRatio.*must be < compaction\.softCompactionRatio/,
  );
  assert.throws(
    () => mergeS2HarnessPolicy(diskPolicy, { compaction: { softCompactionRatio: 0.42 } }, { compaction: { hysteresisTargetRatio: 0.48 } }),
    /hysteresisTargetRatio.*must be < softCompactionRatio/,
  );

  // Cross-tier safe clamping in resolveScopedS2Policy avoids runtime 502 ZodError
  const clamped = resolveScopedS2Policy(diskPolicy, {
    spaceOverride: { compaction: { softCompactionRatio: 0.44 } },
    requestOverride: { compaction: { hysteresisTargetRatio: 0.52 } },
  });
  assert.equal(clamped.compaction.softCompactionRatio, 0.44);
  assert.ok(
    clamped.compaction.hysteresisTargetRatio !== undefined &&
      clamped.compaction.hysteresisTargetRatio < 0.44 &&
      clamped.compaction.hysteresisTargetRatio >= 0.15,
  );

  // 200k window: triggers at 65% (130k), NOT legacy 91.8% (183,616), targets <= 35% (70k)
  const plan200kBelow = computeHysteresisCompactionPlan({
    contextWindow: 200_000, basePromptTokens: 4_000, currentHistoryTokens: 125_000, policy: diskPolicy,
  });
  assert.equal(plan200kBelow.mode, "hysteresis");
  assert.equal(plan200kBelow.legacyThresholdTokens, 183_616);
  assert.equal(plan200kBelow.triggerThresholdTokens, 130_000);
  assert.equal(plan200kBelow.hysteresisTargetTotalTokens, 70_000);
  assert.equal(plan200kBelow.shouldCompact, false);

  const plan200kAbove = computeHysteresisCompactionPlan({
    contextWindow: 200_000, basePromptTokens: 4_000, currentHistoryTokens: 127_000, policy: diskPolicy,
  });
  assert.equal(plan200kAbove.shouldCompact, true);
  assert.ok(plan200kAbove.basePromptTokens + plan200kAbove.estimatedCheckpointTokens + plan200kAbove.keepRecentBudgetTokens <= 70_000);

  // 1M window: triggers at 65% (650k), NOT legacy 98.4% (983,616), targets <= 35% (350k)
  const plan1m = computeHysteresisCompactionPlan({
    contextWindow: 1_000_000, basePromptTokens: 5_000, currentHistoryTokens: 646_000, policy: diskPolicy,
  });
  assert.equal(plan1m.mode, "hysteresis");
  assert.equal(plan1m.legacyThresholdTokens, 983_616);
  assert.equal(plan1m.triggerThresholdTokens, 650_000);
  assert.equal(plan1m.hysteresisTargetTotalTokens, 350_000);
  assert.equal(plan1m.shouldCompact, true);

  // One-key rollback: removing softCompactionRatio seamlessly reverts to legacy thresholds
  const rollbackPolicy = S2SoftHarnessPolicySchema.parse({
    ...diskPolicy,
    compaction: { ...diskPolicy.compaction, softCompactionRatio: undefined, hysteresisTargetRatio: undefined },
  });
  const legacy200k = computeHysteresisCompactionPlan({
    contextWindow: 200_000, basePromptTokens: 4_000, currentHistoryTokens: 127_000, policy: rollbackPolicy,
  });
  assert.equal(legacy200k.mode, "legacy");
  assert.equal(legacy200k.triggerThresholdTokens, 183_616);
  assert.equal(legacy200k.shouldCompact, false);

  const legacy1m = computeHysteresisCompactionPlan({
    contextWindow: 1_000_000, basePromptTokens: 5_000, currentHistoryTokens: 646_000, policy: rollbackPolicy,
  });
  assert.equal(legacy1m.mode, "legacy");
  assert.equal(legacy1m.triggerThresholdTokens, 983_616);
  assert.equal(legacy1m.shouldCompact, false);

  // Compaction prompts & default bundle include doc_search(sources: ["history"]) + history_turn guidance
  const compMd = fs.readFileSync(path.join(ROOT, "config/s2/prompts/compaction.md"), "utf8");
  const compUpdMd = fs.readFileSync(path.join(ROOT, "config/s2/prompts/compaction-update.md"), "utf8");
  for (const text of [compMd, compUpdMd, DEFAULT_S2_PROMPT_BUNDLE.compaction.initialPrompt, DEFAULT_S2_PROMPT_BUNDLE.compaction.updatePrompt]) {
    assert.ok(text.includes('doc_search(sources: ["history"])'));
    assert.ok(text.includes('targetKind: "history_turn"'));
  }
});

test("W2A-2: Long-conversation stress test across >=3 consecutive L2 hysteresis compactions via real runS2ExecutionLoop", async () => {
  const dir = makeTempDir("silan-w2a-stress-");
  const kernel = new Microkernel({ dir });
  try {
    const policy = S2SoftHarnessPolicySchema.parse({
      schemaVersion: 1,
      loop: { maxToolSteps: 32, maxFollowUpTurns: 0 },
      folding: { chunkSteps: 16, softInlineTokenCeiling: 32_000, targetTokens: 16_000 },
      compaction: {
        enabled: true, reserveTokensRatio: 0.2, reserveTokensCap: 16_384,
        keepRecentTokensRatio: 0.25, keepRecentTokensCap: 20_000,
        maxOverflowRecoveryPerRun: 1, livelockRepeatThreshold: 2,
        softCompactionRatio: 0.65, hysteresisTargetRatio: 0.35, externalConstraintsMaxTokens: 500,
      },
    });

    const exceptionLine = "本期例外：3月样品订单免收加急费，下期恢复默认 15% 加急费率";
    const overturnLine = "翻案前提：若供应商交期超过 7 天，则推翻单源方案并重启备选询价";
    const hardRuleLine = "严禁未经本人确认直接发送对外报价单或合同定稿";

    const externalBlock = buildExternalActiveConstraintsTailBlock({
      currentPeriodExceptions: [exceptionLine],
      overturnConditions: [overturnLine],
      constraints: [hardRuleLine],
      activeBlockers: ["待确认：3月样品单价表尚缺财务复核"],
      maxTokens: 500,
    });
    assert.ok(externalBlock.length > 0 && estimateS2MixedTokens(externalBlock) <= 500);

    const contextWindow = 10_000;
    const basePromptTokens = 500;
    const totalToolSteps = 21;
    const observedStaticPrefixes: string[] = [];
    const observedPrefixBodies: string[][] = [];
    const observedStepOccupancies: number[] = [];
    const observedTailPresence: boolean[] = [];
    const observedCheckpointHints: string[] = [];
    const compactionEvents: string[] = [];

    const res = await runS2ExecutionLoop({
      runId: "run_w2a_3x_hysteresis",
      spaceId: "sp_w2a",
      compartmentId: "cmp_w2a",
      kernel,
      cap: makeSpaceCap(kernel, "sp_w2a", "cmp_w2a"),
      allowedRights: ["ReadPlain"],
      allowFileWrite: false,
      policy,
      externalActiveConstraintsBlock: externalBlock,
      initialHistory: [{ role: "user", content: "请逐份核对本季度 21 份采购与报价底稿并记录异常。" }],
      recovery: {
        contextWindow,
        estimatedBasePromptTokens: basePromptTokens,
        summarizeCompaction: async ({ userPrompt }) => {
          assert.ok(userPrompt.includes('doc_search(sources: ["history"])'));
          return [
            "1. Goal & User Constraints: 核对 21 份采购底稿，守住既有约束。",
            "2. Completed Progress & Verified Facts: 已按序读取前序底稿。",
            "3. Open Decisions & Remaining Next Steps: 继续核对剩余文件。",
            "4. Critical Working Context: 保留已读文件清单与证据索引。",
          ].join("\n");
        },
      },
      onLifecycleEvent: (ev) => {
        if (ev.type === "s2_status" && ev.kind === "compaction") compactionEvents.push(ev.detail);
      },
      backend: createReadBackend({
        docReadWindow: async (args) => ({
          target: args.path ?? "unknown.md", existed: true, sha256: "b".repeat(64),
          content: `FILE=${args.path} ` + "entry_payload_row_value ".repeat(110),
        }),
      }),
      callModel: async (stepInput) => {
        const staticJson = JSON.stringify(stepInput.initialSystemSections);
        observedStaticPrefixes.push(staticJson);
        assert.equal(staticJson.includes(S2_EXTERNAL_CONSTRAINTS_MARKER), false, "Static prefix MUST NEVER contain tail constraints");
        assert.equal(staticJson.includes("本期例外"), false);
        assertStrictToolPairing(stepInput.history, `step_${stepInput.stepIndex}`);

        const tailMsg = stepInput.history[stepInput.history.length - 1];
        observedTailPresence.push(Boolean(
          tailMsg?.role === "user" &&
            tailMsg.content.includes(S2_EXTERNAL_CONSTRAINTS_MARKER) &&
            tailMsg.content.includes(exceptionLine) &&
            tailMsg.content.includes("下期恢复") &&
            tailMsg.content.includes(overturnLine) &&
            tailMsg.content.includes(hardRuleLine),
        ));

        observedPrefixBodies.push(
          stepInput.history.slice(0, -1).map((m) =>
            JSON.stringify({ role: m.role, content: m.content, toolCalls: m.toolCalls, toolCallId: m.toolCallId }),
          ),
        );
        for (const m of stepInput.history) {
          if (m.role === "user" && m.content.includes(S2_CHECKPOINT_MARKER)) observedCheckpointHints.push(m.content);
        }
        const estStepTokens = basePromptTokens + stepInput.history.reduce((s, m) => s + Math.ceil(m.content.length / 4) + 8, 0);
        observedStepOccupancies.push(estStepTokens / contextWindow);

        if (stepInput.stepIndex < totalToolSteps) {
          const docName = `batch_doc_${String(stepInput.stepIndex).padStart(2, "0")}.md`;
          return {
            text: `Inspecting ${docName}: ` + "analysis_note ".repeat(90),
            thinking: "",
            stopReason: "toolUse",
            toolCalls: [{ id: `tc_w2a_${stepInput.stepIndex}`, name: "doc_read_window", arguments: { targetKind: "file", path: docName } }],
          };
        }
        return { text: "全部 21 份底稿核对完毕。", thinking: "", stopReason: "stop", toolCalls: [] };
      },
    });

    assert.equal(res.stopReason, "stop");
    assert.equal(res.trace.toolCalls.length, totalToolSteps);
    assert.ok(res.trace.toolCalls.every((tc) => tc.status === "ok"), "Every doc_read_window step MUST succeed");
    assert.ok((res.trace.l2CompactionsTriggered ?? 0) >= 3, `Expected >= 3 compactions, got ${res.trace.l2CompactionsTriggered}`);
    const diags = res.compactionDiagnostics ?? [];
    assert.equal(diags.length, res.trace.l2CompactionsTriggered);
    for (const d of diags) {
      assert.equal(d.mode, "hysteresis");
      assert.ok(d.occupancyBefore > 0.65, `Pre-compaction occupancy expected > 65%, got ${d.occupancyBefore}`);
      assert.ok(d.occupancyAfter <= 0.35, `Post-compaction occupancy expected <= 35%, got ${d.occupancyAfter}`);
      assert.equal(d.achievedHysteresisTarget, true);
    }

    const avgOccupancy = observedStepOccupancies.reduce((a, b) => a + b, 0) / observedStepOccupancies.length;
    assert.ok(avgOccupancy < 0.55, `Expected avg occupancy < 55%, got ${(avgOccupancy * 100).toFixed(1)}%`);
    assert.equal(new Set(observedStaticPrefixes).size, 1, "Static system prefix MUST remain 100% byte-identical");

    let prefixHits = 0;
    const transitions = observedPrefixBodies.length - 1;
    for (let i = 1; i < observedPrefixBodies.length; i += 1) {
      const prev = observedPrefixBodies[i - 1]!;
      const curr = observedPrefixBodies[i]!;
      if (curr.length >= prev.length && prev.every((s, idx) => curr[idx] === s)) prefixHits += 1;
    }
    const cacheHitRate = prefixHits / transitions;
    assert.ok(cacheHitRate >= 0.7, `Expected cache hit rate >= 70%, got ${(cacheHitRate * 100).toFixed(1)}%`);

    assert.equal(observedTailPresence.length, totalToolSteps + 1);
    assert.ok(observedTailPresence.every(Boolean), "Tail constraints MUST achieve 100% survival across all 3+ compactions");
    assert.equal(res.history.some((m) => m.content.includes(S2_EXTERNAL_CONSTRAINTS_MARKER)), false);
    assert.ok(observedCheckpointHints.length >= 3);
    for (const cp of observedCheckpointHints) {
      assert.ok(cp.includes('doc_search(sources: ["history"]'));
      assert.ok(cp.includes('targetKind: "history_turn"'));
    }
    assert.ok(compactionEvents.length >= 3 && compactionEvents.every((d) => d.includes("hysteresis")));
  } finally {
    kernel.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("W2A-3: Priority truncation <= 500t & S2ExecutorAdapter tail pass-through across L2 compaction + secret firewall", async () => {
  const exceptions = [
    "本期例外A：4月展会样册临时放宽印刷单价至 18 元，下期恢复 14 元上限",
    "本期例外B：华南仓本周暂按日结对账，下周一恢复周结",
  ];
  const overturns = [
    "翻案前提A：若客诉率超过 2%，立即推翻当前包装方案",
    "翻案前提B：若新渠道获客成本高于 85 元，重新评估投放预算",
  ];
  const bounded = buildExternalActiveConstraintsTailBlockWithStats({
    currentPeriodExceptions: exceptions,
    overturnConditions: overturns,
    constraints: Array.from({ length: 20 }, (_, i) => `长期硬约束#${i + 1}：所有对外发布文案必须经过事实核对并保留原始出处，禁止跳过复核环节。`),
    activeBlockers: Array.from({ length: 20 }, (_, i) => `活跃阻塞#${i + 1}：审批单 fib_${i + 1} 等待最终确认后才能继续执行下游交付动作。`),
    activeWorkLines: Array.from({ length: 15 }, (_, i) => `[note] draft_plan_${i + 1} (rev ${i + 2})`),
    maxTokens: 500,
  });
  assert.equal(bounded.truncated, true);
  assert.ok(bounded.estimatedTokens <= 500, `Hard cap 500 violated: ${bounded.estimatedTokens}`);
  assert.equal(bounded.includedCounts.currentPeriodExceptions, 2);
  assert.equal(bounded.includedCounts.overturnConditions, 2);
  assert.ok(bounded.includedCounts.constraints > 0);
  assert.equal(bounded.includedCounts.activeBlockers, 0);
  assert.equal(bounded.includedCounts.activeWorkLines, 0);
  for (const ex of exceptions) assert.ok(bounded.text.includes(ex));
  for (const ov of overturns) assert.ok(bounded.text.includes(ov));

  const dir = makeTempDir("silan-w2a-adapter-");
  const kernel = new Microkernel({ dir });
  try {
    const faux = fauxProvider({
      api: "openai-responses", provider: "faux-w2a",
      models: [{ id: "m-w2a", name: "m-w2a", contextWindow: 128_000, maxTokens: 4096, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 } }],
    });
    const models = createModels();
    models.setProvider(faux.provider);
    const modelPort = createModelPort({ models });
    const seenContexts: Context[] = [];
    faux.setResponses([
      (ctx) => { seenContexts.push(ctx); return fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "file", path: "quote.md" }, { id: "ad_0" })], { stopReason: "toolUse" }); },
      (ctx) => { seenContexts.push(ctx); return fauxAssistantMessage([], { stopReason: "error", errorMessage: "context_length_exceeded" }); },
      (ctx) => { seenContexts.push(ctx); return fauxAssistantMessage([fauxText("Adapter checkpoint summary.")]); },
      (ctx) => { seenContexts.push(ctx); return fauxAssistantMessage([fauxText("Adapter tail constraints survived compaction.")]); },
    ]);

    const adapter = new S2ExecutorAdapter({ modelPort, kernel, backendFactory: () => createReadBackend() });
    const tailBlock = buildExternalActiveConstraintsTailBlock({
      currentPeriodExceptions: [exceptions[0]!],
      overturnConditions: [overturns[0]!],
      maxTokens: 500,
    });
    const reqWithTail: StepRequestWithTail = {
      runId: "run_w2a_adapter_1", spaceId: "sp_ad", compartmentId: "cmp_ad", botId: null,
      provider: faux.provider.id, modelId: "m-w2a",
      staticSystemPrefix: DEFAULT_S2_PROMPT_BUNDLE.systemPreamble, dynamicContext: "Current space summary",
      prompt: "帮我检查报价单", allowedTools: ["doc_read_window"],
      capCeiling: { allowedRights: ["ReadPlain"], allowFileWrite: false, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: 2 },
      maxCostUsd: 2,
      s2Policy: S2SoftHarnessPolicySchema.parse({ compaction: { softCompactionRatio: 0.65, hysteresisTargetRatio: 0.35 } }),
      s2PromptBundle: DEFAULT_S2_PROMPT_BUNDLE,
      externalActiveConstraintsBlock: tailBlock,
      signal: new AbortController().signal,
    };

    const out = await adapter.executeStep(reqWithTail);
    assert.equal(out.text, "Adapter tail constraints survived compaction.");
    assert.equal(out.s2Trace?.l2CompactionsTriggered, 1);
    assert.equal(seenContexts.length, 4);

    // Step 0, Step 1, and post-compaction Step 2 (seenContexts[0,1,3]) keep static SystemMessage identical & tail constraints intact
    const sys0 = seenContexts[0]!.messages[0] as SystemMessage;
    const sysPost = seenContexts[3]!.messages[0] as SystemMessage;
    assert.equal(JSON.stringify(sys0.sections), JSON.stringify(sysPost.sections));
    assert.equal(JSON.stringify(sys0).includes("本期例外A"), false);
    for (const ctx of [seenContexts[0]!, seenContexts[1]!, seenContexts[3]!]) {
      const last = ctx.messages[ctx.messages.length - 1]!;
      assert.equal(last.role, "user");
      assert.ok(JSON.stringify(last.content).includes("本期例外A"));
      assert.ok(JSON.stringify(last.content).includes("翻案前提A"));
    }

    // Secret in externalActiveConstraintsBlock fails closed before provider dispatch
    const secretVal = "sk-proj-W2ASecretConstraintLeakTest998877665544";
    const scanner = new PreSendSecretScanner();
    scanner.setKnownSecrets([{ name: "test_secret", value: secretVal }]);
    const secretReq: StepRequestWithTail = {
      ...reqWithTail, runId: "run_w2a_secret_block", scanner,
      externalActiveConstraintsBlock: `Constraint: never expose ${secretVal}`,
    };
    await assert.rejects(() => adapter.executeStep(secretReq), /PreSendSecretBlocked/);
  } finally {
    kernel.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("W2A-4 (F-02.01): Deterministic activeBlockers -> SituationFrame (<= 1536 bytes) & buildTurnExternalActiveConstraints", () => {
  const nowMs = 1_770_000_000_000;
  const spaceId = "sp_shop_ops";
  const compartmentId = "cmp_shop_ops";

  const deliberations: Deliberation[] = [{
    id: "dlb_vendor", spaceId, question: "是否维持主供应商 A 独家供货", chosenOption: "维持主供应商 A 供货",
    rationale: "历史准时率高", rejectedOptions: [{ option: "切至备选 B", reason: "单价高 8%", revisitIf: "主供应商连续两次延期" }],
    assumptions: ["交期稳定在 5 天内"],
    flipConditions: [
      { id: "fc_delay", condition: "供应商 A 交期超过 7 天", triggered: true, triggeredAtMs: nowMs - 10_000, triggerEvidence: "最新批次已延迟至第 9 天" },
      { id: "fc_price", condition: "原材料单价上涨超过 12%", triggered: false },
    ],
    evidenceQuotes: ["第 9 天仍未发货"], status: "flipped", authorityEpoch: 2,
    createdAtMs: nowMs - 100_000, updatedAtMs: nowMs - 5_000,
  }];
  const commitments: Commitment[] = [
    { id: "cmt_overdue", spaceId, direction: "owed_by_me", posture: "drive", status: "in_progress", title: "交付春季新品报价单给李总", counterparty: "李总", dueAtMs: nowMs - 3_600_000, createdAtMs: nowMs - 86_400_000, updatedAtMs: nowMs - 10_000 },
    { id: "cmt_done", spaceId, direction: "owed_by_me", posture: "watch", status: "fulfilled", title: "已完成旧承诺", dueAtMs: nowMs - 7_200_000, createdAtMs: nowMs - 90_000_000, updatedAtMs: nowMs - 20_000 },
  ];
  const mandates: Mandate[] = [{
    id: "mnd_1", spaceId, title: "春季上新守则", statement: "先核对真实库存再对外报价",
    constraints: ["严禁向客户发送未核对库存的报价单"], status: "active", authorityEpoch: 2,
    createdAtMs: nowMs - 500_000, updatedAtMs: nowMs - 50_000,
  }];
  const planRuns: Pick<PlanRun, "id" | "spaceId" | "goal" | "status" | "updatedAtMs">[] = [
    { id: "pln_spring", spaceId, goal: "完成春季新品供应商切换与重算", status: "paused_epoch_flip", updatedAtMs: nowMs - 3_000 },
  ];
  const planSteps: Pick<PlanStep, "id" | "planRunId" | "spaceId" | "title" | "status" | "updatedAtMs">[] = [
    { id: "stp_recalc", planRunId: "pln_spring", spaceId, title: "重算运费与毛利表", status: "invalidated", updatedAtMs: nowMs - 2_000 },
  ];

  const activeBlockers = collectSpaceActiveBlockers({
    spaceId, nowMs, planRuns, planSteps, commitments, deliberations, mandates,
    suspendedFibers: [
      { fiberId: "fib_confirm_quote", spaceId, kind: "confirmation", status: "suspended", summary: "确认是否发送春季报价单给客户", updatedAtMs: nowMs - 1_000 },
      { fiberId: "fib_resumed_ignore", spaceId, kind: "confirmation", status: "resumed", summary: "已恢复不应出现", updatedAtMs: nowMs - 500 },
      { fiberId: "fib_other_space", spaceId: "sp_foreign", kind: "confirmation", status: "suspended", summary: "跨空间不应出现", updatedAtMs: nowMs - 100 },
    ],
    workspaceGrants: [
      { id: "gr_expired", spaceId, status: "active", canonicalMountRoot: "/Users/shop/spring-quotes", term: { kind: "finite", expiresAtMs: nowMs - 60_000 }, updatedAtMs: nowMs - 4_000 },
    ],
  });
  assert.ok(activeBlockers.length >= 4 && activeBlockers.length <= 6);
  assert.ok(activeBlockers.some((b) => b.includes("fib_confirm_quote")));
  assert.ok(activeBlockers.some((b) => b.includes("dlb_vendor")));
  assert.ok(activeBlockers.some((b) => b.includes("spring-quotes")));
  assert.ok(activeBlockers.some((b) => b.includes("cmt_overdue")));
  assert.equal(activeBlockers.some((b) => /fib_resumed_ignore|fib_other_space|cmt_done/.test(b)), false);

  const frame = buildSituationFrame({ spaceId, nowMs, mandates, commitments, deliberations, activeBlockers });
  const slot = renderSituationFrameDynamicSlot(frame);
  assert.ok(slot.jsonBytes <= SITUATION_FRAME_MAX_BYTES, `SituationFrame exceeded 1536 bytes: ${slot.jsonBytes}`);
  assert.ok(slot.dynamicTurnContext.includes("Blockers:"));
  assert.ok(slot.dynamicTurnContext.includes("fib_confirm_quote") && slot.dynamicTurnContext.includes("cmt_overdue"));

  const stressFrame = buildSituationFrame({
    spaceId, nowMs, mandates, commitments, deliberations,
    activeBlockers: Array.from({ length: 12 }, (_, i) => `超长中文阻塞项_${i}_` + "待核对明细与合同条款确认".repeat(15)),
  });
  assert.ok(renderSituationFrameDynamicSlot(stressFrame).jsonBytes <= SITUATION_FRAME_MAX_BYTES);

  const synthesis = createLivingSynthesis({
    spaceId, compartmentId, nowMs,
    sections: {
      goalAndJudgment: [{ text: "所有对外报价必须附带库存核对日期，绝不口头承诺交期", evidenceQuote: "老板原话", humanStated: true }],
      openTensions: [{ text: "本期例外：3月老客户试用单免运费，下期恢复标准运费阶梯", evidenceQuote: "3月会议纪要", humanStated: true }],
    },
  });
  const l0Entries: ProjectedMemoryEntry[] = [
    makeMemoryEntry({
      id: "mem_exc_active", spaceId, compartmentId, title: "3月运费本期例外",
      content: "本期例外：3月免收老客户首单运费，下期恢复 15 元/单。",
      validToMs: nowMs + 86_400_000, pinned: true, tags: ["exception"], recordedAtMs: nowMs,
    }),
    makeMemoryEntry({
      id: "mem_exc_expired", spaceId, compartmentId, title: "1月已过期例外",
      content: "本期例外：1月促销免税（已过期不应出现）",
      validToMs: nowMs - 500_000, tags: ["exception"], recordedAtMs: nowMs,
    }),
  ];
  const l1Items: L1CatalogItem[] = [{
    id: "mem_l1_overturn", lineageId: "lin_ov", revision: 1, scope: "space", spaceId, title: "定价翻案前提",
    line: "- [mem_l1_overturn] (space:sp_shop_ops) 定价翻案前提 — 翻案前提：若退货率高于 5%，重新评估阶梯折扣",
    estimatedTokens: 32,
  }];
  const activeWork: ActiveWorkState = {
    spaceId, conversationId: "conv_spring", compartmentId,
    currentGoal: "完成春季新品报价与库存核对",
    touchedTargets: [{ kind: "note", ref: "note_spring_quote", revision: 4 }],
    activeConstraints: ["禁止在草稿未确认前点击发送"],
    openQuestions: ["备选供应商 B 能否 4 天内到货"],
    lastExecutor: "s2", updatedAtMs: nowMs - 2_000,
  };

  const turnConstraints = buildTurnExternalActiveConstraints({
    spaceId, nowMs, synthesis, l0Entries, l1Items, mandates, deliberations, activeWork, activeBlockers, maxTokens: 500,
  });
  assert.ok(turnConstraints.text.length > 0 && turnConstraints.estimatedTokens <= 500);
  assert.ok(turnConstraints.categories.currentPeriodExceptions.some((s) => s.includes("下期恢复")));
  assert.equal(turnConstraints.text.includes("1月促销免税"), false);
  assert.ok(turnConstraints.categories.overturnConditions.some((s) => s.includes("供应商 A 交期超过 7 天")));
  assert.ok(turnConstraints.categories.overturnConditions.some((s) => s.includes("退货率高于 5%")));
  assert.ok(turnConstraints.categories.constraints.some((s) => s.includes("严禁向客户发送未核对库存")));
  assert.ok(turnConstraints.categories.constraints.some((s) => s.includes("禁止在草稿未确认前点击发送")));
  assert.ok(turnConstraints.text.includes("Current-Period Exceptions & Restoration:"));
  assert.ok(turnConstraints.text.includes("Overturn Premises:"));
});

test("W2A-5: L1 catalog & L0/L1 entries honor temporal:* structured signals without leaking tags/fields or misclassifying baselines", (t) => {
  const store = new MemoryProjectionStore();
  t.after(() => store.close());

  const spaceId = "sp_temporal_signals";
  const compartmentId = "cmp_temporal_signals";
  const startMs = Date.UTC(2027, 3, 10, 9, 0, 0);
  const validToEndMs = startMs + 4 * 3_600_000;
  const expiresEndMs = startMs + 2 * 3_600_000;

  // 1. Cue-word-free current-period exception whose temporal:* tag sits past the 3-tag line cap.
  const l1CueFreeExc = store.upsertEntry({
    spaceId,
    compartmentId,
    scope: "space",
    layer: "L1",
    title: "西门收货点",
    content: "周四上午由西门 3 号月台签收货物",
    evidenceQuote: "周四上午由西门 3 号月台签收货物",
    provenance: "stated",
    confidence: 0.92,
    validFromMs: startMs,
    validToMs: validToEndMs,
    recordedAtMs: startMs - 60_000,
    tags: ["ops", "logistics", "spring", "temporal:current_period_exception", "internal:audit_only"],
  });

  // 2. Cue-word-free current-period exception bounded by expiresAtMs.
  const l1ExpiresExc = store.upsertEntry({
    spaceId,
    compartmentId,
    scope: "space",
    layer: "L1",
    title: "场馆检票口",
    content: "从北侧 B2 通道核验入场",
    evidenceQuote: "从北侧 B2 通道核验入场",
    provenance: "stated",
    confidence: 0.9,
    validFromMs: startMs,
    expiresAtMs: expiresEndMs,
    recordedAtMs: startMs - 60_000,
    tags: ["venue", "entry", "day1", "temporal:current_period_exception"],
  });

  // 3. Counterexample: long-term baseline mentioning exception & overturn wording (also past 3-tag cap).
  store.upsertEntry({
    spaceId,
    compartmentId,
    scope: "space",
    layer: "L1",
    title: "常态用纸偏好",
    content: "平时封面用哑光纸；仅本次例外申请由印厂另行确认，下期恢复默认；若工艺调整则改排期",
    evidenceQuote: "平时封面用哑光纸",
    provenance: "stated",
    confidence: 0.95,
    validFromMs: startMs - 86_400_000,
    recordedAtMs: startMs - 86_400_000,
    tags: ["editorial", "paper", "q1", "temporal:long_term_preference", "preference:baseline"],
  });

  // 4. Counterexample: baseline where explicit temporal:* must override a loose legacy "temporary" tag.
  store.upsertEntry({
    spaceId,
    compartmentId,
    scope: "space",
    layer: "L1",
    title: "常态对账方式",
    content: "平时走月结流程，暂按常规对账节奏执行",
    evidenceQuote: "平时走月结流程",
    provenance: "stated",
    confidence: 0.9,
    validFromMs: startMs - 86_400_000,
    recordedAtMs: startMs - 86_400_000,
    tags: ["temporary", "temporal:long_term_preference"],
  });

  // 5. Counterexample: baseline carrying a standing prohibition alongside exception wording -> constraints only.
  store.upsertEntry({
    spaceId,
    compartmentId,
    scope: "space",
    layer: "L1",
    title: "审批红线基线",
    content: "平时严禁私自审批本期例外或临时放宽质检",
    evidenceQuote: "平时严禁私自审批本期例外或临时放宽质检",
    provenance: "stated",
    confidence: 0.95,
    validFromMs: startMs - 86_400_000,
    recordedAtMs: startMs - 86_400_000,
    tags: ["temporal:long_term_preference", "preference:baseline"],
  });

  // 6. Counterexample: time-bounded draft_status mentioning "有效期至" & "no reply yet".
  store.upsertEntry({
    spaceId,
    compartmentId,
    scope: "space",
    layer: "L1",
    title: "印厂回信草稿",
    content: "报价邮件仍是草稿，尚未发送，有效期至周五，no reply yet",
    evidenceQuote: "报价邮件仍是草稿，尚未发送",
    provenance: "stated",
    confidence: 0.85,
    validFromMs: startMs,
    validToMs: validToEndMs,
    recordedAtMs: startMs - 60_000,
    tags: ["temporal:draft_status", "status:draft_unsent"],
  });

  // 7. Counterexample: general_fact mentioning "有效期至" and "若…则改".
  store.upsertEntry({
    spaceId,
    compartmentId,
    scope: "space",
    layer: "L1",
    title: "主合约条款说明",
    content: "供应商主合约有效期至年底，若续约则改阶梯折扣",
    evidenceQuote: "供应商主合约有效期至年底",
    provenance: "stated",
    confidence: 0.88,
    validFromMs: startMs - 86_400_000,
    recordedAtMs: startMs - 86_400_000,
    tags: ["temporal:general_fact"],
  });

  // 8. Legacy untagged L1 record still works via natural-language fallback.
  store.upsertEntry({
    spaceId,
    compartmentId,
    scope: "space",
    layer: "L1",
    title: "旧记录卸货口",
    content: "仅本次改走南门卸货",
    evidenceQuote: "仅本次改走南门卸货",
    provenance: "stated",
    confidence: 0.85,
    validFromMs: startMs,
    validToMs: validToEndMs,
    recordedAtMs: startMs - 60_000,
    tags: [],
  });

  // Drive L1 via real MemoryProjectionStore.assembleL1 across exact [validFromMs, validToMs / expiresAtMs) edges.
  const assembleAndBuild = (nowMs: number) => {
    const l1 = store.assembleL1(128_000, { actorId: "human:tester", spaceId, asOfMs: nowMs });
    const constraints = buildTurnExternalActiveConstraints({ spaceId, nowMs, l1Items: l1.items });
    return { l1, constraints };
  };

  const validToEdges = [startMs - 1, startMs, validToEndMs - 1, validToEndMs].map((t) =>
    assembleAndBuild(t).constraints.categories.currentPeriodExceptions.some((s) => s.includes("西门 3 号月台")),
  );
  assert.deepStrictEqual(validToEdges, [false, true, true, false]);

  const expiresEdges = [startMs - 1, startMs, expiresEndMs - 1, expiresEndMs].map((t) =>
    assembleAndBuild(t).constraints.categories.currentPeriodExceptions.some((s) => s.includes("北侧 B2 通道")),
  );
  assert.deepStrictEqual(expiresEdges, [false, true, true, false]);

  // Verify pre-assembled l1.items also enforces start/end boundaries when evaluated against a shifted nowMs.
  const { l1: activeL1, constraints: activeConstraints } = assembleAndBuild(startMs);
  assert.deepStrictEqual(
    [startMs - 1, startMs, validToEndMs - 1, validToEndMs].map((t) =>
      buildTurnExternalActiveConstraints({ spaceId, nowMs: t, l1Items: activeL1.items })
        .categories.currentPeriodExceptions.some((s) => s.includes("西门 3 号月台")),
    ),
    [false, true, true, false],
  );
  assert.deepStrictEqual(
    [startMs - 1, startMs, expiresEndMs - 1, expiresEndMs].map((t) =>
      buildTurnExternalActiveConstraints({ spaceId, nowMs: t, l1Items: activeL1.items })
        .categories.currentPeriodExceptions.some((s) => s.includes("北侧 B2 通道")),
    ),
    [false, true, true, false],
  );

  // Verify counterexamples never get misclassified as exceptions or overturn premises.
  assert.ok(activeL1.items.some((i) => i.title === "常态用纸偏好"));
  assert.ok(activeL1.items.some((i) => i.title === "常态对账方式"));
  assert.ok(activeL1.items.some((i) => i.title === "印厂回信草稿"));
  assert.ok(activeL1.items.some((i) => i.title === "主合约条款说明"));

  for (const excluded of ["常态用纸偏好", "常态对账方式", "审批红线基线", "印厂回信草稿", "主合约条款说明"]) {
    assert.equal(
      activeConstraints.categories.currentPeriodExceptions.some((s) => s.includes(excluded)),
      false,
      `Classified non-exception '${excluded}' must not enter currentPeriodExceptions`,
    );
    assert.equal(
      activeConstraints.categories.overturnConditions.some((s) => s.includes(excluded)),
      false,
      `Classified non-overturn '${excluded}' must not enter overturnConditions`,
    );
  }
  assert.equal(activeConstraints.categories.constraints.some((s) => s.includes("印厂回信草稿")), false);
  assert.equal(activeConstraints.categories.constraints.some((s) => s.includes("主合约条款说明")), false);
  assert.equal(activeConstraints.categories.constraints.some((s) => s.includes("常态用纸偏好")), false);
  assert.equal(activeConstraints.categories.constraints.some((s) => s.includes("常态对账方式")), false);
  assert.ok(activeConstraints.categories.constraints.some((s) => s.includes("审批红线基线")));
  assert.ok(activeConstraints.categories.currentPeriodExceptions.some((s) => s.includes("南门卸货")));

  // Verify zero leakage into HTTP/JSON contract, model text, or token budgets.
  const expectedKeys = ["id", "lineageId", "revision", "scope", "spaceId", "title", "line", "estimatedTokens"];
  for (const item of activeL1.items) {
    assert.deepStrictEqual(Object.keys(item), expectedKeys);
    assert.deepStrictEqual(Object.getOwnPropertyNames(item), expectedKeys);
    const plain = {
      id: item.id,
      lineageId: item.lineageId,
      revision: item.revision,
      scope: item.scope,
      spaceId: item.spaceId,
      title: item.title,
      line: item.line,
      estimatedTokens: item.estimatedTokens,
    };
    assert.deepStrictEqual(item, plain);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(item)), plain);
    assert.equal(item.estimatedTokens, estimateMemoryTokens(item.line));
  }
  assert.equal(activeL1.usedTokens, estimateMemoryTokens(activeL1.text));
  const cueFreeWireJson = JSON.stringify(activeL1.items.find((i) => i.id === l1CueFreeExc.id));
  assert.equal(cueFreeWireJson.includes("temporal:current_period_exception"), false);
  assert.equal(cueFreeWireJson.includes("internal:audit_only"), false);
  assert.equal(cueFreeWireJson.includes("temporalScope"), false);
  assert.equal(cueFreeWireJson.includes("validFromMs"), false);
  assert.equal(activeL1.text.includes("internal:audit_only"), false);
  assert.equal(activeL1.text.includes("temporal:current_period_exception"), false);
  assert.equal(activeConstraints.text.includes("internal:audit_only"), false);
  assert.equal(activeConstraints.text.includes("temporal:current_period_exception"), false);
  assert.ok(activeL1.items.some((i) => i.id === l1ExpiresExc.id));

  // Verify l0Entries and l1Entries recognize temporal:* signals & enforce [validFromMs, min(validToMs, expiresAtMs)).
  const l0CueFreeExc = makeMemoryEntry({
    id: "mem_l0_struct_exc",
    spaceId,
    compartmentId,
    layer: "L0",
    title: "L0 签收窗",
    content: "改为东区 5 号窗口签收",
    validFromMs: startMs,
    validToMs: validToEndMs,
    tags: ["temporal:current_period_exception"],
    recordedAtMs: startMs - 60_000,
  });
  const l0BaselineTrap = makeMemoryEntry({
    id: "mem_l0_baseline_trap",
    spaceId,
    compartmentId,
    layer: "L0",
    title: "L0 常态偏好",
    content: "平时用纸质回单，仅本次例外另行登记，下期恢复默认",
    validFromMs: startMs - 86_400_000,
    tags: ["temporal:long_term_preference", "preference:baseline"],
    recordedAtMs: startMs - 86_400_000,
  });
  const l1EntryCueFreeExc = makeMemoryEntry({
    id: "mem_l1_struct_exc",
    spaceId,
    compartmentId,
    layer: "L1",
    title: "L1 交接点",
    content: "交接点在南楼 204 室",
    validFromMs: startMs,
    expiresAtMs: expiresEndMs,
    tags: ["ops", "temporal:current_period_exception"],
    recordedAtMs: startMs - 60_000,
  });
  const l1EntryBaselineTrap = makeMemoryEntry({
    id: "mem_l1_baseline_trap",
    spaceId,
    compartmentId,
    layer: "L1",
    title: "L1 常态基线",
    content: "日常按标准报价，有效期至年底，临时改用方案须先走评审",
    validFromMs: startMs - 86_400_000,
    tags: ["temporal:long_term_preference"],
    recordedAtMs: startMs - 86_400_000,
  });

  assert.deepStrictEqual(
    [startMs - 1, startMs, validToEndMs - 1, validToEndMs].map((t) =>
      buildTurnExternalActiveConstraints({ spaceId, nowMs: t, l0Entries: [l0CueFreeExc, l0BaselineTrap] })
        .categories.currentPeriodExceptions.some((s) => s.includes("东区 5 号窗口")),
    ),
    [false, true, true, false],
  );
  assert.deepStrictEqual(
    [startMs - 1, startMs, expiresEndMs - 1, expiresEndMs].map((t) =>
      buildTurnExternalActiveConstraints({ spaceId, nowMs: t, l1Entries: [l1EntryCueFreeExc, l1EntryBaselineTrap] })
        .categories.currentPeriodExceptions.some((s) => s.includes("南楼 204 室")),
    ),
    [false, true, true, false],
  );

  const entriesRes = buildTurnExternalActiveConstraints({
    spaceId,
    nowMs: startMs,
    l0Entries: [l0CueFreeExc, l0BaselineTrap],
    l1Entries: [l1EntryCueFreeExc, l1EntryBaselineTrap],
  });
  assert.equal(entriesRes.categories.currentPeriodExceptions.some((s) => s.includes("L0 常态偏好")), false);
  assert.equal(entriesRes.categories.currentPeriodExceptions.some((s) => s.includes("L1 常态基线")), false);
  assert.equal(entriesRes.categories.overturnConditions.length, 0);
});

test("W2A-6: LivingSynthesis humanStated preserves edit protection & body text without promoting ordinary logs into tail Standing Constraints", () => {
  const nowMs = Date.UTC(2027, 4, 1, 10, 0, 0);
  const spaceId = "sp_syn_author_vs_constraint";
  const compartmentId = "cmp_syn_author_vs_constraint";

  const progressLogs = Array.from({ length: 8 }, (_, i) => ({
    id: `ln_gap_log_${i + 1}`,
    text: `第 ${i + 1} 轮进度记录：已核对华东仓第 ${i + 1} 批样本对账表与出库统计，待补齐华南仓回执。`,
    evidenceQuote: `第 ${i + 1} 轮巡检记录`,
    humanStated: true,
  }));

  const synthesis = createLivingSynthesis({
    spaceId,
    compartmentId,
    nowMs,
    sections: {
      goalAndJudgment: [
        { text: "本周完成春季目录定稿与排期同步", evidenceQuote: "周会纪要", humanStated: true },
        { text: "所有对外报价必须附带库存核对日期，绝不口头承诺交期", evidenceQuote: "老板原话", humanStated: true },
      ],
      verifiedFacts: [
        { text: "Q1 累计发货 420 单，平均履约周期 4.2 天", evidenceQuote: "统计报表", humanStated: true },
      ],
      openTensions: [
        { text: "本期例外：5 月老客户首单免运费，下期恢复标准阶梯运费", evidenceQuote: "5月政策", humanStated: true },
      ],
      rejectedOptions: [
        { text: "翻案前提：若退货率高于 5%，重新评估包装方案", evidenceQuote: "复盘纪要", humanStated: true },
      ],
      blockersAndNextStep: [
        { text: "等待印厂确认打样纸张到货日期", evidenceQuote: "印厂邮件", humanStated: true },
      ],
      knownGaps: [
        ...progressLogs,
        { text: "严禁在未收到华南仓回执前对外确认最终运费", evidenceQuote: "风控提醒", humanStated: true },
      ],
    },
  });

  // 1. Dynamic context body (`buildResumeContext`) still carries all ordinary humanStated text verbatim.
  const resume = buildResumeContext({ synthesis, l0Text: "" });
  assert.ok(resume.text.includes("第 1 轮进度记录：已核对华东仓第 1 批样本对账表"));
  assert.ok(resume.text.includes("第 8 轮进度记录：已核对华东仓第 8 批样本对账表"));
  assert.ok(resume.text.includes("Q1 累计发货 420 单"));
  assert.ok(resume.text.includes("本周完成春季目录定稿与排期同步"));
  assert.ok(resume.text.includes("[userStated]"));

  // 2. `humanStated` anti-mutation protection in `reviseSynthesis` remains fully intact.
  const firstLog = synthesis.knownGaps[0]!;
  assert.throws(
    () =>
      reviseSynthesis(synthesis, {
        expectedBaseRevision: synthesis.revision,
        operations: [{ op: "retire", section: "knownGaps", lineId: firstLog.id, expectedLineHash: firstLog.lineHash }],
      }),
    SynthesisProtectedLineError,
  );
  assert.throws(
    () =>
      reviseSynthesis(synthesis, {
        expectedBaseRevision: synthesis.revision,
        operations: [
          {
            op: "update",
            section: "knownGaps",
            lineId: firstLog.id,
            expectedLineHash: firstLog.lineHash,
            text: "已改写进度记录",
          },
        ],
      }),
    SynthesisProtectedLineError,
  );

  // 3. Tail active constraints keep real constraints/exceptions/overturns/blockers and exclude ordinary humanStated notes.
  const tail = buildTurnExternalActiveConstraints({
    spaceId,
    nowMs,
    synthesis,
    mandates: [
      {
        id: "mnd_pricing",
        spaceId,
        title: "报价守则",
        statement: "按真实库存出具报价",
        constraints: ["报价单统一列明含税单价与有效期"],
        status: "active",
        authorityEpoch: 1,
        createdAtMs: nowMs - 10_000,
        updatedAtMs: nowMs - 5_000,
      },
    ],
    maxTokens: 260,
  });

  // Ordinary humanStated notes never pollute Standing Constraints or squeeze out tail budget.
  for (const ordinary of ["进度记录", "Q1 累计发货 420 单", "本周完成春季目录定稿"]) {
    assert.equal(tail.text.includes(ordinary), false, `Ordinary note '${ordinary}' must not pollute tail block`);
    assert.equal(tail.categories.constraints.some((s) => s.includes(ordinary)), false);
  }
  assert.equal(tail.categories.constraints.some((s) => s.includes("等待印厂确认打样")), false);
  assert.ok(tail.categories.activeBlockers.some((s) => s.includes("等待印厂确认打样")));
  assert.equal(tail.truncated, false, "Without ordinary-log pollution, real tail items must fit cleanly without truncation");

  // Genuine constraints, valid exceptions, and overturn premises remain intact in the tail block.
  assert.ok(tail.categories.currentPeriodExceptions.some((s) => s.includes("5 月老客户首单免运费")));
  assert.ok(tail.categories.overturnConditions.some((s) => s.includes("退货率高于 5%")));
  assert.ok(tail.categories.constraints.some((s) => s.includes("绝不口头承诺交期")));
  assert.ok(tail.categories.constraints.some((s) => s.includes("严禁在未收到华南仓回执前对外确认最终运费")));
  assert.ok(tail.categories.constraints.some((s) => s.includes("报价单统一列明含税单价与有效期")));
  assert.ok(tail.text.includes("绝不口头承诺交期"));
  assert.ok(tail.text.includes("严禁在未收到华南仓回执前对外确认最终运费"));
  assert.ok(tail.text.includes("报价单统一列明含税单价与有效期"));
  assert.ok(tail.text.includes("等待印厂确认打样"));
});
