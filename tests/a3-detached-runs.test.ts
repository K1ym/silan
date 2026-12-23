import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { WorkspaceBootstrapResponseSchema } from "../packages/contracts/src/index.ts";
import { createDaemon, type DaemonAuthContext } from "../apps/daemon/src/index.ts";
import {
  drainDetachedDaemonRuns,
  trackDetachedRunPromise,
} from "../apps/daemon/src/runtime/detached-runs.ts";

interface SseFrame {
  event: string;
  data: Record<string, unknown>;
}

function parseSseBuffer(raw: string): SseFrame[] {
  const frames: SseFrame[] = [];
  for (const block of raw.split("\n\n")) {
    if (!block.trim()) continue;
    let event = "message";
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length > 0) {
      try {
        frames.push({ event, data: JSON.parse(dataLines.join("\n")) as Record<string, unknown> });
      } catch {
        // ignore non-JSON frame
      }
    }
  }
  return frames;
}

function createDetachedHarness(
  t: test.TestContext,
  opts?: {
    enableDetachedRuns?: boolean;
    withModel?: boolean;
    initialBudget?: { dailyLimitUsd: number; perTaskLimitUsd: number };
  },
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a3-detached-"));
  const dataDir = path.join(dir, "data");
  const faux = fauxProvider({
    api: "openai-responses",
    provider: "faux-a3-detached",
    models: [
      { id: "faux-paid", name: "Faux Paid", cost: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0 } },
      { id: "faux-free", name: "Faux Free", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
    ],
  });
  const models = createModels();
  if (opts?.withModel !== false) models.setProvider(faux.provider);

  const open = () =>
    createDaemon({
      dataDir,
      port: 0,
      models,
      disableExternalHarnesses: true,
      watchS2Assets: false,
      ...(opts?.enableDetachedRuns !== undefined ? { enableDetachedRuns: opts.enableDetachedRuns } : {}),
      ...(opts?.initialBudget ? { initialBudget: opts.initialBudget } : {}),
      ...(opts?.withModel !== false
        ? { defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id } }
        : {}),
      authenticator({ authorization }): DaemonAuthContext {
        if (authorization === "Bearer owner") return { ok: true, principal: "shopkeeper", isHuman: true };
        if (authorization === "Bearer other") return { ok: true, principal: "neighbor", isHuman: true };
        if (authorization === "Bearer scoped") {
          return { ok: true, principal: "shopkeeper", isHuman: true, spaceId: "shop" };
        }
        if (authorization === "Bearer anon") return { ok: true, principal: "anonymous", isHuman: true };
        return { ok: false };
      },
    });

  let daemon!: Awaited<ReturnType<typeof open>>;
  t.after(async () => {
    try {
      await daemon?.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const start = async () => {
    daemon = await open();
    return daemon;
  };
  const restart = async () => {
    await daemon.close();
    daemon = await open();
    return daemon;
  };

  async function api(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    route: string,
    body?: unknown,
    token = "owner",
  ) {
    const res = await fetch(daemon.url + route, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    });
    return { status: res.status, ok: res.ok, json: (await res.json()) as Record<string, unknown> };
  }

  async function readSse(route: string, body: Record<string, unknown>, token = "owner") {
    const res = await fetch(daemon.url + route, {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ ...body, stream: true }),
    });
    const text = await res.text();
    return { status: res.status, frames: parseSseBuffer(text) };
  }

  async function openSse(body: Record<string, unknown>, token = "owner", signal?: AbortSignal) {
    const res = await fetch(daemon.url + "/api/runtime/turn", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ ...body, stream: true }),
      signal,
    });
    assert.equal(res.status, 200);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const frames: SseFrame[] = [];
    const drain = () => {
      let sep = buf.indexOf("\n\n");
      while (sep !== -1) {
        frames.push(...parseSseBuffer(buf.slice(0, sep)));
        buf = buf.slice(sep + 2);
        sep = buf.indexOf("\n\n");
      }
    };

    const waitForFrame = async (pred: (f: SseFrame) => boolean) => {
      while (true) {
        const found = frames.find(pred);
        if (found) return found;
        const chunk = await reader.read();
        if (chunk.done) break;
        buf += dec.decode(chunk.value, { stream: true });
        drain();
      }
      return frames.find(pred) ?? null;
    };

    const meta = await waitForFrame((f) => f.event === "meta");
    assert.ok(meta && typeof meta.data.runId === "string", "SSE meta frame must include runId");
    return {
      meta: meta.data,
      runId: String(meta.data.runId),
      frames,
      waitForFrame,
      cancel: () => reader.cancel(),
    };
  }

  async function waitForRunTerminal(spaceId: string, runId: string, timeoutMs = 4000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const rec = daemon.store.attempts.getLatestByRunId(spaceId, runId);
      if (rec && rec.status !== "running") return rec;
      await new Promise((r) => setTimeout(r, 15));
    }
    return daemon.store.attempts.getLatestByRunId(spaceId, runId);
  }

  return {
    dataDir,
    faux,
    start,
    restart,
    api,
    readSse,
    openSse,
    waitForRunTerminal,
    get daemon() {
      return daemon;
    },
  };
}

