import assert from "node:assert/strict";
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
  type Api,
  type Context,
  type Model,
} from "@earendil-works/pi-ai";
import { createDaemon, type DaemonAuthContext, type DaemonHandle } from "../apps/daemon/src/index.ts";
import {
  getActiveSubtaskLeaseSummary,
  loadDefaultSubtaskAdmissionPolicy,
  probeHostCapacityMetrics,
  releaseSubtaskAdmissionLease,
  resolveEffectiveMemoryMb,
  resolveSubtaskAdmissionPolicy,
  SUBTASK_ADMISSION_POLICY_FILENAME,
  tryAcquireSubtaskAdmissionLease,
  type SubtaskHostMetrics,
} from "../apps/daemon/src/runtime/collaboration-admission.ts";
import {
  cancelAsyncSubtask as cancelSubtask,
  launchAsyncSubtask as launchSubtask,
} from "../apps/daemon/src/runtime/collaboration-async.ts";
import { DEFAULT_BOT_CAP_PRESET } from "../packages/contracts/src/index.ts";

const OWNER_TOKEN = "silan_adm_owner_token_0123456789";
const OWNER_AUTH: DaemonAuthContext = { ok: true, principal: "lev", isHuman: true };
const HEALTHY_4CPU_HOST: SubtaskHostMetrics = {
  cpuCount: 4,
  loadAvg1m: 0.4,
  availableMemMb: 8192,
  totalMemMb: 16384,
  processRssMb: 180,
};

const makeTempDir = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

async function waitFor<T>(fn: () => Promise<T | null | undefined> | T | null | undefined, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== null && val !== undefined) return val;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

