import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { Api, AssistantMessage, AssistantMessageEvent, Model, Models } from "@earendil-works/pi-ai";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import {
  DAEMON_EVENT_TYPES,
  SpendRecordSchema,
  type DaemonEvent,
  type SpendRecord,
} from "../packages/contracts/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import { S2ExecutorAdapter, type ObservedUsageTelemetry } from "../packages/ports/src/executor/index.ts";
import {
  BudgetExceededError,
  createModelPort,
  ModelTurnFailedError,
  type SpendPersistenceStore,
} from "../packages/ports/src/model/index.ts";
import { computeFinalTurnUsageSummary } from "../packages/ports/src/model/stream-helpers.ts";
import { PreSendSecretScanner } from "../packages/secrets/src/index.ts";
import {
  insertSpendRecord,
  queryRunSpendSummary,
  querySpendSummary,
  type LedgerHelpers,
} from "../apps/daemon/src/stores/ledger.ts";
import { initDaemonSchema } from "../apps/daemon/src/stores/mappers.ts";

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
