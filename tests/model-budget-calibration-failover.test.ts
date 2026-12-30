import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createAssistantMessageEventStream,
  createModels,
  createProvider,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type Api,
  type AssistantMessage,
  type Context,
  type Model,
} from "@earendil-works/pi-ai";
import { AGENT_METHODS, CLIENT_METHODS, PROTOCOL_VERSION, agent as createAcpAgent } from "@agentclientprotocol/sdk";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { executeStepWithSafeFailover } from "../apps/daemon/src/runtime/executor-failover-runner.ts";
import {
  FailoverInputExceedsHardWindowError,
  rebudgetFailoverStepRequest,
} from "../apps/daemon/src/runtime/failover-rebudget.ts";
import { resolveTurnContextBudgets } from "../apps/daemon/src/s2/turn-context-budget.ts";
import { DaemonStore } from "../apps/daemon/src/stores/daemon-store.ts";
import type { RouteSafeDaemonDeps } from "../apps/daemon/src/types.ts";
import {
  runWorkingWindowExperiment,
  WORKING_WINDOW_EVAL_SUITE_ID,
  WORKING_WINDOW_EVAL_SUITE_SHA256,
} from "../evals/model-working-window/run.ts";
import {
  DEFAULT_S2_PROMPT_BUNDLE,
  buildResumeContext,
  type S2ToolBackend,
} from "../packages/cognition/src/index.ts";
import { ModelGatewayConfigSchema, S2SoftHarnessPolicySchema } from "../packages/contracts/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import {
  AcpExecutorAdapter,
  CodexExecutorAdapter,
  ExecutorRegistry,
  S2ExecutorAdapter,
  type ExecutorStepRequest,
} from "../packages/ports/src/executor/index.ts";
import {
  createModelPort,
  estimateOperationCostBreakdown,
  parseImageAttachment,
  resolveRunModelProfile,
  selectWorkingWindowFromMeasurements,
  UnverifiedModelPricingError,
  type MeasuredWorkingWindowRecord,
  type ModelTurnMessage,
  type WorkingWindowEvalPoint,
} from "../packages/ports/src/model/index.ts";
import { OutboundLeakFirewall } from "../packages/secrets/src/index.ts";

const VALID_1X1_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const READ_ONLY_CAP = {
  allowedRights: ["ReadPlain"] as const,
  allowFileWrite: false,
  allowBrowser: false,
  allowExternalEgress: false,
  maxSpendUsdPerTurn: 5,
};

function makeModels(...providers: Parameters<ReturnType<typeof createModels>["setProvider"]>[0][]) {
  const m = createModels();
  for (const p of providers) m.setProvider(p);
  return m;
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makePolicy(overrides?: Record<string, unknown>) {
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
      maxRetries: 2,
      baseDelayMs: 100,
      maxDelayMs: 200,
      jitterRatio: 0,
    },
    ...overrides,
  });
}

function makeNoopBackend(): S2ToolBackend {
  return {
    docCatalog: async () => ({ files: ["brief.md"], notes: [] }),
    docReadWindow: async () => ({ target: "brief.md", existed: true, sha256: "a".repeat(64), content: "brief" }),
    docSearch: async () => ({ hits: [] }),
    sandboxCompute: async () => ({ ok: true, stdout: "ok", stderr: "", exitCode: 0 }),
    notePatchBlocks: async () => ({ ok: true }),
    filesPatchBatch: async () => ({ status: "committed", batchId: "b1", summary: "ok" }),
    verifyRecipe: async () => ({ ok: true }),
    requestConfirmation: async () => ({ suspended: true, fiberId: "f1", summary: "confirm" }),
  };
}

function createControlledProvider(params: { providerId: string; models: Model<Api>[] }) {
  let queue: Array<(ctx: Context, model: Model<Api>) => AssistantMessage | { throwError: Error; emitStart?: boolean }> = [];
  const emit = (model: Model<Api>, ctx: Context) => {
    const stream = createAssistantMessageEventStream();
    const next = queue.shift();
    queueMicrotask(() => {
      if (!next) {
        const errMsg: AssistantMessage = {
          role: "assistant",
          content: [],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "error",
          errorMessage: "ControlledProviderQueueEmpty",
          timestamp: Date.now(),
        };
        stream.push({ type: "error", reason: "error", error: errMsg });
        stream.end(errMsg);
        return;
      }
      const res = next(ctx, model);
      if ("throwError" in res) {
        const errMsg: AssistantMessage = {
          role: "assistant",
          content: [],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "error",
          errorMessage: res.throwError.message,
          timestamp: Date.now(),
        };
        if (res.emitStart) {
          stream.push({ type: "start", partial: errMsg });
          stream.push({ type: "text_delta", contentIndex: 0, delta: "partial ", partial: errMsg });
        }
        stream.push({ type: "error", reason: "error", error: errMsg });
        stream.end(errMsg);
        return;
      }
      if (res.stopReason === "error" || res.stopReason === "aborted") {
        stream.push({ type: "error", reason: res.stopReason, error: res });
      } else {
        const doneReason =
          res.stopReason === "length" || res.stopReason === "toolUse" || res.stopReason === "deferred"
            ? res.stopReason
            : "stop";
        stream.push({ type: "start", partial: res });
        stream.push({ type: "done", reason: doneReason, message: res });
      }
      stream.end(res);
    });
    return stream;
  };
  const provider = createProvider({
    id: params.providerId,
    auth: { apiKey: { name: "Test", resolve: async () => ({ auth: {} }) } },
    models: params.models,
    api: { stream: emit, streamSimple: emit },
  });
  return {
    provider,
    setHandlers(handlers: typeof queue) {
      queue = [...handlers];
    },
  };
}

function makeAssistantReply(
  model: Model<Api>,
  text: string,
  usage: { input: number; output: number; cacheRead?: number; cacheWrite?: number; costTotal?: number; totalFromProvider?: boolean },
  opts?: { stopReason?: AssistantMessage["stopReason"]; errorMessage?: string },
): AssistantMessage {
  const cacheRead = usage.cacheRead ?? 0;
  const cacheWrite = usage.cacheWrite ?? 0;
  return {
    role: "assistant",
    content: opts?.stopReason === "error" ? [] : [{ type: "text", text }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: usage.input,
      output: usage.output,
      cacheRead,
      cacheWrite,
      totalTokens: usage.input + usage.output + cacheRead + cacheWrite,
      cost: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: usage.costTotal ?? 0,
        ...(usage.totalFromProvider ? { totalFromProvider: true } : {}),
      },
    },
    stopReason: opts?.stopReason ?? "stop",
    ...(opts?.errorMessage ? { errorMessage: opts.errorMessage } : {}),
    timestamp: Date.now(),
  };
}