test("A3-2 C1: default enableDetachedRuns=false creates zero new columns and fails closed with 501", async (t) => {
  const h = createDetachedHarness(t);
  await h.start();

  const sp = await h.api("POST", "/api/spaces", { id: "shop", name: "街角花店" });
  assert.equal(sp.status, 201);

  const db = new DatabaseSync(path.join(h.dataDir, "daemon.sqlite"));
  const attemptCols = (db.prepare("PRAGMA table_info(executor_attempts)").all() as Array<{ name: string }>).map((c) => c.name);
  const spendCols = (db.prepare("PRAGMA table_info(spend_records)").all() as Array<{ name: string }>).map((c) => c.name);
  db.close();
  assert.equal(attemptCols.includes("attempt_id"), true);
  assert.equal(attemptCols.includes("client_request_id"), false);
  assert.equal(attemptCols.includes("cost_state"), false);
  assert.equal(attemptCols.includes("stop_reason"), false);
  assert.equal(spendCols.includes("cost_usd"), true);
  assert.equal(spendCols.includes("run_id"), false);
  assert.equal(spendCols.includes("turn_id"), false);
  assert.equal(spendCols.includes("usage_origin"), false);

  const r1 = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    prompt: "整理今日备货",
    detachOnDisconnect: true,
  });
  assert.equal(r1.status, 501);
  assert.match(String(r1.json.error), /DetachedExecutionDisabled/);

  const r2 = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    prompt: "整理今日备货",
    clientRequestId: "req_disabled_1",
  });
  assert.equal(r2.status, 501);
  assert.match(String(r2.json.error), /DetachedExecutionDisabled/);

  const r3 = await h.api("GET", "/api/spaces/shop/s2/runs/run_turn_missing");
  assert.equal(r3.status, 501);
  assert.match(String(r3.json.error), /DetachedExecutionDisabled/);

  // Legacy synchronous turn & includeRunStatus=1 remain unaffected (zero new-column queries).
  h.faux.setResponses([fauxAssistantMessage([fauxText("今日花材备货已完成核对。")])]);
  const legacy = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    conversationId: "conv-legacy",
    prompt: "核对今日备货",
  });
  assert.equal(legacy.status, 200);
  assert.match(String(legacy.json.replyText), /已完成核对/);

  const turnsRes = await h.api("GET", "/api/spaces/shop/turns?conversationId=conv-legacy&includeRunStatus=1");
  assert.equal(turnsRes.status, 200);
  assert.equal(Array.isArray(turnsRes.json.turns), true);
  assert.equal("runs" in turnsRes.json, false);

  // Unauthenticated /health and authenticated /api/workspace/bootstrap omit detachedRunsEnabled when disabled.
  const pubHealth = (await (await fetch(h.daemon.url + "/health")).json()) as Record<string, unknown>;
  assert.equal("detachedRunsEnabled" in pubHealth, false);
  const boot = await h.api("GET", "/api/workspace/bootstrap");
  assert.equal(boot.status, 200);
  const parsedBoot = WorkspaceBootstrapResponseSchema.parse(boot.json);
  assert.equal("detachedRunsEnabled" in parsedBoot.health, false);
});

