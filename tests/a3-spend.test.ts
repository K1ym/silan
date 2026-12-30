import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { Api, AssistantMessage, AssistantMessageEvent, Model, Models } from "@earendil-works/pi-ai";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import {
  BotCapPresetSchema,
  DAEMON_EVENT_TYPES,
  DEFAULT_BOT_CAP_PRESET,
  hasExplicitTurnSpendCap,
  SpendRecordSchema,
  UpdateTrustCellEnvelopeInputSchema,
  type DaemonEvent,
  type SpendRecord,
} from "../packages/contracts/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import {
  buildClaudeCliArgs,
  ClaudeCliExecutorAdapter,
  CodexExecutorAdapter,
  PiCodingExecutorAdapter,
  resolveEffectiveStepCostCapUsd,
  S2ExecutorAdapter,
  type ExecutorPort,
  type ExecutorStepRequest,
  type ObservedUsageTelemetry,
} from "../packages/ports/src/executor/index.ts";
import {
  BudgetExceededError,
  createModelPort,
  ModelTurnFailedError,
  SpendTracker,
  UnrepresentableSpendCapError,
  UnverifiedModelPricingError,
  type SpendPersistenceStore,
} from "../packages/ports/src/model/index.ts";
import { computeFinalTurnUsageSummary } from "../packages/ports/src/model/stream-helpers.ts";
import { PreSendSecretScanner } from "../packages/secrets/src/index.ts";
import {
  insertSpendRecord,
  queryRunSpendSummary,
  querySpendSummary,
  readSpendBudget,
  writeSpendBudget,
  type LedgerHelpers,
} from "../apps/daemon/src/stores/ledger.ts";
import { initDaemonSchema } from "../apps/daemon/src/stores/mappers.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { launchAsyncSubtask } from "../apps/daemon/src/runtime/collaboration-async.ts";

const LEGACY_SPEND_COLUMNS = [
  "id",
  "space_id",
  "task_id",
  "provider",
  "model",
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
  "cost_usd",
  "cached_ratio",
  "turn_weight",
  "utc_day",
  "recorded_at_ms",
];

function makeTempDir(t: test.TestContext, prefix = "silan-a3-spend-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeLedgerHelpers(db: DatabaseSync, nowMs: () => number): LedgerHelpers {
  let cursor = 0;
  return {
    db,
    nowMs,
    runInTx: (fn) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const out = fn();
        db.exec("COMMIT");
        return out.result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    insertEventInTx: (p): DaemonEvent => ({
      cursor: ++cursor,
      type: p.type,
      spaceId: p.spaceId ?? null,
      entityId: p.entityId,
      authorityEpoch: p.authorityEpoch,
      timestampMs: p.timestampMs ?? nowMs(),
      payload: p.payload ?? {},
    }),
  };
}

function makeZeroUsageMessage(
  model: Model<Api>,
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"] = "stop",
): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: Date.now(),
  };
}

type CustomStreamPlan =
  | { kind: "done"; message: AssistantMessage }
  | { kind: "reject_no_activity"; error: Error; delayMs?: number }
  | { kind: "reject_after_text"; delta: string; error: Error };

function createCustomModels(providerId: string, modelDef: Model<Api>, plans: CustomStreamPlan[]): {
  models: Models;
  dispatchCalls: number[];
} {
  let idx = 0;
  const dispatchCalls: number[] = [];
  const base = fauxProvider({
    provider: providerId,
    models: [
      {
        id: modelDef.id,
        reasoning: modelDef.reasoning,
        contextWindow: modelDef.contextWindow,
        maxTokens: modelDef.maxTokens,
        cost: modelDef.cost,
      },
    ],
  });
  const models = createModels();
  models.setProvider({
    ...base.provider,
    streamSimple: (model: Model<Api>) => {
      const plan = plans[Math.min(idx, plans.length - 1)]!;
      const callIdx = idx++;
      dispatchCalls.push(callIdx);

      if (plan.kind === "done") {
        const msg = plan.message;
        const resultPromise = Promise.resolve(msg);
        return {
          async *[Symbol.asyncIterator](): AsyncGenerator<AssistantMessageEvent> {
            yield { type: "start", partial: msg };
            for (const block of msg.content) {
              if (block.type === "text" && block.text) {
                yield { type: "text_delta", contentIndex: 0, delta: block.text, partial: msg };
              }
            }
            yield { type: "done", reason: msg.stopReason === "toolUse" ? "toolUse" : "stop", message: msg };
          },
          result: () => resultPromise,
        } as unknown as ReturnType<Models["streamSimple"]>;
      }

      if (plan.kind === "reject_no_activity") {
        const resultPromise = new Promise<AssistantMessage>((_, rej) => {
          setTimeout(() => rej(plan.error), plan.delayMs ?? 10);
        });
        resultPromise.catch(() => {});
        return {
          async *[Symbol.asyncIterator](): AsyncGenerator<AssistantMessageEvent> {
            await new Promise((r) => setTimeout(r, plan.delayMs ?? 10));
            throw plan.error;
          },
          result: () => resultPromise,
        } as unknown as ReturnType<Models["streamSimple"]>;
      }

      const partial = makeZeroUsageMessage(model, [{ type: "text", text: plan.delta }], "error");
      const resultPromise = new Promise<AssistantMessage>((_, rej) => {
        setTimeout(() => rej(plan.error), 15);
      });
      resultPromise.catch(() => {});
      return {
        async *[Symbol.asyncIterator](): AsyncGenerator<AssistantMessageEvent> {
          yield { type: "start", partial };
          yield { type: "text_delta", contentIndex: 0, delta: plan.delta, partial };
          await new Promise((r) => setTimeout(r, 10));
          throw plan.error;
        },
        result: () => resultPromise,
      } as unknown as ReturnType<Models["streamSimple"]>;
    },
  });
  return { models, dispatchCalls };
}