test("MB-1: Failover from large model to smaller model re-budgets long history & memory, preserves tool pairs & constraints, and fails closed on oversized pinned media", async () => {
  const faux = fauxProvider({
    models: [
      { id: "m-200k", contextWindow: 200_000, maxTokens: 8_192, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 } },
      { id: "m-4k", contextWindow: 4_096, maxTokens: 1_024, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 } },
      { id: "m-2k-tiny", contextWindow: 2_048, maxTokens: 512, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 } },
    ],
  });
  const models = makeModels(faux.provider);
  const modelPort = createModelPort({ models });
  const policy = makePolicy();

  // 1a. Direct structural re-budgeting verification: long history with tool call/result pairs + L0/L1/analogies
  const pad = "neutral_project_record_segment_for_budget_check ".repeat(12);
  const longHistory: ModelTurnMessage[] = [];
  for (let i = 1; i <= 10; i += 1) {
    longHistory.push({ role: "user", content: `OLD_TURN_${i}: ${pad}`, timestampMs: i * 1000 });
    if (i === 9) {
      longHistory.push({
        role: "assistant",
        content: "Reading brief before answering.",
        toolCalls: [{ type: "toolCall", id: "tc_pair_9", name: "doc_read_window", arguments: { path: "brief.md" } }],
        timestampMs: i * 1000 + 100,
      });
      longHistory.push({
        role: "toolResult",
        toolCallId: "tc_pair_9",
        toolName: "doc_read_window",
        content: "TOOL_RESULT_9_INTACT",
        timestampMs: i * 1000 + 200,
      });
      longHistory.push({ role: "assistant", content: "REPLY_TURN_9_COMPLETE", timestampMs: i * 1000 + 300 });
    } else {
      longHistory.push({ role: "assistant", content: `REPLY_TURN_${i}: ${pad.slice(0, 180)}`, timestampMs: i * 1000 + 500 });
    }
  }

  const l0Lines = Array.from({ length: 10 }, (_, idx) => `- [m_l0_${idx + 1}@r1] (space:s1) L0 Rule ${idx + 1}: ${pad.slice(0, 220)} (evidence: "q${idx + 1}")`).join("\n");
  const l1Lines = Array.from({ length: 12 }, (_, idx) => `- [m_l1_${idx + 1}] (space:s1) L1 Catalog ${idx + 1} — ${pad.slice(0, 120)}`).join("\n");
  const dynamicContext = [
    "# SituationFrame\nActive space s1.",
    `# L0 Memory\n${l0Lines}`,
    `# L1 Memory Catalog\n${l1Lines}`,
    "# Cross-Domain Structural Analogies (De-Nouned)\n- [analogy_1] Structural analogy pattern A\n- [analogy_2] Structural analogy pattern B",
  ].join("\n\n");

  const baseReq: ExecutorStepRequest = {
    runId: "run_rebudget_1",
    spaceId: "spc_1",
    compartmentId: "cmp_1",
    botId: null,
    provider: faux.provider.id,
    modelId: "m-200k",
    staticSystemPrefix: "System prompt.",
    dynamicContext,
    externalActiveConstraintsBlock: "[Active Constraints]\n- PINNED_CONSTRAINT_MUST_SURVIVE",
    prompt: "PINNED_CURRENT_PROMPT: Continue from the latest verified update.",
    history: longHistory,
    allowedTools: ["doc_catalog", "doc_search"],
    authorizedTools: ["doc_catalog", "doc_search"],
    initialMountedTools: ["doc_catalog"],
    capCeiling: { ...READ_ONLY_CAP, allowedRights: [...READ_ONLY_CAP.allowedRights] },
    maxCostUsd: 5,
    s2Policy: policy,
    signal: new AbortController().signal,
  };

  const rebudgeted = rebudgetFailoverStepRequest({
    modelPort,
    primary: { provider: faux.provider.id, modelId: "m-200k" },
    candidate: { provider: faux.provider.id, modelId: "m-4k" },
    baseStepReq: baseReq,
    effectiveDynamicContext: dynamicContext,
    toolSelection: { weight: "lightweight", tools: [], estimatedTokens: 120, droppedToolNames: [] },
  });

  assert.equal(rebudgeted.diagnostics.rebudgeted, true);
  assert.equal(rebudgeted.diagnostics.direction, "smaller");
  assert.equal(rebudgeted.diagnostics.disclosureExpanded, false);
  assert.ok(rebudgeted.diagnostics.estimatedTokensAfter < rebudgeted.diagnostics.estimatedTokensBefore);
  assert.ok(rebudgeted.diagnostics.droppedHistoryTurns > 0, "Older turns must be dropped for smaller 4k model");
  assert.equal(rebudgeted.diagnostics.trimmedAnalogies, true, "Low-priority analogies shed first");
  assert.ok(rebudgeted.diagnostics.trimmedL1Entries > 0, "L1 entries trimmed strictly downward to candidate budget");
  assert.ok(rebudgeted.diagnostics.trimmedL0Entries > 0, "L0 entries trimmed strictly downward to candidate budget");
  assert.equal(rebudgeted.diagnostics.omissionNoticeInjected, true);
  assert.ok(rebudgeted.dynamicContext.includes("# Failover Context Re-Budget"));
  assert.ok(rebudgeted.dynamicContext.includes("# SituationFrame"), "SituationFrame must survive");
  assert.ok(rebudgeted.dynamicContext.includes("more memories truncated"), "L1 overflow hint must stay accurate");
  assert.ok(rebudgeted.dynamicContext.includes("authorizedHistoryTools: none") || rebudgeted.dynamicContext.includes("doc_search"));
  assert.equal(rebudgeted.dynamicContext.includes("doc_read_window"), false, "Unauthorized readback tool MUST NOT be advertised");

  // Verify tool-call/tool-result pairing invariant: zero orphan toolResult or dangling toolCalls!
  const keptHist = rebudgeted.history ?? [];
  assert.ok(keptHist.length < longHistory.length);
  const keptCallIds = new Set(
    keptHist.flatMap((m) => (m.role === "assistant" && m.toolCalls ? m.toolCalls.map((tc) => tc.id) : [])),
  );
  for (const m of keptHist) {
    if (m.role === "toolResult") {
      assert.ok(keptCallIds.has(m.toolCallId), "toolResult must never be orphaned during failover re-budgeting");
    }
  }
  if (keptHist.length > 0) {
    assert.notEqual(keptHist[0]!.role, "toolResult", "Re-budgeted history must never start with orphan toolResult");
  }

  // 1b. Fail-closed hard-window abort when pinned current-turn images + prompt exceed tiny 2k candidate
  const img = parseImageAttachment({
    data: Buffer.from(VALID_1X1_PNG_BASE64, "base64"),
    mimeType: "image/png",
    filename: "pixel.png",
  });
  assert.throws(
    () =>
      rebudgetFailoverStepRequest({
        modelPort,
        primary: { provider: faux.provider.id, modelId: "m-200k" },
        candidate: { provider: faux.provider.id, modelId: "m-2k-tiny" },
        baseStepReq: {
          ...baseReq,
          images: [img.contentBlock, img.contentBlock],
          prompt: `PINNED_MEDIA_PROMPT ${"detail ".repeat(80)}`,
        },
        effectiveDynamicContext: "# SituationFrame\nActive.",
        toolSelection: { weight: "lightweight", tools: [], estimatedTokens: 80, droppedToolNames: [] },
      }),
    (err: unknown) => err instanceof FailoverInputExceedsHardWindowError && err.pinnedImageCount === 2,
    "Must fail closed when minimum pinned prompt + images exceed candidate hard window",
  );

  // 1c. Live real executeStepWithSafeFailover + real S2ExecutorAdapter + real DaemonStore/Microkernel:
  // 200k primary fails cleanly -> 4k fallback gets real re-budgeted wire input AND records failoverRebudget diagnostics!
  const tmpDir = makeTempDir("silan-mb1-failover-");
  const store = new DaemonStore({ dataDir: tmpDir });
  const kernel = new Microkernel({ dir: path.join(tmpDir, "kernel") });
  try {
    const adapter = new S2ExecutorAdapter({ modelPort, kernel });
    const registry = new ExecutorRegistry();
    registry.register(adapter);
    const savedHandoffs: unknown[] = [];
    const leakFirewall = new OutboundLeakFirewall();
    const deps = {
      store,
      kernel,
      modelPort,
      executorRegistry: registry,
      activeS2RunAborts: new Map(),
      disableExternalHarnesses: true,
      nowMs: () => 1_767_200_000_000,
      getLeakFirewallForAuth: () => leakFirewall,
      getLeakFirewallForSpace: () => leakFirewall,
      envelopeStore: {
        saveCompartmentArtifact: (_cmp: string, _cat: string, _id: string, payload: unknown) => {
          savedHandoffs.push(payload);
        },
      },
    } as unknown as RouteSafeDaemonDeps;

    const capturedWires: { primary?: Context; fallback?: Context } = {};
    faux.setResponses([
      (ctx) => {
        capturedWires.primary = ctx;
        return fauxAssistantMessage([], { stopReason: "error", errorMessage: "auth_expired: primary unavailable" });
      },
      (ctx) => {
        capturedWires.fallback = ctx;
        return fauxAssistantMessage([fauxText("FALLBACK_4K_REBUDGETED_OK")]);
      },
    ]);

    const outcome = await executeStepWithSafeFailover({
      deps,
      auth: { ok: true, isHuman: true, principal: "lev" },
      space: null,
      bot: null,
      compartmentId: "cmp_mb1",
      sourceCompartmentIds: ["cmp_mb1"],
      primary: { harness: "s2", provider: faux.provider.id, modelId: "m-200k" },
      fallbackCandidates: [{ harness: "s2", provider: faux.provider.id, modelId: "m-4k" }],
      baseStepReq: {
        ...baseReq,
        spaceId: null,
        s2Backend: makeNoopBackend(),
        s2PromptBundle: DEFAULT_S2_PROMPT_BUNDLE,
      },
      effectiveCap: { ...READ_ONLY_CAP, allowedRights: [...READ_ONLY_CAP.allowedRights] },
      turnWeight: "lightweight",
      toolSelection: { weight: "lightweight", tools: [], estimatedTokens: 120, droppedToolNames: [] },
      validateRunBasis: () => ({ ok: true }),
    });

    assert.equal(outcome.stepResult.text, "FALLBACK_4K_REBUDGETED_OK");
    assert.equal(outcome.stepResult.modelId, "m-4k");
    assert.ok(savedHandoffs.length === 1);
    assert.ok(outcome.failoverRebudget);
    assert.equal(outcome.failoverRebudget.rebudgeted, true);
    assert.equal(outcome.failoverRebudget.direction, "smaller");
    assert.equal(outcome.failoverRebudget.disclosureExpanded, false);
    assert.equal(outcome.stepResult.s2ModelRuntime?.failoverRebudget?.rebudgeted, true);
    assert.ok(capturedWires.primary && capturedWires.fallback);
    const primaryWireStr = JSON.stringify(capturedWires.primary.messages);
    const fallbackWireStr = JSON.stringify(capturedWires.fallback.messages);
    assert.ok(primaryWireStr.includes("OLD_TURN_1:"), "200k primary received earliest history turn");
    assert.ok(fallbackWireStr.includes("PINNED_CURRENT_PROMPT"), "4k fallback MUST keep current user prompt");
    assert.ok(fallbackWireStr.includes("PINNED_CONSTRAINT_MUST_SURVIVE"), "4k fallback MUST keep active constraints");
    assert.ok(fallbackWireStr.includes("# Failover Context Re-Budget"), "4k fallback MUST disclose re-budget trade-offs");
    assert.ok(fallbackWireStr.length < primaryWireStr.length, "4k fallback wire payload must be strictly smaller than 200k primary");
    assert.equal(fallbackWireStr.includes("OLD_TURN_1:"), false, "Earliest history turn must be shed on 4k failover");
    const primaryL0Count = (primaryWireStr.match(/L0 Rule /g) ?? []).length;
    const fallbackL0Count = (fallbackWireStr.match(/L0 Rule /g) ?? []).length;
    assert.ok(fallbackL0Count > 0 && fallbackL0Count < primaryL0Count, `Expected fallback L0 (${fallbackL0Count}) < primary L0 (${primaryL0Count})`);
  } finally {
    kernel.close();
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("MB-2: Failover from smaller model (4k) to larger model (200k) NEVER expands disclosure and preserves request cap", () => {
  const faux = fauxProvider({
    models: [
      { id: "m-4k", contextWindow: 4_096, maxTokens: 1_024 },
      { id: "m-200k", contextWindow: 200_000, maxTokens: 8_192 },
    ],
  });
  const modelPort = createModelPort({ models: makeModels(faux.provider) });
  const initialDynamic = [
    "# SituationFrame\nActive space.",
    '# L0 Memory\n- [m1@r1] (space:s1) Rule 1: Keep local only (evidence: "q1")',
    "# L1 Memory Catalog\n- [m2] (space:s1) Ref 2 — brief preview\n[+8 more memories truncated; call searchMemory or openMemory to inspect]",
  ].join("\n\n");
  const initialHistory: ModelTurnMessage[] = [
    { role: "user", content: "Prior user message", timestampMs: 1000 },
    { role: "assistant", content: "Prior assistant reply", timestampMs: 2000 },
  ];
  const res = rebudgetFailoverStepRequest({
    modelPort,
    primary: { provider: faux.provider.id, modelId: "m-4k" },
    candidate: { provider: faux.provider.id, modelId: "m-200k" },
    baseStepReq: {
      runId: "run_up_1",
      spaceId: "spc_1",
      compartmentId: "cmp_1",
      botId: null,
      provider: faux.provider.id,
      modelId: "m-4k",
      staticSystemPrefix: "System.",
      dynamicContext: initialDynamic,
      prompt: "Continue.",
      history: initialHistory,
      s2ContextWindowOverride: 16_000,
      allowedTools: [],
      capCeiling: { ...READ_ONLY_CAP, allowedRights: [...READ_ONLY_CAP.allowedRights] },
      maxCostUsd: 5,
      s2Policy: makePolicy(),
      signal: new AbortController().signal,
    },
    effectiveDynamicContext: initialDynamic,
    toolSelection: { weight: "lightweight", tools: [], estimatedTokens: 0, droppedToolNames: [] },
  });

  assert.equal(res.diagnostics.direction, "larger");
  assert.equal(res.diagnostics.rebudgeted, false);
  assert.equal(res.diagnostics.disclosureExpanded, false);
  assert.equal(res.dynamicContext, initialDynamic, "Switching to larger model MUST NOT expand disclosed dynamicContext");
  assert.deepEqual(res.history, initialHistory, "Switching to larger model MUST NOT add undisclosed history");
  assert.equal(res.candidateBudgets.hardContextWindow, 16_000, "Caller explicit request cap MUST remain honored on larger model");
});

test("MB-3: Exact (provider, modelId, gateway/apiFormat) calibration learns only from trusted reported usage, isolates versions/gateways, and ratchets downward on overflow feedback", async () => {
  const gwModelV1: Model<Api> = {
    id: "dense-tok-v1",
    name: "Dense Tokenizer V1",
    api: "openai-completions",
    provider: "gw-alpha",
    baseUrl: "http://127.0.0.1:18101/v1",
    reasoning: false,
    input: ["text"],
    contextWindow: 32_000,
    maxTokens: 2_048,
    cost: { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 1.25 },
  };
  const gwModelV2: Model<Api> = { ...gwModelV1, id: "dense-tok-v2", name: "Dense Tokenizer V2" };
  const gwBetaModelV1: Model<Api> = {
    ...gwModelV1,
    provider: "gw-beta",
    baseUrl: "http://127.0.0.1:18102/v1",
  };

  const ctrlA = createControlledProvider({ providerId: "gw-alpha", models: [gwModelV1, gwModelV2] });
  const ctrlB = createControlledProvider({ providerId: "gw-beta", models: [gwBetaModelV1] });
  const models = makeModels(ctrlA.provider, ctrlB.provider);
  let clock = 1_767_300_000_000;
  const modelPort = createModelPort({ models, nowMs: () => clock });
  const calibrator = modelPort.getCalibrator();

  // Untrusted origins ("estimated" / "unavailable") MUST be ignored and never alter tokenScaleFactor
  const idV1 = modelPort.getCalibrationIdentity("gw-alpha", "dense-tok-v1")!;
  calibrator.recordTrustedUsage({ identity: idV1, usageOrigin: "estimated", estimatedInputTokens: 1_000, reportedInputTokens: 2_200, nowMs: clock });
  calibrator.recordTrustedUsage({ identity: idV1, usageOrigin: "unavailable", estimatedInputTokens: 1_000, reportedInputTokens: 2_200, nowMs: clock });
  const afterUntrusted = modelPort.getCalibrationSnapshot("gw-alpha", "dense-tok-v1")!;
  assert.equal(afterUntrusted.trustedUsageSamples, 0);
  assert.equal(afterUntrusted.ignoredUntrustedSamples, 2);
  assert.equal(afterUntrusted.tokenScaleFactor, 1);

  // Trusted reported usage via real ModelPort.completeTurn where provider reports ~1.6x our heuristic
  const mediumPrompt = "dense_cjk_and_structured_tokens_payload ".repeat(40);
  ctrlA.setHandlers([
    () => {
      clock += 120;
      return makeAssistantReply(gwModelV1, "OK_1", { input: 800, output: 40 });
    },
    () => {
      clock += 140;
      return makeAssistantReply(gwModelV1, "OK_2", { input: 820, output: 45 });
    },
  ]);
  await modelPort.completeTurn({ provider: "gw-alpha", modelId: "dense-tok-v1", staticSystemPrefix: "Sys.", userText: mediumPrompt });
  await modelPort.completeTurn({ provider: "gw-alpha", modelId: "dense-tok-v1", staticSystemPrefix: "Sys.", userText: mediumPrompt });

  const calV1 = modelPort.getCalibrationSnapshot("gw-alpha", "dense-tok-v1")!;
  assert.equal(calV1.trustedUsageSamples, 2);
  assert.ok(calV1.tokenScaleFactor > 1.2, `Expected tokenScaleFactor > 1.2 from trusted 1.6x reports, got ${calV1.tokenScaleFactor}`);
  assert.equal(modelPort.getCalibrationSnapshot("gw-alpha", "dense-tok-v2"), undefined, "Sibling model version MUST NOT inherit calibration");
  assert.equal(modelPort.getCalibrationSnapshot("gw-beta", "dense-tok-v1"), undefined, "Different provider/gateway MUST NOT inherit calibration");

  // Hard overflow feedback in real S2ExecutorAdapter tightens working target downward without expanding hardContextWindow
  const calTmpDir = makeTempDir("silan-mb3-cal-");
  const kernel = new Microkernel({ dir: calTmpDir });
  const adapter = new S2ExecutorAdapter({ modelPort, kernel, nowMs: () => clock });
  const longText = "overflow_trigger_payload_segment ".repeat(90);
  ctrlA.setHandlers([
    () => makeAssistantReply(gwModelV1, "", { input: 20_000, output: 0 }, { stopReason: "error", errorMessage: "context_length_exceeded: maximum context length reached" }),
    () => makeAssistantReply(gwModelV1, "Compacted summary.", { input: 1_200, output: 100 }),
    () => makeAssistantReply(gwModelV1, "RECOVERED_AFTER_OVERFLOW", { input: 2_500, output: 80 }),
  ]);
  let overflowRes: Awaited<ReturnType<S2ExecutorAdapter["executeStep"]>>;
  try {
    overflowRes = await adapter.executeStep({
      runId: "run_cal_overflow",
      spaceId: "spc_cal",
      compartmentId: "cmp_cal",
      botId: null,
      provider: "gw-alpha",
      modelId: "dense-tok-v1",
      staticSystemPrefix: "Sys.",
      dynamicContext: "",
      prompt: "Proceed.",
      history: [
        { role: "user", content: longText, timestampMs: 1 },
        { role: "assistant", content: longText, timestampMs: 2 },
        { role: "user", content: longText, timestampMs: 3 },
        { role: "assistant", content: longText, timestampMs: 4 },
      ],
      allowedTools: [],
      capCeiling: { ...READ_ONLY_CAP, allowedRights: [...READ_ONLY_CAP.allowedRights] },
      maxCostUsd: 5,
      s2Backend: makeNoopBackend(),
      s2Policy: makePolicy(),
      s2PromptBundle: DEFAULT_S2_PROMPT_BUNDLE,
      signal: new AbortController().signal,
    });
  } finally {
    kernel.close();
    fs.rmSync(calTmpDir, { recursive: true, force: true });
  }

  assert.equal(overflowRes.text, "RECOVERED_AFTER_OVERFLOW");
  const calibratedProfile = modelPort.resolveModelProfile("gw-alpha", "dense-tok-v1");
  assert.equal(calibratedProfile.contextWindow, 32_000, "Overflow feedback MUST NEVER expand or fabricate hardContextWindow");
  assert.equal(calibratedProfile.workingContext.basis, "calibrated_estimate");
  assert.equal(calibratedProfile.workingContext.evidenceKind, "calibrated_estimate");
  assert.equal(calibratedProfile.workingContext.source, "runtime-overflow-feedback");
  assert.equal(calibratedProfile.workingContext.tokens, 17_000, "20_000 * 0.85 backoff = 17_000");

  // Monotonicity check: resolveRunModelProfile & resolveTurnContextBudgets preserve calibrated ceiling and only tighten on smaller requestCap
  const runProf = resolveRunModelProfile(calibratedProfile, { softRatio: 0.65 });
  assert.equal(runProf.workingContext.basis, "calibrated_estimate");
  assert.equal(runProf.workingContext.tokens, 17_000);
  const cappedBudgets = resolveTurnContextBudgets({
    modelPort,
    provider: "gw-alpha",
    modelId: "dense-tok-v1",
    requestedContextWindowTokens: 12_000,
    policy: makePolicy(),
  });
  assert.ok(cappedBudgets.proactiveCompactionContextWindow <= 12_000, "Tighter requestCap must monotonically shrink below calibrated ceiling");
  assert.equal(modelPort.resolveModelProfile("gw-alpha", "dense-tok-v2").workingContext.evidenceKind, "policy_estimate", "Sibling version untouched");

  // Exact gateway endpoint & apiFormat isolation: same providerId+modelId pointed at a different gateway URL or apiFormat MUST NOT reuse prior calibration!
  const gwPort = createModelPort({ models: createModels() });
  gwPort.syncOpenAiCompatibleGateways([
    ModelGatewayConfigSchema.parse({ id: "gw_1", providerId: "local-gw", label: "GW 1", baseUrl: "http://127.0.0.1:18801/v1", apiFormat: "openai-completions", secretName: null, enabled: true, models: [{ id: "shared-m", contextWindow: 32_000, maxTokens: 2_048 }] }),
  ]);
  gwPort.recordCalibrationFeedback("local-gw", "shared-m", { kind: "hard_overflow", observedInputTokens: 16_000 });
  assert.equal(gwPort.resolveModelProfile("local-gw", "shared-m").workingContext.evidenceKind, "calibrated_estimate");
  assert.equal(gwPort.resolveModelProfile("local-gw", "shared-m").workingContext.tokens, 13_600);
  // Point same logical providerId to a different gateway port -> fresh exact calibration identity!
  gwPort.syncOpenAiCompatibleGateways([
    ModelGatewayConfigSchema.parse({ id: "gw_1", providerId: "local-gw", label: "GW 1 Moved", baseUrl: "http://127.0.0.1:18802/v1", apiFormat: "openai-completions", secretName: null, enabled: true, models: [{ id: "shared-m", contextWindow: 32_000, maxTokens: 2_048 }] }),
  ]);
  assert.equal(gwPort.resolveModelProfile("local-gw", "shared-m").workingContext.evidenceKind, "policy_estimate", "Different gateway URL must isolate calibration");
  // Same URL but different apiFormat -> also isolated!
  gwPort.syncOpenAiCompatibleGateways([
    ModelGatewayConfigSchema.parse({ id: "gw_1", providerId: "local-gw", label: "GW 1 Resp", baseUrl: "http://127.0.0.1:18801/v1", apiFormat: "openai-responses", secretName: null, enabled: true, models: [{ id: "shared-m", contextWindow: 32_000, maxTokens: 2_048 }] }),
  ]);
  assert.equal(gwPort.resolveModelProfile("local-gw", "shared-m").workingContext.evidenceKind, "policy_estimate", "Different gateway apiFormat must isolate calibration");
});

test("MB-4: Explicit separation of configured, same_task_measured_quality, pricing_tier, calibrated_estimate, and policy_estimate; unknown pricing never passes cost cap", () => {
  const tieredModel: Model<Api> = {
    id: "tier-v1",
    name: "Tiered V1",
    api: "openai-completions",
    provider: "lab",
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
      tiers: [{ inputTokensAbove: 64_000, input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 }],
    },
  };
  const plainModel: Model<Api> = {
    ...tieredModel,
    id: "plain-v1",
    cost: { input: 1, output: 3, cacheRead: 0.1, cacheWrite: 1.2 },
  };
  const models = makeModels(createControlledProvider({ providerId: "lab", models: [tieredModel, plainModel] }).provider);
  const modelPort = createModelPort({ models });

  // 1. policy_estimate
  const pPolicy = modelPort.resolveModelProfile("lab", "plain-v1");
  assert.equal(pPolicy.workingContext.evidenceKind, "policy_estimate");
  assert.equal(pPolicy.workingContext.basis, "conservative_fallback");

  // 2. pricing_tier (explicitly NOT quality-optimal)
  const pTier = modelPort.resolveModelProfile("lab", "tier-v1");
  assert.equal(pTier.workingContext.evidenceKind, "pricing_tier");
  assert.equal(pTier.workingContext.basis, "evidenced_recommendation");
  assert.equal(pTier.workingContext.pricingTierCeilingTokens, 64_000);
  assert.equal(pTier.workingContext.tokens, 64_000);

  // 3. Selection gates: reject insufficient sampleCount, overflows, low quality, and unknown pricing under maxCostUsd cap
  const baseEvalRecord: MeasuredWorkingWindowRecord = {
    schemaVersion: 1,
    identity: { provider: "lab", modelId: "tier-v1" },
    taskSuiteId: "suite_gate_test",
    taskSuiteSha256: "a".repeat(64),
    measuredAtMs: 1_767_300_000_000,
    mode: "deterministic_local",
    points: [
      { candidateWorkingTokens: 8_192, qualityScore: 0.6, taskPassRate: 0.5, medianLatencyMs: 80, totalCostUsd: 0.01, costKnown: true, pricingStatus: "known", compactionCount: 2, overflowCount: 0, sampleCount: 3 },
      { candidateWorkingTokens: 16_384, qualityScore: 0.99, taskPassRate: 1.0, medianLatencyMs: 90, totalCostUsd: 0.02, costKnown: true, pricingStatus: "known", compactionCount: 0, overflowCount: 0, sampleCount: 1 }, // rejected: sampleCount < 2
      { candidateWorkingTokens: 32_768, qualityScore: 0.98, taskPassRate: 1.0, medianLatencyMs: 120, totalCostUsd: 0.03, costKnown: true, pricingStatus: "known", compactionCount: 0, overflowCount: 0, sampleCount: 3 },
      { candidateWorkingTokens: 96_000, qualityScore: 0.99, taskPassRate: 1.0, medianLatencyMs: 260, totalCostUsd: 0.09, costKnown: true, pricingStatus: "known", compactionCount: 0, overflowCount: 0, sampleCount: 3 }, // above 64k pricing tier within 0.02 tolerance!
    ],
  };
  const sel = selectWorkingWindowFromMeasurements({
    record: baseEvalRecord,
    expectedIdentity: { provider: "lab", modelId: "tier-v1" },
    hardContextWindow: 200_000,
    pricingTierCeilingTokens: 64_000,
  });
  assert.ok(sel);
  assert.equal(sel.selectedTokens, 32_768, "Should reject n=1, reject quality=0.6, and prefer 32_768 below pricing tier cliff over 96_000 within tolerance");
  assert.equal(sel.pricingTierRespected, true);

  // Unknown pricing point MUST NOT satisfy a maxCostUsd cap (never pretended $0!)
  const unknownCapSel = selectWorkingWindowFromMeasurements({
    record: {
      ...baseEvalRecord,
      points: [
        { candidateWorkingTokens: 32_768, qualityScore: 0.98, taskPassRate: 1.0, medianLatencyMs: 100, totalCostUsd: null, costKnown: false, pricingStatus: "unknown", compactionCount: 0, overflowCount: 0, sampleCount: 3 },
      ],
    },
    hardContextWindow: 200_000,
    maxCostUsd: 1.0,
  });
  assert.equal(unknownCapSel, null, "Unknown pricing must fail closed when a USD cost ceiling is required");

  // Wrong version identity MUST return null
  assert.equal(
    selectWorkingWindowFromMeasurements({
      record: baseEvalRecord,
      expectedIdentity: { provider: "lab", modelId: "tier-v2" },
      hardContextWindow: 200_000,
    }),
    null,
  );

  // 4. Register same-task measured quality -> evidenceKind becomes same_task_measured_quality while preserving pricingTierCeilingTokens
  modelPort.registerMeasuredWorkingWindow(baseEvalRecord);
  const pMeasured = modelPort.resolveModelProfile("lab", "tier-v1");
  assert.equal(pMeasured.workingContext.evidenceKind, "same_task_measured_quality");
  assert.equal(pMeasured.workingContext.basis, "measured_quality");
  assert.equal(pMeasured.workingContext.tokens, 32_768);
  assert.equal(pMeasured.workingContext.pricingTierCeilingTokens, 64_000);
  assert.equal(pMeasured.workingContext.measuredQuality?.taskSuiteId, "suite_gate_test");

  // 5. Explicit configured override wins over measured quality while keeping measuredQuality & pricingTierCeilingTokens inspectable
  modelPort.syncModelMetadataOverrides({ "lab/tier-v1": { workingContextWindow: 24_576 } });
  const pConfigured = modelPort.resolveModelProfile("lab", "tier-v1");
  assert.equal(pConfigured.workingContext.evidenceKind, "configured");
  assert.equal(pConfigured.workingContext.basis, "configured_override");
  assert.equal(pConfigured.workingContext.tokens, 24_576);
  assert.equal(pConfigured.workingContext.pricingTierCeilingTokens, 64_000);
  assert.equal(pConfigured.workingContext.measuredQuality?.windowTokens, 32_768);
});

