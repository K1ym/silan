import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type Api,
  type Context,
  type Model,
} from "@earendil-works/pi-ai";
import { createDaemon, type DaemonAuthContext, type DaemonHandle } from "../apps/daemon/src/index.ts";
import {
  getActiveSubtaskLeaseSummary,
  getProviderCooldownState,
  loadDefaultSubtaskAdmissionPolicy,
  resolveSubtaskAdmissionPolicy,
  SUBTASK_ADMISSION_POLICY_FILENAME,
  type SubtaskHostMetrics,
} from "../apps/daemon/src/runtime/collaboration-admission.ts";
import {
  cancelAsyncSubtask,
  getAsyncSubtaskResult,
  getAsyncSubtaskStatus,
  getPendingSubtaskQueueSummary,
  launchAsyncSubtask,
  listAsyncSubtaskCompletionReceipts,
  listAsyncSubtasks,
  loadAsyncSubtaskCompletionReceipt,
} from "../apps/daemon/src/runtime/collaboration-async.ts";
import {
  loadSubtaskQueueArtifact,
  shutdownAsyncSubtaskQueue,
} from "../apps/daemon/src/runtime/collaboration-queue.ts";
import { DEFAULT_BOT_CAP_PRESET } from "../packages/contracts/src/index.ts";

const OWNER_TOKEN = "silan_queue_owner_token_0123456789";
const OWNER_AUTH: DaemonAuthContext = { ok: true, principal: "lev", isHuman: true };
const HEALTHY_4CPU_HOST: SubtaskHostMetrics = {
  cpuCount: 4,
  loadAvg1m: 0.4,
  availableMemMb: 8192,
  totalMemMb: 16384,
  processRssMb: 180,
};

const makeTempDir = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

async function waitFor<T>(fn: () => Promise<T | null | undefined> | T | null | undefined, timeoutMs = 8_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== null && val !== undefined) return val;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

async function apiJson(baseUrl: string, method: string, urlPath: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      authorization: `Bearer ${OWNER_TOKEN}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, json: JSON.parse(text) as Record<string, unknown> };
}

function awaitBarrierOrAbort(barrier: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return barrier;
  if (signal.aborted) return Promise.reject(new Error("S2Aborted"));
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(new Error("S2Aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    barrier.then(
      () => { signal.removeEventListener("abort", onAbort); resolve(); },
      (err) => { signal.removeEventListener("abort", onAbort); reject(err); },
    );
  });
}

function writePolicyOverride(dataDir: string, patch: {
  maxGlobalInFlight?: number;
  maxPerSpaceInFlight?: number;
  maxGlobalPending?: number;
  maxPerSpacePending?: number;
  drainPollMs?: number;
  maxPendingAgeMs?: number;
  defaultCooldownMs?: number;
  maxCooldownMs?: number;
  maxRateLimitRequeues?: number;
}) {
  const base = structuredClone(loadDefaultSubtaskAdmissionPolicy());
  const next = {
    ...base,
    bounds: {
      ...base.bounds,
      ...(patch.maxGlobalInFlight !== undefined ? { maxGlobalInFlight: patch.maxGlobalInFlight } : {}),
      ...(patch.maxPerSpaceInFlight !== undefined ? { maxPerSpaceInFlight: patch.maxPerSpaceInFlight } : {}),
    },
    queue: {
      ...base.queue,
      ...(patch.maxGlobalPending !== undefined ? { maxGlobalPending: patch.maxGlobalPending } : {}),
      ...(patch.maxPerSpacePending !== undefined ? { maxPerSpacePending: patch.maxPerSpacePending } : {}),
      ...(patch.drainPollMs !== undefined ? { drainPollMs: patch.drainPollMs } : {}),
      ...(patch.maxPendingAgeMs !== undefined ? { maxPendingAgeMs: patch.maxPendingAgeMs } : {}),
    },
    providerBackpressure: {
      ...base.providerBackpressure,
      ...(patch.defaultCooldownMs !== undefined ? { defaultCooldownMs: patch.defaultCooldownMs } : {}),
      ...(patch.maxCooldownMs !== undefined ? { maxCooldownMs: patch.maxCooldownMs } : {}),
      ...(patch.maxRateLimitRequeues !== undefined ? { maxRateLimitRequeues: patch.maxRateLimitRequeues } : {}),
    },
  };
  fs.writeFileSync(path.join(dataDir, SUBTASK_ADMISSION_POLICY_FILENAME), JSON.stringify(next, null, 2), "utf8");
  const verified = resolveSubtaskAdmissionPolicy(dataDir);
  assert.equal(verified.source, "override", "Policy override in test must satisfy SubtaskAdmissionPolicySchema");
}

function buildSvcDeps(
  daemon: DaemonHandle,
  dataDir: string,
  hostMetricsRef: { current: SubtaskHostMetrics },
) {
  return {
    ...daemon,
    dataDir,
    kekManager: { secretsDir: path.join(dataDir, "secrets") },
    enableDetachedRuns: true,
    subtaskHostMetricsProbe: () => hostMetricsRef.current,
    activeCollaborationLocks: new Set<string>(),
    activeCollaborationAborts: new Map(),
    activeS2RunAborts: new Map(),
    activeIsolatedRunAborts: new Map(),
    getRedactorForSpace: () => daemon.redactor,
    getRedactorForAuth: () => daemon.redactor,
    getLeakFirewallForSpace: () => daemon.leakFirewall,
    getLeakFirewallForAuth: () => daemon.leakFirewall,
    getScannerForSpace: () => daemon.scanner,
    getRuntimeModelSettings: () => ({ customGateways: [], defaultProvider: "local-test", defaultModelId: "s2-local" }),
    nowMs: () => Date.now(),
  } as unknown as Parameters<typeof launchAsyncSubtask>[0]["deps"];
}

function createScriptedS2Models(opts: {
  onChildEnter: (prompt: string, signal?: AbortSignal) => Promise<string>;
  onParentTurn?: (step: number) => ReturnType<typeof fauxAssistantMessage>;
  verifiedNote?: { readonly noteId: string; readonly quote: string };
}) {
  let parentStep = 0;
  const faux = fauxProvider({
    provider: "local-test",
    tokensPerSecond: 1_000_000,
    models: [{ id: "s2-local", name: "s2-local", contextWindow: 128_000, maxTokens: 2048, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 } }],
  });
  faux.setResponses(
    Array.from({ length: 64 }, () => async (ctx: Context, callOpts: unknown, _s: unknown, _m: Model<Api>) => {
      const userMsg = ctx.messages.find((m) => m.role === "user");
      const text = typeof userMsg?.content === "string" ? userMsg.content : "";
      const signal = (callOpts as { signal?: AbortSignal } | undefined)?.signal;
      if (text.includes("[Coordinator Brief]")) {
        const summary = await opts.onChildEnter(text, signal);
        const evidence = opts.verifiedNote
          ? [{ kind: "file_excerpt", sourceRef: `note:${opts.verifiedNote.noteId}`, noteId: opts.verifiedNote.noteId, quote: opts.verifiedNote.quote, summary }]
          : [];
        return fauxAssistantMessage([
          fauxText(JSON.stringify({ summary, claims: [summary], evidence })),
        ]);
      }
      parentStep += 1;
      if (opts.onParentTurn) return opts.onParentTurn(parentStep);
      return fauxAssistantMessage([fauxText("parent done")]);
    }) as never,
  );
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

function startOpenAiMockServer(handler: (reqCount: number, body: Record<string, unknown>, res: http.ServerResponse) => void): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
  getRequestTimestamps: () => number[];
}> {
  const timestamps: number[] = [];
  let reqCount = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      reqCount += 1;
      timestamps.push(Date.now());
      let parsed: Record<string, unknown> = {};
      try { parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>; } catch { /* ignore */ }
      handler(reqCount, parsed, res);
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        baseUrl: `http://127.0.0.1:${port}/v1`,
        getRequestTimestamps: () => [...timestamps],
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function sendOpenAiSseCompletion(res: http.ServerResponse, content: string): void {
  const chunk1 = {
    id: "chatcmpl-test",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: "mock-model",
    choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }],
  };
  const chunk2 = {
    id: "chatcmpl-test",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: "mock-model",
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    usage: { prompt_tokens: 20, completion_tokens: 15, total_tokens: 35 },
  };
  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" });
  res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
  res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