async function apiJson(baseUrl: string, method: string, urlPath: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { authorization: `Bearer ${OWNER_TOKEN}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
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

function createBarrierModels(opts: {
  onEnter: (signal?: AbortSignal) => Promise<void>;
  failToken?: string;
}) {
  const faux = fauxProvider({
    provider: "local-test",
    tokensPerSecond: 1_000_000,
    models: [{ id: "s2-local", name: "s2-local", contextWindow: 128_000, maxTokens: 2048, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 } }],
  });
  faux.setResponses(
    Array.from({ length: 64 }, () => async (ctx: Context, callOpts: unknown, _s: unknown, _m: Model<Api>) => {
      const userMsg = ctx.messages.find((m) => m.role === "user");
      const text = typeof userMsg?.content === "string" ? userMsg.content : "";
      if (opts.failToken && text.includes(opts.failToken)) throw new Error("SimulatedSubtaskCrash");
      const signal = (callOpts as { signal?: AbortSignal } | undefined)?.signal;
      await opts.onEnter(signal);
      return fauxAssistantMessage([fauxText(JSON.stringify({ summary: "ok", claims: [], evidence: [] }))]);
    }) as never,
  );
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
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
  } as unknown as Parameters<typeof launchSubtask>[0]["deps"];
}

function createHoldableExternalExecutor(opts: {
  harness: string;
  onEnter: () => Promise<void>;
  failToken?: string;
}) {
  return {
    capabilities: {
      harness: opts.harness,
      supportsStreaming: false,
      supportsResume: false,
      supportsToolCalls: false,
      supportsStructuredOutput: true,
      requiresExternalBinary: true,
    },
    async isAvailable() { return { available: true }; },
    async executeStep(req: { signal: AbortSignal; provider: string; modelId: string; prompt: string }) {
      if (opts.failToken && req.prompt.includes(opts.failToken)) throw new Error("ExternalCrash");
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => reject(new Error("ExecutorAborted"));
        if (req.signal.aborted) return onAbort();
        req.signal.addEventListener("abort", onAbort, { once: true });
        opts.onEnter().then(
          () => { req.signal.removeEventListener("abort", onAbort); resolve(); },
          (err) => { req.signal.removeEventListener("abort", onAbort); reject(err); },
        );
      });
      return { text: JSON.stringify({ summary: "ext ok", claims: [], evidence: [] }), toolTranscripts: [], harness: opts.harness, provider: req.provider, modelId: req.modelId, usage: { inputTokens: 10, outputTokens: 10, costUsd: 0.01 } };
    },
  };
}

test("SUBTASK-ADM-1: Bounded elastic admission allows >4 truly concurrent in-flight subtasks, enforces upper cap under race, and never double-counts idempotent retries", async (t) => {
  const realProbe = probeHostCapacityMetrics();
  assert.ok(realProbe.cpuCount >= 1 && realProbe.totalMemMb > 0 && realProbe.availableMemMb >= 0);

  const dataDir = makeTempDir("silan-adm1-");
  const hostRef = { current: { ...HEALTHY_4CPU_HOST } };
  let activeInside = 0;
  let peakInside = 0;
  let releaseBarrier!: () => void;
  const barrier = new Promise<void>((res) => { releaseBarrier = res; });

  const models = createBarrierModels({
    onEnter: async (signal) => {
      activeInside += 1;
      peakInside = Math.max(peakInside, activeInside);
      try { await awaitBarrierOrAbort(barrier, signal); } finally { activeInside -= 1; }
    },
  });

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    watchS2Assets: false,
    enableDetachedRuns: true,
    subtaskHostMetricsProbe: () => hostRef.current,
    models,
    defaultModel: { provider: "local-test", modelId: "s2-local" },
    authenticator: (req) => (req.authorization === `Bearer ${OWNER_TOKEN}` ? OWNER_AUTH : { ok: false }),
  });
  t.after(async () => {
    releaseBarrier();
    try { await daemon.close(); } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
  });

  assert.equal((await apiJson(daemon.url, "POST", "/api/spaces", { id: "sp_burst", name: "Burst Space" })).status, 201);
  const deps = buildSvcDeps(daemon, dataDir, hostRef);
  const sp = daemon.store.getSpace("sp_burst")!;

  // Launch 10 distinct subtasks concurrently via Promise.all against 4-CPU healthy ceiling (= 8 slots).
  const results = await Promise.all(
    Array.from({ length: 10 }, (_, idx) =>
      launchSubtask({
        deps,
        auth: OWNER_AUTH,
        space: sp,
        parentRunId: "run_parent_burst",
        parentTurnId: "turn_burst",
        parentConversationId: "conv_burst",
        parentCapCeiling: DEFAULT_BOT_CAP_PRESET,
        parentProvider: "local-test",
        parentModelId: "s2-local",
        input: { goal: `Burst task ${idx}`, allowWorkspaceRead: false, allowQueue: false, maxCostUsd: 0.2, idempotencyKey: `burst-k-${idx}` },
      }),
    ),
  );

  const admitted = results.filter((r) => r.ok);
  const rejected = results.filter((r) => !r.ok);
  assert.equal(admitted.length, 8, `Expected exact 8 admitted (>4 and bounded at 8), got ${admitted.length}`);
  assert.equal(rejected.length, 2);
  for (const r of rejected) {
    assert.equal(r.status, 429);
    assert.equal(r.code, "SubtaskCapacitySaturated");
    assert.equal(r.details?.retryable, true);
    assert.equal(r.details?.queued, false);
    assert.ok(typeof r.details?.retryAfterMs === "number" && r.details.retryAfterMs >= 250);
  }

  // Prove all 8 are TRULY executing simultaneously (>4 in-flight at the exact same moment!).
  await waitFor(() => (peakInside >= 8 ? true : null));
  assert.equal(peakInside, 8);
  assert.equal(getActiveSubtaskLeaseSummary(deps, sp.id).spaceActive, 8);

  // While saturated at 8/8, idempotent retry of an existing key MUST succeed without double-counting or 429!
  const retry = await launchSubtask({
    deps,
    auth: OWNER_AUTH,
    space: sp,
    parentRunId: "run_parent_burst",
    parentTurnId: "turn_burst",
    parentConversationId: "conv_burst",
    parentCapCeiling: DEFAULT_BOT_CAP_PRESET,
    parentProvider: "local-test",
    parentModelId: "s2-local",
    input: { goal: "Burst task 0", allowWorkspaceRead: false, maxCostUsd: 0.2, idempotencyKey: "burst-k-0" },
  });
  assert.equal(retry.ok, true);
  assert.equal(retry.ok && retry.deduplicated, true);
  assert.equal(getActiveSubtaskLeaseSummary(deps, sp.id).spaceActive, 8);

  releaseBarrier();
  await waitFor(() => (getActiveSubtaskLeaseSummary(deps, sp.id).globalActive === 0 ? true : null));
  assert.equal(getActiveSubtaskLeaseSummary(deps, sp.id).globalReservedMoneyUsd, 0);

  // Also verify >4 truly simultaneous in-flight subtasks through REAL HTTP /api/runtime/turn -> S2 -> delegation-plugin!
  let httpPeak = 0;
  let httpActive = 0;
  let releaseHttpBarrier!: () => void;
  const httpBarrier = new Promise<void>((res) => { releaseHttpBarrier = res; });
  let parentStep = 0;
  const httpFaux = fauxProvider({
    provider: "local-test",
    tokensPerSecond: 1_000_000,
    models: [{ id: "s2-local", name: "s2-local", contextWindow: 128_000, maxTokens: 2048, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 } }],
  });
  httpFaux.setResponses(
    Array.from({ length: 32 }, () => async (ctx: Context, callOpts: unknown) => {
      const userMsg = ctx.messages.find((m) => m.role === "user");
      const text = typeof userMsg?.content === "string" ? userMsg.content : "";
      const signal = (callOpts as { signal?: AbortSignal } | undefined)?.signal;
      if (text.includes("[Coordinator Brief]")) {
        httpActive += 1;
        httpPeak = Math.max(httpPeak, httpActive);
        try { await awaitBarrierOrAbort(httpBarrier, signal); } finally { httpActive -= 1; }
        return fauxAssistantMessage([fauxText(JSON.stringify({ summary: "http child ok", claims: [], evidence: [] }))]);
      }
      parentStep += 1;
      if (parentStep === 1) {
        return fauxAssistantMessage([fauxToolCall("activate_tools", { toolNames: ["subtask_start"] })], { stopReason: "toolUse" });
      }
      if (parentStep === 2) {
        return fauxAssistantMessage(
          Array.from({ length: 5 }, (_, i) => fauxToolCall("subtask_start", { goal: `HTTP parallel ${i}`, allowWorkspaceRead: false, maxCostUsd: 0.1 })),
          { stopReason: "toolUse" },
        );
      }
      return fauxAssistantMessage([fauxText("Launched 5 parallel subtasks via S2.")]);
    }) as never,
  );
  const httpModels = createModels();
  httpModels.setProvider(httpFaux.provider);
  const httpDataDir = makeTempDir("silan-adm1-http-");
  const httpDaemon = await createDaemon({
    dataDir: httpDataDir,
    port: 0,
    watchS2Assets: false,
    enableDetachedRuns: true,
    subtaskHostMetricsProbe: () => hostRef.current,
    models: httpModels,
    defaultModel: { provider: "local-test", modelId: "s2-local" },
    authenticator: (req) => (req.authorization === `Bearer ${OWNER_TOKEN}` ? OWNER_AUTH : { ok: false }),
  });
  t.after(async () => {
    releaseHttpBarrier();
    try { await httpDaemon.close(); } finally { fs.rmSync(httpDataDir, { recursive: true, force: true }); }
  });
  assert.equal((await apiJson(httpDaemon.url, "POST", "/api/spaces", { id: "sp_http5", name: "HTTP 5" })).status, 201);
  const turnRes = await apiJson(httpDaemon.url, "POST", "/api/runtime/turn", {
    spaceId: "sp_http5",
    conversationId: "conv_http5",
    prompt: "Run 5 independent subtasks concurrently.",
    runReflect: false,
  });
  assert.equal(turnRes.status, 200, JSON.stringify(turnRes.json));
  await waitFor(() => (httpPeak >= 5 ? true : null));
  assert.equal(httpPeak, 5, "Real HTTP /api/runtime/turn S2 turn must run 5 (>4) subtasks simultaneously in-flight");
  releaseHttpBarrier();
  await waitFor(() => (httpActive === 0 ? true : null));

  // Direct elastic capacity checks on 24-CPU idle host: reaches >=20 (no subjective 12/16 cut),
  // AND count caps (maxPerSpaceInFlight / maxGlobalInFlight) cannot be bypassed by fractional inProcessWeight=0.5!
  const idle24Cpu: SubtaskHostMetrics = { cpuCount: 24, loadAvg1m: 0.4, availableMemMb: 32_768, totalMemMb: 65_536, processRssMb: 180 };
  const origHost = hostRef.current;
  hostRef.current = idle24Cpu;
  const burst24Ids: string[] = [];
  for (let i = 0; i < 20; i += 1) {
    const d = tryAcquireSubtaskAdmissionLease({ deps, spaceId: sp.id, runId: `sub_24_${i}`, parentRunId: "p24", isExternalExecutor: false, effectiveCapMaxCostUsd: 0.1 });
    assert.equal(d.ok, true, `24-CPU idle sole space should admit slot ${i + 1}/20: ${JSON.stringify(d)}`);
    if (d.ok) {
      assert.equal(d.spaceEffectiveLimit, 20);
      burst24Ids.push(d.lease.runId);
    }
  }
  const over20 = tryAcquireSubtaskAdmissionLease({ deps, spaceId: sp.id, runId: "sub_24_20", parentRunId: "p24", isExternalExecutor: false, effectiveCapMaxCostUsd: 0.1 });
  assert.equal(over20.ok, false);
  if (!over20.ok) assert.equal(over20.details.reason, "kernel_attention_saturated");
  for (const id of burst24Ids) releaseSubtaskAdmissionLease(deps, id);

  // Count vs weight separation: maxPerSpaceInFlight=2 with inProcessWeight=0.5 MUST admit exact 2 (not 4), consistent spaceEffectiveLimit=2.
  const defPol = loadDefaultSubtaskAdmissionPolicy();
  const halfWeightSpacePol = { ...structuredClone(defPol), bounds: { ...defPol.bounds, maxPerSpaceInFlight: 2 }, host: { ...defPol.host, inProcessWeight: 0.5 } };
  fs.writeFileSync(path.join(dataDir, SUBTASK_ADMISSION_POLICY_FILENAME), JSON.stringify(halfWeightSpacePol), "utf8");
  const w1 = tryAcquireSubtaskAdmissionLease({ deps, spaceId: sp.id, runId: "sub_w_1", parentRunId: "pw", isExternalExecutor: false, effectiveCapMaxCostUsd: 0.1 });
  const w2 = tryAcquireSubtaskAdmissionLease({ deps, spaceId: sp.id, runId: "sub_w_2", parentRunId: "pw", isExternalExecutor: false, effectiveCapMaxCostUsd: 0.1 });
  const w3 = tryAcquireSubtaskAdmissionLease({ deps, spaceId: sp.id, runId: "sub_w_3", parentRunId: "pw", isExternalExecutor: false, effectiveCapMaxCostUsd: 0.1 });
  assert.equal(w1.ok && w1.spaceEffectiveLimit === 2, true);
  assert.equal(w2.ok && w2.spaceEffectiveLimit === 2, true);
  assert.equal(w3.ok, false);
  if (!w3.ok) {
    assert.equal(w3.status, 429);
    assert.equal(w3.details.spaceEffectiveLimit, 2);
    assert.equal(w3.details.spaceActive, 2);
  }
  releaseSubtaskAdmissionLease(deps, "sub_w_1");
  releaseSubtaskAdmissionLease(deps, "sub_w_2");

  // maxGlobalInFlight=3 with inProcessWeight=0.5 across 2 spaces MUST admit exact 3 (not 6).
  const halfWeightGlobalPol = { ...structuredClone(defPol), bounds: { ...defPol.bounds, maxGlobalInFlight: 3 }, host: { ...defPol.host, inProcessWeight: 0.5 } };
  fs.writeFileSync(path.join(dataDir, SUBTASK_ADMISSION_POLICY_FILENAME), JSON.stringify(halfWeightGlobalPol), "utf8");
  assert.equal(tryAcquireSubtaskAdmissionLease({ deps, spaceId: "sp_x", runId: "sub_g_1", parentRunId: "pg", isExternalExecutor: false, effectiveCapMaxCostUsd: 0.1 }).ok, true);
  assert.equal(tryAcquireSubtaskAdmissionLease({ deps, spaceId: "sp_x", runId: "sub_g_2", parentRunId: "pg", isExternalExecutor: false, effectiveCapMaxCostUsd: 0.1 }).ok, true);
  assert.equal(tryAcquireSubtaskAdmissionLease({ deps, spaceId: "sp_y", runId: "sub_g_3", parentRunId: "pg", isExternalExecutor: false, effectiveCapMaxCostUsd: 0.1 }).ok, true);
  const g4 = tryAcquireSubtaskAdmissionLease({ deps, spaceId: "sp_y", runId: "sub_g_4", parentRunId: "pg", isExternalExecutor: false, effectiveCapMaxCostUsd: 0.1 });
  assert.equal(g4.ok, false);
  if (!g4.ok) assert.equal(g4.details.reason, "host_capacity_saturated");
  for (const id of ["sub_g_1", "sub_g_2", "sub_g_3"]) releaseSubtaskAdmissionLease(deps, id);
  fs.unlinkSync(path.join(dataDir, SUBTASK_ADMISSION_POLICY_FILENAME));
  hostRef.current = origHost;
});

test("SUBTASK-ADM-2: Tight host CPU, memory, kernel compute, and money budget tighten below 4 and separate 429 backpressure from 402 BudgetExhausted", async (t) => {
  const dataDir = makeTempDir("silan-adm2-");
  const hostRef = { current: { ...HEALTHY_4CPU_HOST } };
  let releaseBarrier!: () => void;
  let barrier = new Promise<void>((res) => { releaseBarrier = res; });

  const models = createBarrierModels({ onEnter: (signal) => awaitBarrierOrAbort(barrier, signal) });
  const codexHold = createHoldableExternalExecutor({ harness: "codex", onEnter: async () => barrier });

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    watchS2Assets: false,
    enableDetachedRuns: true,
    requireHardCliIsolation: false,
    spendBudget: { dailyLimitUsd: 0.5, perTaskLimitUsd: 0.5 },
    kernelConfig: { resourceLimits: { money: 10, compute: 750, attention: 100 } },
    subtaskHostMetricsProbe: () => hostRef.current,
    models,
    defaultModel: { provider: "local-test", modelId: "s2-local" },
    extraExecutors: [codexHold],
    authenticator: (req) => (req.authorization === `Bearer ${OWNER_TOKEN}` ? OWNER_AUTH : { ok: false }),
  });
  t.after(async () => {
    releaseBarrier();
    try { await daemon.close(); } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
  });

  assert.equal((await apiJson(daemon.url, "POST", "/api/spaces", { id: "sp_tight", name: "Tight Space" })).status, 201);
  const deps = buildSvcDeps(daemon, dataDir, hostRef);
  const sp = daemon.store.getSpace("sp_tight")!;
  const launch = (goal: string, extra?: Partial<Parameters<typeof launchSubtask>[0]["input"]>) =>
    launchSubtask({
      deps,
      auth: OWNER_AUTH,
      space: sp,
      parentRunId: "run_parent_tight",
      parentTurnId: "turn_tight",
      parentConversationId: "conv_tight",
      parentCapCeiling: DEFAULT_BOT_CAP_PRESET,
      parentProvider: "local-test",
      parentModelId: "s2-local",
      input: { goal, allowWorkspaceRead: false, allowQueue: false, maxCostUsd: 0.05, ...extra },
    });

  const drainPhase = async () => {
    releaseBarrier();
    await waitFor(() => (getActiveSubtaskLeaseSummary(deps, sp.id).globalActive === 0 ? true : null));
    barrier = new Promise<void>((res) => { releaseBarrier = res; });
  };

  // 1. High host CPU load (loadPerCpu = 1.8 >= 1.6) tightens 4-CPU host from 8 down to 2 (< 4!)
  hostRef.current = { ...HEALTHY_4CPU_HOST, loadAvg1m: 7.2 };
  assert.equal((await launch("cpu-1")).ok, true);
  assert.equal((await launch("cpu-2")).ok, true);
  const cpu3 = await launch("cpu-3");
  assert.equal(cpu3.ok, false);
  if (!cpu3.ok) {
    assert.equal(cpu3.status, 429);
    assert.equal(cpu3.details?.reason, "host_cpu_pressure");
    assert.equal(cpu3.details?.retryable, true);
    assert.equal(cpu3.details?.queued, false);
  }
  await drainPhase();

  // 2. Low available memory (768MB -> 256MB usable) tightens s2 to 2 (< 4) and blocks heavy external CLI (384MB) at 0!
  hostRef.current = { ...HEALTHY_4CPU_HOST, availableMemMb: 768 };
  const extLowMem = await launch("ext-mem", { executor: "codex" });
  assert.equal(extLowMem.ok, false);
  if (!extLowMem.ok) {
    assert.equal(extLowMem.status, 429);
    assert.equal(extLowMem.details?.reason, "host_memory_pressure");
  }
  assert.equal((await launch("mem-1")).ok, true);
  assert.equal((await launch("mem-2")).ok, true);
  const mem3 = await launch("mem-3");
  assert.equal(mem3.ok, false);
  if (!mem3.ok) assert.equal(mem3.details?.reason, "host_memory_pressure");
  await drainPhase();

  // 2b. Unified MB accounting across mixed external (384MB) + in-process (128MB) on 896MB host (384MB usable):
  //     BOTH orders (ext->inproc AND inproc->ext) MUST reject the second task!
  hostRef.current = { ...HEALTHY_4CPU_HOST, cpuCount: 24, availableMemMb: 896 };
  const extFirst = tryAcquireSubtaskAdmissionLease({ deps, spaceId: sp.id, runId: "mix_ext_1", parentRunId: "pm", isExternalExecutor: true, effectiveCapMaxCostUsd: 0.05 });
  assert.equal(extFirst.ok, true);
  const inprocAfterExt = tryAcquireSubtaskAdmissionLease({ deps, spaceId: sp.id, runId: "mix_in_2", parentRunId: "pm", isExternalExecutor: false, effectiveCapMaxCostUsd: 0.05 });
  assert.equal(inprocAfterExt.ok, false, "External 384MB + in-process 128MB must NOT exceed 384MB usable");
  if (!inprocAfterExt.ok) assert.equal(inprocAfterExt.details.reason, "host_memory_pressure");
  releaseSubtaskAdmissionLease(deps, "mix_ext_1");

  const inprocFirst = tryAcquireSubtaskAdmissionLease({ deps, spaceId: sp.id, runId: "mix_in_1", parentRunId: "pm", isExternalExecutor: false, effectiveCapMaxCostUsd: 0.05 });
  assert.equal(inprocFirst.ok, true);
  const extAfterInproc = tryAcquireSubtaskAdmissionLease({ deps, spaceId: sp.id, runId: "mix_ext_2", parentRunId: "pm", isExternalExecutor: true, effectiveCapMaxCostUsd: 0.05 });
  assert.equal(extAfterInproc.ok, false, "In-process 128MB + external 384MB must NOT exceed 384MB usable");
  if (!extAfterInproc.ok) assert.equal(extAfterInproc.details.reason, "host_memory_pressure");
  releaseSubtaskAdmissionLease(deps, "mix_in_1");

  // 2c. Container cgroup memory (`process.availableMemory()` / `constrainedMemory()`) constrains host memory when meaningful,
  //     and degrades cleanly when unconstrained or unavailable.
  const cgroupTight = resolveEffectiveMemoryMb({
    osTotalBytes: 32 * 1024 ** 3,
    osAvailableMb: 20_000,
    processConstrainedBytes: 1024 * 1024 ** 2,
    processAvailableBytes: 768 * 1024 ** 2,
  });
  assert.equal(cgroupTight.totalMemMb, 1024);
  assert.equal(cgroupTight.availableMemMb, 768);
  const unconstrained = resolveEffectiveMemoryMb({
    osTotalBytes: 16 * 1024 ** 3,
    osAvailableMb: 10_000,
    processConstrainedBytes: 2 ** 53 - 1,
    processAvailableBytes: null,
  });
  assert.equal(unconstrained.totalMemMb, 16_384);
  assert.equal(unconstrained.availableMemMb, 10_000);

  // 3. Tight Ring-0 compute limit (750 / 250 = 3 slots < 4!)
  hostRef.current = { ...HEALTHY_4CPU_HOST };
  assert.equal((await launch("kcomp-1")).ok, true);
  assert.equal((await launch("kcomp-2")).ok, true);
  assert.equal((await launch("kcomp-3")).ok, true);
  const kcomp4 = await launch("kcomp-4");
  assert.equal(kcomp4.ok, false);
  if (!kcomp4.ok) {
    assert.equal(kcomp4.status, 429);
    assert.equal(kcomp4.details?.reason, "kernel_compute_saturated");
  }
  await drainPhase();

  // 4. In-flight reserved money ($0.50 daily, 2 x $0.25) -> 429 retryable; truly spent $0.50 -> 402 BudgetExhausted!
  assert.equal((await launch("money-1", { maxCostUsd: 0.25 })).ok, true);
  assert.equal((await launch("money-2", { maxCostUsd: 0.25 })).ok, true);
  const money3 = await launch("money-3", { maxCostUsd: 0.25 });
  assert.equal(money3.ok, false);
  if (!money3.ok) {
    assert.equal(money3.status, 429);
    assert.equal(money3.code, "SubtaskCapacitySaturated");
    assert.equal(money3.details?.reason, "in_flight_budget_reserved");
    assert.equal(money3.details?.retryable, true);
  }
  await drainPhase();

  daemon.store.recordSpend(
    {
      id: "spd_exhaust_all",
      taskId: "task_exhaust",
      spaceId: sp.id,
      provider: "local-test",
      model: "s2-local",
      inputTokens: 100,
      outputTokens: 100,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.5,
      cachedRatio: 0,
      turnWeight: "lightweight",
      recordedAtMs: Date.now(),
    },
    daemon.kernel.getAuthorityEpoch(),
    { enforceBudget: false },
  );
  const exhausted = await launch("money-after-spend", { maxCostUsd: 0.1 });
  assert.equal(exhausted.ok, false);
  if (!exhausted.ok) {
    assert.equal(exhausted.status, 402);
    assert.equal(exhausted.code, "BudgetExhausted");
    assert.equal(exhausted.details?.retryable, false);
  }
});

test("SUBTASK-ADM-3: Multi-space fairness (zero cross-space oracle), cancel/revoke/failure release, externalized policy guard & restart non-replay", async (t) => {
  const dataDir = makeTempDir("silan-adm3-");
  const hostRef = { current: { ...HEALTHY_4CPU_HOST } };
  let releaseBarrier!: () => void;
  const barrier = new Promise<void>((res) => { releaseBarrier = res; });

  const models = createBarrierModels({ onEnter: (signal) => awaitBarrierOrAbort(barrier, signal), failToken: "FORCE_FAIL" });
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    watchS2Assets: false,
    enableDetachedRuns: true,
    subtaskHostMetricsProbe: () => hostRef.current,
    models,
    defaultModel: { provider: "local-test", modelId: "s2-local" },
    authenticator: (req) => (req.authorization === `Bearer ${OWNER_TOKEN}` ? OWNER_AUTH : { ok: false }),
  });
  let daemonClosed = false;
  t.after(async () => {
    releaseBarrier();
    try { if (!daemonClosed) await daemon.close(); } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
  });

  assert.equal((await apiJson(daemon.url, "POST", "/api/spaces", { id: "sp_a", name: "Space A" })).status, 201);
  assert.equal((await apiJson(daemon.url, "POST", "/api/spaces", { id: "sp_b", name: "Space B" })).status, 201);
  const delibId = ((await apiJson(daemon.url, "POST", "/api/deliberations", {
    spaceId: "sp_a",
    question: "Continue?",
    chosenOption: "Yes",
    rationale: "Open",
    assumptions: ["Valid"],
    flipConditions: [{ id: "fc_1", condition: "Revoke" }],
  })).json.deliberation as { id: string }).id;

  const deps = buildSvcDeps(daemon, dataDir, hostRef);
  const spA = daemon.store.getSpace("sp_a")!;
  const spB = daemon.store.getSpace("sp_b")!;
  const launchIn = (space: typeof spA, goal: string, extra?: Record<string, unknown>) =>
    launchSubtask({
      deps,
      auth: OWNER_AUTH,
      space,
      parentRunId: `parent_${space.id}`,
      parentTurnId: "turn_1",
      parentConversationId: "conv_1",
      parentCapCeiling: DEFAULT_BOT_CAP_PRESET,
      parentProvider: "local-test",
      parentModelId: "s2-local",
      input: { goal, allowWorkspaceRead: false, allowQueue: false, maxCostUsd: 0.05, ...(extra ?? {}) } as Parameters<typeof launchSubtask>[0]["input"],
    });

  // 1. Caller CANNOT self-report capacity (Zod .strict() rejects extra capacity fields)
  const selfReported = await launchIn(spA, "spoof", { maxConcurrent: 99, hostCapacity: 99 });
  assert.equal(selfReported.ok, false);
  if (!selfReported.ok) assert.equal(selfReported.code, "InvalidSubtaskInput");

  // 2. Multi-space shared host contention (4-CPU global=8, contended fair share=ceil(8*0.6)=5) & zero cross-space oracle
  for (let i = 0; i < 5; i += 1) assert.equal((await launchIn(spA, `a-${i}`)).ok, true);
  const b0 = await launchIn(spB, "b-0");
  assert.equal(b0.ok, true, "Space B must still get capacity when Space A holds 5/8");
  const a5 = await launchIn(spA, "a-5");
  assert.equal(a5.ok, false);
  if (!a5.ok) {
    assert.equal(a5.status, 429);
    assert.equal(a5.details?.reason, "space_fair_share_saturated");
    assert.equal(JSON.stringify(a5).includes("sp_b"), false, "Must never leak other spaceId");
  }
  const b1 = await launchIn(spB, "b-1");
  const b2 = await launchIn(spB, "b-2");
  assert.equal(b1.ok && b2.ok, true);
  const b3 = await launchIn(spB, "b-3");
  assert.equal(b3.ok, false);
  if (!b3.ok) {
    assert.equal(b3.status, 429);
    assert.equal(b3.details?.reason, "host_capacity_saturated");
    assert.equal(JSON.stringify(b3).includes("sp_a"), false, "Must never leak other spaceId");
  }

  // 3. Deterministic slot release on cancel, failure, and deliberation revocation
  const cancelRes = await cancelSubtask({ deps, auth: OWNER_AUTH, space: spB, runId: String(b2.ok ? b2.runId : "") });
  assert.equal(cancelRes.ok && cancelRes.cancelled, true);
  await waitFor(() => (getActiveSubtaskLeaseSummary(deps, spB.id).globalActive === 7 ? true : null));
  const failLaunch = await launchIn(spB, "FORCE_FAIL");
  assert.equal(failLaunch.ok, true);
  await waitFor(() => (daemon.store.collaborations.getRun(String(failLaunch.ok ? failLaunch.runId : ""))?.run.status === "failed" ? true : null));
  await waitFor(() => (getActiveSubtaskLeaseSummary(deps, spB.id).globalActive === 7 ? true : null));

  // Flip Space A deliberation -> aborts all 5 Space A subtasks & frees all 5 leases
  assert.equal(
    (await apiJson(daemon.url, "POST", `/api/deliberations/${delibId}/flip`, {
      flipConditionId: "fc_1",
      triggerEvidence: "Flipped",
      flipLinkedMandate: true,
    })).status,
    200,
  );
  // Mirror daemon abort signal onto local svc deps aborts map as daemon HTTP handler does
  for (const [rid, entry] of deps.activeCollaborationAborts.entries()) {
    if (entry.spaceId === spA.id) entry.controller.abort(new Error("AuthorityFlipped"));
  }
  await waitFor(() => (getActiveSubtaskLeaseSummary(deps, spA.id).spaceActive === 0 ? true : null));

  // 4. Externalized independent policy override (<dataDir>/subtask-admission-policy.json) + fail-closed hard ceiling
  const defPol = loadDefaultSubtaskAdmissionPolicy();
  const customPol = structuredClone(defPol) as Record<string, any>;
  customPol.bounds.maxPerSpaceInFlight = 2;
  fs.writeFileSync(path.join(dataDir, SUBTASK_ADMISSION_POLICY_FILENAME), JSON.stringify(customPol), "utf8");
  const resolvedOv = resolveSubtaskAdmissionPolicy(dataDir);
  assert.equal(resolvedOv.source, "override");
  assert.equal(resolvedOv.policy.bounds.maxPerSpaceInFlight, 2);

  // Out-of-ceiling override fails closed back to validated default (cannot make concurrency unbounded!)
  customPol.bounds.maxGlobalInFlight = 9999;
  fs.writeFileSync(path.join(dataDir, SUBTASK_ADMISSION_POLICY_FILENAME), JSON.stringify(customPol), "utf8");
  const resolvedBad = resolveSubtaskAdmissionPolicy(dataDir);
  assert.equal(resolvedBad.source, "default");
  assert.equal(resolvedBad.policy.bounds.maxGlobalInFlight, defPol.bounds.maxGlobalInFlight);
  fs.unlinkSync(path.join(dataDir, SUBTASK_ADMISSION_POLICY_FILENAME));

  // 4b. retryAfterMs privacy invariance: Space B (spaceActive=0) hitting global saturation MUST get the exact same
  //     retryAfterMs whether Space A holds 8 tasks (4-CPU) or 20 tasks (24-CPU) — zero cross-space count inference!
  const probePrivacyRetry = (cpuCount: number, fillCount: number): number => {
    const saved = hostRef.current;
    hostRef.current = { cpuCount, loadAvg1m: 0.2, availableMemMb: 32_768, totalMemMb: 65_536, processRssMb: 180 };
    const isoDeps = { ...deps, activeCollaborationAborts: new Map() } as typeof deps;
    const held: string[] = [];
    try {
      for (let i = 0; i < fillCount; i += 1) {
        const acq = tryAcquireSubtaskAdmissionLease({ deps: isoDeps, spaceId: "sp_priv_a", runId: `priv_${cpuCount}_${i}`, parentRunId: "pp", isExternalExecutor: false, effectiveCapMaxCostUsd: 0.05 });
        assert.equal(acq.ok, true);
        if (acq.ok) held.push(acq.lease.runId);
      }
      const blocked = tryAcquireSubtaskAdmissionLease({ deps: isoDeps, spaceId: "sp_priv_b", runId: `priv_b_${cpuCount}`, parentRunId: "pp", isExternalExecutor: false, effectiveCapMaxCostUsd: 0.05 });
      assert.equal(blocked.ok, false);
      return !blocked.ok ? Number(blocked.details.retryAfterMs) : -1;
    } finally {
      for (const id of held) releaseSubtaskAdmissionLease(isoDeps, id);
      hostRef.current = saved;
    }
  };
  const retryWhenOtherHas8 = probePrivacyRetry(4, 8);
  const retryWhenOtherHas20 = probePrivacyRetry(24, 20);
  assert.equal(retryWhenOtherHas8, retryWhenOtherHas20, "retryAfterMs must not reveal other space's task count");

  // 5. Restart does NOT auto-replay running subtasks; reconciles to paused_recoverable and frees capacity
  const preRestart = await launchIn(spB, "survives-only-as-paused", { idempotencyKey: "restart-no-replay-1" });
  assert.equal(preRestart.ok, true);
  const preRestartRunId = preRestart.ok ? String(preRestart.runId) : "";
  assert.equal(daemon.store.collaborations.getRun(preRestartRunId)?.run.status, "running");

  // Simulate daemon shutdown while preRestartRunId is still in-flight (do NOT release barrier before close!),
  // then reopen a fresh daemon on the same dataDir to prove startup reconciliation and zero auto-replay.
  daemonClosed = true;
  await daemon.close();
  releaseBarrier();

  let replayedAfterRestart = 0;
  const modelsAfterRestart = createBarrierModels({
    onEnter: async () => { replayedAfterRestart += 1; },
  });
  const daemon2 = await createDaemon({
    dataDir,
    port: 0,
    watchS2Assets: false,
    enableDetachedRuns: true,
    subtaskHostMetricsProbe: () => hostRef.current,
    models: modelsAfterRestart,
    defaultModel: { provider: "local-test", modelId: "s2-local" },
    authenticator: (req) => (req.authorization === `Bearer ${OWNER_TOKEN}` ? OWNER_AUTH : { ok: false }),
  });
  t.after(async () => { await daemon2.close(); });

  const rowAfter = daemon2.store.collaborations.getRun(preRestartRunId);
  assert.equal(rowAfter?.run.status, "paused_recoverable", "Unclean running subtask must reconcile to paused_recoverable");
  assert.equal(replayedAfterRestart, 0, "Restart MUST NOT auto-replay prior subtasks");

  const deps2 = buildSvcDeps(daemon2, dataDir, hostRef);
  const spB2 = daemon2.store.getSpace("sp_b")!;
  const afterRestartIdem = await launchSubtask({
    deps: deps2,
    auth: OWNER_AUTH,
    space: spB2,
    parentRunId: "parent_sp_b_2",
    parentTurnId: "turn_2",
    parentConversationId: "conv_1",
    parentCapCeiling: DEFAULT_BOT_CAP_PRESET,
    parentProvider: "local-test",
    parentModelId: "s2-local",
    input: { goal: "survives-only-as-paused", allowWorkspaceRead: false, maxCostUsd: 0.05, idempotencyKey: "restart-no-replay-1" },
  });
  assert.equal(afterRestartIdem.ok && afterRestartIdem.deduplicated, true);
  assert.equal(afterRestartIdem.ok && afterRestartIdem.status, "paused_recoverable");
  assert.equal(afterRestartIdem.ok && afterRestartIdem.inFlight, false);
  assert.equal(replayedAfterRestart, 0, "Idempotent retry after restart must not replay");
  assert.equal(getActiveSubtaskLeaseSummary(deps2, spB2.id).globalActive, 0);

  // Fresh launch after restart succeeds with clean capacity
  const freshAfterRestart = await launchSubtask({
    deps: deps2,
    auth: OWNER_AUTH,
    space: spB2,
    parentRunId: "parent_sp_b_3",
    parentTurnId: "turn_3",
    parentConversationId: "conv_2",
    parentCapCeiling: DEFAULT_BOT_CAP_PRESET,
    parentProvider: "local-test",
    parentModelId: "s2-local",
    input: { goal: "fresh-after-restart", allowWorkspaceRead: false, maxCostUsd: 0.05 },
  });
  assert.equal(freshAfterRestart.ok, true);
  await waitFor(() => (replayedAfterRestart === 1 && getActiveSubtaskLeaseSummary(deps2, spB2.id).globalActive === 0 ? true : null));
});