test("A3-2 C2: admission fail-closed, clientRequestId dedup/conflict, zero running leak, and caller taskId preservation", async (t) => {
  const h = createDetachedHarness(t, { enableDetachedRuns: true });
  await h.start();

  assert.equal((await h.api("POST", "/api/spaces", { id: "shop", name: "花店日常" })).status, 201);
  h.daemon.store.createSpace(
    { id: "shared-club", name: "读书会", status: "active", mountedFolders: [], compartmentId: "cmp_shared_club", tags: ["shared-space"] },
    h.daemon.kernel.getAuthorityEpoch(),
    { spaceKind: "shared" },
  );

  const botRes = await h.api("POST", "/api/bots", {
    name: "文案助手",
    handle: "copywriter",
    personaPrompt: "你是温和细心的文案整理助手。",
  });
  assert.equal(botRes.status, 201);
  const botId = String((botRes.json.bot as { id: string }).id);

  // Reject unsupported scopes BEFORE INSERT (zero rows inserted).
  const badFallback = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    prompt: "测试",
    detachOnDisconnect: true,
    fallbackCandidates: [{ harness: "s2", provider: h.faux.provider.id, modelId: h.faux.models[0]!.id }],
  });
  assert.equal(badFallback.status, 400);
  assert.match(String(badFallback.json.error), /UnsupportedDetachedOption/);

  const badHarness = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    prompt: "测试",
    clientRequestId: "req_bad_harness",
    harness: "model",
  });
  assert.equal(badHarness.status, 400);

  const badBot = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    prompt: "请帮忙润色",
    detachOnDisconnect: true,
    targetBotId: botId,
  });
  assert.equal(badBot.status, 400);

  const badShared = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shared-club",
    prompt: "整理活动清单",
    detachOnDisconnect: true,
  });
  assert.equal(badShared.status, 403);

  const badAnon = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    prompt: "整理清单",
    detachOnDisconnect: true,
  }, "anon");
  assert.equal(badAnon.status, 403);

  const badScoped = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    prompt: "整理清单",
    detachOnDisconnect: true,
  }, "scoped");
  assert.equal(badScoped.status, 403);

  assert.equal(
    h.daemon.store.attempts.listDetachedRunsForOwner({ spaceId: "shop", ownerActorId: "human:shopkeeper" }).length,
    0,
  );

  // Deduplication while running (stream:false -> 202, stream:true -> NO done frame) & 409 conflict & caller taskId.
  let enteredModel!: () => void;
  const onEnteredModel = new Promise<void>((r) => { enteredModel = r; });
  let releaseModel!: () => void;
  const modelGate = new Promise<void>((r) => { releaseModel = r; });
  let modelCalls = 0;

  h.faux.setResponses([
    async () => {
      modelCalls += 1;
      enteredModel();
      await modelGate;
      return fauxAssistantMessage([fauxText("本周订花清单已整理完毕。")]);
    },
  ]);

  let reflectionCalls = 0;
  let onReflectAction: null | (() => Promise<void> | void) = null;
  const origReflect = h.daemon.cognitiveRuntime.runReflectionBeat.bind(h.daemon.cognitiveRuntime);
  h.daemon.cognitiveRuntime.runReflectionBeat = async (...args) => {
    reflectionCalls += 1;
    const res = await origReflect(...args);
    if (onReflectAction) {
      const fn = onReflectAction;
      onReflectAction = null;
      await fn();
    }
    return res;
  };

  const first = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    prompt: "整理本周订花清单",
    taskId: "shop_weekly_budget",
    clientRequestId: "req_dedup_1",
    detachOnDisconnect: true,
    stream: false,
  });
  assert.equal(first.status, 202);
  assert.equal(first.json.accepted, true);
  assert.equal(first.json.deduplicated, false);
  assert.equal(first.json.status, "running");
  const runId = String(first.json.runId);
  const attemptId = String(first.json.attemptId);

  await onEnteredModel;

  // Duplicate stream:false while running (no conversationId supplied -> canonical digest excludes random conversationId).
  const dupJson = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    prompt: "整理本周订花清单",
    taskId: "shop_weekly_budget",
    clientRequestId: "req_dedup_1",
    detachOnDisconnect: true,
    stream: false,
  });
  assert.equal(dupJson.status, 202);
  assert.equal(dupJson.json.deduplicated, true);
  assert.equal(dupJson.json.runId, runId);
  assert.equal(dupJson.json.attemptId, attemptId);

  // Duplicate stream:true while running MUST NOT fabricate `done`!
  const dupSseRunning = await h.readSse("/api/runtime/turn", {
    spaceId: "shop",
    prompt: "整理本周订花清单",
    taskId: "shop_weekly_budget",
    clientRequestId: "req_dedup_1",
    detachOnDisconnect: true,
  });
  assert.equal(dupSseRunning.status, 200);
  assert.equal(dupSseRunning.frames[0]?.event, "meta");
  assert.equal(dupSseRunning.frames[0]?.data.deduplicated, true);
  assert.equal(dupSseRunning.frames.some((f) => f.event === "done"), false);
  assert.equal(dupSseRunning.frames.some((f) => f.event === "s2_status"), true);

  // Same clientRequestId with different prompt -> 409 IdempotencyConflict.
  const conflict = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    prompt: "改成核对月度账目",
    taskId: "shop_weekly_budget",
    clientRequestId: "req_dedup_1",
    detachOnDisconnect: true,
  });
  assert.equal(conflict.status, 409);
  assert.match(String(conflict.json.error), /IdempotencyConflict/);
  assert.equal(conflict.json.existingRunId, runId);

  releaseModel();
  const settled = await h.waitForRunTerminal("shop", runId);
  assert.equal(settled?.status, "completed");
  assert.equal(modelCalls, 1);

  // Only 1 Reflection Beat fired (0 extra reflections on dedup/conflict).
  assert.equal(reflectionCalls, 1);

  // Caller `taskId` preserved in `spend_records` (never overwritten by `runId`), AND run spend tracks by `run_id`!
  const spendRecords = h.daemon.store.getSpendSummary({ spaceId: "shop" }).records;
  const matchedSpend = spendRecords.find((r) => r.taskId === "shop_weekly_budget");
  assert.ok(matchedSpend, "caller taskId must be preserved on spend_records");
  assert.equal(matchedSpend.runId, runId);
  assert.equal(matchedSpend.usageOrigin, "reported");
  const statusWithCost = await h.api("GET", `/api/spaces/shop/s2/runs/${runId}`);
  assert.equal(statusWithCost.status, 200);
  assert.equal(statusWithCost.json.costState, "reported");
  assert.equal(Number(statusWithCost.json.knownCostUsd) > 0, true);

  // Free $0 model with real tokens > 0 settles as `costState: "reported"` (not `unsettled`).
  h.faux.setResponses([fauxAssistantMessage([fauxText("免费模型核对完成。")])]);
  const freeRun = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    prompt: "用免费额度核对清单",
    provider: h.faux.provider.id,
    modelId: "faux-free",
    clientRequestId: "req_free_model_1",
    detachOnDisconnect: true,
    stream: false,
  });
  assert.equal(freeRun.status, 202);
  const freeRunId = String(freeRun.json.runId);
  assert.equal((await h.waitForRunTerminal("shop", freeRunId))?.status, "completed");
  const freeView = await h.api("GET", `/api/spaces/shop/s2/runs/${freeRunId}`);
  assert.equal(freeView.status, 200);
  assert.equal(freeView.json.costState, "reported");
  assert.equal(freeView.json.knownCostUsd, 0);

  // Post-completion dedup returns 200 (stream:false) and meta+done (stream:true).
  const dupDoneJson = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    prompt: "整理本周订花清单",
    taskId: "shop_weekly_budget",
    clientRequestId: "req_dedup_1",
    detachOnDisconnect: true,
    stream: false,
  });
  assert.equal(dupDoneJson.status, 200);
  assert.equal(dupDoneJson.json.deduplicated, true);
  assert.equal(dupDoneJson.json.runStatus, "completed");
  assert.match(String(dupDoneJson.json.replyText), /整理完毕/);

  const dupDoneSse = await h.readSse("/api/runtime/turn", {
    spaceId: "shop",
    prompt: "整理本周订花清单",
    taskId: "shop_weekly_budget",
    clientRequestId: "req_dedup_1",
    detachOnDisconnect: true,
  });
  assert.equal(dupDoneSse.status, 200);
  assert.equal(dupDoneSse.frames.some((f) => f.event === "done"), true);
  // Post-completion dedup still triggered ZERO extra reflections (count = 2 total: first + freeRun).
  assert.equal(reflectionCalls, 2);

  // Local precheck failure (budget exhausted BEFORE provider dispatch) -> 402, failed_clean, costState != unsettled.
  const tightBudget = h.daemon.store.setSpendBudget({ dailyLimitUsd: 0.0001, perTaskLimitUsd: 0.0001 });
  h.daemon.modelPort.setBudget(tightBudget);
  const overBudget = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    prompt: "预算不足时的测试请求",
    clientRequestId: "req_over_budget",
    detachOnDisconnect: true,
    stream: false,
  });
  assert.equal(overBudget.status, 402);
  const failedAttempt = h.daemon.store.attempts.findDetachedByClientRequest({
    spaceId: "shop",
    ownerActorId: "human:shopkeeper",
    clientRequestId: "req_over_budget",
  });
  assert.equal(failedAttempt?.status, "failed_clean");
  assert.equal(failedAttempt?.costState, null);

  // 1. Pre-handoff throw after INSERT -> settles failed_clean (zero leaked running row).
  onReflectAction = () => {
    throw new Error("SimulatedPreHandoffCrash");
  };
  const preHandoffErr = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    prompt: "受理后启动前异常测试",
    clientRequestId: "req_pre_handoff_err_1",
    detachOnDisconnect: true,
    stream: false,
  });
  assert.equal(preHandoffErr.status, 500);
  const preErrAttempt = h.daemon.store.attempts.findDetachedByClientRequest({
    spaceId: "shop",
    ownerActorId: "human:shopkeeper",
    clientRequestId: "req_pre_handoff_err_1",
  });
  assert.equal(preErrAttempt?.status, "failed_clean");

  // 2. !canCallModel 409 StaleRunBasis (space archived mid-turn before commit) -> settles failed_clean with zero leaked running row.
  onReflectAction = async () => {
    const arc = await h.api("POST", "/api/spaces/shop/archive", {});
    assert.equal(arc.status, 200);
  };
  const staleLocal = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    prompt: "无密钥本地降级时空间被归档",
    provider: "openai",
    modelId: "gpt-4o-mini",
    clientRequestId: "req_stale_local_1",
    detachOnDisconnect: true,
    stream: false,
  });
  assert.equal(staleLocal.status, 409);
  const staleAttempt = h.daemon.store.attempts.findDetachedByClientRequest({
    spaceId: "shop",
    ownerActorId: "human:shopkeeper",
    clientRequestId: "req_stale_local_1",
  });
  assert.equal(staleAttempt?.status, "failed_clean");
  assert.equal(
    h.daemon.store.attempts
      .listDetachedRunsForOwner({ spaceId: "shop", ownerActorId: "human:shopkeeper" })
      .some((r) => r.status === "running"),
    false,
  );
});