test("SUBTASK-QUEUE-1: Main HTTP /api/runtime/turn queues overflow subtasks, deduplicates, enforces explicit non-queued 429 & queue_full, drains automatically, and emits consumable receipts + space activity events", async (t) => {
  const dataDir = makeTempDir("silan-q1-");
  writePolicyOverride(dataDir, { maxGlobalInFlight: 2, maxPerSpaceInFlight: 2, maxGlobalPending: 4, maxPerSpacePending: 4, drainPollMs: 50 });
  const hostRef = { current: { ...HEALTHY_4CPU_HOST } };
  let activeChildren = 0;
  let peakChildren = 0;
  let completedChildren = 0;
  let releaseBarrier!: () => void;
  let barrier = new Promise<void>((res) => { releaseBarrier = res; });

  const verifiedNoteRef = { noteId: "", quote: "Verified evidence anchor for queue test." };
  const models = createScriptedS2Models({
    verifiedNote: verifiedNoteRef,
    onChildEnter: async (prompt, signal) => {
      activeChildren += 1;
      peakChildren = Math.max(peakChildren, activeChildren);
      try {
        await awaitBarrierOrAbort(barrier, signal);
        completedChildren += 1;
        return `completed:${prompt.slice(0, 40)}`;
      } finally {
        activeChildren -= 1;
      }
    },
    onParentTurn: (step) => {
      if (step === 1) return fauxAssistantMessage([fauxToolCall("activate_tools", { toolNames: ["subtask_start", "subtask_status"] })], { stopReason: "toolUse" });
      if (step === 2) {
        return fauxAssistantMessage([
          fauxToolCall("subtask_start", { goal: "Main q-task 0", allowWorkspaceRead: true, maxCostUsd: 0.1, idempotencyKey: "q1-k-0" }),
          fauxToolCall("subtask_start", { goal: "Main q-task 1", allowWorkspaceRead: true, maxCostUsd: 0.1, idempotencyKey: "q1-k-1" }),
          fauxToolCall("subtask_start", { goal: "Main q-task 2", allowWorkspaceRead: true, maxCostUsd: 0.1, idempotencyKey: "q1-k-2" }),
          fauxToolCall("subtask_start", { goal: "Main q-task 3", allowWorkspaceRead: true, maxCostUsd: 0.1, idempotencyKey: "q1-k-3" }),
          // Duplicate of queued q1-k-2 while queued -> must deduplicate cleanly without double-enqueue!
          fauxToolCall("subtask_start", { goal: "Main q-task 2", allowWorkspaceRead: true, maxCostUsd: 0.1, idempotencyKey: "q1-k-2" }),
          // Explicit allowQueue:false while saturated -> must preserve non-queued retryable 429!
          fauxToolCall("subtask_start", { goal: "Fast fail task", allowWorkspaceRead: true, allowQueue: false, maxCostUsd: 0.1 }),
        ], { stopReason: "toolUse" });
      }
      return fauxAssistantMessage([fauxText("Dispatched 2 running and 2 queued subtasks from main turn.")]);
    },
  });

  const daemon = await createDaemon({
    dataDir, port: 0, watchS2Assets: false, enableDetachedRuns: true,
    subtaskHostMetricsProbe: () => hostRef.current,
    models, defaultModel: { provider: "local-test", modelId: "s2-local" },
    authenticator: (req) => (req.authorization === `Bearer ${OWNER_TOKEN}` ? OWNER_AUTH : { ok: false }),
  });
  t.after(async () => {
    releaseBarrier();
    try { await daemon.close(); } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
  });

  assert.equal((await apiJson(daemon.url, "POST", "/api/spaces", { id: "sp_q1", name: "Queue Main Space" })).status, 201);
  const noteRes = await apiJson(daemon.url, "POST", "/api/spaces/sp_q1/notes", {
    title: "Queue Verification Note",
    markdown: verifiedNoteRef.quote,
  });
  assert.equal(noteRes.status, 201);
  verifiedNoteRef.noteId = (noteRes.json.note as { id: string }).id;
  const turnRes = await apiJson(daemon.url, "POST", "/api/runtime/turn", {
    spaceId: "sp_q1", prompt: "Start four background checks so two run and two queue.",
  });
  assert.equal(turnRes.status, 200);

  await waitFor(() => (activeChildren === 2 ? true : null));
  assert.equal(peakChildren, 2, "Never exceed maxGlobalInFlight=2 while queueing overflow");

  const sp = daemon.store.getSpace("sp_q1")!;
  const allRuns = daemon.store.collaborations.listRunsBySpace(sp.id);
  assert.equal(allRuns.length, 4, "Deduplicated replay and allowQueue:false rejection must leave exact 4 runs");
  const runningRuns = allRuns.filter((b) => b.run.status === "running");
  const plannedRuns = allRuns.filter((b) => b.run.status === "planned");
  assert.equal(runningRuns.length, 2);
  assert.equal(plannedRuns.length, 2);
  for (const planned of plannedRuns) {
    assert.ok(loadSubtaskQueueArtifact({ ...daemon, dataDir, nowMs: () => Date.now() } as never, sp.compartmentId, planned.run.id), "Queued planned run must persist encrypted queue artifact");
  }

  // Verify explicit queue_full (429 queued:false) via service call when pending queue reaches bound.
  const svcDeps = buildSvcDeps(daemon, dataDir, hostRef);
  t.after(() => shutdownAsyncSubtaskQueue(svcDeps));
  // Fill 2 in-flight + 4 pending on svcDeps (isolated queue map) to test queue_full directly as well:
  const sRuns = await Promise.all(
    Array.from({ length: 7 }, (_, i) =>
      launchAsyncSubtask({
        deps: svcDeps, auth: OWNER_AUTH, space: sp,
        parentRunId: "p_qfull", parentTurnId: "t_qfull", parentConversationId: "c_qfull",
        parentCapCeiling: DEFAULT_BOT_CAP_PRESET, parentProvider: "local-test", parentModelId: "s2-local",
        input: { goal: `qfull-${i}`, allowWorkspaceRead: false, maxCostUsd: 0.05, idempotencyKey: `qfull-${i}` },
      }),
    ),
  );
  const qFullRejected = sRuns.filter((r) => !r.ok);
  assert.equal(qFullRejected.length, 1);
  if (!qFullRejected[0]!.ok) {
    assert.equal(qFullRejected[0]!.status, 429);
    assert.equal(qFullRejected[0]!.details?.reason, "queue_full");
    assert.equal(qFullRejected[0]!.details?.queued, false);
    assert.equal(qFullRejected[0]!.details?.retryable, true);
  }
  // Conflicting budget on queued idempotency key must fail closed 409!
  const conflictQueued = await launchAsyncSubtask({
    deps: svcDeps, auth: OWNER_AUTH, space: sp,
    parentRunId: "p_qfull", parentTurnId: "t_qfull", parentConversationId: "c_qfull",
    parentCapCeiling: DEFAULT_BOT_CAP_PRESET, parentProvider: "local-test", parentModelId: "s2-local",
    input: { goal: "qfull-2", allowWorkspaceRead: false, maxCostUsd: 0.5, idempotencyKey: "qfull-2" },
  });
  assert.equal(conflictQueued.ok, false);
  if (!conflictQueued.ok) assert.equal(conflictQueued.status, 409);

  // Release barrier -> all 4 HTTP-launched runs (2 running + 2 queued) AND svcDeps runs drain & converge!
  releaseBarrier();
  await waitFor(() =>
    allRuns.every((b) => daemon.store.collaborations.getRun(b.run.id)?.run.status === "converged") ? true : null,
  );
  assert.ok(completedChildren >= 4);

  // Queue artifacts deleted on dispatch; durable unconsumed receipts exist & can be consumed by subtask_result!
  for (const planned of plannedRuns) {
    assert.equal(loadSubtaskQueueArtifact(svcDeps, sp.compartmentId, planned.run.id), null, "Queue artifact must be purged after dispatch");
    const rec = loadAsyncSubtaskCompletionReceipt(svcDeps, sp, planned.run.id);
    assert.ok(rec, "Durable completion receipt must exist");
    assert.equal(rec.status, "converged");
    assert.equal(rec.consumedAtMs, null);
  }
  const unconsumedBefore = listAsyncSubtaskCompletionReceipts(svcDeps, sp, "human:lev", { unconsumedOnly: true });
  assert.ok(unconsumedBefore.length >= 4);

  const firstQueuedId = plannedRuns[0]!.run.id;
  const resView = await getAsyncSubtaskResult({ deps: svcDeps, auth: OWNER_AUTH, space: sp, runId: firstQueuedId });
  assert.equal(resView.ok, true);
  if (resView.ok) {
    const receipt = resView.receipt as { consumedAtMs: number | null } | undefined;
    assert.ok(typeof receipt?.consumedAtMs === "number");
  }
  assert.equal(loadAsyncSubtaskCompletionReceipt(svcDeps, sp, firstQueuedId)?.consumedAtMs !== null, true);

  // Space activity feed (owned by Space team) queries existing `collaboration.completed` events seamlessly!
  const actRes = await apiJson(daemon.url, "GET", "/api/spaces/sp_q1/activity?window=latest");
  assert.equal(actRes.status, 200);
  const items = (actRes.json.items as Array<{ category?: string; action?: string; runRef?: { runId?: string } }>) ?? [];
  const completedIds = new Set(items.filter((e) => e.category === "collaboration" && e.action === "collaboration.completed").map((e) => e.runRef?.runId));
  for (const b of allRuns) {
    assert.equal(completedIds.has(b.run.id), true, `Space activity must expose collaboration.completed for ${b.run.id}`);
  }
});

