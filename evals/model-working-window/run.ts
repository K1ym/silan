import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  createAssistantMessageEventStream,
  createModels,
  createProvider,
  type Api,
  type AssistantMessage,
  type Context,
  type Model,
} from "@earendil-works/pi-ai";
import {
  DEFAULT_S2_PROMPT_BUNDLE,
  type S2ToolBackend,
} from "../../packages/cognition/src/index.ts";
import { S2SoftHarnessPolicySchema } from "../../packages/contracts/src/index.ts";
import { Microkernel } from "../../packages/kernel/src/index.ts";
import { S2ExecutorAdapter } from "../../packages/ports/src/executor/index.ts";
import {
  createModelPort,
  selectWorkingWindowFromMeasurements,
  type MeasuredWorkingWindowRecord,
  type ModelTurnMessage,
  type WorkingWindowEvalPoint,
  type WorkingWindowSelectionDecision,
} from "../../packages/ports/src/model/index.ts";

export const WORKING_WINDOW_EVAL_SUITE_ID = "s2-working-window-tradeoff-v1";

interface SyntheticWorkingWindowTask {
  readonly id: string;
  readonly earlyToken: string;
  readonly recentToken: string;
  readonly activeConstraint: string;
  readonly workspaceFile: string;
  readonly workspaceFact: string;
  readonly historyTurnCount: number;
  readonly charsPerTurn: number;
}

const SYNTHETIC_TASKS: readonly SyntheticWorkingWindowTask[] = Object.freeze([
  {
    id: "task_1_constraint_and_evidence_audit",
    earlyToken: "DECISION_EARLY_ALPHA_912",
    recentToken: "DECISION_RECENT_BETA_407",
    activeConstraint: "CONSTRAINT_EXEMPT_CURRENT_BATCH_ONLY",
    workspaceFile: "brief.md",
    workspaceFact: "VERIFIED_FIGURE_8824",
    historyTurnCount: 14,
    charsPerTurn: 2_600,
  },
  {
    id: "task_2_revision_and_ledger_trace",
    earlyToken: "BASELINE_SPEC_K19",
    recentToken: "REVISION_SPEC_K44",
    activeConstraint: "CONSTRAINT_KEEP_LOCAL_DRAFT_ONLY",
    workspaceFile: "ledger.md",
    workspaceFact: "NET_TOTAL_34190",
    historyTurnCount: 14,
    charsPerTurn: 2_600,
  },
]);

export const WORKING_WINDOW_EVAL_SUITE_SHA256 = crypto
  .createHash("sha256")
  .update(JSON.stringify({ suiteId: WORKING_WINDOW_EVAL_SUITE_ID, tasks: SYNTHETIC_TASKS }), "utf8")
  .digest("hex");

function makeEvalS2Policy() {
  return S2SoftHarnessPolicySchema.parse({
    schemaVersion: 1,
    loop: { maxToolSteps: 4, maxFollowUpTurns: 0 },
    folding: { chunkSteps: 8, softInlineTokenCeiling: 32_000, targetTokens: 16_000 },
    compaction: {
      enabled: true,
      reserveTokensRatio: 0.2,
      reserveTokensCap: 8_192,
      keepRecentTokensRatio: 0.25,
      keepRecentTokensCap: 16_000,
      maxOverflowRecoveryPerRun: 1,
      livelockRepeatThreshold: 2,
      softCompactionRatio: 0.65,
      hysteresisTargetRatio: 0.35,
    },
    retry: {
      enabled: true,
      maxRetries: 1,
      baseDelayMs: 100,
      maxDelayMs: 200,
      jitterRatio: 0,
    },
  });
}

function buildSyntheticHistory(task: SyntheticWorkingWindowTask): ModelTurnMessage[] {
  const history: ModelTurnMessage[] = [];
  for (let i = 0; i < task.historyTurnCount; i += 1) {
    const marker =
      i === 0
        ? `Early baseline record: ${task.earlyToken}. `
        : i === task.historyTurnCount - 1
          ? `Latest confirmed update: ${task.recentToken}. `
          : `Intermediate working record #${i}. `;
    const filler = `context_segment_${i}_synthetic_neutral_notes `.repeat(
      Math.max(1, Math.floor(task.charsPerTurn / 44)),
    );
    history.push({
      role: "user",
      content: `${marker}${filler}`,
      timestampMs: 1_767_000_000_000 + i * 2_000,
    });
    history.push({
      role: "assistant",
      content: `Acknowledged turn #${i}. ${filler.slice(0, Math.floor(filler.length / 2))}`,
      timestampMs: 1_767_000_001_000 + i * 2_000,
    });
  }
  return history;
}