test("A3-2 C3: disconnecting SSE mid-run continues in background, preserves turnRedactor until finally, and exposes real truth", async (t) => {
  const h = createDetachedHarness(t, { enableDetachedRuns: true });
  await h.start();

  assert.equal((await h.api("POST", "/api/spaces", { id: "shop", name: "花店备货" })).status, 201);

  // Store a non-regex vault secret to prove `turnRedactor` stays alive after SSE disconnect!
  const vaultSecret = "silan_shop_vault_secret_884219";
  const secretRes = await h.api("POST", "/api/secrets", {
    name: "supplier_passphrase",
    spaceId: "shop",
    kind: "token",
    value: vaultSecret,
  });
  assert.equal(secretRes.status, 201);

  const noteRes = await h.api("POST", "/api/spaces/shop/notes", {
    title: "本周进货清单",
    blocks: [{ kind: "paragraph", content: "初始清单" }],
  });
  assert.equal(noteRes.status, 201);
  const note = noteRes.json.note as { id: string; revision: number };

  let step2Entered!: () => void;
  const onStep2Entered = new Promise<void>((r) => { step2Entered = r; });
  let releaseStep2!: () => void;
  const step2Gate = new Promise<void>((r) => { releaseStep2 = r; });

  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "note_patch_blocks",
            {
              noteId: note.id,
              baseRevision: 1,
              operations: [{ op: "insert", kind: "paragraph", content: "步骤1：玫瑰 30 支" }],
            },
            { id: "call-shop-1" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    async () => {
      step2Entered();
      await step2Gate;
      return fauxAssistantMessage(
        [
          fauxToolCall(
            "note_patch_blocks",
            {
              noteId: note.id,
              baseRevision: 2,
              operations: [{ op: "insert", kind: "paragraph", content: "步骤2：尤加利叶 15 束" }],
            },
            { id: "call-shop-2" },
          ),
        ],
        { stopReason: "toolUse" },
      );
    },
    () =>
      fauxAssistantMessage([
        fauxText(`已更新两批进货清单，供应商口令 ${vaultSecret} 已安全处理。`),
      ]),
  ]);

  const sseAbort = new AbortController();
  const sse = await h.openSse(
    {
      spaceId: "shop",
      conversationId: "conv-detach-sse",
      prompt: "分两步补充进货清单",
      explicitWeight: "heavyweight",
      detachOnDisconnect: true,
      clientRequestId: "req_detach_sse_1",
    },
    "owner",
    sseAbort.signal,
  );
  assert.equal(sse.meta.detached, true);
  assert.equal(sse.meta.deduplicated, false);
  const startCursor = Number(sse.meta.streamCursor);
  assert.equal(Number.isFinite(startCursor), true);

  await onStep2Entered;
  assert.equal(h.daemon.noteStore.getNote(note.id)?.revision, 2);

  // Destroy client SSE stream mid-step-2! Background execution MUST continue and keep `turnRedactor` alive!
  sseAbort.abort();
  await sse.cancel().catch(() => {});
  await new Promise((r) => setTimeout(r, 30));

  releaseStep2();
  const settled = await h.waitForRunTerminal("shop", sse.runId);
  assert.equal(settled?.status, "completed");

  // Note reached revision 3 after SSE disconnect.
  assert.equal(h.daemon.noteStore.getNote(note.id)?.revision, 3);

  // Exactly 1 committed chat_turn, with vaultSecret redacted (proving turnRedactor survived SSE cancel!).
  const turnsRes = await h.api(
    "GET",
    "/api/spaces/shop/turns?conversationId=conv-detach-sse&includeRunStatus=1",
  );
  assert.equal(turnsRes.status, 200);
  const turns = turnsRes.json.turns as Array<{ id: string; assistantReply: string }>;
  const runs = turnsRes.json.runs as Array<Record<string, unknown>>;
  assert.equal(turns.length, 1);
  assert.equal(turns[0]!.assistantReply.includes(vaultSecret), false);
  assert.match(turns[0]!.assistantReply, /已更新两批进货清单/);
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.runStatus, "completed");

  // Direct GET /runs/:runId returns complete truth projection + redacted reply + latest note rev 3.
  const statusRes = await h.api("GET", `/api/spaces/shop/s2/runs/${sse.runId}`);
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.json.runStatus, "completed");
  assert.equal(statusRes.json.hasCommittedTurn, true);
  assert.equal(String(statusRes.json.replyText).includes(vaultSecret), false);
  assert.equal(statusRes.json.costState, "reported");
  const notes = statusRes.json.notes as Array<{ noteId: string; revision: number }>;
  assert.equal(notes.some((n) => n.noteId === note.id && n.revision === 3), true);

  // Cursor catch-up sees runtime.turn committed event.
  const eventsAfter = h.daemon.store.getEventsAfter(startCursor, 100).events;
  assert.equal(eventsAfter.some((e) => e.type === "runtime.turn" && e.entityId === turns[0]!.id), true);
});