test("SUBTASK-QUEUE-2: Cancel while queued, authority revocation while queued, pre-dispatch budget re-verification, and cross-space queue privacy", async (t) => {
  const dataDir = makeTempDir("silan-q2-");
  writePolicyOverride(dataDir, { maxGlobalInFlight: 1, maxPerSpaceInFlight: 1, maxGlobalPending: 6, maxPerSpacePending: 4, drainPollMs: 50 });
  const hostRef = { current: { ...HEALTHY_4CPU_HOST } };
  const executedGoals: string[] = [];
  let releaseBarrier!: () => void;
  let barrier = new Promise<void>((res) => { releaseBarrier = res; });

  const models = createScriptedS2Models({
    onChildEnter: async (prompt, signal) => {
      executedGoals.push(prompt);
      await awaitBarrierOrAbort(barrier, signal);
      return "done";
    },
  });
  const daemon = await createDaemon({
    dataDir, port: 0, watchS2Assets: false, enableDetachedRuns: true,
    subtaskHostMetricsProbe: () => hostRef.current,
    spendBudget: { dailyLimitUsd: 0.5, perTaskLimitUsd: 0.5 },
    models, defaultModel: { provider: "local-test", modelId: "s2-local" },
    authenticator: (req) => (req.authorization === `Bearer ${OWNER_TOKEN}` ? OWNER_AUTH : { ok: false }),
  });
  const deps = buildSvcDeps(daemon, dataDir, hostRef);
  t.after(async () => {
    releaseBarrier();
    shutdownAsyncSubtaskQueue(deps);
    try { await daemon.close(); } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
  });

  assert.equal((await apiJson(daemon.url, "POST", "/api/spaces", { id: "sp_qa", name: "Space QA" })).status, 201);
  assert.equal((await apiJson(daemon.url, "POST", "/api/spaces", { id: "sp_qb", name: "Space QB" })).status, 201);
  const delibId = ((await apiJson(daemon.url, "POST", "/api/deliberations", {
    spaceId: "sp_qa", question: "Proceed?", chosenOption: "Yes", rationale: "Active",
    assumptions: ["Valid"], flipConditions: [{ id: "fc_1", condition: "Stop" }],
  })).json.deliberation as { id: string }).id;

  const spA = daemon.store.getSpace("sp_qa")!;
  const spB = daemon.store.getSpace("sp_qb")!;
  const launch = (space: typeof spA, goal: string) =>
    launchAsyncSubtask({
      deps, auth: OWNER_AUTH, space,
      parentRunId: `p_${space.id}`, parentTurnId: "t1", parentConversationId: "c1",
      parentCapCeiling: DEFAULT_BOT_CAP_PRESET, parentProvider: "local-test", parentModelId: "s2-local",
      input: { goal, allowWorkspaceRead: false, maxCostUsd: 0.1 },
    });

  // 1 in-flight in Space A, 2 queued in Space A, 1 queued in Space B
  const aRun = await launch(spA, "A_RUNNING");
  const aCancel = await launch(spA, "A_CANCEL_WHILE_QUEUED");
  const aRevoke = await launch(spA, "A_REVOKE_WHILE_QUEUED");
  const bQueued = await launch(spB, "B_BUDGET_RECHECK");
  assert.equal(aRun.ok && aCancel.ok && aRevoke.ok && bQueued.ok, true);
  if (!aRun.ok || !aCancel.ok || !aRevoke.ok || !bQueued.ok) return;
  assert.equal(aRun.queued, false);
  assert.equal(aCancel.queued, true);
  assert.equal(aRevoke.queued, true);
  assert.equal(bQueued.queued, true);

  // Cross-space privacy: Space B status MUST only show Space B's own position (1/1) and NEVER leak Space A!
  const bStatus = await getAsyncSubtaskStatus({ deps, auth: OWNER_AUTH, space: spB, runId: String(bQueued.runId) });
  assert.equal(bStatus.ok, true);
  if (bStatus.ok) {
    assert.equal(bStatus.spaceQueuePosition, 1);
    assert.equal(bStatus.spaceQueueDepth, 1);
    assert.equal(JSON.stringify(bStatus).includes("sp_qa"), false);
  }
  const bList = await listAsyncSubtasks({ deps, auth: OWNER_AUTH, space: spB, includeExecutors: false });
  assert.equal(bList.ok && Array.isArray(bList.subtasks) && bList.subtasks.length === 1, true);

  // Cancel while queued -> immediately cancelled, queue artifact purged, receipt recorded, never executes!
  const cancelRes = await cancelAsyncSubtask({ deps, auth: OWNER_AUTH, space: spA, runId: String(aCancel.runId), reason: "superseded" });
  assert.equal(cancelRes.ok && cancelRes.cancelled, true);
  assert.equal(daemon.store.collaborations.getRun(String(aCancel.runId))?.run.status, "cancelled");
  assert.equal(loadSubtaskQueueArtifact(deps, spA.compartmentId, String(aCancel.runId)), null);
  assert.equal(loadAsyncSubtaskCompletionReceipt(deps, spA, String(aCancel.runId))?.status, "cancelled");

  // Flip deliberation in Space A -> bumps Ring-0 authority epoch, so pre-dispatch re-verification revokes queued aRevoke!
  assert.equal((await apiJson(daemon.url, "POST", `/api/deliberations/${delibId}/flip`, {
    flipConditionId: "fc_1", triggerEvidence: "Flipped while queued",
  })).status, 200);

  releaseBarrier();
  await waitFor(() =>
    daemon.store.collaborations.getRun(String(aRevoke.runId))?.run.status === "revoked_by_epoch" &&
    daemon.store.collaborations.getRun(String(bQueued.runId))?.run.status === "revoked_by_epoch"
      ? true
      : null,
  );
  assert.equal(getPendingSubtaskQueueSummary(deps, spA.id).globalPending, 0);

  // Phase 2 (at the new epoch): verify pre-dispatch budget re-verification transitions queued task to budget_exhausted!
  let releaseBarrier2!: () => void;
  barrier = new Promise<void>((res) => { releaseBarrier2 = res; });
  t.after(() => releaseBarrier2());
  const bRun2 = await launch(spB, "B_RUNNING_PHASE2");
  const bBudget = await launch(spB, "B_BUDGET_RECHECK");
  assert.equal(bRun2.ok && bBudget.ok, true);
  if (!bRun2.ok || !bBudget.ok) return;
  assert.equal(bBudget.queued, true);

  daemon.store.recordSpend(
    {
      id: "spd_q2_exhaust", taskId: "task_ex", spaceId: spB.id, provider: "local-test", model: "s2-local",
      inputTokens: 100, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0,
      costUsd: 0.5, cachedRatio: 0, turnWeight: "lightweight", recordedAtMs: Date.now(),
    },
    daemon.kernel.getAuthorityEpoch(),
    { enforceBudget: false },
  );

  releaseBarrier2();
  await waitFor(() =>
    daemon.store.collaborations.getRun(String(bBudget.runId))?.run.status === "budget_exhausted" ? true : null,
  );

  // Neither cancelled, revoked, nor budget-exhausted queued subtasks may EVER enter the executor!
  assert.equal(executedGoals.some((p) => p.includes("A_CANCEL_WHILE_QUEUED")), false);
  assert.equal(executedGoals.some((p) => p.includes("A_REVOKE_WHILE_QUEUED")), false);
  assert.equal(executedGoals.some((p) => p.includes("B_BUDGET_RECHECK")), false);
  assert.equal(loadAsyncSubtaskCompletionReceipt(deps, spB, String(bBudget.runId))?.status, "budget_exhausted");
  assert.equal(getPendingSubtaskQueueSummary(deps, spA.id).globalPending, 0);
});