test("A3-Spend-1: onBeforeProviderDispatch runs strictly before real provider dispatch, free $0 model reports 'reported', and SpendRecordSchema stays backward-compatible", async () => {
  assert.ok(DAEMON_EVENT_TYPES.includes("workspace_grant.created"));
  assert.ok(DAEMON_EVENT_TYPES.includes("workspace_grant.revoked"));

  // Legacy SpendRecord without optional A3 fields still parses cleanly.
  const legacy = SpendRecordSchema.parse({
    id: "sp_legacy_1",
    spaceId: "spc_1",
    taskId: "task_1",
    provider: "faux-ai",
    model: "paid",
    inputTokens: 100,
    outputTokens: 20,
    costUsd: 0.01,
    recordedAtMs: 1_700_000_000_000,
  });
  assert.equal(legacy.runId, undefined);
  assert.equal(legacy.turnId, undefined);
  assert.equal(legacy.usageOrigin, undefined);

  const callOrder: string[] = [];
  const faux = fauxProvider({
    provider: "faux-a3",
    models: [
      {
        id: "paid-model",
        contextWindow: 128_000,
        maxTokens: 1024,
        cost: { input: 20, output: 100, cacheRead: 2, cacheWrite: 25 },
      },
      {
        id: "free-model",
        contextWindow: 128_000,
        maxTokens: 1024,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  });
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses([
    () => {
      callOrder.push("provider:paid");
      return fauxAssistantMessage([fauxText("paid ok")], { stopReason: "stop" });
    },
    () => {
      callOrder.push("provider:free");
      return fauxAssistantMessage([fauxText("free ok")], { stopReason: "stop" });
    },
  ]);

  const settled: SpendRecord[] = [];
  const port = createModelPort({
    models,
    budget: { dailyLimitUsd: 0.25, perTaskLimitUsd: 0.25 },
    modelMetadataOverrides: {
      "faux-a3/free-model": { pricingMode: "free" },
    },
  });

  let preflightDispatchCount = 0;
  // Local pre-flight errors MUST NEVER invoke onBeforeProviderDispatch!
  assert.throws(
    () =>
      port.streamTurn({
        provider: "faux-a3",
        modelId: "missing-model",
        staticSystemPrefix: "You are Silan.",
        userText: "hi",
        onBeforeProviderDispatch: () => { preflightDispatchCount += 1; },
      }),
    /ModelNotFound/,
  );
  assert.throws(
    () =>
      port.streamTurn({
        provider: "faux-a3",
        modelId: "paid-model",
        staticSystemPrefix: "You are Silan.",
        userText: "hi",
        runId: "   ",
        onBeforeProviderDispatch: () => { preflightDispatchCount += 1; },
      }),
    /InvalidRunId/,
  );
  assert.throws(
    () =>
      port.streamTurn({
        provider: "faux-a3",
        modelId: "paid-model",
        staticSystemPrefix: "You are Silan.",
        userText: "hi",
        turnId: "bad\nctrl",
        onBeforeProviderDispatch: () => { preflightDispatchCount += 1; },
      }),
    /InvalidTurnId/,
  );
  assert.throws(
    () =>
      port.streamTurn({
        provider: "faux-a3",
        modelId: "paid-model",
        staticSystemPrefix: "You are Silan.",
        userText: "hi",
        estimatedMinCostUsd: 1.0,
        onBeforeProviderDispatch: () => { preflightDispatchCount += 1; },
      }),
    (err: unknown) => err instanceof BudgetExceededError,
  );
  assert.equal(preflightDispatchCount, 0, "Local pre-flight failures must never trigger onBeforeProviderDispatch");
  assert.equal(port.getSpendRecords().length, 0);

  // Paid model: onBeforeProviderDispatch fires strictly before provider call, propagates runId/turnId/reported.
  const paidRes = await port.completeTurn({
    provider: "faux-a3",
    modelId: "paid-model",
    spaceId: "spc_a3",
    taskId: "task_custom",
    runId: "run_paid_1",
    turnId: "turn_paid_1",
    staticSystemPrefix: "You are Silan.",
    userText: "summarize notes",
    onBeforeProviderDispatch: () => { callOrder.push("before:paid"); },
    onSpendSettled: (rec) => { settled.push(rec); },
  });
  assert.deepEqual(callOrder, ["before:paid", "provider:paid"]);
  assert.equal(paidRes.spendRecord.runId, "run_paid_1");
  assert.equal(paidRes.spendRecord.turnId, "turn_paid_1");
  assert.equal(paidRes.spendRecord.taskId, "task_custom");
  assert.equal(paidRes.spendRecord.usageOrigin, "reported");
  assert.equal(paidRes.usage.usageOrigin, "reported");
  assert.ok(paidRes.spendRecord.costUsd > 0);

  // Free $0 model with reported tokens > 0 MUST settle as "reported" (NOT "unavailable").
  const freeRes = await port.completeTurn({
    provider: "faux-a3",
    modelId: "free-model",
    spaceId: "spc_a3",
    runId: "run_free_1",
    turnId: "turn_free_1",
    staticSystemPrefix: "You are Silan.",
    userText: "hello local free model",
    onBeforeProviderDispatch: () => { callOrder.push("before:free"); },
    onSpendSettled: (rec) => { settled.push(rec); },
  });
  assert.deepEqual(callOrder, ["before:paid", "provider:paid", "before:free", "provider:free"]);
  assert.equal(freeRes.spendRecord.costUsd, 0);
  assert.ok(freeRes.spendRecord.inputTokens > 0 || freeRes.spendRecord.outputTokens > 0);
  assert.equal(freeRes.spendRecord.usageOrigin, "reported");
  assert.equal(settled.length, 2);
  assert.equal(settled[1]!.usageOrigin, "reported");
});

test("A3-Spend-2: reject without activity settles 'unavailable' before rejecting, reject with activity settles 'estimated', all-0 completed turn is 'unavailable', and recordSpend failure holds reservation", async () => {
  const paidModel: Model<Api> = {
    id: "custom-paid",
    name: "Custom Paid",
    api: "openai-completions",
    provider: "custom-a3",
    baseUrl: "http://127.0.0.1:1",
    reasoning: false,
    input: ["text"],
    cost: { input: 10, output: 50, cacheRead: 1, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 1000,
  };

  // Direct unit check: all-0 unestimatable fallback never returns null -> "unavailable".
  const zeroFallback = computeFinalTurnUsageSummary({
    model: paidModel,
    msg: undefined,
    allowActivityFallback: true,
    sawProviderActivity: true,
    emittedOutputChars: 0,
    estInputTokens: 0,
  });
  assert.equal(zeroFallback.usageOrigin, "unavailable");
  assert.equal(zeroFallback.costUsd, 0);

  const { models } = createCustomModels("custom-a3", paidModel, [
    // 1. Reject with NO provider activity (consumed)
    { kind: "reject_no_activity", error: new Error("ECONNRESET before response"), delayMs: 10 },
    // 2. Reject with NO provider activity (unconsumed background settlement)
    { kind: "reject_no_activity", error: new Error("ECONNRESET unconsumed"), delayMs: 10 },
    // 3. Reject AFTER streamed text delta (no reported usage -> estimated)
    { kind: "reject_after_text", delta: "Partial answer streamed before socket drop", error: new Error("MidStreamDrop") },
    // 4. Completed turn with ALL-0 reported usage (must NOT falsely report verified $0!)
    { kind: "done", message: makeZeroUsageMessage(paidModel, [{ type: "text", text: "done without usage" }]) },
  ]);

  let asyncPersistCompleted = 0;
  const persisted: SpendRecord[] = [];
  const asyncStore: SpendPersistenceStore = {
    getDailySpendUsd: () => persisted.reduce((s, r) => s + r.costUsd, 0),
    getTaskSpendUsd: (tid) => persisted.filter((r) => r.taskId === tid).reduce((s, r) => s + r.costUsd, 0),
    recordSpend: async (rec) => {
      await new Promise((r) => setTimeout(r, 25));
      persisted.push(rec);
      asyncPersistCompleted += 1;
    },
    getRecords: () => persisted,
  };

  const port = createModelPort({
    models,
    spendStore: asyncStore,
    budget: { dailyLimitUsd: 5, perTaskLimitUsd: 5 },
  });

  // 1) Consumed reject with no activity MUST wait for async recordSpend settlement BEFORE rejecting!
  const settled1: SpendRecord[] = [];
  await assert.rejects(
    () =>
      port.completeTurn({
        provider: "custom-a3",
        modelId: "custom-paid",
        spaceId: "spc_1",
        runId: "run_rej_no_act",
        turnId: "turn_rej_1",
        staticSystemPrefix: "You are Silan.",
        userText: "run check",
        onSpendSettled: (r) => { settled1.push(r); },
      }),
    /ECONNRESET/,
  );
  assert.equal(asyncPersistCompleted, 1, "completeTurn reject must await async spend settlement before rejecting");
  assert.equal(settled1.length, 1);
  assert.equal(settled1[0]!.usageOrigin, "unavailable");
  assert.equal(settled1[0]!.costUsd, 0);
  assert.equal(settled1[0]!.runId, "run_rej_no_act");

  // 2) Unconsumed handle whose piStream.result() rejects still settles via background handler as "unavailable".
  let bgSettled: SpendRecord | null = null;
  const bgDone = new Promise<void>((resolve) => {
    port.streamTurn({
      provider: "custom-a3",
      modelId: "custom-paid",
      spaceId: "spc_1",
      runId: "run_rej_bg",
      staticSystemPrefix: "You are Silan.",
      userText: "unconsumed check",
      onSpendSettled: (r) => {
        bgSettled = r;
        resolve();
      },
    });
  });
  await bgDone;
  assert.ok(bgSettled);
  assert.equal((bgSettled as SpendRecord).usageOrigin, "unavailable");
  assert.equal((bgSettled as SpendRecord).runId, "run_rej_bg");

  // 3) Reject after streamed text activity awaits settlement and records "estimated" with positive cost.
  const settled3: SpendRecord[] = [];
  await assert.rejects(
    () =>
      port.completeTurn({
        provider: "custom-a3",
        modelId: "custom-paid",
        spaceId: "spc_1",
        runId: "run_rej_est",
        staticSystemPrefix: "You are Silan.",
        userText: "Write a detailed paragraph about winter print paper.",
        onSpendSettled: (r) => { settled3.push(r); },
      }),
    /MidStreamDrop/,
  );
  assert.equal(settled3.length, 1);
  assert.equal(settled3[0]!.usageOrigin, "estimated");
  assert.ok(settled3[0]!.costUsd > 0, "Active stream fallback must estimate positive cost");

  // 4) Completed turn returning all-0 usage MUST be tagged "unavailable" (never misreported as verified $0).
  const zeroRes = await port.completeTurn({
    provider: "custom-a3",
    modelId: "custom-paid",
    spaceId: "spc_1",
    runId: "run_zero_done",
    staticSystemPrefix: "You are Silan.",
    userText: "hello",
  });
  assert.equal(zeroRes.spendRecord.costUsd, 0);
  assert.equal(zeroRes.spendRecord.usageOrigin, "unavailable");
  assert.equal(zeroRes.usage.usageOrigin, "unavailable");

  // 5) recordSpend failure on rejected stream preserves fail-closed budget reservation & surfaces isSpendError.
  const { models: failModels } = createCustomModels("custom-fail", paidModel, [
    { kind: "reject_no_activity", error: new Error("UpstreamReset"), delayMs: 5 },
    { kind: "done", message: makeZeroUsageMessage(paidModel, [{ type: "text", text: "blocked" }]) },
  ]);
  const brokenPort = createModelPort({
    models: failModels,
    budget: { dailyLimitUsd: 0.08, perTaskLimitUsd: 0.08 },
    spendStore: {
      getDailySpendUsd: () => 0,
      getTaskSpendUsd: () => 0,
      recordSpend: () => { throw new Error("SimulatedSpendStoreWriteError"); },
    },
  });
  let firedDispatch = 0;
  let firedSettled = 0;
  await assert.rejects(
    () =>
      brokenPort.completeTurn({
        provider: "custom-fail",
        modelId: "custom-paid",
        staticSystemPrefix: "You are Silan.",
        userText: "hi",
        maxTokens: 1000,
        onBeforeProviderDispatch: () => { firedDispatch += 1; },
        onSpendSettled: () => { firedSettled += 1; },
      }),
    (err: unknown) => err instanceof ModelTurnFailedError && err.isSpendError === true,
  );
  assert.equal(firedDispatch, 1);
  assert.equal(firedSettled, 0);
  // Reservation (~$0.05 for 1000 maxTokens @ $50/M) MUST stay held fail-closed -> second turn exceeds $0.08 cap!
  assert.throws(
    () =>
      brokenPort.streamTurn({
        provider: "custom-fail",
        modelId: "custom-paid",
        staticSystemPrefix: "You are Silan.",
        userText: "hi again",
        maxTokens: 1000,
      }),
    (err: unknown) => err instanceof BudgetExceededError && err.scope === "daily",
  );
});

test("A3-Spend-3: S2ExecutorAdapter forwards runId/turnId/onBeforeProviderDispatch, preserves taskId, and latches 'unavailable' across later 'reported' steps", async (t) => {
  const dir = makeTempDir(t, "silan-a3-s2-spend-");
  const kernel = new Microkernel({ dir });
  t.after(() => kernel.close());

  const paidModel: Model<Api> = {
    id: "s2-paid",
    name: "S2 Paid",
    api: "openai-completions",
    provider: "custom-s2",
    baseUrl: "http://127.0.0.1:1",
    reasoning: false,
    input: ["text"],
    cost: { input: 20, output: 100, cacheRead: 2, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 1024,
  };

  // Step 0: returns tool call with ALL-0 usage ("unavailable").
  // Step 1: returns final reply with real reported tokens & cost ("reported").
  const step0Msg = makeZeroUsageMessage(
    paidModel,
    [fauxToolCall("doc_catalog", {}, { id: "tc_step0" })],
    "toolUse",
  );
  const step1Msg: AssistantMessage = {
    role: "assistant",
    content: [fauxText("Catalog checked and ready.")],
    api: paidModel.api,
    provider: paidModel.provider,
    model: paidModel.id,
    usage: {
      input: 500,
      output: 100,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 600,
      cost: { input: 0.01, output: 0.01, cacheRead: 0, cacheWrite: 0, total: 0.02 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  };

  const { models } = createCustomModels("custom-s2", paidModel, [
    { kind: "done", message: step0Msg },
    { kind: "done", message: step1Msg },
  ]);

  const dbPath = path.join(dir, "daemon.sqlite");
  const db = new DatabaseSync(dbPath);
  t.after(() => db.close());
  initDaemonSchema(db, { dailyLimitUsd: 10, perTaskLimitUsd: 5 }, { enableDetachedRuns: true });
  const helpers = makeLedgerHelpers(db, () => 1_700_000_000_000);

  const modelPort = createModelPort({
    models,
    spendStore: {
      getDailySpendUsd: () => 0,
      getTaskSpendUsd: () => 0,
      recordSpend: (rec) => {
        insertSpendRecord(helpers, rec, 1, { enforceBudget: false }, { enableDetachedRuns: true });
      },
    },
  });

  const scanner = new PreSendSecretScanner();
  scanner.setKnownSecrets([{ name: "API_SECRET", value: "sk-live-DO_NOT_SEND_99999999" }]);
  const adapter = new S2ExecutorAdapter({ modelPort, kernel, scanner });

  // Pre-flight secret block MUST NOT invoke onBeforeProviderDispatch or onUsageObserved.
  let blockedDispatchCount = 0;
  const blockedUsage: ObservedUsageTelemetry[] = [];
  await assert.rejects(
    () =>
      adapter.executeStep({
        runId: "run_blocked",
        turnId: "turn_blocked",
        spaceId: "spc_s2",
        compartmentId: "cmp_spc_s2",
        botId: null,
        provider: "custom-s2",
        modelId: "s2-paid",
        staticSystemPrefix: "You are Silan.",
        dynamicContext: "",
        prompt: "leak sk-live-DO_NOT_SEND_99999999",
        allowedTools: ["doc_catalog"],
        capCeiling: {
          allowedRights: ["ReadPlain"],
          allowFileWrite: false,
          allowBrowser: false,
          allowExternalEgress: false,
          maxSpendUsdPerTurn: 1,
        },
        maxToolSteps: 4,
        maxCostUsd: 1,
        onBeforeProviderDispatch: () => { blockedDispatchCount += 1; },
        onUsageObserved: (u) => { blockedUsage.push(u); },
        signal: new AbortController().signal,
      }),
    /PreSendSecretBlocked/,
  );
  assert.equal(blockedDispatchCount, 0);
  assert.equal(blockedUsage.length, 0);

  // Real 2-step S2 execution: Step 0 unavailable -> Step 1 reported -> aggregated & ledger MUST stay unavailable!
  let dispatchCount = 0;
  const observed: ObservedUsageTelemetry[] = [];
  const stepRes = await adapter.executeStep({
    runId: "run_s2_latch",
    turnId: "turn_s2_latch",
    taskId: "caller_task_preserved",
    spaceId: "spc_s2",
    compartmentId: "cmp_spc_s2",
    botId: null,
    provider: "custom-s2",
    modelId: "s2-paid",
    staticSystemPrefix: "You are Silan.",
    dynamicContext: "",
    prompt: "List workspace docs",
    allowedTools: ["doc_catalog"],
    capCeiling: {
      allowedRights: ["ReadPlain"],
      allowFileWrite: false,
      allowBrowser: false,
      allowExternalEgress: false,
      maxSpendUsdPerTurn: 1,
    },
    maxToolSteps: 4,
    maxCostUsd: 1,
    onBeforeProviderDispatch: () => { dispatchCount += 1; },
    onUsageObserved: (u) => { observed.push(u); },
    signal: new AbortController().signal,
  });

  assert.equal(dispatchCount, 2, "onBeforeProviderDispatch must fire once before each real model step");
  assert.equal(stepRes.usageOrigin, "unavailable", "Later reported step must never clear earlier unavailable step");
  assert.equal(stepRes.usage.costUsd, 0.02);
  assert.equal(observed.length, 2);
  assert.equal(observed[0]!.usageOrigin, "unavailable");
  assert.equal(observed[1]!.usageOrigin, "unavailable");
  assert.equal(observed[1]!.costUsd, 0.02);

  // Verify ledger persisted both records with runId, turnId, preserved caller taskId, and honest run summary!
  const summary = queryRunSpendSummary(db, "spc_s2", "run_s2_latch", { enableDetachedRuns: true });
  assert.equal(summary.recordCount, 2);
  assert.equal(summary.reportedCount, 1);
  assert.equal(summary.unavailableCount, 1);
  assert.equal(summary.hasUnavailableOrigin, true);
  assert.equal(summary.usageOrigin, "unavailable");
  assert.equal(summary.knownCostUsd, 0.02);

  const allRecords = querySpendSummary(db, () => 1_700_000_000_000, { spaceId: "spc_s2" }).records;
  assert.equal(allRecords.length, 2);
  assert.ok(allRecords.every((r) => r.taskId === "caller_task_preserved"), "Caller taskId must never be overwritten by runId");
  assert.ok(allRecords.every((r) => r.runId === "run_s2_latch" && r.turnId === "turn_s2_latch"));

  // Dispatched step whose recordSpend throws MUST emit usageOrigin: "unavailable" via onUsageObserved!
  const { models: writeErrModels } = createCustomModels("custom-s2-err", paidModel, [
    { kind: "done", message: step1Msg },
  ]);
  const brokenModelPort = createModelPort({
    models: writeErrModels,
    spendStore: {
      getDailySpendUsd: () => 0,
      getTaskSpendUsd: () => 0,
      recordSpend: () => { throw new Error("DiskFullSpendWriteError"); },
    },
  });
  const brokenAdapter = new S2ExecutorAdapter({ modelPort: brokenModelPort, kernel });
  const errObserved: ObservedUsageTelemetry[] = [];
  await assert.rejects(
    () =>
      brokenAdapter.executeStep({
        runId: "run_s2_write_err",
        turnId: "turn_s2_write_err",
        spaceId: "spc_s2",
        compartmentId: "cmp_spc_s2",
        botId: null,
        provider: "custom-s2-err",
        modelId: "s2-paid",
        staticSystemPrefix: "You are Silan.",
        dynamicContext: "",
        prompt: "trigger write failure",
        allowedTools: [],
        capCeiling: {
          allowedRights: ["ReadPlain"],
          allowFileWrite: false,
          allowBrowser: false,
          allowExternalEgress: false,
          maxSpendUsdPerTurn: 1,
        },
        maxToolSteps: 2,
        maxCostUsd: 1,
        onUsageObserved: (u) => { errObserved.push(u); },
        signal: new AbortController().signal,
      }),
    /DiskFullSpendWriteError/,
  );
  assert.equal(errObserved.length, 1);
  assert.equal(errObserved[0]!.usageOrigin, "unavailable");
});

test("A3-Spend-4: ledger & mappers gate new columns behind enableDetachedRuns, isolate spaces, aggregate origins honestly, and roll back cleanly", (t) => {
  const dir = makeTempDir(t, "silan-a3-ledger-");
  const now = 1_700_000_000_000;

  // 1) Default disabled: zero new columns, zero detached indexes, old SQL works, queryRunSpendSummary fails closed.
  const legacyDb = new DatabaseSync(path.join(dir, "legacy.sqlite"));
  t.after(() => legacyDb.close());
  initDaemonSchema(legacyDb);
  const legacyCols = (legacyDb.prepare(`PRAGMA table_info(spend_records)`).all() as Array<{ name: string }>).map(
    (c) => c.name,
  );
  assert.deepEqual(legacyCols, LEGACY_SPEND_COLUMNS);
  const legacyIndexes = (legacyDb.prepare(`PRAGMA index_list(spend_records)`).all() as Array<{ name: string }>)
    .map((i) => i.name)
    .filter((n) => !n.startsWith("sqlite_autoindex_"));
  assert.deepEqual(legacyIndexes, []);

  const legacyHelpers = makeLedgerHelpers(legacyDb, () => now);
  insertSpendRecord(
    legacyHelpers,
    {
      id: "sp_off_1",
      spaceId: "spc_a",
      taskId: "task_off",
      runId: "run_ignored_when_off",
      turnId: "turn_ignored_when_off",
      usageOrigin: "reported",
      provider: "p",
      model: "m",
      inputTokens: 50,
      outputTokens: 10,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.01,
      cachedRatio: 0,
      turnWeight: "lightweight",
      recordedAtMs: now,
    },
    1,
  );
  assert.equal(querySpendSummary(legacyDb, () => now, { spaceId: "spc_a" }).records.length, 1);
  assert.throws(
    () => queryRunSpendSummary(legacyDb, "spc_a", "run_ignored_when_off"),
    /DetachedExecutionDisabled/,
  );

  // 2) Explicitly enabled temp DB: creates columns + partial indexes, aggregates origins, isolates spaces.
  const detachedPath = path.join(dir, "detached.sqlite");
  let detachedDb = new DatabaseSync(detachedPath);
  t.after(() => detachedDb.close());
  initDaemonSchema(detachedDb, undefined, { enableDetachedRuns: true });
  const detachedCols = (detachedDb.prepare(`PRAGMA table_info(spend_records)`).all() as Array<{ name: string }>).map(
    (c) => c.name,
  );
  assert.deepEqual(detachedCols, [...LEGACY_SPEND_COLUMNS, "run_id", "turn_id", "usage_origin"]);

  const h = makeLedgerHelpers(detachedDb, () => now);
  const base = {
    provider: "p",
    model: "m",
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cachedRatio: 0,
    turnWeight: "heavyweight" as const,
    recordedAtMs: now,
  };

  // Empty run -> usageOrigin null (not falsely verified $0).
  const empty = queryRunSpendSummary(detachedDb, "spc_a", "run_empty", { enableDetachedRuns: true });
  assert.equal(empty.recordCount, 0);
  assert.equal(empty.usageOrigin, null);
  assert.equal(empty.knownCostUsd, 0);

  // Free $0 reported run -> knownCostUsd 0, usageOrigin "reported".
  insertSpendRecord(
    h,
    { ...base, id: "sp_free", spaceId: "spc_a", runId: "run_free", inputTokens: 100, outputTokens: 20, costUsd: 0, usageOrigin: "reported" },
    1,
    undefined,
    { enableDetachedRuns: true },
  );
  const freeSum = queryRunSpendSummary(detachedDb, "spc_a", "run_free", { enableDetachedRuns: true });
  assert.equal(freeSum.knownCostUsd, 0);
  assert.equal(freeSum.usageOrigin, "reported");
  assert.equal(freeSum.reportedCount, 1);

  // Reported + estimated + turnId continuation -> "estimated" with exact sum; foreign space isolated.
  insertSpendRecord(
    h,
    { ...base, id: "sp_est_1", spaceId: "spc_a", runId: "run_est", turnId: "turn_est", inputTokens: 100, outputTokens: 20, costUsd: 0.015, usageOrigin: "reported" },
    1,
    { enableDetachedRuns: true },
  );
  insertSpendRecord(
    h,
    { ...base, id: "sp_est_2", spaceId: "spc_a", turnId: "turn_est", inputTokens: 50, outputTokens: 10, costUsd: 0.005, usageOrigin: "estimated" },
    1,
    undefined,
    { enableDetachedRuns: true },
  );
  insertSpendRecord(
    h,
    { ...base, id: "sp_other_space", spaceId: "spc_b", runId: "run_est", turnId: "turn_est", inputTokens: 999, outputTokens: 999, costUsd: 9.99, usageOrigin: "unavailable" },
    1,
    undefined,
    { enableDetachedRuns: true },
  );
  const estSum = queryRunSpendSummary(detachedDb, "spc_a", "run_est", {
    enableDetachedRuns: true,
    turnId: "turn_est",
  });
  assert.equal(estSum.knownCostUsd, 0.02);
  assert.equal(estSum.usageOrigin, "estimated");
  assert.equal(estSum.hasEstimatedOrigin, true);
  assert.equal(estSum.hasUnavailableOrigin, false);
  assert.equal(estSum.recordCount, 2);

  // Reported + unavailable -> "unavailable" while preserving partial knownCostUsd (never masks unknown as verified $0).
  insertSpendRecord(
    h,
    { ...base, id: "sp_mix_1", spaceId: "spc_a", runId: "run_mix", inputTokens: 200, outputTokens: 40, costUsd: 0.03, usageOrigin: "reported" },
    1,
    undefined,
    { enableDetachedRuns: true },
  );
  insertSpendRecord(
    h,
    { ...base, id: "sp_mix_2", spaceId: "spc_a", runId: "run_mix", inputTokens: 0, outputTokens: 0, costUsd: 0, usageOrigin: "unavailable" },
    1,
    undefined,
    { enableDetachedRuns: true },
  );
  const mixSum = queryRunSpendSummary(detachedDb, "spc_a", "run_mix", { enableDetachedRuns: true });
  assert.equal(mixSum.knownCostUsd, 0.03);
  assert.equal(mixSum.usageOrigin, "unavailable");
  assert.equal(mixSum.hasUnavailableOrigin, true);
  assert.equal(mixSum.reportedCount, 1);
  assert.equal(mixSum.unavailableCount, 1);

  // 3) Safe rollback: reopen same temp DB with enableDetachedRuns=false -> old SQL still works, detached query fails closed.
  detachedDb.close();
  detachedDb = new DatabaseSync(detachedPath);
  initDaemonSchema(detachedDb, undefined, { enableDetachedRuns: false });
  const hRollback = makeLedgerHelpers(detachedDb, () => now);
  insertSpendRecord(
    hRollback,
    { ...base, id: "sp_after_rb", spaceId: "spc_a", inputTokens: 10, outputTokens: 5, costUsd: 0.001 },
    1,
  );
  assert.ok(querySpendSummary(detachedDb, () => now, { spaceId: "spc_a" }).records.some((r) => r.id === "sp_after_rb"));
  assert.throws(
    () => queryRunSpendSummary(detachedDb, "spc_a", "run_mix", { enableDetachedRuns: false }),
    /DetachedExecutionDisabled/,
  );
});

test("A3-Spend-5: Opt-in budget defaults to enabled=false, supports daily-only cap, reports honest unpriced counts, and blocks unpriced models under active budget (Blocker-1)", async (t) => {
  const dir = makeTempDir(t, "silan-a3-optin-");
  const now = 1_700_000_000_000;

  // 1) Fresh SpendTracker & initDaemonSchema start with enabled: false (no $25/$5 small cap!)
  const tracker = new SpendTracker({
    nowMs: () => now,
    resolvePricingStatus: (_prov, mod) => (mod === "unpriced-local" ? "unknown" : "known"),
  });
  const initStatus = tracker.getBudgetStatus();
  assert.equal(initStatus.enabled, false);
  assert.equal(initStatus.dailyCapUsd, null);
  assert.equal(initStatus.perTaskCapUsd, null);
  assert.equal(initStatus.unpricedRecordCount, 0);
  assert.equal(initStatus.hasUnpricedUsage, false);
  assert.equal(initStatus.costKnown, true);
  assert.doesNotThrow(() =>
    tracker.checkCanSpend({
      taskId: "t_big",
      estimatedCostUsd: 80,
      pricingStatus: "unknown",
      provider: "local",
      modelId: "unpriced-local",
    }),
  );

  // Recording an unpriced turn flips hasUnpricedUsage=true and costKnown=false
  await tracker.recordSpend({
    id: "sp_unpriced_1",
    spaceId: "spc_1",
    taskId: "t_big",
    provider: "local",
    model: "unpriced-local",
    inputTokens: 400,
    outputTokens: 120,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    cachedRatio: 0,
    turnWeight: "lightweight",
    recordedAtMs: now,
  });
  const afterUnpriced = tracker.getBudgetStatus();
  assert.equal(afterUnpriced.unpricedRecordCount, 1);
  assert.equal(afterUnpriced.hasUnpricedUsage, true);
  assert.equal(afterUnpriced.costKnown, false);

  // Enabling a daily-only budget ($100, perTaskLimitUsd omitted/null) blocks unknown pricing with 402 UnverifiedModelPricingError,
  // while allowing a single priced task of $40 (> old $5 cap)!
  tracker.setBudget({ dailyLimitUsd: 100 });
  assert.equal(tracker.getBudgetStatus().enabled, true);
  assert.equal(tracker.getBudgetStatus().dailyCapUsd, 100);
  assert.equal(tracker.getBudgetStatus().perTaskCapUsd, null);
  assert.throws(
    () =>
      tracker.checkCanSpend({
        taskId: "t_big",
        estimatedCostUsd: 0,
        pricingStatus: "unknown",
        provider: "local",
        modelId: "unpriced-local",
      }),
    (err: unknown) =>
      err instanceof UnverifiedModelPricingError &&
      err instanceof BudgetExceededError &&
      err.status === 402 &&
      err.code === "UnverifiedModelPricingUnderActiveBudget",
  );
  assert.doesNotThrow(() =>
    tracker.checkCanSpend({
      taskId: "t_big",
      estimatedCostUsd: 40,
      pricingStatus: "known",
      provider: "openai",
      modelId: "gpt-4o",
    }),
  );

  // allowUnpricedUsage=true permits unpriced usage under global budget, EXCEPT when caller passes explicit per-turn maxCostUsd!
  tracker.setBudget({ dailyLimitUsd: 100, allowUnpricedUsage: true });
  assert.doesNotThrow(() =>
    tracker.checkCanSpend({
      pricingStatus: "unknown",
      provider: "local",
      modelId: "unpriced-local",
    }),
  );
  assert.throws(
    () =>
      tracker.checkCanSpend({
        pricingStatus: "unknown",
        provider: "local",
        modelId: "unpriced-local",
        explicitMaxCostUsd: 2,
      }),
    (err: unknown) => err instanceof UnverifiedModelPricingError && err.limitUsd === 2,
  );

  // 2) SQLite daemon_meta opt-in persistence & querySpendSummary honest unpriced reporting (zero extra spend_records columns)
  const db = new DatabaseSync(path.join(dir, "optin.sqlite"));
  t.after(() => db.close());
  initDaemonSchema(db);
  const dbBudget0 = readSpendBudget(db);
  assert.equal(dbBudget0.enabled, false);
  assert.equal(dbBudget0.dailyCapUsd, null);
  assert.equal(dbBudget0.perTaskCapUsd, null);

  const helpers = makeLedgerHelpers(db, () => now);
  insertSpendRecord(
    helpers,
    {
      id: "sp_db_big",
      spaceId: "spc_1",
      taskId: "t_1",
      provider: "openai",
      model: "gpt-4o",
      inputTokens: 10_000,
      outputTokens: 5_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 45,
      cachedRatio: 0,
      turnWeight: "heavyweight",
      recordedAtMs: now,
    },
    1,
    { enforceBudget: true },
  );
  assert.equal(querySpendSummary(db, () => now).costKnown, true);

  insertSpendRecord(
    helpers,
    {
      id: "sp_db_unpriced",
      spaceId: "spc_1",
      taskId: "t_1",
      provider: "custom-gw",
      model: "mystery-70b",
      inputTokens: 500,
      outputTokens: 100,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0,
      cachedRatio: 0,
      turnWeight: "lightweight",
      recordedAtMs: now + 1,
    },
    1,
    { enforceBudget: true },
  );
  const sumAfterUnpriced = querySpendSummary(db, () => now);
  assert.equal(sumAfterUnpriced.unpricedRecordCount, 1);
  assert.equal(sumAfterUnpriced.hasUnpricedUsage, true);
  assert.equal(sumAfterUnpriced.costKnown, false);

  writeSpendBudget(db, { dailyLimitUsd: 50 });
  assert.throws(
    () =>
      insertSpendRecord(
        helpers,
        {
          id: "sp_db_over",
          spaceId: "spc_1",
          taskId: "t_2",
          provider: "openai",
          model: "gpt-4o",
          inputTokens: 1_000,
          outputTokens: 500,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 10,
          cachedRatio: 0,
          turnWeight: "heavyweight",
          recordedAtMs: now + 2,
        },
        1,
        { enforceBudget: true },
      ),
    /DailySpendCapExceeded/,
  );

  // 3) External CLI adapters (Claude CLI + Pi): omit --max-budget-usd when unbounded, reject unknown pricing when maxCostUsd is active
  assert.equal(buildClaudeCliArgs(null).includes("--max-budget-usd"), false);
  assert.equal(buildClaudeCliArgs(0).includes("--max-budget-usd"), false);
  assert.equal(buildClaudeCliArgs(0.5).includes("--max-budget-usd"), true);

  const claudeAdapter = new ClaudeCliExecutorAdapter({ binaryPath: "/nonexistent/claude-never-spawned" });
  await assert.rejects(
    () =>
      claudeAdapter.executeStep({
        runId: "r_cl_unpriced",
        spaceId: "spc_1",
        compartmentId: "cmp_1",
        botId: null,
        provider: "my-unpriced-gw",
        modelId: "unknown-llm",
        customGateway: { providerId: "my-unpriced-gw", baseUrl: "http://127.0.0.1:19999/v1" },
        staticSystemPrefix: "sys",
        dynamicContext: "",
        prompt: "hi",
        allowedTools: [],
        capCeiling: {
          allowedRights: ["ReadPlain"],
          allowFileWrite: false,
          allowBrowser: false,
          allowExternalEgress: false,
          maxSpendUsdPerTurn: null,
        },
        maxCostUsd: 0.5,
        signal: new AbortController().signal,
      }),
    (err: unknown) => err instanceof UnverifiedModelPricingError && err.status === 402,
  );

  const piAdapter = new PiCodingExecutorAdapter({
    configureModelRuntime: (rt) => {
      const fp = fauxProvider({
        provider: "pi-unpriced",
        models: [{ id: "m-zero", contextWindow: 32_000, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
      });
      rt.registerNativeProvider(fp.provider);
    },
    createSessionFn: async () => {
      throw new Error("SessionMustNotStartWhenPricingUnverified");
    },
  });
  await assert.rejects(
    () =>
      piAdapter.executeStep({
        runId: "r_pi_unpriced",
        spaceId: "spc_1",
        compartmentId: "cmp_1",
        botId: null,
        provider: "pi-unpriced",
        modelId: "m-zero",
        staticSystemPrefix: "sys",
        dynamicContext: "",
        prompt: "hi",
        allowedTools: [],
        capCeiling: {
          allowedRights: ["ReadPlain"],
          allowFileWrite: false,
          allowBrowser: false,
          allowExternalEgress: false,
          maxSpendUsdPerTurn: null,
        },
        maxCostUsd: 0.5,
        signal: new AbortController().signal,
      }),
    (err: unknown) => err instanceof UnverifiedModelPricingError && err.status === 402,
  );
});

test("A3-Spend-6: Large >$100 global budgets uncapped, enabled=false >$100 cumulative unblocked, perTaskLimitUsd concurrent subtask reservation & /resume taskId preservation, and Codex exact-provider pricing isolation", async () => {
  // 1) Claude CLI flag bounds (> $100 preserved, < $0.01 never inflated) & TrustCell update schema > $10
  const claudeArgs250 = buildClaudeCliArgs(250);
  const idx250 = claudeArgs250.indexOf("--max-budget-usd");
  assert.notEqual(idx250, -1);
  assert.equal(claudeArgs250[idx250 + 1], "250.0000");

  const claudeArgsTiny = buildClaudeCliArgs(0.002);
  const idxTiny = claudeArgsTiny.indexOf("--max-budget-usd");
  assert.notEqual(idxTiny, -1);
  assert.equal(claudeArgsTiny[idxTiny + 1], "0.0020");

  assert.equal(UpdateTrustCellEnvelopeInputSchema.safeParse({ maxCostUsdPerOp: 25 }).success, true);

  // 2) CodexExecutorAdapter MUST NOT borrow OpenAI pricing for non-OpenAI providers/gateways
  const codexCustom = new CodexExecutorAdapter({
    codexFactory: () => ({
      startThread: () => ({
        id: "thr_priv_gw",
        async runStreamed() {
          return {
            events: (async function* () {
              yield { type: "thread.started" as const, thread_id: "thr_priv_gw" };
              yield { type: "item.completed" as const, item: { id: "m1", type: "agent_message" as const, text: "ok" } };
              yield {
                type: "turn.completed" as const,
                usage: {
                  input_tokens: 100_000,
                  output_tokens: 10_000,
                  cached_input_tokens: 0,
                  cache_write_input_tokens: 0,
                  reasoning_output_tokens: 0,
                },
              };
            })(),
          };
        },
      }),
      resumeThread: () => {
        throw new Error("not used");
      },
    }),
  });
  const privRes = await codexCustom.executeStep({
    runId: "r_priv_codex",
    spaceId: "spc_1",
    compartmentId: "cmp_1",
    botId: null,
    provider: "my-private-gateway",
    modelId: "gpt-4o",
    staticSystemPrefix: "sys",
    dynamicContext: "",
    prompt: "check",
    allowedTools: [],
    capCeiling: DEFAULT_BOT_CAP_PRESET,
    maxCostUsd: 0,
    signal: new AbortController().signal,
  });
  assert.equal(privRes.usageOrigin, "unavailable");
  assert.equal(privRes.usage.costUsd, 0);

  // 3) Full daemon probes: >$100 global budget, enabled=false >$100 cumulative spend, perTaskLimitUsd sync 402 + concurrent external reservation, and S2 /resume taskId preservation
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a3-r2-budget-"));
  const observedExtMaxCosts: number[] = [];
  let activeExt = 0;
  let maxConcurrentExt = 0;
  let releaseFirstExt!: () => void;
  let holdFirstExt = false;
  let firstExtPromise = new Promise<void>((r) => {
    releaseFirstExt = r;
  });

  const extCodexMock: ExecutorPort = {
    capabilities: {
      harness: "codex",
      supportsStreaming: false,
      supportsResume: false,
      supportsToolCalls: false,
      supportsStructuredOutput: true,
      requiresExternalBinary: false,
    },
    recordsSpendDirectly: false,
    isAvailable: async () => ({ available: true }),
    async executeStep(req: ExecutorStepRequest) {
      const reqCap = req.maxCostUsd ?? 0;
      observedExtMaxCosts.push(reqCap);
      activeExt += 1;
      if (activeExt > maxConcurrentExt) maxConcurrentExt = activeExt;
      const shouldHold = holdFirstExt;
      holdFirstExt = false;
      try {
        if (shouldHold) await firstExtPromise;
        const spend = reqCap > 0 ? Math.min(reqCap, 0.04) : 120;
        req.onUsageObserved?.({ inputTokens: 10, outputTokens: 10, costUsd: spend, usageOrigin: "reported" });
        return {
          text: JSON.stringify({ summary: "ok", claims: ["verified"], evidence: [] }),
          structuredPayload: { summary: "ok", claims: ["verified"], evidence: [] },
          toolTranscripts: [{ toolName: "doc_catalog", status: "ok" as const, outputSha256: "a".repeat(64), excerpt: "ok" }],
          usage: { inputTokens: 10, outputTokens: 10, costUsd: spend },
          usageOrigin: "reported",
          harness: "codex",
          provider: req.provider,
          modelId: req.modelId,
        };
      } finally {
        activeExt -= 1;
      }
    },
  };

  const faux = fauxProvider({
    provider: "faux-r2",
    models: [{ id: "m-priced", contextWindow: 64_000, maxTokens: 2048, cost: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 } }],
  });
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("request_confirmation", { summary: "Confirm phase 1" }, { id: "tc_tid_1" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxText("Resumed phase 2 under same taskId")]),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    enableDetachedRuns: true,
    requireHardCliIsolation: false,
    models,
    defaultModel: { provider: "faux-r2", modelId: "m-priced" },
    extraExecutors: [extCodexMock],
  });
  const tok = daemon.authToken!;
  const api = async (method: string, route: string, body?: unknown) => {
    const r = await fetch(`${daemon.url}${route}`, {
      method,
      headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, json: (await r.json()) as Record<string, unknown> };
  };

  try {
    const spId = ((await api("POST", "/api/spaces", { name: "BudgetR2Space" })).json.space as { id: string }).id;
    const space = daemon.store.getSpace(spId)!;
    const auth = { ok: true as const, principal: "local-owner", isHuman: true };
    const svcDeps = {
      ...daemon,
      dataDir,
      kekManager: { secretsDir: path.join(dataDir, "secrets") },
      enableDetachedRuns: true,
      activeCollaborationLocks: new Set<string>(),
      activeCollaborationAborts: new Map(),
      activeS2RunAborts: new Map(),
      activeIsolatedRunAborts: new Map(),
      getRedactorForSpace: () => daemon.redactor,
      getRedactorForAuth: () => daemon.redactor,
      getLeakFirewallForSpace: () => daemon.leakFirewall,
      getLeakFirewallForAuth: () => daemon.leakFirewall,
      getScannerForSpace: () => daemon.scanner,
      getRuntimeModelSettings: () => ({ customGateways: [], defaultProvider: "faux-r2", defaultModelId: "m-priced" }),
      nowMs: () => Date.now(),
    } as unknown as Parameters<typeof launchAsyncSubtask>[0]["deps"];
    const waitSubtaskDone = async (runId: string) => {
      for (let i = 0; i < 60; i += 1) {
        const b = daemon.store.collaborations.getRun(runId);
        if (b && b.run.status !== "planned" && b.run.status !== "running") return b.run;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`Timed out waiting for subtask ${runId}`);
    };

    // 3a) Default enabled:false allows > $100 cumulative spend without hitting Ring-0 limits.money=100
    const unb1 = await launchAsyncSubtask({
      deps: svcDeps,
      auth,
      space,
      parentRunId: "run_unb",
      parentTurnId: "t_unb",
      parentConversationId: "c_unb",
      taskId: "task_unbounded_150",
      parentCapCeiling: DEFAULT_BOT_CAP_PRESET,
      input: { goal: "Unbounded >$100 run 1", executor: "codex", provider: "openai", modelId: "gpt-5.4", allowWorkspaceRead: false },
    });
    assert.equal(unb1.ok, true);
    await waitSubtaskDone(String((unb1 as { runId?: unknown }).runId));
    const unb2 = await launchAsyncSubtask({
      deps: svcDeps,
      auth,
      space,
      parentRunId: "run_unb",
      parentTurnId: "t_unb",
      parentConversationId: "c_unb",
      taskId: "task_unbounded_150",
      parentCapCeiling: DEFAULT_BOT_CAP_PRESET,
      input: { goal: "Unbounded >$100 run 2", executor: "codex", provider: "openai", modelId: "gpt-5.4", allowWorkspaceRead: false },
    });
    assert.equal(unb2.ok, true, "enabled:false MUST NOT choke at $100 cumulative Ring-0 money");
    const unb2Run = await waitSubtaskDone(String((unb2 as { runId?: unknown }).runId));
    assert.equal(unb2Run.status, "converged");

    // 3b) Large global budget ($1000 daily, perTaskLimitUsd: null): explicit maxCostUsd=250 & omitted maxCostUsd are NEVER truncated to 100
    assert.equal((await api("PUT", "/api/spend/budget", { enabled: true, dailyLimitUsd: 1000, perTaskLimitUsd: null })).status, 200);
    observedExtMaxCosts.length = 0;
    const bigExplicit = await launchAsyncSubtask({
      deps: svcDeps,
      auth,
      space,
      parentRunId: "run_big",
      parentTurnId: "t_big",
      parentConversationId: "c_big",
      taskId: "task_big_explicit",
      parentCapCeiling: DEFAULT_BOT_CAP_PRESET,
      input: { goal: "Explicit $250 cap", executor: "codex", provider: "openai", modelId: "gpt-5.4", maxCostUsd: 250, allowWorkspaceRead: false },
    });
    assert.equal(bigExplicit.ok, true);
    const bigExplicitId = String((bigExplicit as { runId?: unknown }).runId);
    assert.equal(daemon.store.collaborations.getRun(bigExplicitId)!.run.maxCostUsd, 250);
    await waitSubtaskDone(bigExplicitId);
    assert.equal(observedExtMaxCosts[0], 250);

    observedExtMaxCosts.length = 0;
    const bigImplicit = await launchAsyncSubtask({
      deps: svcDeps,
      auth,
      space,
      parentRunId: "run_big2",
      parentTurnId: "t_big2",
      parentConversationId: "c_big2",
      taskId: "task_big_implicit",
      parentCapCeiling: DEFAULT_BOT_CAP_PRESET,
      input: { goal: "Implicit global remaining >$500 cap", executor: "codex", provider: "openai", modelId: "gpt-5.4", allowWorkspaceRead: false },
    });
    assert.equal(bigImplicit.ok, true);
    await waitSubtaskDone(String((bigImplicit as { runId?: unknown }).runId));
    assert.ok(observedExtMaxCosts[0]! > 500, `Expected >$500 remaining daily cap on req.maxCostUsd, got ${observedExtMaxCosts[0]}`);

    // 3c) Probe 3A & 3B: perTaskLimitUsd=0.05 blocks already-exhausted taskId synchronously (402) and prevents concurrent external overspend
    assert.equal((await api("PUT", "/api/spend/budget", { enabled: true, dailyLimitUsd: null, perTaskLimitUsd: 0.05 })).status, 200);
    daemon.store.recordSpend(
      {
        id: "spd_p3a_over",
        spaceId: spId,
        taskId: "task_already_over",
        provider: "openai",
        model: "gpt-5.4",
        inputTokens: 100,
        outputTokens: 100,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.06,
        cachedRatio: 0,
        turnWeight: "lightweight",
        recordedAtMs: Date.now(),
      },
      daemon.kernel.getAuthorityEpoch(),
      { enforceBudget: false },
    );
    const p3a = await launchAsyncSubtask({
      deps: svcDeps,
      auth,
      space,
      parentRunId: "run_p3a",
      parentTurnId: "t_p3a",
      parentConversationId: "c_p3a",
      taskId: "task_already_over",
      parentCapCeiling: DEFAULT_BOT_CAP_PRESET,
      input: { goal: "Must fail 402 synchronously", executor: "codex", provider: "openai", modelId: "gpt-5.4", allowWorkspaceRead: false },
    });
    assert.equal(p3a.ok, false);
    if (!p3a.ok) assert.equal(p3a.status, 402);

    observedExtMaxCosts.length = 0;
    maxConcurrentExt = 0;
    holdFirstExt = true;
    firstExtPromise = new Promise<void>((r) => {
      releaseFirstExt = r;
    });
    const p3b1 = await launchAsyncSubtask({
      deps: svcDeps,
      auth,
      space,
      parentRunId: "run_p3b",
      parentTurnId: "t_p3b",
      parentConversationId: "c_p3b",
      taskId: "task_p3b_shared",
      parentCapCeiling: DEFAULT_BOT_CAP_PRESET,
      input: { goal: "Concurrent ext 1", executor: "codex", provider: "openai", modelId: "gpt-5.4", allowWorkspaceRead: false },
    });
    const p3b2 = await launchAsyncSubtask({
      deps: svcDeps,
      auth,
      space,
      parentRunId: "run_p3b",
      parentTurnId: "t_p3b",
      parentConversationId: "c_p3b",
      taskId: "task_p3b_shared",
      parentCapCeiling: DEFAULT_BOT_CAP_PRESET,
      input: { goal: "Concurrent ext 2", executor: "codex", provider: "openai", modelId: "gpt-5.4", allowWorkspaceRead: false },
    });
    assert.equal(p3b1.ok, true);
    assert.equal(p3b2.ok, true);
    assert.equal((p3b2 as { queued?: unknown }).queued, true, "Second uncapped external subtask under tight perTaskLimitUsd must queue while peer reserves task cap");
    releaseFirstExt();
    await waitSubtaskDone(String((p3b1 as { runId?: unknown }).runId));
    await waitSubtaskDone(String((p3b2 as { runId?: unknown }).runId));
    assert.equal(maxConcurrentExt, 1);
    assert.deepEqual(observedExtMaxCosts, [0.05, 0.01]);
    const p3bSpent = daemon.store
      .getSpendSummary()
      .records.filter((r) => r.taskId === "task_p3b_shared")
      .reduce((s, r) => s + r.costUsd, 0);
    assert.ok(p3bSpent <= 0.050001, `Shared taskId spend must stay <= $0.05, got ${p3bSpent}`);

    // 3d) Explicit body.taskId on /api/runtime/turn survives S2 pause & /resume continuation
    assert.equal((await api("PUT", "/api/spend/budget", { enabled: true, dailyLimitUsd: null, perTaskLimitUsd: 10 })).status, 200);
    const turnPause = await api("POST", "/api/runtime/turn", {
      spaceId: spId,
      conversationId: "conv_tid_resume",
      taskId: "explicit_caller_task_7788",
      prompt: "Pause then resume under same explicit taskId",
      explicitWeight: "heavyweight",
    });
    assert.equal(turnPause.status, 200);
    const fibId = String(turnPause.json.suspendedFiberId);
    assert.ok(fibId);
    const resCont = await api("POST", `/api/spaces/${spId}/s2/fibers/${fibId}/resume`, {
      approved: true,
      continueRun: true,
    });
    assert.equal(resCont.status, 200);
    const taskRecs = daemon.store
      .getSpendSummary()
      .records.filter((r) => r.taskId === "explicit_caller_task_7788");
    assert.equal(taskRecs.length, 2, "Both Phase 1 and Phase 2 /resume LLM calls MUST record under explicit_caller_task_7788");
  } finally {
    releaseFirstExt();
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("A3-Spend-7: Persists unknown/unavailable spend state across read-back & restart under enableDetachedRuns=false/true, preserves known $0 control, and enforces lossless non-amplifying explicit spend caps", async () => {
  // 1) Item 1: Unknown/unavailable spend state on catalog-priced models (openai/gpt-4o) survives persistence, GET /api/spend, and restart under BOTH enableDetachedRuns=false and true
  for (const enableDetachedRuns of [false, true]) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `silan-a3-persist-${enableDetachedRuns}-`));
    let daemon = await createDaemon({
      dataDir,
      port: 0,
      enableDetachedRuns,
      disableExternalHarnesses: true,
      watchS2Assets: false,
    });
    const getJson = async (url: string, token: string, route: string) => {
      const r = await fetch(`${url}${route}`, { headers: { authorization: `Bearer ${token}` } });
      return { status: r.status, json: (await r.json()) as Record<string, unknown> };
    };
    const postJson = async (url: string, token: string, route: string, body: unknown) => {
      const r = await fetch(`${url}${route}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: r.status, json: (await r.json()) as Record<string, unknown> };
    };

    try {
      const tok1 = daemon.authToken!;
      const spUnknown = ((await postJson(daemon.url, tok1, "/api/spaces", { name: "UnknownCostSpace" })).json.space as { id: string }).id;
      const spKnownZero = ((await postJson(daemon.url, tok1, "/api/spaces", { name: "KnownZeroControlSpace" })).json.space as { id: string }).id;

      // Counterexample from review: openai/gpt-4o with usageOrigin=unavailable, pricingStatus=unknown, costUsd=0
      daemon.store.recordSpend(
        {
          id: `spd_unavail_${enableDetachedRuns}`,
          spaceId: spUnknown,
          provider: "openai",
          model: "gpt-4o",
          usageOrigin: "unavailable",
          pricingStatus: "unknown",
          costUsd: 0,
          inputTokens: 1,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          cachedRatio: 0,
          turnWeight: "lightweight",
          recordedAtMs: Date.now(),
        },
        daemon.kernel.getAuthorityEpoch(),
      );

      // Also test usageOrigin=reported + pricingStatus=unknown on openai/gpt-4o (e.g. unpriced custom proxy at record time)
      const spPricingUnknown = ((await postJson(daemon.url, tok1, "/api/spaces", { name: "PricingUnknownOnlySpace" })).json.space as { id: string }).id;
      daemon.store.recordSpend(
        {
          id: `spd_price_unk_${enableDetachedRuns}`,
          spaceId: spPricingUnknown,
          provider: "openai",
          model: "gpt-4o",
          usageOrigin: "reported",
          pricingStatus: "unknown",
          costUsd: 0,
          inputTokens: 12,
          outputTokens: 4,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          cachedRatio: 0,
          turnWeight: "lightweight",
          recordedAtMs: Date.now(),
        },
        daemon.kernel.getAuthorityEpoch(),
      );

      // Genuine known zero-cost control (must stay costKnown=true, unpricedRecordCount=0 even for non-catalog model after restart!)
      daemon.store.recordSpend(
        {
          id: `spd_known_zero_${enableDetachedRuns}`,
          spaceId: spKnownZero,
          provider: "local-free-gw",
          model: "free-zero-control",
          usageOrigin: "reported",
          pricingStatus: "known",
          costUsd: 0,
          inputTokens: 25,
          outputTokens: 10,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          cachedRatio: 0,
          turnWeight: "lightweight",
          recordedAtMs: Date.now(),
        },
        daemon.kernel.getAuthorityEpoch(),
      );

      const verifyAllViews = async (url: string, token: string, phase: string) => {
        const unkRes = await getJson(url, token, `/api/spend?spaceId=${spUnknown}`);
        assert.equal(unkRes.status, 200, `${phase} detached=${enableDetachedRuns}`);
        assert.equal(unkRes.json.costKnown, false, `${phase} detached=${enableDetachedRuns} costKnown must be false`);
        assert.equal(unkRes.json.hasUnpricedUsage, true);
        assert.equal(unkRes.json.unpricedRecordCount, 1);
        const unkRecs = unkRes.json.records as Array<Record<string, unknown>>;
        assert.equal(unkRecs.length, 1);
        assert.equal(unkRecs[0]!.usageOrigin, "unavailable");
        assert.equal(unkRecs[0]!.pricingStatus, "unknown");

        const pUnkRes = await getJson(url, token, `/api/spend?spaceId=${spPricingUnknown}`);
        assert.equal(pUnkRes.status, 200);
        assert.equal(pUnkRes.json.costKnown, false);
        assert.equal(pUnkRes.json.unpricedRecordCount, 1);
        const pUnkRecs = pUnkRes.json.records as Array<Record<string, unknown>>;
        assert.equal(pUnkRecs[0]!.usageOrigin, "reported");
        assert.equal(pUnkRecs[0]!.pricingStatus, "unknown");

        const zeroCtrl = await getJson(url, token, `/api/spend?spaceId=${spKnownZero}`);
        assert.equal(zeroCtrl.status, 200);
        assert.equal(zeroCtrl.json.costKnown, true, `${phase} detached=${enableDetachedRuns} known $0 control must stay costKnown=true`);
        assert.equal(zeroCtrl.json.hasUnpricedUsage, false);
        assert.equal(zeroCtrl.json.unpricedRecordCount, 0);
        const zeroRecs = zeroCtrl.json.records as Array<Record<string, unknown>>;
        assert.equal(zeroRecs[0]!.usageOrigin, "reported");
        assert.equal(zeroRecs[0]!.pricingStatus, "known");
      };

      await verifyAllViews(daemon.url, tok1, "before-restart");

      // Close and restart daemon on same dataDir
      await daemon.close();
      daemon = await createDaemon({
        dataDir,
        port: 0,
        enableDetachedRuns,
        disableExternalHarnesses: true,
        watchS2Assets: false,
      });
      await verifyAllViews(daemon.url, daemon.authToken!, "after-restart");
    } finally {
      await daemon.close().catch(() => {});
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }

  // 2) Item 3: Explicit cap semantics & buildClaudeCliArgs boundary matrix (zero silent drop, zero upward amplification, explicit error on unrepresentable)
  for (const [input, expectedDecimal] of [
    [100_001, "100001.0000"],
    [250_000, "250000.0000"],
    [1_000_000, "1000000.0000"],
    [0.00016, "0.00016"],
    [0.0000004, "0.0000004"],
    [1e-12, "0.000000000001"],
  ] as const) {
    const preset = BotCapPresetSchema.parse({ maxSpendUsdPerTurn: input });
    assert.equal(preset.maxSpendUsdPerTurn, input);
    assert.equal(hasExplicitTurnSpendCap(preset.maxSpendUsdPerTurn), true);
    assert.equal(resolveEffectiveStepCostCapUsd(null, preset.maxSpendUsdPerTurn), input);
    const args = buildClaudeCliArgs(preset.maxSpendUsdPerTurn);
    const flagIdx = args.indexOf("--max-budget-usd");
    assert.notEqual(flagIdx, -1, `Expected --max-budget-usd for ${input}`);
    assert.equal(args[flagIdx + 1], expectedDecimal);
    assert.ok(Number(args[flagIdx + 1]) > 0 && Number(args[flagIdx + 1]) <= input);
  }

  // High-precision repeating/near-boundary floats floor conservatively (NEVER amplify!)
  for (const tricky of [0.00016999999999999, 0.00019999999999999, 1 / 3]) {
    const args = buildClaudeCliArgs(tricky);
    const flagIdx = args.indexOf("--max-budget-usd");
    assert.notEqual(flagIdx, -1);
    const emitted = args[flagIdx + 1]!;
    assert.match(emitted, /^\d+\.\d{4,12}$/);
    assert.ok(Number(emitted) > 0 && Number(emitted) <= tricky, `Emitted ${emitted} amplified ${tricky}`);
  }

  // Unset values omit --max-budget-usd cleanly
  for (const unsetVal of [undefined, null, 0, DEFAULT_BOT_CAP_PRESET.maxSpendUsdPerTurn]) {
    assert.equal(buildClaudeCliArgs(unsetVal).includes("--max-budget-usd"), false);
    assert.equal(resolveEffectiveStepCostCapUsd(unsetVal, DEFAULT_BOT_CAP_PRESET.maxSpendUsdPerTurn), null);
  }

  // Sub-quantum unrepresentable positive floats (< 1e-12) throw UnrepresentableSpendCapError (402) instead of "0.000000"
  for (const subQuantum of [4e-13, 1e-15, Number.MIN_VALUE]) {
    assert.throws(
      () => buildClaudeCliArgs(subQuantum),
      (err: unknown) =>
        err instanceof UnrepresentableSpendCapError &&
        err.status === 402 &&
        err.code === "SpendCapBelowMinimumRepresentableUsd",
    );
    assert.throws(
      () => resolveEffectiveStepCostCapUsd(subQuantum, null),
      (err: unknown) => err instanceof UnrepresentableSpendCapError,
    );
  }

  // Out-of-range / negative / non-finite numbers throw RangeError instead of silently dropping --max-budget-usd
  for (const invalid of [-0.01, 1_000_001, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => buildClaudeCliArgs(invalid), RangeError);
    assert.throws(() => resolveEffectiveStepCostCapUsd(invalid, null), RangeError);
  }
});