test("A3-2 C4: explicit /stop halts subsequent steps, writes zero fake chat_turns, and stays idempotent across restart", async (t) => {
  const h = createDetachedHarness(t, { enableDetachedRuns: true });
  await h.start();

  assert.equal((await h.api("POST", "/api/spaces", { id: "shop", name: "阅读与选书" })).status, 201);
  const noteRes = await h.api("POST", "/api/spaces/shop/notes", {
    title: "秋季书单",
    blocks: [{ kind: "paragraph", content: "草稿" }],
  });
  const note = noteRes.json.note as { id: string; revision: number };

  let step2Entered!: () => void;
  const onStep2Entered = new Promise<void>((r) => { step2Entered = r; });
  let releaseStep2!: () => void;
  const step2Gate = new Promise<void>((r) => { releaseStep2 = r; });
  let step3Calls = 0;

  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "note_patch_blocks",
            {
              noteId: note.id,
              baseRevision: 1,
              operations: [{ op: "insert", kind: "paragraph", content: "第一批书目已落盘" }],
            },
            { id: "call-book-1" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    async () => {
      step2Entered();
      await step2Gate;
      return fauxAssistantMessage(
        [
          fauxToolCall(
            "note_patch_blocks",
            {
              noteId: note.id,
              baseRevision: 2,
              operations: [{ op: "insert", kind: "paragraph", content: "第二批不应执行" }],
            },
            { id: "call-book-2" },
          ),
        ],
        { stopReason: "toolUse" },
      );
    },
    () => {
      step3Calls += 1;
      return fauxAssistantMessage([fauxText("不应到达第三步")]);
    },
  ]);

  const accepted = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    conversationId: "conv-stop-detached",
    prompt: "分两步更新秋季书单",
    explicitWeight: "heavyweight",
    detachOnDisconnect: true,
    clientRequestId: "req_stop_detached_1",
    stream: false,
  });
  assert.equal(accepted.status, 202);
  const runId = String(accepted.json.runId);

  await onStep2Entered;
  assert.equal(h.daemon.noteStore.getNote(note.id)?.revision, 2);

  const stop1 = await h.api("POST", `/api/spaces/shop/s2/runs/${runId}/stop`, {});
  assert.equal(stop1.status, 202);
  assert.equal(stop1.json.state, "stop_requested");
  assert.equal(stop1.json.stopRequested, true);
  assert.equal(stop1.json.abortReason, "user_stop");

  releaseStep2();
  const settled = await h.waitForRunTerminal("shop", runId);
  assert.equal(settled?.status, "aborted");
  assert.equal(step3Calls, 0);
  assert.equal(h.daemon.noteStore.getNote(note.id)?.revision, 2);

  // ZERO fake chat_turns written! Truth disclosed exclusively via runs[] and GET /runs/:runId.
  const turnsRes = await h.api(
    "GET",
    "/api/spaces/shop/turns?conversationId=conv-stop-detached&includeRunStatus=1",
  );
  assert.equal(turnsRes.status, 200);
  assert.equal((turnsRes.json.turns as unknown[]).length, 0);
  const runs = turnsRes.json.runs as Array<Record<string, unknown>>;
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.runStatus, "stopped");
  assert.equal(runs[0]!.stopReason, "user_stop");
  assert.equal(runs[0]!.replayForbidden, true);
  assert.equal(runs[0]!.hasCommittedTurn, false);
  assert.equal(runs[0]!.replyText, null);
  assert.equal(
    (runs[0]!.notes as Array<{ noteId: string; revision: number }>).some(
      (n) => n.noteId === note.id && n.revision === 2,
    ),
    true,
  );

  // Deduplicated stream:true on a stopped run MUST NOT emit `done`.
  const dupStoppedSse = await h.readSse("/api/runtime/turn", {
    spaceId: "shop",
    conversationId: "conv-stop-detached",
    prompt: "分两步更新秋季书单",
    explicitWeight: "heavyweight",
    detachOnDisconnect: true,
    clientRequestId: "req_stop_detached_1",
  });
  assert.equal(dupStoppedSse.status, 200);
  assert.equal(dupStoppedSse.frames.some((f) => f.event === "done"), false);
  assert.equal(dupStoppedSse.frames.some((f) => f.event === "error"), true);

  // Idempotent /stop BEFORE and AFTER restart (verified via persisted owner_actor_id with zero s2_trace).
  const stop2 = await h.api("POST", `/api/spaces/shop/s2/runs/${runId}/stop`, {});
  assert.equal(stop2.status, 200);
  assert.equal(stop2.json.state, "aborted");
  assert.equal(stop2.json.alreadyTerminal, true);
  assert.equal(stop2.json.abortReason, "user_stop");

  await h.restart();
  const stopAfterRestart = await h.api("POST", `/api/spaces/shop/s2/runs/${runId}/stop`, {});
  assert.equal(stopAfterRestart.status, 200);
  assert.equal(stopAfterRestart.json.state, "aborted");
  assert.equal(stopAfterRestart.json.alreadyTerminal, true);
  assert.equal(stopAfterRestart.json.abortReason, "user_stop");
  assert.equal(stopAfterRestart.json.stopReason, "user_stop");
});