test("MB-5: Pre-flight cost estimation and actual spend accounting cover main steps, transient retries, and compaction summarizer across paid, free, unknown, and mixed pricing", async () => {
  const paidModel: Model<Api> = {
    id: "paid-meter",
    name: "Paid Meter",
    api: "openai-completions",
    provider: "billing-lab",
    baseUrl: "http://127.0.0.1:0/v1",
    reasoning: false,
    input: ["text"],
    contextWindow: 6_000,
    maxTokens: 1_024,
    cost: { input: 10, output: 30, cacheRead: 1, cacheWrite: 12.5 },
  };
  const freeModel = {
    ...paidModel,
    id: "explicit-free-meter",
    name: "Free Meter",
    free: true,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  } as Model<Api> & { free: boolean };
  const unknownModel: Model<Api> = {
    ...paidModel,
    id: "unpriced-meter",
    name: "Unpriced Meter",
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };

  const ctrl = createControlledProvider({ providerId: "billing-lab", models: [paidModel, freeModel, unknownModel] });
  const modelPort = createModelPort({ models: makeModels(ctrl.provider) });
  const costTmpDir = makeTempDir("silan-mb5-cost-");
  const kernel = new Microkernel({ dir: costTmpDir });
  const adapter = new S2ExecutorAdapter({ modelPort, kernel });
  const policy = makePolicy();
  const heavyTurn = "accounting_history_block_for_proactive_compaction ".repeat(85);
  const longHistory: ModelTurnMessage[] = [
    { role: "user", content: heavyTurn, timestampMs: 1 },
    { role: "assistant", content: heavyTurn, timestampMs: 2 },
    { role: "user", content: heavyTurn, timestampMs: 3 },
    { role: "assistant", content: heavyTurn, timestampMs: 4 },
  ];

  try {
    // 5a. Paid model: proactive compaction summarizer + transient 503 retry (with provider activity -> estimated) + successful retry
    ctrl.setHandlers([
      () => makeAssistantReply(paidModel, "Compacted summary.", { input: 1_500, output: 200 }),
      () => ({ throwError: new Error("503 service unavailable: upstream overload"), emitStart: true }),
      () => makeAssistantReply(paidModel, "PAID_RETRY_COMPACT_OK", { input: 2_000, output: 300 }),
    ]);
    const paidRes = await adapter.executeStep({
      runId: "run_cost_paid",
      spaceId: "spc_cost",
      compartmentId: "cmp_cost",
      botId: null,
      provider: "billing-lab",
      modelId: "paid-meter",
      staticSystemPrefix: "Sys.",
      dynamicContext: "",
      prompt: "Summarize.",
      history: longHistory,
      allowedTools: [],
      capCeiling: { ...READ_ONLY_CAP, allowedRights: [...READ_ONLY_CAP.allowedRights] },
      maxCostUsd: 5,
      s2Backend: makeNoopBackend(),
      s2Policy: policy,
      s2PromptBundle: DEFAULT_S2_PROMPT_BUNDLE,
      signal: new AbortController().signal,
    });
    const paidAcc = paidRes.s2ModelRuntime?.costAccounting;
    assert.ok(paidAcc);
    assert.equal(paidAcc.pricingStatus, "known");
    assert.equal(paidAcc.costKnown, true);
    assert.equal(paidAcc.byCategory.compaction_summarizer.settledCalls, 1);
    assert.ok(paidAcc.byCategory.compaction_summarizer.costUsd > 0, "Compaction summarizer spend must be accounted");
    assert.equal(paidAcc.byCategory.main_step.settledCalls, 1);
    assert.equal(paidAcc.byCategory.main_step.estimatedCalls, 1, "Failed attempt with provider activity must be accounted as estimated spend");
    assert.ok(paidAcc.byCategory.main_step.costUsd > 0);
    assert.equal(paidAcc.byCategory.transient_retry.settledCalls, 1);
    assert.equal(paidAcc.byCategory.transient_retry.reportedCalls, 1);
    assert.ok(paidAcc.byCategory.transient_retry.costUsd > 0);
    const sumCategories =
      paidAcc.byCategory.compaction_summarizer.costUsd +
      paidAcc.byCategory.main_step.costUsd +
      paidAcc.byCategory.transient_retry.costUsd +
      paidAcc.byCategory.overflow_recovery_step.costUsd;
    assert.ok(Math.abs(paidAcc.actualCostUsd - sumCategories) < 1e-9);
    assert.equal(paidAcc.verifiedTotalCostUsd, paidAcc.actualCostUsd);
    assert.ok(paidAcc.preflight.checksExecuted >= 2);
    assert.ok((paidAcc.preflight.totalEstimatedRetryReserveUsd ?? 0) > 0, "Pre-flight must include retry reserve");
    assert.ok((paidAcc.preflight.totalEstimatedCompactionReserveUsd ?? 0) > 0, "Pre-flight must include compaction reserve");

    // 5b. Explicit free model: verified $0 pre-flight & actual accounting
    ctrl.setHandlers([() => makeAssistantReply(freeModel, "FREE_OK", { input: 500, output: 50 })]);
    const freeRes = await adapter.executeStep({
      runId: "run_cost_free",
      spaceId: "spc_cost",
      compartmentId: "cmp_cost",
      botId: null,
      provider: "billing-lab",
      modelId: "explicit-free-meter",
      staticSystemPrefix: "Sys.",
      dynamicContext: "",
      prompt: "Quick check.",
      allowedTools: [],
      capCeiling: { ...READ_ONLY_CAP, allowedRights: [...READ_ONLY_CAP.allowedRights] },
      maxCostUsd: 5,
      s2Backend: makeNoopBackend(),
      s2Policy: policy,
      s2PromptBundle: DEFAULT_S2_PROMPT_BUNDLE,
      signal: new AbortController().signal,
    });
    const freeAcc = freeRes.s2ModelRuntime?.costAccounting;
    assert.ok(freeAcc);
    assert.equal(freeAcc.isFree, true);
    assert.equal(freeAcc.costKnown, true);
    assert.equal(freeAcc.verifiedTotalCostUsd, 0);
    assert.equal(freeAcc.preflight.lastEstimate?.totalEstimatedCostUsd, 0);

    // 5c. Unknown pricing model: explicit positive maxCostUsd rejects pre-flight (Blocker-1), while unbounded (maxCostUsd=0) runs with costKnown=false!
    const unknownPre = estimateOperationCostBreakdown({
      pricing: modelPort.resolveModelProfile("billing-lab", "unpriced-meter").pricing,
      inputTokens: 1_000,
      outputTokens: 200,
      expectedRetries: 1,
      expectedCompactions: 1,
      turnCapUsd: 2.0,
    });
    assert.equal(unknownPre.costKnown, false);
    assert.equal(unknownPre.totalEstimatedCostUsd, null);
    assert.equal(unknownPre.exceedsTurnCapUsd, null, "Unknown pricing cannot verify whether turnCapUsd is satisfied");

    let unpricedCappedDispatches = 0;
    ctrl.setHandlers([
      () => {
        unpricedCappedDispatches += 1;
        return makeAssistantReply(unknownModel, "MUST_NOT_DISPATCH", { input: 100, output: 20 });
      },
    ]);
    await assert.rejects(
      () =>
        adapter.executeStep({
          runId: "run_cost_unknown_capped_reject",
          spaceId: "spc_cost",
          compartmentId: "cmp_cost",
          botId: null,
          provider: "billing-lab",
          modelId: "unpriced-meter",
          staticSystemPrefix: "Sys.",
          dynamicContext: "",
          prompt: "Must reject under active turn cap.",
          allowedTools: [],
          capCeiling: { ...READ_ONLY_CAP, allowedRights: [...READ_ONLY_CAP.allowedRights] },
          maxCostUsd: 5,
          s2Backend: makeNoopBackend(),
          s2Policy: policy,
          s2PromptBundle: DEFAULT_S2_PROMPT_BUNDLE,
          signal: new AbortController().signal,
        }),
      (err: unknown) =>
        err instanceof UnverifiedModelPricingError &&
        err.status === 402 &&
        err.code === "UnverifiedModelPricingUnderActiveBudget",
    );
    assert.equal(unpricedCappedDispatches, 0, "Unpriced model under active maxCostUsd must fail pre-dispatch");

    ctrl.setHandlers([
      () => makeAssistantReply(unknownModel, "Unpriced compaction summary.", { input: 1_500, output: 120, costTotal: 0 }),
      () => makeAssistantReply(unknownModel, "MAIN_BILLED_ONLY", { input: 1_800, output: 150, costTotal: 0.025, totalFromProvider: true }),
    ]);
    const mixedRes = await adapter.executeStep({
      runId: "run_cost_mixed_unknown",
      spaceId: "spc_cost",
      compartmentId: "cmp_cost",
      botId: null,
      provider: "billing-lab",
      modelId: "unpriced-meter",
      staticSystemPrefix: "Sys.",
      dynamicContext: "",
      prompt: "Summarize.",
      history: longHistory,
      allowedTools: [],
      capCeiling: { ...READ_ONLY_CAP, allowedRights: [...READ_ONLY_CAP.allowedRights], maxSpendUsdPerTurn: null },
      maxCostUsd: 0,
      costCallCategory: "subtask",
      s2Backend: makeNoopBackend(),
      s2Policy: policy,
      s2PromptBundle: DEFAULT_S2_PROMPT_BUNDLE,
      signal: new AbortController().signal,
    });
    const mixedAcc = mixedRes.s2ModelRuntime?.costAccounting;
    assert.ok(mixedAcc);
    assert.equal(mixedAcc.pricingStatus, "unknown");
    assert.equal(mixedAcc.byCategory.compaction_summarizer.costKnown, false);
    assert.equal(mixedAcc.byCategory.compaction_summarizer.verifiedCostUsd, null);
    assert.equal(mixedAcc.byCategory.subtask.settledCalls, 1, "costCallCategory='subtask' must attribute step to subtask category");
    assert.equal(mixedAcc.byCategory.subtask.costKnown, true);
    assert.equal(mixedAcc.costKnown, false, "Unpriced compaction summarizer MUST prevent total run cost from claiming costKnown=true");
    assert.equal(mixedAcc.verifiedTotalCostUsd, null);
    assert.equal(mixedRes.modelTurnResult?.usage.costKnown, false);
  } finally {
    kernel.close();
    fs.rmSync(costTmpDir, { recursive: true, force: true });
  }
});