test("SUBTASK-QUEUE-3: Real HTTP 429 + Retry-After backpressure activates per-provider cooldown, defers/requeues target provider without hammering, and leaves other providers unblocked", async (t) => {
  const dataDir = makeTempDir("silan-q3-429-");
  writePolicyOverride(dataDir, { maxGlobalInFlight: 4, maxPerSpaceInFlight: 4, drainPollMs: 50, defaultCooldownMs: 800, maxRateLimitRequeues: 2 });
  const hostRef = { current: { ...HEALTHY_4CPU_HOST } };

  let first429At = 0;
  let serverARequests = 0;
  const verified429Note = { noteId: "", quote: "Verified note anchor for real HTTP 429 test." };
  const serverA = await startOpenAiMockServer((reqNum, _body, res) => {
    serverARequests = reqNum;
    if (reqNum === 1) {
      first429At = Date.now();
      res.writeHead(429, { "content-type": "application/json", "retry-after": "1" });
      res.end(JSON.stringify({ error: { message: "Rate limit exceeded; retry after 1s", type: "rate_limit_error" } }));
      return;
    }
    sendOpenAiSseCompletion(res, JSON.stringify({
      summary: `providerA recovered on req ${reqNum}`,
      claims: ["recovered"],
      evidence: [{ kind: "file_excerpt", sourceRef: `note:${verified429Note.noteId}`, noteId: verified429Note.noteId, quote: verified429Note.quote, summary: "ok after retry-after" }],
    }));
  });
  const serverB = await startOpenAiMockServer((_reqNum, _body, res) => {
    sendOpenAiSseCompletion(res, JSON.stringify({
      summary: "providerB immediate",
      claims: ["healthy"],
      evidence: [{ kind: "file_excerpt", sourceRef: `note:${verified429Note.noteId}`, noteId: verified429Note.noteId, quote: verified429Note.quote, summary: "healthy" }],
    }));
  });

  const daemon = await createDaemon({
    dataDir, port: 0, watchS2Assets: false, enableDetachedRuns: true,
    subtaskHostMetricsProbe: () => hostRef.current,
    authenticator: (req) => (req.authorization === `Bearer ${OWNER_TOKEN}` ? OWNER_AUTH : { ok: false }),
  });
  t.after(async () => {
    try { await daemon.close(); } finally {
      await serverA.close();
      await serverB.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  // Register both real loopback OpenAI-compatible gateways via daemon settings API!
  const customGateways = [
    {
      id: "gw-rl", providerId: "gw-rl", label: "Rate Limited GW", baseUrl: serverA.baseUrl,
      apiFormat: "openai-completions", enabled: true, secretName: null,
      models: [{ id: "rl-model", name: "rl-model", contextWindow: 128000, maxTokens: 2048, reasoning: false, pricingMode: "free", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    },
    {
      id: "gw-ok", providerId: "gw-ok", label: "Healthy GW", baseUrl: serverB.baseUrl,
      apiFormat: "openai-completions", enabled: true, secretName: null,
      models: [{ id: "ok-model", name: "ok-model", contextWindow: 128000, maxTokens: 2048, reasoning: false, pricingMode: "free", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    },
  ];
  const gwRes = await apiJson(daemon.url, "PUT", "/api/settings/model", {
    defaultProvider: "gw-rl",
    defaultModelId: "rl-model",
    customGateways,
  });
  assert.equal(gwRes.status, 200, JSON.stringify(gwRes.json));
  assert.equal((await apiJson(daemon.url, "POST", "/api/spaces", { id: "sp_429", name: "429 Space" })).status, 201);
  const note429Res = await apiJson(daemon.url, "POST", "/api/spaces/sp_429/notes", {
    title: "429 Evidence Note",
    markdown: verified429Note.quote,
  });
  assert.equal(note429Res.status, 201);
  verified429Note.noteId = (note429Res.json.note as { id: string }).id;

  const liveSettingsRes = await apiJson(daemon.url, "GET", "/api/settings/model");
  assert.equal(liveSettingsRes.status, 200);
  const deps = {
    ...buildSvcDeps(daemon, dataDir, hostRef),
    getRuntimeModelSettings: () => liveSettingsRes.json.settings,
  } as unknown as Parameters<typeof launchAsyncSubtask>[0]["deps"];
  t.after(() => shutdownAsyncSubtaskQueue(deps));
  const sp = daemon.store.getSpace("sp_429")!;

  // Launch sub1 against gw-rl -> hits real HTTP 429 + Retry-After: 1 -> activates cooldown & requeues cleanly!
  const sub1 = await launchAsyncSubtask({
    deps, auth: OWNER_AUTH, space: sp,
    parentRunId: "p_429", parentTurnId: "t_429", parentConversationId: "c_429",
    parentCapCeiling: DEFAULT_BOT_CAP_PRESET,
    input: { goal: "RL task 1", provider: "gw-rl", modelId: "rl-model", allowWorkspaceRead: true, maxCostUsd: 0.1 },
  });
  assert.equal(sub1.ok, true);
  if (!sub1.ok) return;

  await waitFor(() => (getProviderCooldownState(deps, "gw-rl").active ? true : null));
  const cooldown = getProviderCooldownState(deps, "gw-rl");
  assert.ok(cooldown.remainingMs >= 250, `Expected real Retry-After cooldown > 250ms, got ${cooldown.remainingMs}`);

  // Wait until sub1 releases active slot and transitions back to queued `planned`!
  await waitFor(() => (daemon.store.collaborations.getRun(String(sub1.runId))?.run.status === "planned" ? true : null));
  assert.equal(getActiveSubtaskLeaseSummary(deps, sp.id).globalActive, 0, "Cooling-down 429 task must NOT hold active execution slot");

  // During cooldown: allowQueue:false fails fast with 429 provider_rate_limited; default queues without calling Server A!
  const fastFail = await launchAsyncSubtask({
    deps, auth: OWNER_AUTH, space: sp,
    parentRunId: "p_429", parentTurnId: "t_429", parentConversationId: "c_429",
    parentCapCeiling: DEFAULT_BOT_CAP_PRESET,
    input: { goal: "RL fast-fail", provider: "gw-rl", modelId: "rl-model", allowWorkspaceRead: true, allowQueue: false, maxCostUsd: 0.1 },
  });
  assert.equal(fastFail.ok, false);
  if (!fastFail.ok) {
    assert.equal(fastFail.status, 429);
    assert.equal(fastFail.details?.reason, "provider_rate_limited");
    assert.equal(fastFail.details?.queued, false);
    assert.ok(typeof fastFail.details?.retryAfterMs === "number" && fastFail.details.retryAfterMs >= 250);
  }

  const sub2 = await launchAsyncSubtask({
    deps, auth: OWNER_AUTH, space: sp,
    parentRunId: "p_429", parentTurnId: "t_429", parentConversationId: "c_429",
    parentCapCeiling: DEFAULT_BOT_CAP_PRESET,
    input: { goal: "RL task 2", provider: "gw-rl", modelId: "rl-model", allowWorkspaceRead: true, maxCostUsd: 0.1 },
  });
  assert.equal(sub2.ok, true);
  if (!sub2.ok) return;
  assert.equal(sub2.queued, true);
  assert.equal(sub2.queueReason, "provider_rate_limited");
  assert.equal(serverARequests, 1, "Queued task MUST NOT hammer rate-limited provider during Retry-After cooldown");

  // Meanwhile, a subtask targeting a DIFFERENT provider (gw-ok) executes and completes IMMEDIATELY!
  const subOther = await launchAsyncSubtask({
    deps, auth: OWNER_AUTH, space: sp,
    parentRunId: "p_429", parentTurnId: "t_429", parentConversationId: "c_429",
    parentCapCeiling: DEFAULT_BOT_CAP_PRESET,
    input: { goal: "Healthy provider task", provider: "gw-ok", modelId: "ok-model", allowWorkspaceRead: true, maxCostUsd: 0.1 },
  });
  assert.equal(subOther.ok, true);
  if (!subOther.ok) return;
  assert.equal(subOther.queued, false);
  await waitFor(() => (daemon.store.collaborations.getRun(String(subOther.runId))?.run.status === "converged" ? true : null));

  // Once Retry-After expires, both sub1 and sub2 drain and succeed!
  await waitFor(() =>
    daemon.store.collaborations.getRun(String(sub1.runId))?.run.status === "converged" &&
    daemon.store.collaborations.getRun(String(sub2.runId))?.run.status === "converged"
      ? true
      : null,
  );
  const tsA = serverA.getRequestTimestamps();
  assert.ok(tsA.length >= 3, `Expected 1 initial 429 + 2 recovered calls, got ${tsA.length}`);
  assert.ok(tsA[1]! - first429At >= 850, `Retry must honor Retry-After (~1000ms), elapsed=${tsA[1]! - first429At}ms`);
});

test("SUBTASK-QUEUE-4: Restart recovers accepted unexecuted (planned) queued work, NEVER auto-replays outcome-unknown (running) work, and Space Forget shreds queue + receipt artifacts", async (t) => {
  const dataDir = makeTempDir("silan-q4-restart-");
  writePolicyOverride(dataDir, { maxGlobalInFlight: 1, maxPerSpaceInFlight: 1, maxGlobalPending: 4, maxPerSpacePending: 4, drainPollMs: 50 });
  const hostRef = { current: { ...HEALTHY_4CPU_HOST } };

  // Daemon #1: hold 1 running subtask (outcome unknown) and enqueue 1 planned subtask (confirmed never dispatched).
  let releaseD1!: () => void;
  const d1Barrier = new Promise<void>((res) => { releaseD1 = res; });
  let d1RunningEntered = false;
  const d1Models = createScriptedS2Models({
    onChildEnter: async (_prompt, signal) => {
      d1RunningEntered = true;
      await awaitBarrierOrAbort(d1Barrier, signal);
      return "d1-only";
    },
    onParentTurn: (step) => {
      if (step === 1) return fauxAssistantMessage([fauxToolCall("activate_tools", { toolNames: ["subtask_start"] })], { stopReason: "toolUse" });
      if (step === 2) {
        return fauxAssistantMessage([
          fauxToolCall("subtask_start", { goal: "OUTCOME_UNKNOWN_RUNNING", allowWorkspaceRead: true, maxCostUsd: 0.1 }),
          fauxToolCall("subtask_start", { goal: "CONFIRMED_UNEXECUTED_QUEUED", allowWorkspaceRead: true, maxCostUsd: 0.1 }),
        ], { stopReason: "toolUse" });
      }
      return fauxAssistantMessage([fauxText("Started one running and queued one planned.")]);
    },
  });

  const daemon1 = await createDaemon({
    dataDir, port: 0, watchS2Assets: false, enableDetachedRuns: true,
    subtaskHostMetricsProbe: () => hostRef.current,
    models: d1Models, defaultModel: { provider: "local-test", modelId: "s2-local" },
    authenticator: (req) => (req.authorization === `Bearer ${OWNER_TOKEN}` ? OWNER_AUTH : { ok: false }),
  });
  let d1Closed = false;
  let daemon2: DaemonHandle | null = null;
  t.after(async () => {
    releaseD1();
    try {
      if (!d1Closed) await daemon1.close();
      if (daemon2) await daemon2.close();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  assert.equal((await apiJson(daemon1.url, "POST", "/api/spaces", { id: "sp_rst", name: "Restart Space" })).status, 201);
  const rstNoteQuote = "Verified note anchor for restart recovery test.";
  const rstNoteRes = await apiJson(daemon1.url, "POST", "/api/spaces/sp_rst/notes", {
    title: "Restart Evidence Note",
    markdown: rstNoteQuote,
  });
  assert.equal(rstNoteRes.status, 201);
  const rstNoteId = (rstNoteRes.json.note as { id: string }).id;
  assert.equal((await apiJson(daemon1.url, "POST", "/api/runtime/turn", { spaceId: "sp_rst", prompt: "Start two tasks." })).status, 200);
  await waitFor(() => (d1RunningEntered ? true : null));

  const d1Runs = daemon1.store.collaborations.listRunsBySpace("sp_rst");
  const runningRun = d1Runs.find((b) => b.run.goal.includes("OUTCOME_UNKNOWN_RUNNING"))!;
  const plannedRun = d1Runs.find((b) => b.run.goal.includes("CONFIRMED_UNEXECUTED_QUEUED"))!;
  assert.equal(runningRun.run.status, "running");
  assert.equal(plannedRun.run.status, "planned");

  // Shut down daemon1 WITHOUT completing runningRun (outcome unknown) and WITHOUT dispatching plannedRun!
  await daemon1.close();
  d1Closed = true;

  // Daemon #2 on SAME dataDir: must NEVER replay runningRun, MUST recover & execute plannedRun once!
  const d2Executed: string[] = [];
  const d2Models = createScriptedS2Models({
    verifiedNote: { noteId: rstNoteId, quote: rstNoteQuote },
    onChildEnter: async (prompt) => {
      d2Executed.push(prompt);
      return "recovered-after-restart";
    },
  });
  daemon2 = await createDaemon({
    dataDir, port: 0, watchS2Assets: false, enableDetachedRuns: true,
    subtaskHostMetricsProbe: () => hostRef.current,
    models: d2Models, defaultModel: { provider: "local-test", modelId: "s2-local" },
    authenticator: (req) => (req.authorization === `Bearer ${OWNER_TOKEN}` ? OWNER_AUTH : { ok: false }),
  });

  await waitFor(() => (daemon2!.store.collaborations.getRun(plannedRun.run.id)?.run.status === "converged" ? true : null));
  assert.equal(daemon2.store.collaborations.getRun(runningRun.run.id)?.run.status, "paused_recoverable");
  assert.equal(d2Executed.some((p) => p.includes("OUTCOME_UNKNOWN_RUNNING")), false, "Outcome-unknown running task MUST NEVER auto-replay after restart");
  assert.equal(d2Executed.filter((p) => p.includes("CONFIRMED_UNEXECUTED_QUEUED")).length, 1, "Confirmed-unexecuted queued task must recover and execute strictly once");

  const sp2 = daemon2.store.getSpace("sp_rst")!;
  const d2Deps = buildSvcDeps(daemon2, dataDir, hostRef);
  t.after(() => shutdownAsyncSubtaskQueue(d2Deps));
  const rec = loadAsyncSubtaskCompletionReceipt(d2Deps, sp2, plannedRun.run.id);
  assert.ok(rec && rec.status === "converged" && rec.consumedAtMs === null);

  // Space Forget MUST crypto-shred all private queue & completion receipt handoff artifacts (0 files left)!
  const forgetRes = await apiJson(daemon2.url, "POST", `/api/compartments/${sp2.compartmentId}/shred`, {});
  assert.equal(forgetRes.status, 200);
  const cmpDir = path.join(dataDir, "artifacts", sp2.compartmentId);
  assert.equal(fs.existsSync(cmpDir), false, "Space Forget must completely purge compartment artifacts including queue & receipts");
  assert.equal(loadAsyncSubtaskCompletionReceipt(d2Deps, sp2, plannedRun.run.id), null);
});