test("A3-2 C5: shutdown drain, startup crash reconciliation, unsettled cost latch, isolation, and conversation/shred cleanup", async (t) => {
  const h = createDetachedHarness(t, { enableDetachedRuns: true });
  await h.start();

  assert.equal((await h.api("POST", "/api/spaces", { id: "shop", name: "账目与笔记" })).status, 201);
  const noteRes = await h.api("POST", "/api/spaces/shop/notes", {
    title: "月度盘点",
    blocks: [{ kind: "paragraph", content: "盘点正文" }],
  });
  const note = noteRes.json.note as { id: string; revision: number };

  // 1. Bounded shutdown drain helper settles in-flight tracked promises cleanly and respects timeout.
  const trackerKey = {};
  let resolveTracked!: () => void;
  const tracked = new Promise<void>((r) => { resolveTracked = r; });
  trackDetachedRunPromise(trackerKey, tracked);
  setTimeout(() => resolveTracked(), 25);
  const drainOk = await drainDetachedDaemonRuns(trackerKey, 1000);
  assert.equal(drainOk.drained, 1);
  assert.equal(drainOk.timedOut, false);

  const stuckKey = {};
  trackDetachedRunPromise(stuckKey, new Promise<void>(() => {}));
  const drainTimeout = await drainDetachedDaemonRuns(stuckKey, 30);
  assert.equal(drainTimeout.drained, 1);
  assert.equal(drainTimeout.timedOut, true);

  // 2. Mid-stream abort BEFORE step 1 returns usage latches `costState: "unsettled"` (never $0 settled).
  let s1Entered!: () => void;
  const onS1Entered = new Promise<void>((r) => { s1Entered = r; });
  let releaseS1!: () => void;
  const s1Gate = new Promise<void>((r) => { releaseS1 = r; });
  h.faux.setResponses([
    async () => {
      s1Entered();
      await s1Gate;
      throw new Error("UpstreamAbortedMidStream");
    },
  ]);
  const midAbortAccept = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    conversationId: "conv-cost-unsettled",
    prompt: "汇总本月盘点",
    detachOnDisconnect: true,
    clientRequestId: "req_cost_unsettled_1",
    stream: false,
  });
  assert.equal(midAbortAccept.status, 202);
  const unsettledRunId = String(midAbortAccept.json.runId);
  await onS1Entered;
  assert.equal((await h.api("POST", `/api/spaces/shop/s2/runs/${unsettledRunId}/stop`, {})).status, 202);
  releaseS1();
  await h.waitForRunTerminal("shop", unsettledRunId);

  const unsettledView = await h.api("GET", `/api/spaces/shop/s2/runs/${unsettledRunId}`);
  assert.equal(unsettledView.status, 200);
  assert.equal(unsettledView.json.runStatus, "stopped");
  assert.equal(unsettledView.json.costState, "unsettled");

  // 3. Real daemon.close() graceful shutdown drain settles active detached run cleanly as `daemon_shutdown`!
  let drainEntered!: () => void;
  const onDrainEntered = new Promise<void>((r) => { drainEntered = r; });
  h.faux.setResponses([
    async (_ctx, opts) => {
      drainEntered();
      await new Promise<void>((resolve) => {
        if (opts?.signal?.aborted) { resolve(); return; }
        opts?.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      throw new Error("AbortError");
    },
  ]);
  const shutdownAccept = await h.api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    conversationId: "conv-shutdown",
    prompt: "停机排水测试",
    detachOnDisconnect: true,
    clientRequestId: "req_shutdown_drain_1",
    stream: false,
  });
  assert.equal(shutdownAccept.status, 202);
  const shutdownRunId = String(shutdownAccept.json.runId);
  await onDrainEntered;

  // 4. Also simulate a hard-crash orphan (`running` row left in DB) -> restart triggers automatic startup reconciliation!
  const crashAccept = h.daemon.store.attempts.acceptDetachedAttempt({
    runId: "run_turn_crashed_1",
    turnId: "turn_crashed_1",
    conversationId: "conv-crashed",
    spaceId: "shop",
    ownerActorId: "human:shopkeeper",
    clientRequestId: "req_crashed_1",
    requestDigestSha256: "a".repeat(64),
    botId: null,
    sourceCompartmentIds: [h.daemon.store.getSpace("shop")!.compartmentId],
  });
  assert.equal(crashAccept.outcome, "accepted");
  h.daemon.store.attempts.recordDispatchedEffect(crashAccept.attempt.attemptId, `note:${note.id}`);
  h.daemon.store.attempts.markAttemptCostDispatchStarted(crashAccept.attempt.attemptId);

  // `restart()` runs `daemon.close()` (draining `shutdownRunId` cleanly) AND reopens daemon (auto-reconciling `run_turn_crashed_1`!).
  await h.restart();
  assert.equal(
    h.daemon.startupReport.reconciledDetachedAttempts?.some(
      (r) => r.runId === "run_turn_crashed_1" && r.stopReason === "daemon_restart",
    ),
    true,
  );
  // Gracefully drained shutdown run settled BEFORE DB close (was NOT orphaned into daemon_restart).
  const shutdownView = await h.api("GET", `/api/spaces/shop/s2/runs/${shutdownRunId}`);
  assert.equal(shutdownView.status, 200);
  assert.equal(shutdownView.json.runStatus, "interrupted");
  assert.equal(shutdownView.json.stopReason, "daemon_shutdown");
  assert.equal(shutdownView.json.costState, "unsettled");
  assert.equal(shutdownView.json.hasCommittedTurn, false);

  const crashedView = await h.api("GET", "/api/spaces/shop/s2/runs/run_turn_crashed_1");
  assert.equal(crashedView.status, 200);
  assert.equal(crashedView.json.runStatus, "interrupted");
  assert.equal(crashedView.json.stopReason, "daemon_restart");
  assert.equal(crashedView.json.replayForbidden, true);
  assert.equal(crashedView.json.costState, "unsettled");
  assert.equal(crashedView.json.hasCommittedTurn, false);
  assert.equal(
    (crashedView.json.notes as Array<{ noteId: string; revision: number }>).some(
      (n) => n.noteId === note.id && n.revision === 1,
    ),
    true,
  );

  // Stop on interrupted run returns honest idempotent 200.
  const stopInterrupted = await h.api("POST", "/api/spaces/shop/s2/runs/run_turn_crashed_1/stop", {});
  assert.equal(stopInterrupted.status, 200);
  assert.equal(stopInterrupted.json.state, "interrupted");
  assert.equal(stopInterrupted.json.alreadyTerminal, true);

  // 4. Isolation: other human / anon / scoped cannot inspect owner's run or see it in includeRunStatus=1.
  assert.equal((await h.api("GET", "/api/spaces/shop/s2/runs/run_turn_crashed_1", undefined, "other")).status, 403);
  assert.equal((await h.api("GET", "/api/spaces/shop/s2/runs/run_turn_crashed_1", undefined, "anon")).status, 403);
  assert.equal((await h.api("GET", "/api/spaces/shop/s2/runs/run_turn_crashed_1", undefined, "scoped")).status, 403);
  const otherTurns = await h.api("GET", "/api/spaces/shop/turns?includeRunStatus=1", undefined, "other");
  assert.equal(otherTurns.status, 200);
  assert.deepEqual(otherTurns.json.runs, []);
  const anonTurns = await h.api("GET", "/api/spaces/shop/turns?includeRunStatus=1", undefined, "anon");
  assert.equal(anonTurns.status, 200);
  assert.equal("runs" in anonTurns.json, false);

  // 5. Conversation deletion cleans ONLY that conversation's executor_attempts; space shred cleans the rest.
  const delConv = await h.api("DELETE", "/api/spaces/shop/conversations/conv-crashed");
  assert.equal(delConv.status, 200);
  assert.equal((await h.api("GET", "/api/spaces/shop/s2/runs/run_turn_crashed_1")).status, 404);
  assert.equal((await h.api("GET", `/api/spaces/shop/s2/runs/${unsettledRunId}`)).status, 200);

  const space = h.daemon.store.getSpace("shop")!;
  const shredRes = await h.api("POST", `/api/compartments/${space.compartmentId}/shred`, { confirm: true });
  assert.equal(shredRes.status, 200);
  assert.equal(h.daemon.store.attempts.getLatestByRunId("shop", unsettledRunId), null);
});