function makeSyntheticBackend(task: SyntheticWorkingWindowTask): S2ToolBackend {
  return {
    docCatalog: async () => ({ files: [task.workspaceFile], notes: [] }),
    docReadWindow: async (args) => ({
      target: args.path ?? task.workspaceFile,
      existed: true,
      sha256: "b".repeat(64),
      content: `${task.workspaceFile}: ${task.workspaceFact}`,
    }),
    docSearch: async () => ({ hits: [] }),
    sandboxCompute: async () => ({ ok: true, stdout: "ok", stderr: "", exitCode: 0 }),
    notePatchBlocks: async () => ({ ok: true }),
    filesPatchBatch: async () => ({ status: "committed", batchId: "b_eval", summary: "ok" }),
    verifyRecipe: async () => ({ ok: true }),
    requestConfirmation: async () => ({ suspended: true, fiberId: "fib_eval", summary: "confirm" }),
  };
}

function createEvalControlledProvider(params: {
  readonly providerId: string;
  readonly model: Model<Api>;
  readonly pricingKnown: boolean;
  readonly onTurnTickMs: (ms: number) => void;
}) {
  let activeTask: SyntheticWorkingWindowTask = SYNTHETIC_TASKS[0]!;
  let activeCandidateWindow = 16_384;
  let stepCounter = 0;

  const computeEffectiveRates = (inputTokens: number) => {
    let inputRate = params.model.cost.input;
    let outputRate = params.model.cost.output;
    for (const tier of params.model.cost.tiers ?? []) {
      if (inputTokens > tier.inputTokensAbove) {
        inputRate = tier.input;
        outputRate = tier.output;
      }
    }
    return { inputRate, outputRate };
  };

  const emit = (model: Model<Api>, ctx: Context) => {
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      const serialized = JSON.stringify(ctx.messages);
      const isCompactionCall = ctx.messages[0]?.role !== "system" && (!ctx.tools || ctx.tools.length === 0);
      // Realistic deterministic token accounting from wire length; simulate realistic large-window ballast when > 32k.
      const wireTokens = Math.max(120, Math.ceil(serialized.length / 3.4));
      const reportedInputTokens =
        !isCompactionCall && activeCandidateWindow >= 64_000
          ? Math.max(wireTokens, 36_000)
          : wireTokens;
      const reportedOutputTokens = isCompactionCall ? 140 : 120;

      // Deterministic synthetic latency model: base + linear prefill latency + compaction overhead.
      const syntheticLatencyMs = Math.round(
        45 + reportedInputTokens * 0.008 + (isCompactionCall ? 90 : 0),
      );
      params.onTurnTickMs(syntheticLatencyMs);

      const { inputRate, outputRate } = computeEffectiveRates(reportedInputTokens);
      const inputCost = params.pricingKnown ? (reportedInputTokens * inputRate) / 1_000_000 : 0;
      const outputCost = params.pricingKnown ? (reportedOutputTokens * outputRate) / 1_000_000 : 0;
      const totalCost = inputCost + outputCost;

      let replyText: string;
      let content: AssistantMessage["content"];
      let stopReason: AssistantMessage["stopReason"] = "stop";

      if (isCompactionCall) {
        // Compaction summary retains recent update & active constraint, dropping older verbatim earlyToken.
        replyText = `Compacted summary retaining ${activeTask.recentToken} and ${activeTask.activeConstraint}.`;
        content = [{ type: "text", text: replyText }];
      } else if (stepCounter === 0) {
        stepCounter += 1;
        stopReason = "toolUse";
        content = [
          {
            type: "toolCall",
            id: `tc_eval_${activeTask.id}`,
            name: "doc_read_window",
            arguments: { targetKind: "file", path: activeTask.workspaceFile },
          },
        ];
      } else {
        // Model can ONLY report tokens that actually arrived in the real wire Context!
        const observed: string[] = [];
        if (serialized.includes(activeTask.earlyToken)) observed.push(activeTask.earlyToken);
        if (serialized.includes(activeTask.recentToken)) observed.push(activeTask.recentToken);
        if (serialized.includes(activeTask.activeConstraint)) observed.push(activeTask.activeConstraint);
        if (serialized.includes(activeTask.workspaceFact)) observed.push(activeTask.workspaceFact);
        replyText = `Observed facts: ${observed.join(", ")}`;
        content = [{ type: "text", text: replyText }];
      }

      const msg: AssistantMessage = {
        role: "assistant",
        content,
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: {
          input: reportedInputTokens,
          output: reportedOutputTokens,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: reportedInputTokens + reportedOutputTokens,
          cost: {
            input: inputCost,
            output: outputCost,
            cacheRead: 0,
            cacheWrite: 0,
            total: totalCost,
          },
        },
        stopReason,
        timestamp: Date.now(),
      };
      stream.push({ type: "start", partial: msg });
      stream.push({ type: "done", reason: stopReason, message: msg });
      stream.end(msg);
    });
    return stream;
  };

  const provider = createProvider({
    id: params.providerId,
    auth: { apiKey: { name: "EvalTest", resolve: async () => ({ auth: {} }) } },
    models: [params.model],
    api: { stream: emit, streamSimple: emit },
  });

  return {
    provider,
    prepareTask(task: SyntheticWorkingWindowTask, candidateWindow: number) {
      activeTask = task;
      activeCandidateWindow = candidateWindow;
      stepCounter = 0;
    },
  };
}