test("MB-6: Reproducible local deterministic working-window experiment compares quality/latency/cost and lands working-window selection in live S2", async () => {
  // 1) Standalone eval script runs end-to-end (priced tiered model under $5 cap + unpriced gateway model under opt-in disabled budget)
  const expReport = await runWorkingWindowExperiment();
  assert.ok(expReport.pricedTieredModel.decision);
  assert.equal(expReport.pricedTieredModel.decision.selectedTokens, 24_576);
  assert.equal(expReport.unpricedGatewayModel.pricingStatus, "unknown");
  assert.ok(expReport.unpricedGatewayModel.decision);
  assert.equal(expReport.unpricedGatewayModel.decision.selectedPoint.costKnown, false);
  assert.equal(expReport.unpricedGatewayModel.decision.selectedPoint.totalCostUsd, null);
  assert.match(WORKING_WINDOW_EVAL_SUITE_SHA256, /^[a-f0-9]{64}$/);

  // 2) Full deterministic working-window sweep with priced tiered model (maxCostUsd=5) & unpriced gateway model (maxCostUsd=0 / opt-in disabled budget)
  const sweepTasks = [
    { id: "t1", early: "DECISION_EARLY_ALPHA_912", recent: "DECISION_RECENT_BETA_407", constraint: "CONSTRAINT_EXEMPT_CURRENT_BATCH_ONLY", fact: "VERIFIED_FIGURE_8824" },
    { id: "t2", early: "BASELINE_SPEC_K19", recent: "REVISION_SPEC_K44", constraint: "CONSTRAINT_KEEP_LOCAL_DRAFT_ONLY", fact: "NET_TOTAL_34190" },
  ] as const;
  const buildSweepHistory = (t: (typeof sweepTasks)[number]): ModelTurnMessage[] => {
    const out: ModelTurnMessage[] = [];
    const filler = "context_segment_synthetic_neutral_notes ".repeat(60);
    for (let i = 0; i < 14; i += 1) {
      const lead = i === 0 ? `${t.early} ` : i === 13 ? `${t.recent} ` : `Turn #${i} `;
      out.push({ role: "user", content: `${lead}${filler}`, timestampMs: 1_767_000_000_000 + i * 2_000 });
      out.push({ role: "assistant", content: `Ack #${i}. ${filler.slice(0, 1200)}`, timestampMs: 1_767_000_001_000 + i * 2_000 });
    }
    return out;
  };
  const runSweepForModel = async (params: {
    providerId: string;
    model: Model<Api>;
    pricingKnown: boolean;
    windows: readonly number[];
    maxCostUsd: number;
  }) => {
    let clock = 1_767_100_000_000;
    let activeTask: (typeof sweepTasks)[number] = sweepTasks[0]!;
    let activeWin = 16_384;
    let stepIdx = 0;
    const ctrl = createControlledProvider({ providerId: params.providerId, models: [params.model] });
    const mp = createModelPort({ models: makeModels(ctrl.provider), nowMs: () => clock });
    const dir = makeTempDir("silan-mb6-sweep-");
    const kernel = new Microkernel({ dir });
    const adapter = new S2ExecutorAdapter({ modelPort: mp, kernel, nowMs: () => clock });
    const points: WorkingWindowEvalPoint[] = [];
    try {
      for (const win of params.windows) {
        let passCount = 0;
        let compactions = 0;
        let costSum = 0;
        let allKnown = true;
        const scores: number[] = [];
        for (const task of sweepTasks) {
          activeTask = task;
          activeWin = win;
          stepIdx = 0;
          const makeEvalHandler = (ctx: Context): AssistantMessage => {
            const ser = JSON.stringify(ctx.messages);
            const isComp = ctx.messages[0]?.role !== "system" && (!ctx.tools || ctx.tools.length === 0);
            const inTok = !isComp && activeWin >= 64_000 ? 36_000 : Math.max(120, Math.ceil(ser.length / 3.4));
            const outTok = isComp ? 140 : 120;
            clock += Math.round(45 + inTok * 0.008 + (isComp ? 90 : 0));
            let inRate = params.model.cost.input;
            let outRate = params.model.cost.output;
            for (const tier of params.model.cost.tiers ?? []) {
              if (inTok > tier.inputTokensAbove) { inRate = tier.input; outRate = tier.output; }
            }
            const cTot = params.pricingKnown ? (inTok * inRate + outTok * outRate) / 1_000_000 : 0;
            if (isComp) {
              return makeAssistantReply(params.model, `Summary ${activeTask.recent} ${activeTask.constraint}`, { input: inTok, output: outTok, costTotal: cTot });
            }
            if (stepIdx === 0) {
              stepIdx += 1;
              return {
                ...makeAssistantReply(params.model, "", { input: inTok, output: outTok, costTotal: cTot }, { stopReason: "toolUse" }),
                content: [{ type: "toolCall", id: `tc_${activeTask.id}`, name: "doc_read_window", arguments: { targetKind: "file", path: "brief.md" } }],
              };
            }
            const seen = [activeTask.early, activeTask.recent, activeTask.constraint, activeTask.fact].filter((k) => ser.includes(k));
            return makeAssistantReply(params.model, `Observed: ${seen.join(",")}`, { input: inTok, output: outTok, costTotal: cTot });
          };
          ctrl.setHandlers([makeEvalHandler, makeEvalHandler, makeEvalHandler, makeEvalHandler]);
          const res = await adapter.executeStep({
            runId: `mb6_${params.model.id}_${win}_${task.id}`,
            spaceId: "spc_eval",
            compartmentId: "cmp_eval",
            botId: null,
            provider: params.providerId,
            modelId: params.model.id,
            staticSystemPrefix: "Evaluate recall.",
            dynamicContext: "# Context",
            externalActiveConstraintsBlock: `[Active Constraints]\n- ${task.constraint}`,
            prompt: "Read brief.md and report.",
            history: buildSweepHistory(task),
            allowedTools: ["doc_read_window"],
            authorizedTools: ["doc_read_window"],
            initialMountedTools: ["doc_read_window"],
            capCeiling: { ...READ_ONLY_CAP, allowedRights: ["ReadPlain"], maxSpendUsdPerTurn: params.maxCostUsd > 0 ? params.maxCostUsd : null },
            maxCostUsd: params.maxCostUsd,
            s2Backend: { ...makeNoopBackend(), docReadWindow: async () => ({ target: "brief.md", existed: true, sha256: "b".repeat(64), content: task.fact }) },
            s2Policy: makePolicy(),
            s2PromptBundle: DEFAULT_S2_PROMPT_BUNDLE,
            s2WorkingContextWindowOverride: win,
            signal: new AbortController().signal,
          });
          const hits = [task.early, task.recent, task.constraint, task.fact].filter((k) => res.text.includes(k)).length;
          scores.push(hits / 4);
          if (hits === 4) passCount += 1;
          compactions += res.s2ModelRuntime?.compactionDiagnostics?.length ?? 0;
          const acc = res.s2ModelRuntime?.costAccounting;
          if (!acc?.costKnown || acc.verifiedTotalCostUsd === null) allKnown = false;
          else costSum += acc.verifiedTotalCostUsd;
        }
        points.push({
          candidateWorkingTokens: win,
          qualityScore: Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(4)),
          taskPassRate: Number((passCount / sweepTasks.length).toFixed(4)),
          medianLatencyMs: 120,
          totalCostUsd: allKnown && params.pricingKnown ? Number(costSum.toFixed(6)) : null,
          costKnown: allKnown && params.pricingKnown,
          pricingStatus: params.pricingKnown ? "known" : "unknown",
          compactionCount: compactions,
          overflowCount: 0,
          sampleCount: sweepTasks.length,
        });
      }
      const identity = mp.getCalibrationIdentity(params.providerId, params.model.id)!;
      const record: MeasuredWorkingWindowRecord = {
        schemaVersion: 1,
        identity,
        taskSuiteId: WORKING_WINDOW_EVAL_SUITE_ID,
        taskSuiteSha256: WORKING_WINDOW_EVAL_SUITE_SHA256,
        measuredAtMs: clock,
        mode: "deterministic_local",
        points,
      };
      mp.registerMeasuredWorkingWindow(record);
      const prof = mp.resolveModelProfile(params.providerId, params.model.id);
      const decision = selectWorkingWindowFromMeasurements({
        record,
        expectedIdentity: identity,
        hardContextWindow: prof.contextWindow,
        pricingTierCeilingTokens: prof.workingContext.pricingTierCeilingTokens,
      });
      return { record, decision, mp, prof };
    } finally {
      kernel.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  const pricedModel: Model<Api> = {
    id: "tiered-pro-2026-03",
    name: "Tiered Pro",
    api: "openai-completions",
    provider: "eval-lab",
    baseUrl: "http://127.0.0.1:0/v1",
    reasoning: false,
    input: ["text"],
    contextWindow: 200_000,
    maxTokens: 8_192,
    cost: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5, tiers: [{ inputTokensAbove: 32_768, input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 }] },
  };
  const priced = await runSweepForModel({ providerId: "eval-lab", model: pricedModel, pricingKnown: true, windows: [8_192, 24_576, 32_768, 64_000], maxCostUsd: 5 });
  assert.ok(priced.decision);
  assert.equal(priced.decision.evidenceKind, "same_task_measured_quality");
  assert.equal(priced.decision.pricingTierRespected, true);
  assert.ok(priced.decision.selectedTokens <= 32_768);
  assert.equal(priced.prof.workingContext.evidenceKind, "same_task_measured_quality");
  const p8k = priced.record.points.find((p) => p.candidateWorkingTokens === 8_192);
  const p64k = priced.record.points.find((p) => p.candidateWorkingTokens === 64_000);
  assert.ok(p8k && p8k.compactionCount > 0 && p8k.qualityScore < 1);
  assert.ok(p64k && (p64k.totalCostUsd ?? 0) > (priced.decision.selectedPoint.totalCostUsd ?? 0));

  const unpricedModel: Model<Api> = {
    id: "unpriced-gw-v1",
    name: "Unpriced GW",
    api: "openai-completions",
    provider: "local-eval-gw",
    baseUrl: "http://127.0.0.1:18999/v1",
    reasoning: false,
    input: ["text"],
    contextWindow: 65_536,
    maxTokens: 4_096,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const unpriced = await runSweepForModel({ providerId: "local-eval-gw", model: unpricedModel, pricingKnown: false, windows: [8_192, 24_576, 32_768], maxCostUsd: 0 });
  assert.ok(unpriced.decision);
  assert.equal(unpriced.prof.pricing.status, "unknown");
  assert.equal(unpriced.prof.pricing.isFree, false);
  assert.notEqual(unpriced.mp.resolveModelProfile("local-eval-gw", "unpriced-gw-v2").workingContext.evidenceKind, "same_task_measured_quality");
  for (const pt of unpriced.record.points) {
    assert.equal(pt.costKnown, false);
    assert.equal(pt.totalCostUsd, null);
    assert.equal(pt.pricingStatus, "unknown");
  }
});

test("MB-7: Bot external defaultHarness executes on registered external adapter without body.harness (Minor-2) and falls back cleanly when unavailable", async () => {
  const dataDir = makeTempDir("silan-mb7-bot-ext-");
  const faux = fauxProvider({
    provider: "faux-mb7",
    models: [{ id: "m-fallback", contextWindow: 64_000, maxTokens: 2048, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
  });
  faux.setResponses([() => fauxAssistantMessage([fauxText("FALLBACK_MODEL_REPLY_WHEN_AGY_MISSING")])]);
  const models = makeModels(faux.provider);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-mb7", modelId: "m-fallback" },
    antigravityCommand: "/nonexistent/silan-missing-agy-mb7",
    watchS2Assets: false,
  });
  const tok = daemon.authToken!;
  let codexCalls = 0;
  let acpCalls = 0;

  daemon.executorRegistry.register(
    new CodexExecutorAdapter({
      envelopeStore: daemon.envelopeStore,
      codexFactory: () => ({
        startThread: () => ({
          id: "thr_mb7_codex",
          async runStreamed() {
            codexCalls += 1;
            return {
              events: (async function* () {
                yield { type: "thread.started" as const, thread_id: "thr_mb7_codex" };
                yield { type: "item.completed" as const, item: { id: "m1", type: "agent_message" as const, text: `CODEX_DEFAULT_HARNESS_OK_${codexCalls}` } };
                yield { type: "turn.completed" as const, usage: { input_tokens: 15, output_tokens: 5, cached_input_tokens: 0, cache_write_input_tokens: 0, reasoning_output_tokens: 0 } };
              })(),
            };
          },
        }),
        resumeThread: (id) => ({
          id,
          async runStreamed() {
            codexCalls += 1;
            return {
              events: (async function* () {
                yield { type: "thread.started" as const, thread_id: id };
                yield { type: "item.completed" as const, item: { id: "m2", type: "agent_message" as const, text: `CODEX_DEFAULT_HARNESS_OK_${codexCalls}` } };
                yield { type: "turn.completed" as const, usage: { input_tokens: 15, output_tokens: 5, cached_input_tokens: 0, cache_write_input_tokens: 0, reasoning_output_tokens: 0 } };
              })(),
            };
          },
        }),
      }),
    }),
  );

  daemon.executorRegistry.register(
    new AcpExecutorAdapter({
      harness: "acp",
      kernel: daemon.kernel,
      envelopeStore: daemon.envelopeStore,
      targetFactory: () =>
        createAcpAgent({ name: "mb7-acp-bot" })
          .onRequest(AGENT_METHODS.initialize, () => ({ protocolVersion: PROTOCOL_VERSION }))
          .onRequest(AGENT_METHODS.session_new, () => ({ sessionId: "acp_mb7_1" }))
          .onRequest(AGENT_METHODS.session_prompt, async ({ params, client }) => {
            acpCalls += 1;
            await client.notify(CLIENT_METHODS.session_update, {
              sessionId: params.sessionId,
              update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ACP_DEFAULT_HARNESS_OK" } },
            });
            return { stopReason: "end_turn" };
          }),
    }),
  );

  const api = async (method: string, route: string, body?: unknown) => {
    const r = await fetch(`${daemon.url}${route}`, {
      method,
      headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, json: (await r.json()) as Record<string, unknown> };
  };

  try {
    const sp = ((await api("POST", "/api/spaces", { name: "BotExtSpace" })).json.space as { id: string }).id;

    // 1) Bot with defaultHarness="codex" executes via CodexExecutorAdapter on BOTH /api/bots/:id/turn and /api/runtime/turn WITHOUT body.harness!
    const codexBot = (await api("POST", "/api/bots", {
      name: "Codex Reviewer",
      handle: "codexrev",
      personaPrompt: "Review via Codex.",
      defaultHarness: "codex",
      defaultProvider: "openai",
      defaultModel: "gpt-5-mini",
    })).json.bot as { id: string };

    const directCodex = await api("POST", `/api/bots/${codexBot.id}/turn`, { prompt: "Direct bot turn without body.harness" });
    assert.equal(directCodex.status, 200, JSON.stringify(directCodex.json));
    assert.equal(directCodex.json.executedHarness, "codex");
    assert.equal((directCodex.json.speaker as { harness: string }).harness, "codex");
    assert.equal(directCodex.json.replyText, "CODEX_DEFAULT_HARNESS_OK_1");
    assert.equal(codexCalls, 1);

    const spaceCodex = await api("POST", "/api/runtime/turn", {
      spaceId: sp,
      prompt: "@codexrev Space mention turn without body.harness",
    });
    assert.equal(spaceCodex.status, 200, JSON.stringify(spaceCodex.json));
    assert.equal(spaceCodex.json.executedHarness, "codex");
    assert.equal((spaceCodex.json.speaker as { harness: string }).harness, "codex");
    assert.equal(spaceCodex.json.replyText, "CODEX_DEFAULT_HARNESS_OK_2");
    assert.equal(codexCalls, 2);

    // 2) Bot with defaultHarness="acp" executes via AcpExecutorAdapter without body.harness
    const acpBot = (await api("POST", "/api/bots", {
      name: "ACP Helper",
      handle: "acpbot",
      personaPrompt: "Help via ACP.",
      defaultHarness: "acp",
      defaultProvider: "google",
      defaultModel: "gemini-2.5-pro",
    })).json.bot as { id: string };
    const directAcp = await api("POST", `/api/bots/${acpBot.id}/turn`, { prompt: "ACP bot turn" });
    assert.equal(directAcp.status, 200, JSON.stringify(directAcp.json));
    assert.equal(directAcp.json.executedHarness, "acp");
    assert.equal(directAcp.json.replyText, "ACP_DEFAULT_HARNESS_OK");
    assert.equal(acpCalls, 1);

    // 3) Bot with defaultHarness="antigravity" whose binary is unavailable cleanly falls back to "model" while preserving speaker.harness="antigravity"
    const agyBot = (await api("POST", "/api/bots", {
      name: "Unavailable Agy Bot",
      handle: "agybot",
      personaPrompt: "Fallback test.",
      defaultHarness: "antigravity",
      defaultProvider: "faux-mb7",
      defaultModel: "m-fallback",
    })).json.bot as { id: string };
    const fallbackRes = await api("POST", `/api/bots/${agyBot.id}/turn`, { prompt: "Fallback when binary unavailable" });
    assert.equal(fallbackRes.status, 200, JSON.stringify(fallbackRes.json));
    assert.equal(fallbackRes.json.executedHarness, "model");
    assert.equal((fallbackRes.json.speaker as { harness: string }).harness, "antigravity");
    assert.equal(fallbackRes.json.replyText, "FALLBACK_MODEL_REPLY_WHEN_AGY_MISSING");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("MB-8: Real /api/runtime/turn failover to 4096 small window trims '# L0 Memory Context' under LivingSynthesis as well as '# L0 Memory' and preserves history", async () => {
  for (const withLivingSynthesis of [false, true]) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `silan-mb8-syn-${withLivingSynthesis}-`));
    const seenSmallContexts: Context[] = [];

    const faux = fauxProvider({
      api: "openai-completions",
      provider: "faux-failover-syn",
      models: [
        {
          id: "big-128k",
          name: "Big 128k",
          reasoning: false,
          input: ["text"],
          cost: { input: 2, output: 8, cacheRead: 0.2, cacheWrite: 0.2 },
          contextWindow: 128_000,
          maxTokens: 2048,
        },
        {
          id: "small-4k",
          name: "Small 4096",
          reasoning: false,
          input: ["text"],
          cost: { input: 1, output: 4, cacheRead: 0.1, cacheWrite: 0.1 },
          contextWindow: 4_096,
          maxTokens: 512,
        },
      ],
    });
    faux.setResponses([
      () => fauxAssistantMessage([], { stopReason: "error", errorMessage: "auth_expired: primary unavailable" }),
      (ctx) => {
        seenSmallContexts.push(ctx);
        return fauxAssistantMessage([fauxText(`FAILOVER_4K_OK_SYN_${withLivingSynthesis}`)]);
      },
    ]);

    const models = createModels();
    models.setProvider(faux.provider);

    const daemon = await createDaemon({
      dataDir,
      port: 0,
      models,
      defaultModel: { provider: "faux-failover-syn", modelId: "big-128k" },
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

      const sp = ((await api("POST", "/api/spaces", { name: "MB8 Failover Space" })).json.space as {
        id: string;
        compartmentId: string;
      });

      // Seed 18 L0 memories in real MemoryStore
      const now = Date.now();
      for (let i = 1; i <= 18; i += 1) {
        daemon.memoryStore.upsertEntry({
          id: `mem_mb8_l0_${String(i).padStart(2, "0")}`,
          compartmentId: sp.compartmentId,
          scope: "space",
          spaceId: sp.id,
          layer: "L0",
          title: `Editorial Packaging Rule ${i}`,
          content: `Detailed workspace policy clause ${i}: verify carton moisture barrier, batch label alignment, and gate booking window (${"detail ".repeat(14)}).`,
          provenance: "stated",
          worldScope: "real",
          evidenceQuote: `User confirmed packaging rule ${i} during charter review.`,
          confidence: 0.9,
          validFromMs: now - 3600_000,
          recordedAtMs: now - 3600_000 + i,
        });
      }

      if (withLivingSynthesis) {
        daemon.synthesisStore.save({
          id: `syn_mb8_${sp.id}`,
          spaceId: sp.id,
          compartmentId: sp.compartmentId,
          revision: 1,
          updatedAtMs: now,
          goalAndJudgment: [
            {
              id: "syn_goal_1",
              revision: 1,
              lineHash: "a".repeat(16),
              text: "Deliver verified winter print checklist.",
              evidenceQuote: "Kickoff charter goal.",
              humanStated: true,
            },
          ],
          verifiedFacts: [],
          openTensions: [],
          rejectedOptions: [],
          blockersAndNextStep: [],
          knownGaps: [],
        });
      }

      // Seed 8 prior chat turns (16 history messages) in real DaemonStore
      const convId = `conv_mb8_${withLivingSynthesis}`;
      for (let tIdx = 1; tIdx <= 8; tIdx += 1) {
        daemon.store.recordChatTurn({
          spaceId: sp.id,
          compartmentId: sp.compartmentId,
          conversationId: convId,
          turnWeight: "lightweight",
          userPrompt: `Turn ${tIdx} user update: confirming intermediate print proof batch checkpoint ${tIdx}.`,
          assistantReply: `Turn ${tIdx} assistant acknowledgement: archived proof checkpoint ${tIdx} without changing base spec.`,
          provider: "faux-failover-syn",
          modelId: "big-128k",
          mode: "model",
          createdAtMs: now + tIdx * 1000,
        });
      }

      const turnRes = await api("POST", "/api/runtime/turn", {
        spaceId: sp.id,
        conversationId: convId,
        harness: "s2",
        provider: "faux-failover-syn",
        modelId: "big-128k",
        fallbackCandidates: [{ harness: "s2", provider: "faux-failover-syn", modelId: "small-4k" }],
        prompt: "Summarize current active shipment readiness.",
      });
      assert.equal(turnRes.status, 200, JSON.stringify(turnRes.json));
      assert.equal(turnRes.json.replyText, `FAILOVER_4K_OK_SYN_${withLivingSynthesis}`);
      assert.equal(seenSmallContexts.length, 1);

      const smallWireStr = JSON.stringify(seenSmallContexts[0]);
      assert.match(
        smallWireStr,
        /# Failover Context Re-Budget/,
        `Expected failover re-budget disclosure on 4k wire (withLivingSynthesis=${withLivingSynthesis})`,
      );
      const keptRuleMatches = smallWireStr.match(/Editorial Packaging Rule \d+/g) ?? [];
      const uniqueKeptRules = new Set(keptRuleMatches);
      assert.ok(
        uniqueKeptRules.size <= 4,
        `Expected '# L0 Memory${withLivingSynthesis ? " Context" : ""}' entries to be trimmed (<=4/18 kept) when failing over to 4096 window (withLivingSynthesis=${withLivingSynthesis}), kept=${uniqueKeptRules.size}`,
      );
      let keptPriorUserTurns = 0;
      for (let tIdx = 1; tIdx <= 8; tIdx += 1) {
        if (smallWireStr.includes(`Turn ${tIdx} user update:`)) keptPriorUserTurns += 1;
      }
      assert.ok(
        keptPriorUserTurns >= 6,
        `Trimming L0 under withLivingSynthesis=${withLivingSynthesis} must preserve recent history (>=6/8 prior turns under full S2 system+tools prompt), got keptPriorUserTurns=${keptPriorUserTurns}`,
      );
    } finally {
      await daemon.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }

  // Exact Probe 5B verification via real buildResumeContext() -> rebudgetFailoverStepRequest():
  // both '# L0 Memory' and '# L0 Memory Context' trim L0 entries first and keep 16/16 history messages (droppedHistoryTurns === 0)!
  const l0Lines = Array.from(
    { length: 18 },
    (_, idx) =>
      `- [L0:mem_${idx + 1}] Editorial Packaging Rule ${idx + 1}: verify carton moisture barrier, batch label alignment, and gate booking window (${"detail ".repeat(14)}).`,
  );
  const synCtx = buildResumeContext({
    synthesis: {
      id: "syn_probe_5b",
      spaceId: "sp_probe_5b",
      compartmentId: "cmp_probe_5b",
      revision: 1,
      updatedAtMs: Date.now(),
      goalAndJudgment: [
        {
          id: "g1",
          revision: 1,
          lineHash: "a".repeat(16),
          text: "Deliver verified winter print checklist.",
          evidenceQuote: "Kickoff charter goal.",
          humanStated: true,
        },
      ],
      verifiedFacts: [],
      openTensions: [],
      rejectedOptions: [],
      blockersAndNextStep: [],
      knownGaps: [],
    },
    l0Text: l0Lines.join("\n"),
  });
  const history16: ModelTurnMessage[] = [];
  for (let i = 1; i <= 8; i += 1) {
    history16.push({ role: "user", content: `Turn ${i} user update: confirming proof batch ${i}.` });
    history16.push({ role: "assistant", content: `Turn ${i} assistant reply: archived proof batch ${i}.` });
  }
  const mpProbe = createModelPort({
    models: makeModels(
      fauxProvider({
        api: "openai-completions",
        provider: "probe-p",
        models: [
          { id: "m-200k", contextWindow: 200_000, maxTokens: 4096, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } },
          { id: "m-4k", contextWindow: 4_096, maxTokens: 512, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } },
        ],
      }).provider,
    ),
  });
  for (const dyn of [`# L0 Memory\n${l0Lines.join("\n")}`, synCtx.text]) {
    const reb = rebudgetFailoverStepRequest({
      modelPort: mpProbe,
      primary: { provider: "probe-p", modelId: "m-200k" },
      candidate: { provider: "probe-p", modelId: "m-4k" },
      baseStepReq: {
        runId: "run_probe_5b",
        spaceId: "sp_probe_5b",
        compartmentId: "cmp_probe_5b",
        botId: null,
        provider: "probe-p",
        modelId: "m-200k",
        staticSystemPrefix: "You are Silan.",
        dynamicContext: dyn,
        history: history16,
        prompt: "Summarize readiness.",
        allowedTools: [],
        capCeiling: { ...READ_ONLY_CAP, allowedRights: [...READ_ONLY_CAP.allowedRights] },
        mountedFolders: [],
        signal: new AbortController().signal,
      },
      effectiveDynamicContext: dyn,
      toolSelection: { weight: "lightweight", tools: [], estimatedTokens: 0, droppedToolNames: [] },
    });
    assert.ok(reb.diagnostics.trimmedL0Entries >= 12, `Expected L0 trimming, got ${JSON.stringify(reb.diagnostics)}`);
    assert.equal(reb.diagnostics.droppedHistoryTurns, 0, `Expected 0 dropped history turns, got ${JSON.stringify(reb.diagnostics)}`);
    assert.equal(reb.history?.length, 16);
  }

  // F-04 semantic verification: S2ExecutorAdapter enforces multi-step per-turn maxCostUsd accumulation even when global SpendTracker is disabled (enabled=false),
  // while separate turns sharing a conversation taskId keep per-turn maxSpendUsdPerTurn without cross-turn poisoning.
  const turnCapCtrl = createControlledProvider({
    providerId: "faux-turncap",
    models: [
      {
        id: "m-priced",
        name: "Priced",
        api: "openai-completions",
        provider: "faux-turncap",
        baseUrl: "http://127.0.0.1:9/v1",
        reasoning: false,
        input: ["text"],
        // $10 / 1M input ($0.00001 / token), so ~1,500-token Step 0 preflight is ~$0.015 (< $0.05),
        // Step 0 settles at $0.042, and Step 1 min-input (~$0.015) pushes $0.042 + $0.015 = $0.057 > $0.05!
        cost: { input: 10, output: 10, cacheRead: 10, cacheWrite: 10 },
        contextWindow: 128_000,
        maxTokens: 64,
      },
    ],
  });
  const mpTurnCap = createModelPort({ models: makeModels(turnCapCtrl.provider) });
  assert.equal(mpTurnCap.getBudgetStatus().enabled, false, "Default SpendTracker budget must be disabled (opt-in)");
  const kDir = makeTempDir("silan-f04-turncap-");
  try {
    const kernel = new Microkernel({ dir: kDir });
    const s2 = new S2ExecutorAdapter({ modelPort: mpTurnCap, kernel });
    let providerCalls = 0;
    turnCapCtrl.setHandlers([
      (_ctx, model) => {
        providerCalls += 1;
        const msg = makeAssistantReply(
          model,
          "",
          { input: 4_000, output: 800, costTotal: 0.048, totalFromProvider: true },
          { stopReason: "toolUse" },
        );
        msg.content = [fauxToolCall("doc_catalog", {}, { id: "tc_step0" })];
        return msg;
      },
      (_ctx, model) => {
        providerCalls += 1;
        return makeAssistantReply(model, "SHOULD_NOT_DISPATCH_STEP_1", { input: 2_000, output: 500, costTotal: 0.025 });
      },
    ]);
    await assert.rejects(
      () =>
        s2.executeStep({
          runId: "run_f04_1",
          taskId: "shared_conv_task",
          spaceId: "sp_f04",
          compartmentId: "cmp_f04",
          botId: null,
          provider: "faux-turncap",
          modelId: "m-priced",
          staticSystemPrefix: "Short.",
          dynamicContext: "",
          prompt: "Inspect files.",
          allowedTools: ["doc_catalog"],
          capCeiling: { ...READ_ONLY_CAP, allowedRights: ["ReadPlain"], maxSpendUsdPerTurn: 0.05 },
          mountedFolders: [],
          maxCostUsd: 0.05,
          s2Backend: makeNoopBackend(),
          s2PromptBundle: DEFAULT_S2_PROMPT_BUNDLE,
          signal: new AbortController().signal,
        }),
      /BudgetExceeded/i,
    );
    assert.equal(providerCalls, 1, "S2BudgetRuntime must block Step 1 before provider dispatch once cumulative turn spend + step1 min_input > maxCostUsd");

    turnCapCtrl.setHandlers([
      (_ctx, model) => makeAssistantReply(model, "TURN_2_FRESH_PER_TURN_CAP_OK", { input: 20, output: 10, costTotal: 0.03 }),
    ]);
    const turn2 = await s2.executeStep({
      runId: "run_f04_2",
      taskId: "shared_conv_task",
      spaceId: "sp_f04",
      compartmentId: "cmp_f04",
      botId: null,
      provider: "faux-turncap",
      modelId: "m-priced",
      staticSystemPrefix: "Short.",
      dynamicContext: "",
      prompt: "Quick reply.",
      allowedTools: [],
      capCeiling: { ...READ_ONLY_CAP, allowedRights: ["ReadPlain"], maxSpendUsdPerTurn: 0.05 },
      mountedFolders: [],
      maxCostUsd: 0.05,
      s2Backend: makeNoopBackend(),
      s2PromptBundle: DEFAULT_S2_PROMPT_BUNDLE,
      signal: new AbortController().signal,
    });
    assert.equal(turn2.text, "TURN_2_FRESH_PER_TURN_CAP_OK");
  } finally {
    fs.rmSync(kDir, { recursive: true, force: true });
  }
});