test("A3-2b-pre C6: bootstrap health detachedRunsEnabled gate, multi-attempt aggregation, monotonic costState, and Dispatched/OutcomeUnknown replayForbidden", async (t) => {
  const h = createDetachedHarness(t, { enableDetachedRuns: true });
  await h.start();

  assert.equal((await h.api("POST", "/api/spaces", { id: "shop", name: "花店账簿" })).status, 201);
  const space = h.daemon.store.getSpace("shop")!;

  // 1. /health (unauthenticated) NEVER exposes detachedRunsEnabled; authenticated /api/workspace/bootstrap DOES and passes .strict().
  const pubHealth = (await (await fetch(h.daemon.url + "/health")).json()) as Record<string, unknown>;
  assert.equal("detachedRunsEnabled" in pubHealth, false);
  const unauthBoot = await fetch(h.daemon.url + "/api/workspace/bootstrap");
  assert.equal(unauthBoot.status, 401);
  const boot = await h.api("GET", "/api/workspace/bootstrap");
  assert.equal(boot.status, 200);
  const parsedBoot = WorkspaceBootstrapResponseSchema.parse(boot.json);
  assert.equal(parsedBoot.health.detachedRunsEnabled, true);

  // 2. Create real artifacts: two notes, one committed batch manifest, one committed chat_turn, and two real Ring-0 effects (Dispatched + OutcomeUnknown).
  const n1Res = await h.api("POST", "/api/spaces/shop/notes", {
    title: "首轮盘点笔记",
    blocks: [{ kind: "paragraph", content: "首轮写入" }],
  });
  const n2Res = await h.api("POST", "/api/spaces/shop/notes", {
    title: "续跑补充笔记",
    blocks: [{ kind: "paragraph", content: "续跑写入" }],
  });
  const note1 = n1Res.json.note as { id: string; revision: number };
  const note2 = n2Res.json.note as { id: string; revision: number };

  const runId = "run_turn_multi_1";
  const turnId = "turn_multi_1";
  const convId = "conv-multi-agg";
  const batchId = "batch_multi_1";
  const sha64 = "b".repeat(64);
  const nowMs = Date.now();
  h.daemon.envelopeStore.saveCompartmentArtifact(
    space.compartmentId,
    "sessions",
    `batch_${batchId}`,
    {
      manifestVersion: 1,
      batchId,
      spaceId: space.id,
      compartmentId: space.compartmentId,
      summary: "首轮已提交批改",
      fiberId: "fib_multi_1",
      fiberGeneration: 1,
      programHash: sha64,
      actorScope: "silan:brain",
      noteAuthor: "silan",
      actorId: "human:shopkeeper",
      botId: null,
      botCompartmentId: null,
      targetScope: "notes",
      manifestDigestSha256: sha64,
      authorityEpoch: h.daemon.kernel.getAuthorityEpoch(),
      mandateFingerprint: sha64,
      trustCellEligible: false,
      trustCellId: null,
      status: "committed",
      files: [],
      notes: [],
      priorNoteSnapshots: [],
      notesRestored: false,
      ambiguousEffectIds: [],
      conflictPaths: [],
      ownership: { ownerSpaceId: space.id, ownerBotId: null, runId },
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    },
    nowMs,
  );
  h.daemon.store.recordChatTurn({
    id: turnId,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    conversationId: convId,
    turnWeight: "heavyweight",
    userPrompt: "先核对再续跑补充",
    assistantReply: "已完成首轮核对并续跑补充。",
    provider: h.faux.provider.id,
    modelId: "faux-paid",
    mode: "model",
  });

  // Real Ring-0 external port & two effects: one left in `Dispatched` (in-flight), one transitioned to `OutcomeUnknown` (transport drop).
  const portId = "port_mcp_agg_test";
  h.daemon.kernel.registerPort({
    id: portId,
    kind: "deterministic",
    trusted: false,
    externalEgress: true,
    physicalCeiling: "irreversible",
    allowedProvenance: ["stated"],
  });
  const bootExp = h.daemon.kernel.clock.bootNowMs() + 60_000;
  const extCap = {
    id: "cap_agg_test_1",
    issuer: "daemon-port",
    subject: "brain",
    compartment: space.compartmentId,
    allowedActions: [
      { right: "Export" as const, target: "sink_agg_test", purpose: "external_effect", worldScope: "real" as const },
      { right: "Commit" as const, target: "sink_agg_test", purpose: "external_effect", worldScope: "real" as const },
    ],
    issuedEpoch: h.daemon.kernel.getAuthorityEpoch(),
    execExpiresBootMs: bootExp,
    kekExpiresBootMs: bootExp,
    worldScope: "real" as const,
    maxDisclosureBits: 64,
  };
  const effDispatchedId = "eff_agg_dispatched_1";
  const effUnknownId = "eff_agg_unknown_1";
  h.daemon.kernel.prepareExternalEffect({
    effectId: effDispatchedId,
    portId,
    declaredClass: "irreversible",
    mutexTuple: "agg:dispatched",
    sinkId: "sink_agg_test",
    idempotent: false,
    probeMode: "monotonic_cursor",
    preWatermark: "wm1",
    payload: { op: "send_1" },
    cap: extCap,
    cost: { disclosure: 0 },
    authorizedByHuman: true,
  });
  h.daemon.kernel.prepareExternalEffect({
    effectId: effUnknownId,
    portId,
    declaredClass: "irreversible",
    mutexTuple: "agg:unknown",
    sinkId: "sink_agg_test",
    idempotent: false,
    probeMode: "monotonic_cursor",
    preWatermark: "wm2",
    payload: { op: "send_2" },
    cap: extCap,
    cost: { disclosure: 0 },
    authorizedByHuman: true,
  });

  let dispatchedEntered!: () => void;
  const onDispatchedEntered = new Promise<void>((r) => { dispatchedEntered = r; });
  let releaseDispatched!: () => void;
  const dispatchedGate = new Promise<void>((r) => { releaseDispatched = r; });
  const dispatchedPromise = h.daemon.kernel.dispatchExternalEffect(effDispatchedId, async () => {
    dispatchedEntered();
    await dispatchedGate;
    return { ok: true, witness: { done: true } };
  });
  await onDispatchedEntered;
  assert.equal(h.daemon.kernel.getEffect(effDispatchedId)?.state, "Dispatched");

  const unknownOutcome = await h.daemon.kernel.dispatchExternalEffect(effUnknownId, async () => {
    throw new Error("SimulatedNetworkDropAfterRequestOut");
  });
  assert.equal(unknownOutcome.state, "OutcomeUnknown");
  assert.equal(h.daemon.kernel.getEffect(effUnknownId)?.state, "OutcomeUnknown");

  try {
    // Attempt #1: suspended on fib_multi_1, wrote batch + note1, $0.002 reported spend, BUT costState latched `unsettled`!
    const att1Res = h.daemon.store.attempts.acceptDetachedAttempt({
      runId,
      turnId,
      conversationId: convId,
      spaceId: space.id,
      ownerActorId: "human:shopkeeper",
      clientRequestId: "req_multi_1",
      requestDigestSha256: sha64,
      botId: null,
      sourceCompartmentIds: [space.compartmentId],
    });
    assert.equal(att1Res.outcome, "accepted");
    const att1Id = att1Res.attempt.attemptId;
    h.daemon.store.attempts.recordDispatchedEffect(att1Id, `batch:${batchId}`);
    h.daemon.store.attempts.recordDispatchedEffect(att1Id, `note:${note1.id}`);
    h.daemon.store.attempts.latchAttemptCostUnsettled(att1Id);
    h.daemon.store.recordSpend(
      {
        id: "spd_multi_1",
        spaceId: space.id,
        runId,
        turnId,
        usageOrigin: "reported",
        provider: h.faux.provider.id,
        model: "faux-paid",
        inputTokens: 100,
        outputTokens: 40,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.002,
        cachedRatio: 0,
        turnWeight: "heavyweight",
        recordedAtMs: nowMs,
      },
      h.daemon.kernel.getAuthorityEpoch(),
      { enforceBudget: false },
    );
    h.daemon.store.attempts.settleDetachedAttempt(att1Id, {
      status: "completed",
      suspendedFiberId: "fib_multi_1",
      effectSummary: {
        tools: [{ callId: "c1", toolName: "batch_coedit", status: "ok", stepIndex: 1 }],
        batchIds: [batchId],
        noteIds: [note1.id],
        suspendedFiberId: "fib_multi_1",
        unknownEffectIds: [],
      },
    });

    // Attempt #2 (resumed): clientRequestId=null, wrote note2 + Dispatched/OutcomeUnknown effects, $0.003 reported spend, settled completed (no longer suspended).
    const att2 = h.daemon.store.attempts.createFailoverAttempt({
      runId,
      turnId,
      conversationId: null,
      spaceId: space.id,
      ownerActorId: "human:shopkeeper",
      botId: null,
      sourceCompartmentIds: [space.compartmentId],
    });
    h.daemon.store.attempts.recordDispatchedEffect(att2.attemptId, `note:${note2.id}`);
    h.daemon.store.attempts.recordDispatchedEffect(att2.attemptId, effDispatchedId);
    h.daemon.store.attempts.recordDispatchedEffect(att2.attemptId, effUnknownId);
    h.daemon.store.attempts.recordAttemptStepCostSettled(att2.attemptId, "reported");
    h.daemon.store.recordSpend(
      {
        id: "spd_multi_2",
        spaceId: space.id,
        runId,
        turnId,
        usageOrigin: "reported",
        provider: h.faux.provider.id,
        model: "faux-paid",
        inputTokens: 150,
        outputTokens: 60,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.003,
        cachedRatio: 0,
        turnWeight: "heavyweight",
        recordedAtMs: nowMs + 10,
      },
      h.daemon.kernel.getAuthorityEpoch(),
      { enforceBudget: false },
    );
    h.daemon.store.attempts.settleDetachedAttempt(att2.attemptId, {
      status: "completed",
      suspendedFiberId: null,
      effectSummary: {
        tools: [{ callId: "c2", toolName: "note_patch_blocks", status: "ok", stepIndex: 1 }],
        batchIds: [],
        noteIds: [note2.id],
        unknownEffectIds: [],
      },
    });

    // Verify GET /api/spaces/shop/s2/runs/:runId aggregates BOTH attempts accurately.
    const viewRes = await h.api("GET", `/api/spaces/shop/s2/runs/${runId}`);
    assert.equal(viewRes.status, 200);
    assert.equal(viewRes.json.attemptId, att2.attemptId);
    assert.equal(viewRes.json.attemptCount, 2);
    assert.equal(viewRes.json.runStatus, "completed");
    assert.equal(viewRes.json.suspendedFiberId, null);
    assert.equal(viewRes.json.clientRequestId, "req_multi_1");
    assert.equal(viewRes.json.conversationId, convId);
    assert.equal(viewRes.json.knownCostUsd, 0.005);
    assert.equal(viewRes.json.costState, "unsettled");
    assert.equal(viewRes.json.replayForbidden, true);
    assert.equal(viewRes.json.hasCommittedTurn, true);
    assert.equal(
      (viewRes.json.batches as Array<{ batchId: string }>).some((b) => b.batchId === batchId),
      true,
    );
    const notes = viewRes.json.notes as Array<{ noteId: string }>;
    assert.equal(notes.some((n) => n.noteId === note1.id), true);
    assert.equal(notes.some((n) => n.noteId === note2.id), true);
    const tools = viewRes.json.tools as Array<{ callId?: string; toolName: string }>;
    assert.equal(tools.some((tool) => tool.callId === "c1" && tool.toolName === "batch_coedit"), true);
    assert.equal(tools.some((tool) => tool.callId === "c2" && tool.toolName === "note_patch_blocks"), true);
    const unknownIds = viewRes.json.unknownEffectIds as string[];
    assert.equal(unknownIds.includes(effDispatchedId), true);
    assert.equal(unknownIds.includes(effUnknownId), true);

    // Verify GET /turns?includeRunStatus=1 produces identical multi-attempt truth even when Attempt #2 had conversationId=null!
    const turnsRes = await h.api("GET", `/api/spaces/shop/turns?conversationId=${convId}&includeRunStatus=1`);
    assert.equal(turnsRes.status, 200);
    const runs = turnsRes.json.runs as Array<Record<string, unknown>>;
    assert.equal(runs.length, 1);
    assert.equal(runs[0]!.attemptId, att2.attemptId);
    assert.equal(runs[0]!.attemptCount, 2);
    assert.equal(runs[0]!.runStatus, "completed");
    assert.equal(runs[0]!.costState, "unsettled");
    assert.equal(runs[0]!.knownCostUsd, 0.005);
    assert.equal(runs[0]!.replayForbidden, true);
    assert.equal((runs[0]!.unknownEffectIds as string[]).includes(effDispatchedId), true);

    // 3. Monotonic costState ordering check: `estimated > reported` (Attempt #1 estimated + Attempt #2 reported -> `estimated`).
    const estRunId = "run_turn_est_mono";
    const est1 = h.daemon.store.attempts.acceptDetachedAttempt({
      runId: estRunId,
      turnId: "turn_est_mono",
      conversationId: "conv-est-mono",
      spaceId: space.id,
      ownerActorId: "human:shopkeeper",
      clientRequestId: "req_est_mono_1",
      requestDigestSha256: "c".repeat(64),
      botId: null,
      sourceCompartmentIds: [space.compartmentId],
    });
    assert.equal(est1.outcome, "accepted");
    h.daemon.store.attempts.recordAttemptStepCostSettled(est1.attempt.attemptId, "estimated");
    h.daemon.store.attempts.settleDetachedAttempt(est1.attempt.attemptId, {
      status: "completed",
      suspendedFiberId: "fib_est_1",
    });
    const est2 = h.daemon.store.attempts.createFailoverAttempt({
      runId: estRunId,
      turnId: "turn_est_mono",
      conversationId: "conv-est-mono",
      spaceId: space.id,
      ownerActorId: "human:shopkeeper",
      botId: null,
      sourceCompartmentIds: [space.compartmentId],
    });
    h.daemon.store.attempts.recordAttemptStepCostSettled(est2.attemptId, "reported");
    h.daemon.store.attempts.settleDetachedAttempt(est2.attemptId, { status: "completed", suspendedFiberId: null });
    const estView = await h.api("GET", `/api/spaces/shop/s2/runs/${estRunId}`);
    assert.equal(estView.status, 200);
    assert.equal(estView.json.attemptCount, 2);
    assert.equal(estView.json.costState, "estimated");

    // 4. Conversation deletion purges ALL attempts belonging to that conversation's runs (including Attempt #2 with null conversationId).
    const delMulti = await h.api("DELETE", `/api/spaces/shop/conversations/${convId}`);
    assert.equal(delMulti.status, 200);
    assert.equal(h.daemon.store.attempts.listDetachedAttemptsForRun(space.id, runId).length, 0);
    assert.equal((await h.api("GET", `/api/spaces/shop/s2/runs/${runId}`)).status, 404);
  } finally {
    releaseDispatched();
    await dispatchedPromise.catch(() => {});
  }
});