function medianNumber(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const raw = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return Number(raw.toFixed(2));
}

async function runProfileSweep(params: {
  readonly providerId: string;
  readonly model: Model<Api>;
  readonly pricingKnown: boolean;
  readonly candidateWindows: readonly number[];
  readonly isCustomGateway?: boolean;
  readonly gatewayBaseUrl?: string;
}): Promise<{
  readonly record: MeasuredWorkingWindowRecord;
  readonly decision: WorkingWindowSelectionDecision | null;
  readonly modelPort: ReturnType<typeof createModelPort>;
}> {
  let clockMs = 1_767_100_000_000;
  const controlled = createEvalControlledProvider({
    providerId: params.providerId,
    model: params.model,
    pricingKnown: params.pricingKnown,
    onTurnTickMs: (ms) => {
      clockMs += ms;
    },
  });
  const models = createModels();
  models.setProvider(controlled.provider);
  const modelPort = createModelPort({
    models,
    nowMs: () => clockMs,
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-eval-ww-"));
  const kernel = new Microkernel({ dir: tmpDir });
  const adapter = new S2ExecutorAdapter({ modelPort, kernel, nowMs: () => clockMs });
  const policy = makeEvalS2Policy();

  const points: WorkingWindowEvalPoint[] = [];
  try {
  for (const candidateWindow of params.candidateWindows) {
    const qualityScores: number[] = [];
    const latencies: number[] = [];
    let passedCount = 0;
    let totalCompactions = 0;
    let totalOverflows = 0;
    let totalCostUsd = 0;
    let allCostKnown = true;

    for (const task of SYNTHETIC_TASKS) {
      controlled.prepareTask(task, candidateWindow);
      const history = buildSyntheticHistory(task);
      const stepRes = await adapter.executeStep({
        runId: `eval_${params.model.id}_${candidateWindow}_${task.id}`,
        spaceId: "spc_eval",
        compartmentId: "cmp_eval",
        botId: null,
        provider: params.providerId,
        modelId: params.model.id,
        staticSystemPrefix: "You are evaluating factual recall under context budgeting.",
        dynamicContext: `# Evaluation Context\n- Active File: ${task.workspaceFile}`,
        externalActiveConstraintsBlock: `[Active Constraints]\n- ${task.activeConstraint}`,
        prompt: `Read ${task.workspaceFile} and report all observed baseline, recent, constraint, and verified figures.`,
        history,
        allowedTools: ["doc_read_window"],
        authorizedTools: ["doc_read_window"],
        initialMountedTools: ["doc_read_window"],
        capCeiling: {
          allowedRights: ["ReadPlain"],
          allowFileWrite: false,
          allowBrowser: false,
          allowExternalEgress: false,
          maxSpendUsdPerTurn: params.pricingKnown ? 5 : null,
        },
        maxCostUsd: params.pricingKnown ? 5 : null,
        s2Backend: makeSyntheticBackend(task),
        s2Policy: policy,
        s2PromptBundle: DEFAULT_S2_PROMPT_BUNDLE,
        s2WorkingContextWindowOverride: candidateWindow,
        signal: new AbortController().signal,
      });

      const checks = [
        stepRes.text.includes(task.earlyToken),
        stepRes.text.includes(task.recentToken),
        stepRes.text.includes(task.activeConstraint),
        stepRes.text.includes(task.workspaceFact),
      ];
      const score = checks.filter(Boolean).length / checks.length;
      qualityScores.push(score);
      if (score === 1) passedCount += 1;
      latencies.push(stepRes.usage.durationMs ?? 0);
      totalCompactions += stepRes.s2ModelRuntime?.compactionDiagnostics?.length ?? 0;
      totalOverflows += stepRes.s2Trace?.overflowRecoveries ?? 0;

      const accounting = stepRes.s2ModelRuntime?.costAccounting;
      if (!accounting?.costKnown || accounting.verifiedTotalCostUsd === null) {
        allCostKnown = false;
      } else {
        totalCostUsd += accounting.verifiedTotalCostUsd;
      }
    }

    const avgQuality = Number(
      (qualityScores.reduce((a, b) => a + b, 0) / qualityScores.length).toFixed(4),
    );
    const passRate = Number((passedCount / SYNTHETIC_TASKS.length).toFixed(4));
    points.push({
      candidateWorkingTokens: candidateWindow,
      qualityScore: avgQuality,
      taskPassRate: passRate,
      medianLatencyMs: medianNumber(latencies),
      totalCostUsd: allCostKnown && params.pricingKnown ? Number(totalCostUsd.toFixed(6)) : null,
      costKnown: allCostKnown && params.pricingKnown,
      pricingStatus: params.pricingKnown ? "known" : "unknown",
      compactionCount: totalCompactions,
      overflowCount: totalOverflows,
      sampleCount: SYNTHETIC_TASKS.length,
    });
  }

  const identity = modelPort.getCalibrationIdentity(params.providerId, params.model.id)!;
  const record: MeasuredWorkingWindowRecord = {
    schemaVersion: 1,
    identity,
    taskSuiteId: WORKING_WINDOW_EVAL_SUITE_ID,
    taskSuiteSha256: WORKING_WINDOW_EVAL_SUITE_SHA256,
    measuredAtMs: clockMs,
    mode: "deterministic_local",
    points,
  };

  modelPort.registerMeasuredWorkingWindow(record);
  const profileBeforeCheck = modelPort.resolveModelProfile(params.providerId, params.model.id);
  const decision = selectWorkingWindowFromMeasurements({
    record,
    expectedIdentity: identity,
    hardContextWindow: profileBeforeCheck.contextWindow,
    pricingTierCeilingTokens: profileBeforeCheck.workingContext.pricingTierCeilingTokens,
  });

  return { record, decision, modelPort };
  } finally {
    kernel.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export interface WorkingWindowExperimentReport {
  readonly mode: "deterministic_local";
  readonly gateKind: "deterministic_synthetic_regression";
  readonly liveWorkloadQualityProven: false;
  readonly invariantsVerified: boolean;
  readonly suiteId: string;
  readonly suiteSha256: string;
  readonly disclaimer: string;
  readonly pricedTieredModel: {
    readonly record: MeasuredWorkingWindowRecord;
    readonly decision: WorkingWindowSelectionDecision | null;
    readonly resolvedWorkingContext: ReturnType<ReturnType<typeof createModelPort>["resolveModelProfile"]>["workingContext"];
    readonly liveRuntimeVerification: {
      readonly evidenceKind: string;
      readonly selectedTokens: number;
      readonly pricingTierCeilingTokens?: number;
      readonly costKnown: boolean;
      readonly verifiedTotalCostUsd: number | null;
    };
  };
  readonly unpricedGatewayModel: {
    readonly record: MeasuredWorkingWindowRecord;
    readonly decision: WorkingWindowSelectionDecision | null;
    readonly resolvedWorkingContext: ReturnType<ReturnType<typeof createModelPort>["resolveModelProfile"]>["workingContext"];
    readonly pricingStatus: "known" | "unknown";
    readonly pricingIsFree: boolean;
    readonly siblingVersionIsolated: boolean;
  };
}

/**
 * Runs the reproducible local deterministic quality / latency / cost working-window experiment
 * over real `ModelPort` + `S2ExecutorAdapter` + `Microkernel` and verifies live working-window selection.
 */
export async function runWorkingWindowExperiment(): Promise<WorkingWindowExperimentReport> {
  const pricedModel: Model<Api> = {
    id: "tiered-pro-2026-03",
    name: "Tiered Pro Eval Model",
    api: "openai-completions",
    provider: "eval-lab",
    baseUrl: "http://127.0.0.1:0/v1",
    reasoning: false,
    input: ["text"],
    contextWindow: 200_000,
    maxTokens: 8_192,
    cost: {
      input: 2,
      output: 10,
      cacheRead: 0.2,
      cacheWrite: 2.5,
      tiers: [
        { inputTokensAbove: 32_768, input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 },
      ],
    },
  };

  const priced = await runProfileSweep({
    providerId: "eval-lab",
    model: pricedModel,
    pricingKnown: true,
    candidateWindows: [8_192, 24_576, 32_768, 64_000],
  });
  const pricedProfile = priced.modelPort.resolveModelProfile("eval-lab", "tiered-pro-2026-03");

  // Verify S2 immediately uses the registered same-task measured working window WITHOUT any manual override!
  let verifyClock = 1_767_200_000_000;
  const verifyProvider = createEvalControlledProvider({
    providerId: "eval-lab",
    model: pricedModel,
    pricingKnown: true,
    onTurnTickMs: (ms) => {
      verifyClock += ms;
    },
  });
  const verifyModels = createModels();
  verifyModels.setProvider(verifyProvider.provider);
  const verifyPort = createModelPort({
    models: verifyModels,
    calibrator: priced.modelPort.getCalibrator(),
    nowMs: () => verifyClock,
  });
  const verifyTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-eval-ww-verify-"));
  const verifyKernel = new Microkernel({ dir: verifyTmpDir });
  let liveVerifyRes: Awaited<ReturnType<S2ExecutorAdapter["executeStep"]>>;
  try {
    const verifyAdapter = new S2ExecutorAdapter({ modelPort: verifyPort, kernel: verifyKernel, nowMs: () => verifyClock });
    verifyProvider.prepareTask(SYNTHETIC_TASKS[0]!, pricedProfile.workingContext.tokens);
    liveVerifyRes = await verifyAdapter.executeStep({
      runId: "eval_verify_selected_working_window",
      spaceId: "spc_eval",
      compartmentId: "cmp_eval",
      botId: null,
      provider: "eval-lab",
      modelId: "tiered-pro-2026-03",
      staticSystemPrefix: "Verify selected working window.",
      dynamicContext: "# Context\n- Active File: brief.md",
      externalActiveConstraintsBlock: `[Active Constraints]\n- ${SYNTHETIC_TASKS[0]!.activeConstraint}`,
      prompt: "Read brief.md and summarize.",
      history: buildSyntheticHistory(SYNTHETIC_TASKS[0]!),
      allowedTools: ["doc_read_window"],
      authorizedTools: ["doc_read_window"],
      initialMountedTools: ["doc_read_window"],
      capCeiling: {
        allowedRights: ["ReadPlain"],
        allowFileWrite: false,
        allowBrowser: false,
        allowExternalEgress: false,
        maxSpendUsdPerTurn: 5,
      },
      maxCostUsd: 5,
      s2Backend: makeSyntheticBackend(SYNTHETIC_TASKS[0]!),
      s2Policy: makeEvalS2Policy(),
      s2PromptBundle: DEFAULT_S2_PROMPT_BUNDLE,
      signal: new AbortController().signal,
    });
  } finally {
    verifyKernel.close();
    fs.rmSync(verifyTmpDir, { recursive: true, force: true });
  }

  const unpricedModel: Model<Api> = {
    id: "unpriced-gw-v1",
    name: "Unpriced Local Gateway Eval Model",
    api: "openai-completions",
    provider: "local-eval-gw",
    baseUrl: "http://127.0.0.1:18999/v1",
    reasoning: false,
    input: ["text"],
    contextWindow: 65_536,
    maxTokens: 4_096,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const unpriced = await runProfileSweep({
    providerId: "local-eval-gw",
    model: unpricedModel,
    pricingKnown: false,
    candidateWindows: [8_192, 24_576, 32_768],
    isCustomGateway: true,
    gatewayBaseUrl: "http://127.0.0.1:18999/v1",
  });
  const unpricedProfile = unpriced.modelPort.resolveModelProfile("local-eval-gw", "unpriced-gw-v1");
  const siblingProfile = unpriced.modelPort.resolveModelProfile("local-eval-gw", "unpriced-gw-v2");

  const rt = liveVerifyRes.s2ModelRuntime!;
  const report: WorkingWindowExperimentReport = {
    mode: "deterministic_local",
    gateKind: "deterministic_synthetic_regression",
    liveWorkloadQualityProven: false,
    invariantsVerified: false,
    suiteId: WORKING_WINDOW_EVAL_SUITE_ID,
    suiteSha256: WORKING_WINDOW_EVAL_SUITE_SHA256,
    disclaimer:
      "Deterministic local regression gate using controlled synthetic 36k-cliff providers and isolated fixtures; validates working-window selection, tier-cliff trade-offs, calibration isolation, and cost accounting—NOT an independent live-workload semantic quality gate.",
    pricedTieredModel: {
      record: priced.record,
      decision: priced.decision,
      resolvedWorkingContext: pricedProfile.workingContext,
      liveRuntimeVerification: {
        evidenceKind: rt.workingContext.evidenceKind,
        selectedTokens: rt.workingContext.tokens,
        pricingTierCeilingTokens: rt.workingContext.pricingTierCeilingTokens,
        costKnown: rt.costAccounting?.costKnown ?? false,
        verifiedTotalCostUsd: rt.costAccounting?.verifiedTotalCostUsd ?? null,
      },
    },
    unpricedGatewayModel: {
      record: unpriced.record,
      decision: unpriced.decision,
      resolvedWorkingContext: unpricedProfile.workingContext,
      pricingStatus: unpricedProfile.pricing.status,
      pricingIsFree: unpricedProfile.pricing.isFree,
      siblingVersionIsolated: siblingProfile.workingContext.evidenceKind !== "same_task_measured_quality",
    },
  };
  verifyWorkingWindowExperimentReport(report);
  return { ...report, invariantsVerified: true };
}

export function verifyWorkingWindowExperimentReport(report: WorkingWindowExperimentReport): void {
  const assertGate = (cond: boolean, msg: string): void => {
    if (!cond) throw new Error(`WorkingWindowExperimentGateFailed: ${msg}`);
  };
  assertGate(report.pricedTieredModel.decision !== null, "priced tiered model must produce a valid working-window decision");
  assertGate(
    report.pricedTieredModel.resolvedWorkingContext.evidenceKind === "same_task_measured_quality",
    `expected same_task_measured_quality, got ${report.pricedTieredModel.resolvedWorkingContext.evidenceKind}`,
  );
  assertGate(
    report.pricedTieredModel.resolvedWorkingContext.tokens === 24_576 &&
      report.pricedTieredModel.resolvedWorkingContext.pricingTierCeilingTokens === 32_768,
    `expected 24_576 selected working window under 32_768 tier ceiling, got tokens=${report.pricedTieredModel.resolvedWorkingContext.tokens} tier=${report.pricedTieredModel.resolvedWorkingContext.pricingTierCeilingTokens}`,
  );
  assertGate(
    report.pricedTieredModel.liveRuntimeVerification.selectedTokens === 24_576 &&
      report.pricedTieredModel.liveRuntimeVerification.pricingTierCeilingTokens === 32_768 &&
      report.pricedTieredModel.liveRuntimeVerification.costKnown === true &&
      (report.pricedTieredModel.liveRuntimeVerification.verifiedTotalCostUsd ?? 0) > 0,
    "live S2 runtime must adopt selected working window with verified positive cost",
  );
  assertGate(
    report.unpricedGatewayModel.pricingStatus === "unknown" &&
      report.unpricedGatewayModel.pricingIsFree === false &&
      report.unpricedGatewayModel.record.points.every((p) => p.totalCostUsd === null && p.costKnown === false),
    "unpriced gateway model must report unknown pricing and null cost across all measured points",
  );
  assertGate(
    report.unpricedGatewayModel.siblingVersionIsolated === true,
    "measured working window must stay isolated per exact model version",
  );
}

async function main(): Promise<void> {
  const report = await runWorkingWindowExperiment();
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
