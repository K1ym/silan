import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import { createDaemon, type DaemonAuthContext } from "../../daemon/src/index.ts";
import { silanClient } from "../src/api/silanClient.ts";
import { SilanApiError } from "../src/api/silanTransport.ts";
import {
  buildS2RunStatusPath,
  buildS2RunStopPath,
  evaluatePersonalDetachedEligibility,
  executeThreadStopRun,
  formatS2StopOutcomeMessage,
  getCachedS2RunStatus,
  getS2RunStatus,
  isDetachedRunsClientOptionEnabled,
  isIncomingDetachedRunStale,
  listTrackedDetachedRuns,
  parseDetachedRunStatusView,
  preferFresherDetachedRun,
  publishDetachedRunStatus,
  refreshS2RunStatusReadOnly,
  registerTrackedDetachedRun,
  resolveStoppablePersonalRun,
  setDetachedRunsClientOption,
  stopS2Run,
  subscribeS2RunStatusEvents,
  subscribeTrackedDetachedRuns,
  unregisterTrackedDetachedRun,
  type S2RunStatusSyncEvent,
} from "../src/api/s2RunApi.ts";
import {
  ensureS2DecisionDetachedRunBridge,
  getS2DecisionState,
  reconcileTurnsWithS2Decisions,
  s2DecisionQueryKey,
  s2FiberQueryKey,
  s2FiberQueryOptions,
  submitS2Decision,
  workspaceGrantsQueryKey,
} from "../src/hooks/useS2Decision.ts";
import { mapPersistedDetachedRuns } from "../src/hooks/daemonMappers.ts";
import { describeS2ResumeReceipt } from "../src/lib/s2ResumeOutcome.ts";
import { getV05DomainInvalidationKeys } from "../src/lib/v05WsInvalidationMap.ts";
import { S2ExecutionTimeline } from "../src/ui/ai/S2ExecutionTimeline.tsx";
import type { BatchCoEditManifest, S2FiberReadSummary } from "../src/lib/v05Contracts.ts";
import type { DetachedRunStatusView } from "../src/api/silanTypes.ts";
import type { WorkspaceBootstrapResponse } from "../src/api/workspaceTypes.ts";
import { dispatchLiveTurn, loadPersistedThreadWithRuns, type LiveTurnStreamMeta } from "../src/hooks/daemonTurnDispatch.ts";
import {
  attachDetachedRunReentryHints,
  buildDetachedInFlightProjection,
  createDetachedThreadSyncController,
  formatDetachedReentryNotice,
  mergeSessionThreadsWithDetached,
  mergeSyncedThreadTurns,
  resolveActiveDetachedRun,
  resolveDefaultStopTarget,
  syncDetachedRunToStreamStore,
  upsertPendingDetachedThreadEntry,
} from "../src/hooks/detachedRunSync.ts";
import { queryKeys } from "../src/lib/queryKeys.ts";
import { applyDaemonEventToQueryClient } from "../src/lib/wsQueryPatcher.ts";
import { useStreamStore } from "../src/stores/useStreamStore.ts";
import { MAIN_BRAIN_PERSONA, type ConversationTurn, type Persona, type SessionThreadSummary } from "../src/types/domain.ts";
import { S2TurnAttachment } from "../src/ui/ai/S2TurnAttachment.tsx";

const srcRoot = path.resolve(import.meta.dirname, "../src");

const ROLE_PERSONA: Persona = {
  id: "bot-editor",
  botId: "bot-editor",
  name: "编辑助手",
  handle: "@editor",
  roleLabel: "编辑助手",
  isRole: true,
};

test("A3-2a-0 Web-1: stopS2Run parses terminal/in-flight states, degrades honestly on legacy 404/405/501, and preserves new-daemon 404/403", async () => {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const res = await stopS2Run("sp/winter", "run/42", {
    async request<T>(method: string, reqPath: string, body?: unknown): Promise<T> {
      calls.push({ method, path: reqPath, body });
      return {
        ok: true,
        runId: "run/42",
        spaceId: "sp/winter",
        state: "stop_requested",
        stopRequested: true,
        alreadyTerminal: false,
        attemptStatus: "running",
        abortReason: "user_stop",
      } as T;
    },
  });
  assert.deepEqual(calls, [{ method: "POST", path: "/api/spaces/sp%2Fwinter/s2/runs/run%2F42/stop", body: {} }]);
  assert.deepEqual(res, {
    supported: true,
    runId: "run/42",
    spaceId: "sp/winter",
    state: "stop_requested",
    stopRequested: true,
    alreadyTerminal: false,
    attemptStatus: "running",
    abortReason: "user_stop",
  });
  assert.equal(buildS2RunStopPath("sp-1", "run_1"), "/api/spaces/sp-1/s2/runs/run_1/stop");

  for (const [status, code] of [
    [404, "NotFound"],
    [404, "HTTP_404"],
    [405, "MethodNotAllowed"],
    [501, "NotImplemented"],
  ] as const) {
    const degraded = await stopS2Run("sp-1", "run-1", {
      async request<T>(): Promise<T> {
        throw new SilanApiError(status, code, "unsupported");
      },
    });
    assert.deepEqual(degraded, { supported: false, reason: `legacy_daemon_http_${status}`, status });
  }

  // New daemon domain 404 (`RunNotFound` / `SpaceNotFound`) & 403 must throw instead of degrading as legacy.
  for (const err of [
    new SilanApiError(404, "RunNotFound", "RunNotFound"),
    new SilanApiError(404, "SpaceNotFound", "SpaceNotFound"),
    new SilanApiError(403, "RunOwnershipMismatch", "forbidden"),
  ]) {
    await assert.rejects(
      () => stopS2Run("sp-1", "run-1", { async request<T>(): Promise<T> { throw err; } }),
      (caught: unknown) => caught === err,
    );
  }
});

test("A3-2a-0 Web-2: executeThreadStopRun sends POST /stop before local abort, guards cross-task targets, and never lies on degradation or non-user aborts", async () => {
  const store = useStreamStore.getState();
  store.resetAll();

  // 1. Eligible active personal-space run: POST /stop fires BEFORE local fetch abort.
  store.startStream("thr-1", { spaceId: "sp-1", runId: "run_1" });
  const events: string[] = [];
  const notices: string[] = [];
  let currentDispatchGen = 1;
  let currentSessionGen = 1;

  const stopRes = await executeThreadStopRun({
    inFlight: { spaceId: "sp-1", speaker: MAIN_BRAIN_PERSONA },
    streamKey: "thr-1",
    spaces: [{ id: "sp-1", spaceKind: "personal" }],
    requester: {
      async request<T>(method: string, reqPath: string): Promise<T> {
        events.push(`${method} ${reqPath}`);
        return {
          ok: true,
          runId: "run_1",
          spaceId: "sp-1",
          state: "stop_requested",
          stopRequested: true,
          alreadyTerminal: false,
          abortReason: "user_stop",
        } as T;
      },
    },
    detachLocal: () => {
      events.push("detachLocal");
      currentDispatchGen += 1;
      return {
        abort: () => { events.push("localAbort"); },
        dispatchGen: currentDispatchGen,
        sessionGen: currentSessionGen,
      };
    },
    isCurrentGen: (dg, sg) => dg === currentDispatchGen && sg === currentSessionGen,
    onNotice: (m) => notices.push(m),
  });
  assert.equal(stopRes.kind, "server");
  assert.deepEqual(events, ["detachLocal", "POST /api/spaces/sp-1/s2/runs/run_1/stop", "localAbort"]);
  assert.match(notices[0] ?? "", /已发送停止请求/);

  // 2. Legacy 404/405/501 degradation must NOT lie that server stop succeeded.
  for (const status of [404, 405, 501] as const) {
    store.startStream("thr-legacy", { spaceId: "sp-1", runId: "run_old" });
    let aborted = false;
    const legacyNotices: string[] = [];
    const legacy = await executeThreadStopRun({
      inFlight: { spaceId: "sp-1", speaker: MAIN_BRAIN_PERSONA },
      streamKey: "thr-legacy",
      spaces: [{ id: "sp-1", spaceKind: "personal" }],
      requester: {
        async request<T>(): Promise<T> {
          throw new SilanApiError(status, status === 404 ? "NotFound" : `HTTP_${status}`, "unsupported");
        },
      },
      detachLocal: () => ({ abort: () => { aborted = true; }, dispatchGen: 2, sessionGen: 1 }),
      isCurrentGen: () => true,
      onNotice: (m) => legacyNotices.push(m),
    });
    assert.equal(legacy.kind, "legacy_degraded");
    assert.equal(legacy.compatDisconnectMayAbort, true);
    assert.equal(aborted, true);
    assert.match(legacyNotices[0] ?? "", /不支持显式停止/);
    assert.match(legacyNotices[0] ?? "", /无法确认服务端状态/);
  }

  // 3. Completed and authority_revoked outcomes report honestly without claiming user click stopped them.
  for (const [payload, pattern] of [
    [{ state: "completed", alreadyTerminal: true, stopRequested: false }, /已完成，未执行停止/],
    [{ state: "aborted", alreadyTerminal: true, stopRequested: false, abortReason: "authority_revoked" }, /非本次点击触发/],
  ] as const) {
    store.startStream("thr-honest", { spaceId: "sp-1", runId: "run_h" });
    const honestNotices: string[] = [];
    const out = await executeThreadStopRun({
      inFlight: { spaceId: "sp-1", speaker: MAIN_BRAIN_PERSONA },
      streamKey: "thr-honest",
      spaces: [{ id: "sp-1", spaceKind: "personal" }],
      requester: { async request<T>(): Promise<T> { return { ok: true, runId: "run_h", spaceId: "sp-1", ...payload } as T; } },
      detachLocal: () => ({ abort: () => {}, dispatchGen: 3, sessionGen: 1 }),
      isCurrentGen: () => true,
      onNotice: (m) => honestNotices.push(m),
    });
    assert.equal(out.kind, "server");
    assert.match(honestNotices[0] ?? "", pattern);
  }

  // 4. Cannot accidentally stop another task: mismatched buffer space, bot turn, shared space, missing runId, or unrelated active stream.
  let unexpectedCalls = 0;
  const countingRequester = {
    async request<T>(): Promise<T> {
      unexpectedCalls += 1;
      return { ok: true, state: "stop_requested" } as T;
    },
  };
  store.startStream("thr-mismatch", { spaceId: "sp-other", runId: "run_other" });
  const mismatch = await executeThreadStopRun({
    inFlight: { spaceId: "sp-1", speaker: MAIN_BRAIN_PERSONA },
    streamKey: "thr-mismatch",
    spaces: [{ id: "sp-1", spaceKind: "personal" }],
    requester: countingRequester,
    detachLocal: () => ({ abort: () => {}, dispatchGen: 4, sessionGen: 1 }),
    isCurrentGen: () => true,
  });
  assert.equal(mismatch.kind, "local_detached");
  assert.equal(mismatch.reason, "space_mismatch");

  store.startStream("thr-bot", { spaceId: "sp-1", runId: "run_bot" });
  const botStop = await executeThreadStopRun({
    inFlight: { spaceId: "sp-1", speaker: ROLE_PERSONA },
    streamKey: "thr-bot",
    spaces: [{ id: "sp-1", spaceKind: "personal" }],
    requester: countingRequester,
    detachLocal: () => ({ abort: () => {}, dispatchGen: 5, sessionGen: 1 }),
    isCurrentGen: () => true,
  });
  assert.equal(botStop.kind, "local_detached");
  assert.equal(botStop.reason, "bot_turn_unsupported");

  store.startStream("thr-shared", { spaceId: "sp-shared", runId: "run_shared" });
  const sharedStop = await executeThreadStopRun({
    inFlight: { spaceId: "sp-shared", speaker: MAIN_BRAIN_PERSONA },
    streamKey: "thr-shared",
    spaces: [{ id: "sp-shared", spaceKind: "shared" }],
    requester: countingRequester,
    detachLocal: () => ({ abort: () => {}, dispatchGen: 6, sessionGen: 1 }),
    isCurrentGen: () => true,
  });
  assert.equal(sharedStop.kind, "local_detached");
  assert.equal(sharedStop.reason, "non_personal_space");

  store.startStream("thr-no-id", { spaceId: "sp-1", runId: null });
  const noRunId = await executeThreadStopRun({
    inFlight: { spaceId: "sp-1", speaker: MAIN_BRAIN_PERSONA },
    streamKey: "thr-no-id",
    spaces: [{ id: "sp-1", spaceKind: "personal" }],
    requester: countingRequester,
    detachLocal: () => ({ abort: () => {}, dispatchGen: 7, sessionGen: 1 }),
    isCurrentGen: () => true,
  });
  assert.equal(noRunId.kind, "local_detached");
  assert.equal(noRunId.reason, "missing_run_id");
  assert.equal(unexpectedCalls, 0, "ineligible active turns must never issue POST /stop");

  // Explicit target for Run B must NOT detach or abort unrelated active Run A.
  store.startStream("thr-active-a", { spaceId: "sp-1", runId: "run_a" });
  let detachedActiveA = false;
  const targetedRes = await executeThreadStopRun({
    target: { spaceId: "sp-1", runId: "run_b" },
    inFlight: { spaceId: "sp-1", speaker: MAIN_BRAIN_PERSONA },
    streamKey: "thr-active-a",
    spaces: [{ id: "sp-1", spaceKind: "personal" }],
    requester: {
      async request<T>(): Promise<T> {
        return { ok: true, runId: "run_b", spaceId: "sp-1", state: "aborted", alreadyTerminal: true, abortReason: "user_stop" } as T;
      },
    },
    detachLocal: () => {
      detachedActiveA = true;
      return { abort: () => {}, dispatchGen: 8, sessionGen: 1 };
    },
    isCurrentGen: () => true,
  });
  assert.equal(targetedRes.kind, "server");
  assert.equal(detachedActiveA, false, "stopping run_b must never abort unrelated active run_a");

  // Generation guard: stale stop notice for Run A must not clobber Run B after Run B starts.
  let resolveSlowStop!: () => void;
  const slowStopGate = new Promise<void>((r) => { resolveSlowStop = r; });
  store.startStream("thr-race", { spaceId: "sp-1", runId: "run_slow" });
  let runAAborted = false;
  let runBStartedGen = 10;
  const raceNotices: string[] = [];
  const slowPromise = executeThreadStopRun({
    inFlight: { spaceId: "sp-1", speaker: MAIN_BRAIN_PERSONA },
    streamKey: "thr-race",
    spaces: [{ id: "sp-1", spaceKind: "personal" }],
    requester: {
      async request<T>(): Promise<T> {
        await slowStopGate;
        return { ok: true, runId: "run_slow", spaceId: "sp-1", state: "aborted", alreadyTerminal: true, abortReason: "user_stop" } as T;
      },
    },
    detachLocal: () => ({ abort: () => { runAAborted = true; }, dispatchGen: 10, sessionGen: 1 }),
    isCurrentGen: (dg) => dg === runBStartedGen,
    onNotice: (m) => raceNotices.push(m),
  });
  runBStartedGen = 11;
  resolveSlowStop();
  await slowPromise;
  assert.equal(runAAborted, true);
  assert.deepEqual(raceNotices, [], "stale stop completion must not overwrite newer turn notice");

  assert.equal(
    resolveStoppablePersonalRun({ streamKey: null, buffer: undefined, inFlight: null }).ok,
    false,
  );
  store.resetAll();
});

test("A3-2a-0 Web-3: useThreadStream separates detachStreamView/stopRun with clearActiveStream compat, respects 240 LOC cap, and keeps default turn body unchanged", async (t) => {
  const hookSrc = fs.readFileSync(path.join(srcRoot, "hooks/useThreadStream.ts"), "utf8");
  const lineCount = hookSrc.trimEnd().split("\n").length;
  assert.ok(lineCount <= 240, `hooks/useThreadStream.ts must stay <= 240 LOC (got ${lineCount})`);
  assert.match(hookSrc, /const detachStreamView = useCallback/);
  assert.match(hookSrc, /const clearActiveStream = detachStreamView;/);
  assert.match(hookSrc, /useEffect\(\(\) => \(\) => \{ detachStreamView\(\); \}/);
  assert.match(hookSrc, /resetThreadState[\s\S]*?detachStreamView\(\)/);
  assert.match(hookSrc, /handleSelectSessionThread[\s\S]*?detachStreamView\(\)/);
  assert.match(hookSrc, /const stopRun = useCallback\([\s\S]*?executeThreadStopRun\(/);
  assert.match(hookSrc, /const stopGeneration = useCallback\(\(\) => \{ void stopRun\(\); \}/);

  // Default /api/runtime/turn request payload must NOT send A3-2a-1 fields (`clientRequestId`, `detachOnDisconnect`).
  const capturedBodies: Array<Record<string, unknown>> = [];
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    if (init?.body) capturedBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode('event: meta\ndata: {"turnId":"t-1","spaceId":"sp-1","runId":"run_t-1"}\n\n'));
        controller.enqueue(enc.encode('event: done\ndata: {"turnId":"t-1","conversationId":"c-1","replyText":"ok","mode":"model","speaker":{"kind":"brain"},"autoAttachedBot":false}\n\n'));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } });
  }) as typeof fetch;

  const dispatched = await dispatchLiveTurn({
    prompt: "默认请求体检查",
    speaker: MAIN_BRAIN_PERSONA,
    spaceId: "sp-1",
    bots: [],
    streamKey: "thr-default-body",
  });
  assert.equal(dispatched.ok, true);
  assert.equal(capturedBodies.length, 1);
  assert.equal("clientRequestId" in capturedBodies[0]!, false);
  assert.equal("detachOnDisconnect" in capturedBodies[0]!, false);
});

function makeBootstrap(opts?: {
  detachedRunsEnabled?: boolean;
  principal?: string;
  isHuman?: boolean;
  sessionSpaceId?: string | null;
  spaceKind?: "personal" | "shared";
  lifecycleState?: "active" | "archived";
}): WorkspaceBootstrapResponse {
  const spaceKind = opts?.spaceKind ?? "personal";
  const lifecycleState = opts?.lifecycleState ?? "active";
  return {
    generatedAtMs: 1000,
    includeArchived: true,
    cursor: 1,
    health: {
      ok: true,
      status: "ready",
      version: "0.5.5",
      chainValid: true,
      authorityEpoch: 1,
      latestCursor: 1,
      ...(opts?.detachedRunsEnabled !== undefined ? { detachedRunsEnabled: opts.detachedRunsEnabled } : {}),
    },
    session: {
      authenticated: true,
      principal: opts?.principal ?? "owner",
      isHuman: opts?.isHuman ?? true,
      spaceId: opts?.sessionSpaceId ?? null,
    },
    counts: {
      activeSpaces: 1, archivedSpaces: 0, activeBots: 0, archivedBots: 0, pendingApprovals: 0,
      openCommitments: 0, overdueCommitments: 0, pendingConflicts: 0, unackedDriftAlerts: 0,
      activeMarginNotes: 0, activePairedDevices: 0,
    },
    spaces: [
      {
        id: "sp-1",
        name: "冬季刊",
        status: "active",
        compartmentId: "cmp-1",
        mountedFolders: ["/tmp/winter"],
        isCodeSpace: false,
        spaceKind,
        tags: [],
        lifecycleState,
        archivedAtMs: lifecycleState === "archived" ? 999 : null,
        createdAtMs: 1,
        updatedAtMs: 1,
        counts: { notes: 0, deliberations: 0, mandates: 0, workstreams: 0, bots: 0, openCommitments: 0, conversations: 1, unackedDriftAlerts: 0 },
        mountedBotIds: [],
      },
    ],
    bots: [],
    approvals: { pendingCount: 0, items: [] },
    commitments: { openCount: 0, overdueCount: 0, dueSoonCount: 0, items: [] },
    notifications: { pendingConflictCount: 0, unackedDriftAlertCount: 0, activeMarginNoteCount: 0, pendingConflicts: [], unackedDriftAlerts: [] },
    recentThreads: [],
    spend: { dailySpentUsd: 0, totalSpentUsd: 0, budget: { dailyLimitUsd: 10, perTaskLimitUsd: 2 } },
    modelSettings: null,
    vaultSummary: { globalSecretCount: 0, activeSecrets: [] },
    activeSpaceSnapshot: null,
  };
}

function makeRunView(overrides: Partial<DetachedRunStatusView> = {}): DetachedRunStatusView {
  return {
    runId: "run_t1",
    attemptId: "att_1",
    spaceId: "sp-1",
    conversationId: "conv-1",
    turnId: "t1",
    clientRequestId: "req_1",
    attemptStatus: "running",
    runStatus: "running",
    stopReason: null,
    suspendedFiberId: null,
    replayForbidden: false,
    startedAtMs: 1000,
    endedAtMs: null,
    knownCostUsd: 0.01,
    costState: "reported",
    dispatchedEffectIds: [],
    unknownEffectIds: [],
    batches: [],
    notes: [],
    tools: [],
    hasCommittedTurn: false,
    replyText: null,
    turn: null,
    ...overrides,
  };
}

test("A3-2b Web-1: double-gate requires client dev option + bootstrap.health.detachedRunsEnabled + owner active personal main-agent scope", (t) => {
  t.after(() => setDetachedRunsClientOption(null));
  setDetachedRunsClientOption(null);
  assert.equal(isDetachedRunsClientOptionEnabled(), false, "default Web detached option must be OFF");

  const enabledBoot = makeBootstrap({ detachedRunsEnabled: true });
  const disabledBoot = makeBootstrap({ detachedRunsEnabled: false });
  const legacyBoot = makeBootstrap();
  // Rogue non-contract `daemon.detachedRunsEnabled` must NEVER satisfy server gate.
  const rogueDaemonBoot = { ...legacyBoot, daemon: { detachedRunsEnabled: true } } as unknown as WorkspaceBootstrapResponse;

  assert.deepEqual(evaluatePersonalDetachedEligibility({ bootstrap: enabledBoot, spaceId: "sp-1" }), { eligible: false, reason: "client_disabled" });
  assert.deepEqual(evaluatePersonalDetachedEligibility({ bootstrap: disabledBoot, spaceId: "sp-1", clientEnabled: true }), { eligible: false, reason: "server_disabled" });
  assert.deepEqual(evaluatePersonalDetachedEligibility({ bootstrap: legacyBoot, spaceId: "sp-1", clientEnabled: true }), { eligible: false, reason: "server_disabled" });
  assert.deepEqual(evaluatePersonalDetachedEligibility({ bootstrap: rogueDaemonBoot, spaceId: "sp-1", clientEnabled: true }), { eligible: false, reason: "server_disabled" });

  assert.deepEqual(evaluatePersonalDetachedEligibility({ bootstrap: enabledBoot, spaceId: "sp-1", clientEnabled: true, speaker: MAIN_BRAIN_PERSONA, prompt: "统一冬季刊格式" }), { eligible: true });

  // Programmatic dev toggle works and resets cleanly
  setDetachedRunsClientOption(true);
  assert.deepEqual(evaluatePersonalDetachedEligibility({ bootstrap: enabledBoot, spaceId: "sp-1" }), { eligible: true });
  setDetachedRunsClientOption(null);
  assert.equal(isDetachedRunsClientOptionEnabled(), false);

  // Fail-closed scope exclusions
  assert.deepEqual(evaluatePersonalDetachedEligibility({ bootstrap: makeBootstrap({ detachedRunsEnabled: true, principal: "anonymous" }), spaceId: "sp-1", clientEnabled: true }), { eligible: false, reason: "not_unrestricted_human" });
  assert.deepEqual(evaluatePersonalDetachedEligibility({ bootstrap: makeBootstrap({ detachedRunsEnabled: true, sessionSpaceId: "sp-1" }), spaceId: "sp-1", clientEnabled: true }), { eligible: false, reason: "not_unrestricted_human" });
  assert.deepEqual(evaluatePersonalDetachedEligibility({ bootstrap: makeBootstrap({ detachedRunsEnabled: true, isHuman: false }), spaceId: "sp-1", clientEnabled: true }), { eligible: false, reason: "not_unrestricted_human" });
  assert.deepEqual(evaluatePersonalDetachedEligibility({ bootstrap: makeBootstrap({ detachedRunsEnabled: true, spaceKind: "shared" }), spaceId: "sp-1", clientEnabled: true }), { eligible: false, reason: "non_personal_space" });
  assert.deepEqual(evaluatePersonalDetachedEligibility({ bootstrap: makeBootstrap({ detachedRunsEnabled: true, lifecycleState: "archived" }), spaceId: "sp-1", clientEnabled: true }), { eligible: false, reason: "space_not_active" });
  assert.deepEqual(evaluatePersonalDetachedEligibility({ bootstrap: enabledBoot, spaceId: "sp-missing", clientEnabled: true }), { eligible: false, reason: "space_not_found" });
  assert.deepEqual(evaluatePersonalDetachedEligibility({ bootstrap: enabledBoot, spaceId: "sp-1", clientEnabled: true, speaker: ROLE_PERSONA }), { eligible: false, reason: "bot_turn" });
  assert.deepEqual(
    evaluatePersonalDetachedEligibility({
      bootstrap: enabledBoot, spaceId: "sp-1", clientEnabled: true, speaker: MAIN_BRAIN_PERSONA,
      prompt: "@editor 帮我看封面",
      bots: [{ id: "bot-editor", name: "编辑助手", handle: "@editor" }],
    }),
    { eligible: false, reason: "bot_mention" },
  );
  assert.deepEqual(evaluatePersonalDetachedEligibility({ bootstrap: enabledBoot, spaceId: "sp-1", clientEnabled: true, harness: "codex" }), { eligible: false, reason: "unsupported_harness" });
  assert.deepEqual(evaluatePersonalDetachedEligibility({ bootstrap: enabledBoot, spaceId: "sp-1", clientEnabled: true, fallbackCandidates: [{}] }), { eligible: false, reason: "fallback_candidates" });
});

test("A3-2b Web-2: stopS2Run accepts 'interrupted' honestly and getS2RunStatus validates, scrubs secrets, and degrades on 501/legacy 404", async () => {
  const interrupted = await stopS2Run("sp-1", "run_orphan", {
    async request<T>(): Promise<T> {
      return {
        ok: true, runId: "run_orphan", spaceId: "sp-1", state: "interrupted",
        stopRequested: false, alreadyTerminal: true, attemptStatus: "interrupted", stopReason: "daemon_restart",
      } as T;
    },
  });
  assert.deepEqual(interrupted, {
    supported: true, runId: "run_orphan", spaceId: "sp-1", state: "interrupted",
    stopRequested: false, alreadyTerminal: true, attemptStatus: "interrupted", stopReason: "daemon_restart",
  });
  assert.match(formatS2StopOutcomeMessage({ kind: "server", outcome: interrupted }), /此前已中断.*不会自动重放/);

  assert.equal(buildS2RunStatusPath("sp/1", "run/1"), "/api/spaces/sp%2F1/s2/runs/run%2F1");
  const rawSecret = `sk-${"A".repeat(36)}`;
  const statusRes = await getS2RunStatus("sp-1", "run_t1", {
    async request<T>(): Promise<T> {
      return makeRunView({
        runStatus: "interrupted",
        replayForbidden: true,
        costState: "unsettled",
        replyText: `密钥 ${rawSecret}`,
        batches: [{ batchId: "b1", status: "committed", summary: `含 ${rawSecret}`, fiberId: null, filesCount: 1, notesCount: 0, undoable: true, conflictPaths: [], ambiguousEffectIds: [] }],
      }) as T;
    },
  });
  assert.equal(statusRes.supported, true);
  if (statusRes.supported) {
    assert.equal(statusRes.run.runStatus, "interrupted");
    assert.equal(statusRes.run.replayForbidden, true);
    assert.equal(statusRes.run.costState, "unsettled");
    assert.ok(!JSON.stringify(statusRes.run).includes(rawSecret), "getS2RunStatus must scrub secrets before caching");
  }

  // 501 / 405 / generic 404 degrade cleanly; domain 404 (`RunNotFound`) & 410 throw transparently
  const disabled = await getS2RunStatus("sp-1", "run_1", {
    async request<T>(): Promise<T> { throw new SilanApiError(501, "DetachedExecutionDisabled", "disabled"); },
  });
  assert.deepEqual(disabled, { supported: false, reason: "detached_disabled_http_501", status: 501 });

  await assert.rejects(
    () => getS2RunStatus("sp-1", "run_1", { async request<T>(): Promise<T> { throw new SilanApiError(404, "RunNotFound", "missing"); } }),
    (err: unknown) => err instanceof SilanApiError && err.code === "RunNotFound",
  );
  await assert.rejects(
    () => getS2RunStatus("sp-1", "run_1", { async request<T>(): Promise<T> { return { ...makeRunView(), runStatus: "bogus" } as T; } }),
    /InvalidRunStatusResponse/,
  );
});

test("A3-2b Web-3: dispatchLiveTurn attaches detached options only when double-gated, captures early meta, separates detach/deduplicated_running from errors, and handles speaker-less deduplicated done", async (t) => {
  const boot = makeBootstrap({ detachedRunsEnabled: true });
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; useStreamStore.getState().resetAll(); });

  const enc = new TextEncoder();
  const capturedBodies: Array<Record<string, unknown>> = [];

  // 1. Local detach after meta(detached: true) -> early onMeta fires, returns detached local_detached (no draft rollback)
  const ctrl = new AbortController();
  const metas: LiveTurnStreamMeta[] = [];
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode('event: meta\ndata: {"turnId":"t-det","spaceId":"sp-1","conversationId":"conv-new","runId":"run_t-det","attemptId":"att-1","detached":true,"deduplicated":false}\n\n'));
        setTimeout(() => ctrl.abort(), 10);
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } });
  }) as typeof fetch;

  const detachedRes = await dispatchLiveTurn({
    prompt: "整理两篇冬季刊稿件",
    speaker: MAIN_BRAIN_PERSONA,
    spaceId: "sp-1",
    bots: [],
    bootstrap: boot,
    detachedRunsClientEnabled: true,
    streamKey: "thr-det-1",
    signal: ctrl.signal,
    onMeta: (m) => metas.push(m),
  });
  assert.equal(capturedBodies[0]?.detachOnDisconnect, true);
  assert.equal(typeof capturedBodies[0]?.clientRequestId, "string");
  assert.equal(metas.length, 1);
  assert.equal(metas[0]?.conversationId, "conv-new");
  assert.equal(metas[0]?.runId, "run_t-det");
  assert.equal(detachedRes.ok, false);
  if (!detachedRes.ok) {
    assert.equal(detachedRes.detached, true);
    assert.equal(detachedRes.detachedReason, "local_detached");
    assert.equal(detachedRes.conversationId, "conv-new");
    assert.equal(detachedRes.runId, "run_t-det");
  }

  // 2. deduplicated_running -> returns detached deduplicated_running (no draft rollback, no fake turn)
  globalThis.fetch = (async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode('event: meta\ndata: {"turnId":"t-det","spaceId":"sp-1","conversationId":"conv-new","runId":"run_t-det","attemptId":"att-1","detached":true,"deduplicated":true,"runStatus":"running"}\n\n'));
        controller.enqueue(enc.encode('event: s2_status\ndata: {"kind":"deduplicated_running","detail":"该请求已在后台运行中","runId":"run_t-det"}\n\n'));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } });
  }) as typeof fetch;

  const dedupRes = await dispatchLiveTurn({
    prompt: "整理两篇冬季刊稿件",
    speaker: MAIN_BRAIN_PERSONA,
    spaceId: "sp-1",
    bots: [],
    bootstrap: boot,
    detachedRunsClientEnabled: true,
    clientRequestId: "req_same_1",
    streamKey: "thr-det-2",
  });
  assert.equal(dedupRes.ok, false);
  if (!dedupRes.ok) {
    assert.equal(dedupRes.detached, true);
    assert.equal(dedupRes.detachedReason, "deduplicated_running");
    assert.equal(dedupRes.runId, "run_t-det");
    assert.equal(dedupRes.conversationId, "conv-new");
  }

  // 3. Deduplicated completed `done` frame omitting `speaker` maps cleanly without throwing
  globalThis.fetch = (async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode('event: meta\ndata: {"turnId":"t-det","spaceId":"sp-1","conversationId":"conv-new","runId":"run_t-det","detached":true,"deduplicated":true}\n\n'));
        controller.enqueue(enc.encode('event: done\ndata: {"turnId":"t-det","spaceId":"sp-1","conversationId":"conv-new","runId":"run_t-det","mode":"model","replyText":"两篇稿件已完成核对"}\n\n'));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } });
  }) as typeof fetch;

  const dedupDone = await dispatchLiveTurn({
    prompt: "整理两篇冬季刊稿件",
    speaker: MAIN_BRAIN_PERSONA,
    spaceId: "sp-1",
    bots: [],
    bootstrap: boot,
    detachedRunsClientEnabled: true,
    streamKey: "thr-det-3",
  });
  assert.equal(dedupDone.ok, true);
  if (dedupDone.ok) {
    assert.equal(dedupDone.turn.speaker, "Silan");
    assert.deepEqual(dedupDone.turn.content, { kind: "answer", text: "两篇稿件已完成核对" });
  }

  // 4. Deduplicated non-completed error preserves replayForbidden: true
  globalThis.fetch = (async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode('event: meta\ndata: {"turnId":"t-det","spaceId":"sp-1","conversationId":"conv-new","runId":"run_t-det","detached":true,"deduplicated":true}\n\n'));
        controller.enqueue(enc.encode('event: error\ndata: {"error":"RunSettledNonCompleted: interrupted","runId":"run_t-det","runStatus":"interrupted","replayForbidden":true}\n\n'));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } });
  }) as typeof fetch;

  const errRes = await dispatchLiveTurn({
    prompt: "整理两篇冬季刊稿件",
    speaker: MAIN_BRAIN_PERSONA,
    spaceId: "sp-1",
    bots: [],
    bootstrap: boot,
    detachedRunsClientEnabled: true,
    streamKey: "thr-det-4",
  });
  assert.equal(errRes.ok, false);
  if (!errRes.ok) {
    assert.equal(errRes.detached, undefined);
    assert.equal(errRes.replayForbidden, true);
    assert.equal(errRes.runStatus, "interrupted");
  }
});

test("A3-2b Web-4: loadPersistedThreadWithRuns gates includeRunStatus=1, isolates cross-scope runs, fabricates zero empty turns, and publishes to run event bus", async (t) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.after(() => qc.clear());
  const boot = makeBootstrap({ detachedRunsEnabled: true });
  qc.setQueryData(queryKeys.workspaceBootstrap, boot);

  const receivedEvents: S2RunStatusSyncEvent[] = [];
  const unsub = subscribeS2RunStatusEvents(qc, (ev) => receivedEvents.push(ev));
  t.after(unsub);

  const thread: SessionThreadSummary = {
    id: "space:sp-1:conv-1",
    title: "冬季刊",
    scopeKind: "space",
    spaceId: "sp-1",
    conversationId: "conv-1",
    persisted: true,
    persona: MAIN_BRAIN_PERSONA,
    turns: [],
    updatedAtMs: 1,
  };

  const requestedUrls: string[] = [];
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    requestedUrls.push(url);
    return Response.json({
      spaceId: "sp-1",
      conversationId: "conv-1",
      turns: [
        {
          id: "t-prev", conversationId: "conv-1", turnWeight: "heavyweight", userPrompt: "先改稿", assistantReply: "等待确认",
          provider: "faux", modelId: "m1", mode: "model", createdAtMs: 500, speaker: null, citations: [],
          recovery: { batchId: "b-prev", suspendedFiberId: "f-prev" },
        },
      ],
      runs: [
        makeRunView({ runId: "run_active", runStatus: "running", startedAtMs: 2000 }),
        makeRunView({ runId: "run_interrupted", runStatus: "interrupted", replayForbidden: true, costState: "unsettled", startedAtMs: 1500 }),
        makeRunView({ runId: "run_other_conv", conversationId: "conv-other", runStatus: "running", startedAtMs: 3000 }),
        makeRunView({ runId: "run_other_space", spaceId: "sp-other", runStatus: "running", startedAtMs: 3500 }),
      ],
    });
  }) as typeof fetch;

  // Client option OFF -> MUST omit includeRunStatus=1 and return runs: []
  const offRes = await loadPersistedThreadWithRuns(thread, [], { queryClient: qc, clientEnabled: false });
  assert.equal(offRes.runStatusRequested, false);
  assert.equal(new URL(requestedUrls[0]!, "http://localhost").searchParams.get("includeRunStatus"), null);
  assert.equal(offRes.runs.length, 0);
  assert.equal(offRes.turns.length, 2, "A2 persisted user+agent turns intact");
  assert.equal(offRes.turns[1]?.role === "agent" ? offRes.turns[1].suspendedFiberId : null, "f-prev");

  // Double-gate ON -> sends includeRecovery=1&includeRunStatus=1, filters cross-scope runs, never fabricates empty turns
  const onRes = await loadPersistedThreadWithRuns(thread, [], { queryClient: qc, clientEnabled: true });
  const parsedUrl = new URL(requestedUrls[1]!, "http://localhost");
  assert.equal(parsedUrl.searchParams.get("includeRecovery"), "1");
  assert.equal(parsedUrl.searchParams.get("includeRunStatus"), "1");
  assert.equal(onRes.turns.length, 2, "must NEVER fabricate empty turns for running/interrupted runs");
  assert.deepEqual(onRes.runs.map((r) => r.runId), ["run_active", "run_interrupted"]);
  assert.equal(getCachedS2RunStatus(qc, "sp-1", "run_active")?.runStatus, "running");
  assert.equal(receivedEvents.filter((e) => e.type === "run_updated" && e.source === "reentry").length, 2);
});

test("A3-2b Web-5: post-stop settle, WS invalidation, focus sync, multi-attempt freshness, 410 shred & useS2Decision run-event bridge", async (t) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.after(() => qc.clear());
  const boot = makeBootstrap({ detachedRunsEnabled: true });
  qc.setQueryData(queryKeys.workspaceBootstrap, boot);
  qc.setQueryData(queryKeys.spaceSnapshot("sp-1"), { space: boot.spaces[0] });

  const events: S2RunStatusSyncEvent[] = [];
  const unsub = subscribeS2RunStatusEvents(qc, (ev) => events.push(ev));
  t.after(unsub);

  // 1. Multi-attempt freshness: att_1 suspended -> att_2 running -> att_2 completed; stale att_2 running never downgrades completed
  publishDetachedRunStatus(qc, makeRunView({ runId: "run_resume", attemptId: "att_1", runStatus: "suspended", suspendedFiberId: "fib-1", startedAtMs: 1000 }), "reentry");
  publishDetachedRunStatus(qc, makeRunView({ runId: "run_resume", attemptId: "att_2", runStatus: "running", startedAtMs: 2000 }), "manual");
  assert.equal(getCachedS2RunStatus(qc, "sp-1", "run_resume")?.runStatus, "running");
  publishDetachedRunStatus(qc, makeRunView({ runId: "run_resume", attemptId: "att_2", runStatus: "completed", hasCommittedTurn: true, replyText: "续跑完成", startedAtMs: 2000 }), "ws");
  publishDetachedRunStatus(qc, makeRunView({ runId: "run_resume", attemptId: "att_2", runStatus: "running", startedAtMs: 2000 }), "focus");
  assert.equal(getCachedS2RunStatus(qc, "sp-1", "run_resume")?.runStatus, "completed");

  // 2. Controller: post-stop settle on 202 stop_requested (no WS emitted by daemon!) -> settles to stopped for useS2Decision
  let turns: ConversationTurn[] = [{ id: "u-1700000000-abc", role: "user", text: "继续核对", createdAtMs: 1000 }];
  let threadRuns: DetachedRunStatusView[] = [];
  let stopPolls = 0;
  let serverTurnsPayload: Record<string, unknown> = {
    spaceId: "sp-1", conversationId: "conv-1", turns: [],
    runs: [makeRunView({ runId: "run_bg", attemptId: "att_bg", runStatus: "running", startedAtMs: 3000 })],
  };

  const fakeClient = {
    async request<T>(_method: string, reqPath: string): Promise<T> {
      if (reqPath === "/api/spaces/sp-1/s2/runs/run_bg") {
        stopPolls += 1;
        return makeRunView({
          runId: "run_bg", attemptId: "att_bg", startedAtMs: 3000,
          runStatus: stopPolls >= 2 ? "stopped" : "running",
          stopReason: stopPolls >= 2 ? "user_stop" : null,
        }) as T;
      }
      if (reqPath === "/api/spaces/sp-1/s2/runs/run_dec") {
        return makeRunView({
          runId: "run_dec", attemptId: "att_d2", startedAtMs: 4000,
          runStatus: "revoked", stopReason: "authority_revoked",
        }) as T;
      }
      throw new SilanApiError(404, "RunNotFound", "missing");
    },
    async listSpaceTurns() {
      return serverTurnsPayload as Awaited<ReturnType<typeof import("../src/api/silanClient.ts").silanClient.listSpaceTurns>>;
    },
    async listBotTurns() {
      return { botId: "b", conversationId: null, turns: [] };
    },
  };

  const ctrl = createDetachedThreadSyncController({
    queryClient: qc,
    getContext: () => ({
      spaceId: "sp-1", conversationId: "conv-1", persona: MAIN_BRAIN_PERSONA,
      spaces: boot.spaces, bots: [], session: boot.session, inFlight: false,
      turns, threadRuns, sessionGen: 1, historyLoadGen: 1, clientEnabled: true,
    }),
    applySyncedTurns: (next) => { turns = next; },
    setThreadRuns: (upd) => { threadRuns = typeof upd === "function" ? upd(threadRuns) : upd; },
    client: fakeClient,
    settleDelaysMs: [10, 10],
  });
  t.after(() => ctrl.cancelPending());

  // Optimistic user turn is preserved while run is still running
  await ctrl.syncNow("focus");
  assert.equal(turns.length, 1, "must NOT wipe optimistic user bubble while detached run is running");
  assert.equal(threadRuns[0]?.runStatus, "running");

  // Simulate post-stop settle: 1st GET -> running, 2nd GET -> stopped (delivers to subscriber with zero WS!)
  ctrl.handleStopOutcome({ supported: true, runId: "run_bg", spaceId: "sp-1", state: "stop_requested", stopRequested: true, alreadyTerminal: false, abortReason: "user_stop" });
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(events.some((e) => e.type === "run_updated" && e.source === "stop_run" && e.runId === "run_bg" && e.run.runStatus === "stopped"));

  // 3. Register a downstream `useS2Decision` running_detached runId and trigger WS `workspace_grant.revoked` via QueryCache invalidation
  registerTrackedDetachedRun(qc, { spaceId: "sp-1", runId: "run_dec", conversationId: "conv-1", attemptId: "att_d2" });
  assert.equal(listTrackedDetachedRuns(qc, { spaceId: "sp-1" }).some((r) => r.runId === "run_dec"), true);

  const unsubCache = qc.getQueryCache().subscribe((event) => {
    if (event.type === "updated" && (event as { action?: { type?: string } }).action?.type === "invalidate") {
      ctrl.handleQueryCacheInvalidation(event.query.queryKey);
    }
  });
  t.after(unsubCache);

  serverTurnsPayload = {
    spaceId: "sp-1", conversationId: "conv-1",
    turns: [{ id: "t-done", conversationId: "conv-1", turnWeight: "lightweight", userPrompt: "继续核对", assistantReply: "已按最新日期核对", provider: "faux", modelId: "m1", mode: "model", createdAtMs: 5000, speaker: null, citations: [] }],
    runs: [makeRunView({ runId: "run_bg", attemptId: "att_bg", runStatus: "stopped", stopReason: "user_stop", startedAtMs: 3000 })],
  };
  applyDaemonEventToQueryClient(qc, { cursor: 10, type: "workspace_grant.revoked", spaceId: "sp-1", authorityEpoch: 2, timestampMs: 5000, payload: {} });
  await new Promise((r) => setTimeout(r, 30));

  assert.ok(events.some((e) => e.type === "run_updated" && e.source === "ws" && e.runId === "run_dec" && e.run.runStatus === "revoked"));
  assert.equal(listTrackedDetachedRuns(qc, { spaceId: "sp-1" }).some((r) => r.runId === "run_dec"), false, "terminal run auto-unregisters");
  assert.equal(turns.length, 2, "committed turns replace optimistic user turn cleanly");

  // 4. 410 CompartmentShredded clears cached runs & emits space_shredded
  const shredRes = await refreshS2RunStatusReadOnly(qc, {
    spaceId: "sp-1", runId: "run_dec", source: "manual",
    requester: { async request<T>(): Promise<T> { throw new SilanApiError(410, "CompartmentShredded", "Gone"); } },
  });
  assert.equal(shredRes.ok, false);
  assert.equal("shredded" in shredRes && shredRes.shredded, true);
  assert.equal(getCachedS2RunStatus(qc, "sp-1", "run_dec"), null);
  assert.ok(events.some((e) => e.type === "space_shredded" && e.spaceId === "sp-1"));

  // Pure turn merge helper edge case: trailing optimistic user turn kept while running
  const mergedWhileRunning = mergeSyncedThreadTurns(
    [{ id: "u-1", role: "user", text: "一", createdAtMs: 1 }, { id: "t-1", role: "agent", speaker: "Silan", liveMode: "model", isRole: false, content: { kind: "answer", text: "旧" }, citations: [], l1Count: 0, createdAtMs: 1 }, { id: "u-1700000000-xyz", role: "user", text: "二", createdAtMs: 2 }],
    [{ id: "u-1", role: "user", text: "一", createdAtMs: 1 }, { id: "t-1", role: "agent", speaker: "Silan", liveMode: "model", isRole: false, content: { kind: "answer", text: "新" }, citations: [], l1Count: 0, createdAtMs: 1 }],
    [makeRunView({ runStatus: "running" })],
  );
  assert.equal(mergedWhileRunning?.length, 3);
  assert.equal(mergedWhileRunning?.[2]?.id, "u-1700000000-xyz");
});

test("A3-2b Web-6: session/sidebar/stop wiring (first-turn pending sidebar entry, re-entry progress, post-confirmation continuation discovery, LOC & draft guards)", (t) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.after(() => {
    qc.clear();
    useStreamStore.getState().resetAll();
  });

  // 1. First-turn pending detached sidebar entry: turns: [] (zero fake history), superseded by server persistedThreads, pruned when space removed
  const pendingLocal = upsertPendingDetachedThreadEntry([], {
    id: "space:sp-1:conv-first",
    spaceId: "sp-1",
    conversationId: "conv-first",
    promptText: "核对本周采购与预算明细",
    speaker: MAIN_BRAIN_PERSONA,
    startedAtMs: 2000,
  });
  assert.equal(pendingLocal.length, 1);
  assert.equal(pendingLocal[0]?.persisted, true);
  assert.deepEqual(pendingLocal[0]?.turns, [], "must never fabricate history turns in sidebar placeholder");

  const mergedBeforeCommit = mergeSessionThreadsWithDetached([], pendingLocal, [{ id: "sp-1" }]);
  assert.deepEqual(mergedBeforeCommit.map((x) => x.conversationId), ["conv-first"]);

  const serverCommitted: SessionThreadSummary = {
    id: "space:sp-1:conv-first",
    title: "服务端正式标题",
    scopeKind: "space",
    spaceId: "sp-1",
    conversationId: "conv-first",
    persisted: true,
    persona: MAIN_BRAIN_PERSONA,
    turns: [],
    updatedAtMs: 3000,
  };
  const mergedAfterCommit = mergeSessionThreadsWithDetached([serverCommitted], pendingLocal, [{ id: "sp-1" }]);
  assert.equal(mergedAfterCommit.length, 1);
  assert.equal(mergedAfterCommit[0]?.title, "服务端正式标题");
  assert.equal(mergeSessionThreadsWithDetached([], pendingLocal, []).length, 0, "prunes entries when space is deleted/shredded");

  // 2. Re-entry running projection + useStreamStore sync + cross-thread isolation + default stop target
  const runningView = makeRunView({
    runId: "run_reenter",
    conversationId: "conv-first",
    runStatus: "running",
    startedAtMs: 2100,
    knownCostUsd: 0.0125,
    tools: [
      { callId: "c1", toolName: "s2_read_file", status: "ok", stepIndex: 1 },
      { callId: "c2", toolName: "s2_search_files", status: "running", stepIndex: 2 },
    ],
  });
  const projected = resolveActiveDetachedRun({
    queryClient: qc,
    spaceId: "sp-1",
    conversationId: "conv-first",
    threadRuns: [runningView],
    turns: [],
  });
  assert.ok(projected);
  assert.equal(projected.runId, "run_reenter");
  assert.equal(projected.source, "run_status");

  // Fresh New Chat (conversationId undefined) or different conversation MUST NOT bleed activeDetachedRun
  assert.equal(
    resolveActiveDetachedRun({ queryClient: qc, spaceId: "sp-1", conversationId: undefined, threadRuns: [runningView], turns: [] }),
    null,
  );
  assert.equal(
    resolveActiveDetachedRun({ queryClient: qc, spaceId: "sp-1", conversationId: "conv-other", threadRuns: [runningView], turns: [] }),
    null,
  );

  const inFlightProj = buildDetachedInFlightProjection(projected, MAIN_BRAIN_PERSONA);
  assert.equal(inFlightProj?.spaceId, "sp-1");
  syncDetachedRunToStreamStore("space:sp-1:conv-first", projected);
  const buf = useStreamStore.getState().buffers["space:sp-1:conv-first"];
  assert.equal(buf?.status, "streaming");
  assert.equal(buf?.runId, "run_reenter");
  assert.equal(buf?.liveSteps.length, 2);
  assert.equal(buf?.liveSteps[0]?.status, "done");
  assert.equal(buf?.liveSteps[1]?.status, "running");
  assert.match(buf?.runtimeNotice?.detail ?? "", /后台运行中/);
  assert.deepEqual(resolveDefaultStopTarget({ inFlight: false, activeDetachedRun: projected }), {
    spaceId: "sp-1",
    runId: "run_reenter",
  });
  assert.equal(resolveDefaultStopTarget({ inFlight: true, activeDetachedRun: projected }), undefined);

  // 3. Post-confirmation continuation discovery via tracked registry, submitting s2Decision, and running_detached s2Decision
  let trackedEvents = 0;
  const unsubTracked = subscribeTrackedDetachedRuns(qc, () => { trackedEvents += 1; });
  t.after(unsubTracked);
  registerTrackedDetachedRun(qc, { spaceId: "sp-1", runId: "run_cont_1", conversationId: "conv-resume", attemptId: "att_2" });
  assert.equal(trackedEvents, 1);
  const trackedActive = resolveActiveDetachedRun({
    queryClient: qc,
    spaceId: "sp-1",
    conversationId: "conv-resume",
    threadRuns: [],
    turns: [],
  });
  assert.equal(trackedActive?.runId, "run_cont_1");
  unregisterTrackedDetachedRun(qc, "sp-1", "run_cont_1");
  assert.equal(trackedEvents, 2);

  const pausedTurn: ConversationTurn = {
    id: "t-paused",
    role: "agent",
    speaker: "Silan",
    liveMode: "model",
    isRole: false,
    turnSpaceId: "sp-1",
    suspendedFiberId: "fib-resume-1",
    content: { kind: "answer", text: "等待确认" },
    citations: [],
    l1Count: 0,
    createdAtMs: 1000,
  };
  qc.setQueryData(["s2Decision", "sp-1", "fib-resume-1"], {
    phase: "submitting",
    requestedContinueRun: true,
    updatedAtMs: 4000,
  });
  const submittingActive = resolveActiveDetachedRun({
    queryClient: qc,
    spaceId: "sp-1",
    conversationId: "conv-resume",
    threadRuns: [],
    turns: [pausedTurn],
    knownFiberRuns: new Map([["sp-1\0fib-resume-1", { spaceId: "sp-1", runId: "run_origin_1", conversationId: "conv-resume" }]]),
  });
  assert.equal(submittingActive?.runId, "run_origin_1");
  assert.equal(submittingActive?.source, "decision_submitting");

  qc.setQueryData(["s2Decision", "sp-1", "fib-resume-1"], {
    phase: "settled",
    requestedContinueRun: true,
    continuationRunId: "run_origin_1",
    continuationAttemptId: "att_2",
    receipt: { continuation: { kind: "running_detached", detachedRunId: "run_origin_1", detachedAttemptId: "att_2" } },
    updatedAtMs: 4500,
  });
  // Multi-attempt continuity: prior att_1 was suspended (terminal) under same runId, att_2 running must still be discovered!
  const detachedContActive = resolveActiveDetachedRun({
    queryClient: qc,
    spaceId: "sp-1",
    conversationId: "conv-resume",
    threadRuns: [makeRunView({ runId: "run_origin_1", attemptId: "att_1", conversationId: "conv-resume", runStatus: "suspended", suspendedFiberId: "fib-resume-1" })],
    turns: [pausedTurn],
  });
  assert.equal(detachedContActive?.runId, "run_origin_1");

  // 4. Honest non-committed re-entry notices
  assert.match(formatDetachedReentryNotice([makeRunView({ runStatus: "stopped", hasCommittedTurn: false })]) ?? "", /已停止/);
  assert.match(formatDetachedReentryNotice([makeRunView({ runStatus: "interrupted", replayForbidden: true, hasCommittedTurn: false })]) ?? "", /禁止自动重放/);
  assert.equal(formatDetachedReentryNotice([makeRunView({ runStatus: "running" })]), null);
  assert.equal(formatDetachedReentryNotice([makeRunView({ runStatus: "completed", hasCommittedTurn: true })]), null);

  // 5. Static wiring & LOC cap checks for useThreadStream.ts (<= 240) and useSilanSession.ts (<= 380)
  const tsSrc = fs.readFileSync(path.join(srcRoot, "hooks/useThreadStream.ts"), "utf8");
  const sessionSrc = fs.readFileSync(path.join(srcRoot, "hooks/useSilanSession.ts"), "utf8");
  assert.ok(tsSrc.split("\n").length <= 240, `useThreadStream.ts LOC cap <= 240 (got ${tsSrc.split("\n").length})`);
  assert.ok(sessionSrc.split("\n").length <= 380, `useSilanSession.ts LOC cap <= 380 (got ${sessionSrc.split("\n").length})`);
  assert.match(tsSrc, /upsertPendingDetachedThreadEntry/);
  assert.match(tsSrc, /runSyncRef\.current\.resolveStopTarget/);
  assert.match(tsSrc, /runSyncRef\.current\.completeStreamRun/);
  assert.match(tsSrc, /const takeActiveStream = useCallback\([\s\S]*?\}, \[\]\);/);
  assert.match(sessionSrc, /buildDetachedInFlightProjection/);
  assert.match(sessionSrc, /threadRuns:\s*ts\.threadRuns/);
  assert.match(sessionSrc, /stopRun:\s*ts\.stopRun/);
  assert.match(sessionSrc, /refreshThreadRuns:\s*ts\.refreshThreadRuns/);
});

test("A3-2b Web-7: real isolated daemon connectivity (bootstrap.health.detachedRunsEnabled -> first-turn detach -> re-entry -> stop -> background completion)", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a3-web-real-"));
  const dataDir = path.join(dir, "data");
  const faux = fauxProvider({
    api: "openai-responses",
    provider: "faux-a3-web",
    models: [{ id: "faux-m1", name: "Faux M1", cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    enableDetachedRuns: true,
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
    authenticator({ authorization }): DaemonAuthContext {
      if (authorization === "Bearer owner") return { ok: true, principal: "shopkeeper", isHuman: true };
      return { ok: false };
    },
  });

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const origFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = origFetch;
    setDetachedRunsClientOption(null);
    qc.clear();
    useStreamStore.getState().resetAll();
    try {
      await daemon.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // Create isolated personal space via real daemon HTTP API
  const createRes = await origFetch(`${daemon.url}/api/spaces`, {
    method: "POST",
    headers: { authorization: "Bearer owner", "content-type": "application/json" },
    body: JSON.stringify({ id: "sp-live", name: "书店日常", description: "个人空间" }),
  });
  assert.equal(createRes.status, 201);

  // Route silanClient relative `/api/...` calls directly to this isolated ephemeral daemon
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = rawUrl.startsWith("/") ? `${daemon.url}${rawUrl}` : rawUrl;
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has("authorization")) headers.set("authorization", "Bearer owner");
    return origFetch(url, { ...init, headers });
  }) as typeof fetch;

  // 1. Real GET /api/workspace/bootstrap returns health.detachedRunsEnabled === true
  const bootRes = await silanClient.getWorkspaceBootstrap({ includeArchived: true, includeFiles: false });
  const boot = bootRes.data;
  qc.setQueryData(queryKeys.workspaceBootstrap, boot);
  assert.equal(boot.health.detachedRunsEnabled, true, "real daemon bootstrap must expose health.detachedRunsEnabled=true");
  assert.equal(
    evaluatePersonalDetachedEligibility({ queryClient: qc, spaceId: "sp-live" }).eligible,
    false,
    "Web client default OFF blocks detached runs even when server enabled",
  );
  setDetachedRunsClientOption(true);
  assert.deepEqual(evaluatePersonalDetachedEligibility({ queryClient: qc, spaceId: "sp-live" }), { eligible: true });

  // 2. First-turn detached send -> capture early meta -> detach SSE -> verify 0-turn listing gap & sidebar re-entry -> real stop
  let entered1!: () => void;
  const onEntered1 = new Promise<void>((r) => { entered1 = r; });
  let release1!: () => void;
  const gate1 = new Promise<void>((r) => { release1 = r; });
  let entered2!: () => void;
  const onEntered2 = new Promise<void>((r) => { entered2 = r; });
  let release2!: () => void;
  const gate2 = new Promise<void>((r) => { release2 = r; });

  faux.setResponses([
    async () => {
      entered1();
      await gate1;
      return fauxAssistantMessage([fauxText("已被停止，不应落盘")]);
    },
    async () => {
      entered2();
      await gate2;
      return fauxAssistantMessage([fauxText("真实后台已完成汇总")]);
    },
  ]);

  const abort1 = new AbortController();
  let resolveMeta1!: (m: LiveTurnStreamMeta) => void;
  const onMeta1 = new Promise<LiveTurnStreamMeta>((r) => { resolveMeta1 = r; });
  const dispatch1Promise = dispatchLiveTurn({
    prompt: "先盘点本周库存",
    speaker: MAIN_BRAIN_PERSONA,
    spaceId: "sp-live",
    spaces: boot.spaces,
    bots: [],
    bootstrap: boot,
    authSession: boot.session,
    streamKey: "pending-live-1",
    signal: abort1.signal,
    onMeta: (m) => {
      resolveMeta1(m);
    },
  });
  const [, meta1] = await Promise.all([onEntered1, onMeta1]);
  assert.ok(meta1.detached && meta1.conversationId && meta1.runId, "early SSE meta must capture detached conversationId & runId");
  const conv1 = meta1.conversationId!;
  const run1 = meta1.runId!;

  // In-session sidebar placeholder preserves findability with ZERO fake turns
  const sidebarEntry = upsertPendingDetachedThreadEntry([], {
    id: `space:sp-live:${conv1}`,
    spaceId: "sp-live",
    conversationId: conv1,
    promptText: "先盘点本周库存",
    speaker: MAIN_BRAIN_PERSONA,
  })[0]!;
  assert.deepEqual(sidebarEntry.turns, []);

  // Detach SSE ONLY (leaving page)
  abort1.abort();
  const res1 = await dispatch1Promise;
  assert.equal(res1.ok, false);
  if (!res1.ok) assert.equal(res1.detached, true);

  // Verify real backend now exposes uncommitted running first-turn conversation for F5 reload too!
  const convListBefore = await origFetch(`${daemon.url}/api/spaces/sp-live/conversations`, {
    headers: { authorization: "Bearer owner" },
  }).then((r) => r.json() as Promise<{ conversations: Array<{ conversationId: string }> }>);
  assert.equal(
    convListBefore.conversations.some((c) => c.conversationId === conv1),
    true,
    "real backend lists running uncommitted first-turn conversation for F5 reload",
  );
  const bootWhileRunning = (await silanClient.getWorkspaceBootstrap({ includeArchived: true, includeFiles: false })).data;
  assert.equal(
    bootWhileRunning.recentThreads.some((th) => th.conversationId === conv1),
    true,
    "real bootstrap.recentThreads lists running uncommitted first-turn conversation",
  );

  // Re-enter via sidebarEntry -> real GET /api/spaces/sp-live/turns?includeRecovery=1&includeRunStatus=1 sees running run
  const reentered1 = await loadPersistedThreadWithRuns(sidebarEntry, [], {
    queryClient: qc,
    spaces: boot.spaces,
    session: boot.session,
    source: "reentry",
  });
  assert.equal(reentered1.turns.length, 0, "no fake turns while first detached run is still running");
  assert.equal(reentered1.runs.length, 1);
  assert.equal(reentered1.runs[0]?.runId, run1);
  assert.equal(reentered1.runs[0]?.runStatus, "running");

  const active1 = resolveActiveDetachedRun({
    queryClient: qc,
    spaceId: "sp-live",
    conversationId: conv1,
    threadRuns: reentered1.runs,
    turns: reentered1.turns,
  });
  assert.equal(active1?.runId, run1);
  syncDetachedRunToStreamStore(sidebarEntry.id, active1!);
  assert.equal(useStreamStore.getState().buffers[sidebarEntry.id]?.runId, run1);

  // Click existing stop button -> default target stops run1 on real daemon
  const stopTarget = resolveDefaultStopTarget({ inFlight: false, activeDetachedRun: active1 });
  assert.deepEqual(stopTarget, { spaceId: "sp-live", runId: run1 });
  const stopOutcome = await executeThreadStopRun({
    target: stopTarget,
    inFlight: null,
    streamKey: null,
    spaces: boot.spaces,
    detachLocal: () => ({ abort: () => {}, dispatchGen: 1, sessionGen: 1 }),
    isCurrentGen: () => true,
  });
  assert.equal(stopOutcome.kind, "server");
  if (stopOutcome.kind === "server") assert.equal(stopOutcome.outcome.state, "stop_requested");
  release1();

  let settled1 = await refreshS2RunStatusReadOnly(qc, { spaceId: "sp-live", runId: run1, source: "stop_run" });
  for (let i = 0; i < 20 && settled1.ok && settled1.run.runStatus === "running"; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
    settled1 = await refreshS2RunStatusReadOnly(qc, { spaceId: "sp-live", runId: run1, source: "stop_run" });
  }
  assert.equal(settled1.ok, true);
  if (settled1.ok) {
    assert.equal(settled1.run.runStatus, "stopped");
    assert.equal(settled1.run.hasCommittedTurn, false);
  }

  // 3. Second detached turn -> detach -> complete in background -> re-enter sees real persisted history & bootstrap recentThreads
  const abort2 = new AbortController();
  let resolveMeta2!: (m: LiveTurnStreamMeta) => void;
  const onMeta2 = new Promise<LiveTurnStreamMeta>((r) => { resolveMeta2 = r; });
  const dispatch2Promise = dispatchLiveTurn({
    prompt: "生成下周补货摘要",
    speaker: MAIN_BRAIN_PERSONA,
    spaceId: "sp-live",
    spaces: boot.spaces,
    bots: [],
    bootstrap: boot,
    authSession: boot.session,
    streamKey: "pending-live-2",
    signal: abort2.signal,
    onMeta: (m) => {
      resolveMeta2(m);
    },
  });
  const [, meta2] = await Promise.all([onEntered2, onMeta2]);
  assert.ok(meta2.detached && meta2.conversationId && meta2.runId);
  const conv2 = meta2.conversationId!;
  const run2 = meta2.runId!;

  abort2.abort();
  const res2 = await dispatch2Promise;
  assert.equal(res2.ok, false);
  if (!res2.ok) assert.equal(res2.detached, true);

  // Release background model so it finishes while user is away
  release2();
  let settled2 = await refreshS2RunStatusReadOnly(qc, { spaceId: "sp-live", runId: run2, source: "focus" });
  for (let i = 0; i < 20 && settled2.ok && settled2.run.runStatus === "running"; i += 1) {
    await new Promise((r) => setTimeout(r, 25));
    settled2 = await refreshS2RunStatusReadOnly(qc, { spaceId: "sp-live", runId: run2, source: "focus" });
  }
  assert.equal(settled2.ok, true);
  if (settled2.ok) {
    assert.equal(settled2.run.runStatus, "completed");
    assert.equal(settled2.run.hasCommittedTurn, true);
  }

  const sidebarEntry2 = upsertPendingDetachedThreadEntry([], {
    id: `space:sp-live:${conv2}`,
    spaceId: "sp-live",
    conversationId: conv2,
    promptText: "生成下周补货摘要",
    speaker: MAIN_BRAIN_PERSONA,
  })[0]!;
  const reentered2 = await loadPersistedThreadWithRuns(sidebarEntry2, [], {
    queryClient: qc,
    spaces: boot.spaces,
    session: boot.session,
    source: "reentry",
  });
  assert.equal(reentered2.turns.length, 2, "completed background turn commits real user+agent history");
  assert.equal(reentered2.turns[1]?.role === "agent" && reentered2.turns[1].content.kind === "answer" ? reentered2.turns[1].content.text : "", "真实后台已完成汇总");
  assert.equal(
    resolveActiveDetachedRun({ queryClient: qc, spaceId: "sp-live", conversationId: conv2, threadRuns: reentered2.runs, turns: reentered2.turns }),
    null,
  );

  // Real bootstrap now lists conv2 in recentThreads
  const bootAfter = (await silanClient.getWorkspaceBootstrap({ includeArchived: true, includeFiles: false })).data;
  assert.equal(
    bootAfter.recentThreads.some((th) => th.conversationId === conv2),
    true,
    "completed detached conversation appears in real bootstrap.recentThreads",
  );
});

test("A3-2b Web-8: audit #1 (A2-safe in-place card preservation) & audit #2 (shared attemptCount freshness in s2RunStore + useS2Decision)", (t) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.after(() => qc.clear());

  // --- Audit #1: mergeSyncedThreadTurns preserves handled card anchor & chain, NEVER resurrects undecided/stale/410 buttons ---
  const makeAgent = (overrides: Partial<Extract<ConversationTurn, { role: "agent" }>> = {}): Extract<ConversationTurn, { role: "agent" }> => ({
    id: "turn-1",
    role: "agent",
    speaker: "Silan",
    turnSpaceId: "sp-1",
    liveMode: "model",
    isRole: false,
    content: { kind: "answer", text: "等待确认" },
    citations: [],
    l1Count: 0,
    createdAtMs: 1000,
    ...overrides,
  });

  const livePaused = makeAgent({
    suspendedFiberId: "fib-1",
    batchIds: ["batch-1"],
    executedHarness: "s2",
    s2Trace: { harness: "s2", steps: 2, toolCalls: [], suspendedFiberId: "fib-1", batchIds: ["batch-1"] } as unknown as Extract<ConversationTurn, { role: "agent" }>["s2Trace"],
  });
  const serverResumed = makeAgent({
    content: { kind: "answer", text: "已确认并后台继续" },
    suspendedFiberId: undefined,
    batchIds: undefined,
  });

  // 1a. A2 guard: undecided fiber (no s2Decision in cache) whose recovery disappeared on server MUST clear card/buttons!
  const clearedUndecided = mergeSyncedThreadTurns([livePaused], [serverResumed], [], { queryClient: qc, spaceId: "sp-1" });
  assert.ok(clearedUndecided);
  const undecidedTurn = clearedUndecided[0]!;
  assert.equal(undecidedTurn.role, "agent");
  if (undecidedTurn.role === "agent") {
    assert.equal(undecidedTurn.suspendedFiberId, undefined, "undecided stale fiber must NOT resurrect");
    assert.equal(undecidedTurn.batchIds, undefined, "undecided stale batchIds must NOT resurrect");
    assert.equal(undecidedTurn.s2Trace, undefined, "stale fiber trace must NOT resurrect");
    assert.equal(undecidedTurn.executedHarness, "s2", "read-only harness badge is safe");
  }

  // 1b. A2 guard: 410/stale error with shouldClearStaleDisplay MUST clear card/buttons!
  qc.setQueryData(s2DecisionQueryKey("sp-1", "fib-1"), {
    spaceId: "sp-1", fiberId: "fib-1", batchId: "batch-1", phase: "error", pendingAction: null,
    requestedContinueRun: true, legacyFallback: false, outcome: null, nextTrace: null, receipt: null,
    error: { kind: "shredded", httpStatus: 410, code: "CompartmentShredded", detail: "Gone", toast: "", notice: "", wakeRejected: null, shouldRefresh: false, shouldDisableDecision: true, shouldClearStaleDisplay: true },
    updatedAtMs: 1100,
  });
  const clearedShredded = mergeSyncedThreadTurns([livePaused], [serverResumed], [], { queryClient: qc, spaceId: "sp-1" });
  assert.ok(clearedShredded && clearedShredded[0]?.role === "agent");
  if (clearedShredded?.[0]?.role === "agent") {
    assert.equal(clearedShredded[0].suspendedFiberId, undefined);
    assert.equal(clearedShredded[0].batchIds, undefined);
  }

  // 1c. Handled settled decision in THIS session: server omits recovery -> preserve anchor so card/receipt/undo/revoke & final reply chain stay intact!
  qc.setQueryData(s2DecisionQueryKey("sp-1", "fib-1"), {
    spaceId: "sp-1", fiberId: "fib-1", batchId: "batch-1", phase: "settled", pendingAction: null,
    requestedContinueRun: true, legacyFallback: false, outcome: null, nextTrace: null, error: null,
    receipt: {
      action: { kind: "committed", label: "已执行", shortLabel: "已执行", detail: "", batchId: "batch-1", nextBatchStatus: "committed", wakeRejected: null },
      grant: { kind: "none", label: "", shortLabel: "", detail: "", grantId: null },
      continuation: { kind: "reply_received", label: "已完成", shortLabel: "已完成", detail: "", replyText: "最终权威回复", nextBatchIds: [], nextSuspendedFiberId: null },
    },
    updatedAtMs: 1200,
  });
  const preservedSettled = mergeSyncedThreadTurns([livePaused], [serverResumed], [], { queryClient: qc, spaceId: "sp-1" });
  assert.ok(preservedSettled);
  const settledTurn = reconcileTurnsWithS2Decisions(qc, preservedSettled)[0]!;
  assert.equal(settledTurn.role, "agent");
  if (settledTurn.role === "agent") {
    assert.equal(settledTurn.suspendedFiberId, "fib-1");
    assert.deepEqual(settledTurn.batchIds, ["batch-1"]);
    assert.equal(settledTurn.executedHarness, "s2");
    assert.deepEqual(settledTurn.content, { kind: "answer", text: "最终权威回复" });
  }

  // 1d. Follow-up chain: fib-1 settled -> suspended_again(fib-2) keeps fib-1 anchor when server returns recovery=fib-2; unrelated fib-9 replaces anchor!
  qc.setQueryData(s2DecisionQueryKey("sp-1", "fib-1"), {
    spaceId: "sp-1", fiberId: "fib-1", batchId: "batch-1", phase: "settled", pendingAction: null,
    requestedContinueRun: true, legacyFallback: false, outcome: null, nextTrace: null, error: null,
    receipt: {
      action: { kind: "committed", label: "已执行", shortLabel: "已执行", detail: "", batchId: "batch-1", nextBatchStatus: "committed", wakeRejected: null },
      grant: { kind: "none", label: "", shortLabel: "", detail: "", grantId: null },
      continuation: { kind: "suspended_again", label: "再次暂停", shortLabel: "再次暂停", detail: "", replyText: null, nextBatchIds: ["batch-2"], nextSuspendedFiberId: "fib-2" },
    },
    updatedAtMs: 1300,
  });
  const serverFib2 = makeAgent({ suspendedFiberId: "fib-2", batchIds: ["batch-2"] });
  const mergedChain = mergeSyncedThreadTurns([livePaused], [serverFib2], [], { queryClient: qc, spaceId: "sp-1" });
  assert.equal(mergedChain, null, "keeping fib-1 anchor with identical text produces zero redundant churn");
  const serverFib9 = makeAgent({ suspendedFiberId: "fib-9", batchIds: ["batch-9"] });
  const mergedUnrelated = mergeSyncedThreadTurns([livePaused], [serverFib9], [], { queryClient: qc, spaceId: "sp-1" });
  assert.ok(mergedUnrelated && mergedUnrelated[0]?.role === "agent");
  if (mergedUnrelated?.[0]?.role === "agent") {
    assert.equal(mergedUnrelated[0].suspendedFiberId, "fib-9");
    assert.deepEqual(mergedUnrelated[0].batchIds, ["batch-9"]);
  }

  // --- Audit #2: attemptCount preserved & shared freshness rejects out-of-order older attempt with same earliestAttempt.startedAtMs ---
  assert.equal(parseDetachedRunStatusView({ ...makeRunView(), attemptCount: 2 })?.attemptCount, 2);
  assert.equal(parseDetachedRunStatusView({ ...makeRunView(), attemptCount: 0 }), null);

  const att1Stale = makeRunView({ runId: "run_multi", attemptId: "att_1", attemptCount: 1, runStatus: "stopped", startedAtMs: 1000, endedAtMs: 1500 });
  const att2Running = makeRunView({ runId: "run_multi", attemptId: "att_2", attemptCount: 2, runStatus: "running", startedAtMs: 1000, endedAtMs: null });
  const att2Completed = makeRunView({ runId: "run_multi", attemptId: "att_2", attemptCount: 2, runStatus: "completed", hasCommittedTurn: true, replyText: "二轮完成", startedAtMs: 1000, endedAtMs: 2500 });

  assert.equal(isIncomingDetachedRunStale(att2Completed, att1Stale), true);
  assert.equal(isIncomingDetachedRunStale(att1Stale, att2Running), false);
  assert.equal(preferFresherDetachedRun(att2Completed, att1Stale).attemptId, "att_2");
  assert.equal(preferFresherDetachedRun(att2Running, att1Stale).attemptId, "att_2");

  // Same guarantee across useS2Decision bridge (both before and after att_2 running arrives)
  ensureS2DecisionDetachedRunBridge(qc);
  const runningDetachedReceipt = describeS2ResumeReceipt(
    {
      status: "committed",
      batchId: "batch-att",
      fiberId: "fib-att",
      continuationDetached: true,
      continuationStatus: "running",
      continuationRunId: "run_multi",
      continuationAttemptId: "att_2",
    },
    { approved: true, requestedContinueRun: true },
  );
  qc.setQueryData(s2DecisionQueryKey("sp-1", "fib-att"), {
    spaceId: "sp-1", fiberId: "fib-att", batchId: "batch-att", phase: "settled", pendingAction: null,
    requestedContinueRun: true, legacyFallback: false, outcome: null, nextTrace: null, error: null,
    continuationRunId: "run_multi", continuationAttemptId: "att_2", detachedRunStatus: null,
    receipt: runningDetachedReceipt,
    updatedAtMs: 1600,
  });

  // Out-of-order att_1 (attemptCount: 1) arrives BEFORE att_2 -> useS2Decision must reject it!
  publishDetachedRunStatus(qc, att1Stale, "focus");
  assert.equal(getS2DecisionState(qc, "sp-1", "fib-att")?.receipt?.continuation.kind, "running_detached");

  // att_2 running arrives, then out-of-order att_1 arrives -> rejected by BOTH store & useS2Decision!
  publishDetachedRunStatus(qc, att2Running, "ws");
  publishDetachedRunStatus(qc, att1Stale, "focus");
  assert.equal(getCachedS2RunStatus(qc, "sp-1", "run_multi")?.attemptId, "att_2");
  assert.equal(getS2DecisionState(qc, "sp-1", "fib-att")?.detachedRunStatus?.attemptId, "att_2");

  // att_2 completed arrives, then out-of-order att_1 arrives -> stays completed!
  publishDetachedRunStatus(qc, att2Completed, "ws");
  publishDetachedRunStatus(qc, att1Stale, "focus");
  assert.equal(getCachedS2RunStatus(qc, "sp-1", "run_multi")?.runStatus, "completed");
  assert.equal(getS2DecisionState(qc, "sp-1", "fib-att")?.receipt?.continuation.kind, "reply_received");
});

test("A3-2b Web-9: P0 #2 (C3/C2 re-entry via includeRunStatus + GET /fibers only) & P1 #3 (executed batch read-only re-entry without resurrecting confirm buttons)", async (t) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.after(() => qc.clear());

  const boot = makeBootstrap({ detachedRunsEnabled: true });
  qc.setQueryData(queryKeys.workspaceBootstrap, boot);
  const digest = "a".repeat(64);
  const fp = "b".repeat(64);

  const makeAgent = (id: string, overrides: Partial<Extract<ConversationTurn, { role: "agent" }>> = {}): Extract<ConversationTurn, { role: "agent" }> => ({
    id,
    role: "agent",
    speaker: "Silan",
    turnSpaceId: "sp-1",
    liveMode: "model",
    isRole: false,
    content: { kind: "answer", text: "正文" },
    citations: [],
    l1Count: 0,
    createdAtMs: 1000,
    ...overrides,
  });

  // 1. P0 #2: ONLY latest suspended request_confirmation matching (spaceId, conversationId, turnId) gets reentryGrantFiberId
  const c3Run = makeRunView({
    runId: "run_c3", attemptId: "att_c3", attemptCount: 1, spaceId: "sp-1", conversationId: "conv-1", turnId: "t-c3",
    runStatus: "suspended", suspendedFiberId: "fib-c3", batches: [],
    tools: [{ toolName: "request_confirmation", status: "suspended" }],
  });
  const mcpRun = makeRunView({
    runId: "run_mcp", attemptId: "att_mcp", attemptCount: 1, spaceId: "sp-1", conversationId: "conv-1", turnId: "t-mcp",
    runStatus: "suspended", suspendedFiberId: "fib-mcp", batches: [],
    tools: [{ toolName: "mcp_send_mail", status: "suspended" }],
  });
  const settledOld = makeRunView({
    runId: "run_old", attemptId: "att_1", attemptCount: 1, spaceId: "sp-1", conversationId: "conv-1", turnId: "t-settled",
    runStatus: "suspended", suspendedFiberId: "fib-old", batches: [],
    tools: [{ toolName: "request_confirmation", status: "suspended" }],
  });
  const settledNew = makeRunView({
    runId: "run_old", attemptId: "att_2", attemptCount: 2, spaceId: "sp-1", conversationId: "conv-1", turnId: "t-settled",
    runStatus: "completed", suspendedFiberId: null, batches: [], hasCommittedTurn: true,
    tools: [{ toolName: "request_confirmation", status: "ok" }],
  });
  const batchRun = makeRunView({
    runId: "run_b", attemptId: "att_b", attemptCount: 1, spaceId: "sp-1", conversationId: "conv-1", turnId: "t-batch",
    runStatus: "completed", suspendedFiberId: null, hasCommittedTurn: true,
    batches: [
      { batchId: "b-commit", status: "committed", summary: "已提交", fiberId: null, filesCount: 1, notesCount: 0, undoable: true, conflictPaths: [], ambiguousEffectIds: [] },
      { batchId: "b-undone", status: "undone", summary: "已撤回", fiberId: null, filesCount: 1, notesCount: 0, undoable: false, conflictPaths: [], ambiguousEffectIds: [] },
      { batchId: "b-staged", status: "staged", summary: "待确认", fiberId: "fib-s", filesCount: 1, notesCount: 0, undoable: false, conflictPaths: [], ambiguousEffectIds: [] },
      { batchId: "b-ambig", status: "ambiguous", summary: "未知", fiberId: null, filesCount: 1, notesCount: 0, undoable: false, conflictPaths: [], ambiguousEffectIds: [] },
      { batchId: "b-dirty", status: "committed", summary: "含未知效应", fiberId: null, filesCount: 1, notesCount: 0, undoable: false, conflictPaths: [], ambiguousEffectIds: ["eff-unk"] },
    ],
  });

  const baseTurns: ConversationTurn[] = [
    makeAgent("t-c3"),
    makeAgent("t-mcp"),
    makeAgent("t-settled"),
    makeAgent("t-batch"),
    makeAgent("t-bot", { isRole: true, speakerBotId: "bot-1" }),
  ];

  // When allowRuns is false (A2 default), ZERO hints are attached
  const offTurns = attachDetachedRunReentryHints(baseTurns, [c3Run, batchRun], { spaceId: "sp-1", conversationId: "conv-1", allowRuns: false });
  assert.equal(offTurns[0]?.role === "agent" ? offTurns[0].reentryGrantFiberId : undefined, undefined);
  assert.equal(offTurns[3]?.role === "agent" ? offTurns[3].reentryBatchIds : undefined, undefined);

  // When allowRuns is true: strict matching & filtering
  const hydrated = attachDetachedRunReentryHints(
    baseTurns,
    [c3Run, mcpRun, settledOld, settledNew, batchRun, makeRunView({ ...c3Run, turnId: "t-bot", runId: "run_bot" })],
    { spaceId: "sp-1", conversationId: "conv-1", allowRuns: true },
  );
  const tC3 = hydrated[0] as Extract<ConversationTurn, { role: "agent" }>;
  const tMcp = hydrated[1] as Extract<ConversationTurn, { role: "agent" }>;
  const tSettled = hydrated[2] as Extract<ConversationTurn, { role: "agent" }>;
  const tBatch = hydrated[3] as Extract<ConversationTurn, { role: "agent" }>;
  const tBot = hydrated[4] as Extract<ConversationTurn, { role: "agent" }>;

  assert.equal(tC3.reentryGrantFiberId, "fib-c3");
  assert.equal(tC3.suspendedFiberId, undefined, "must not mount S2ExecutionTimeline via A2 suspendedFiberId");
  assert.equal(tMcp.reentryGrantFiberId, undefined, "MCP suspended tool must never open grant confirmation");
  assert.equal(tSettled.reentryGrantFiberId, undefined, "newer completed attemptCount supersedes older suspended attempt");
  assert.deepEqual(tBatch.reentryBatchIds, ["b-commit", "b-undone"], "only real committed/undone unambiguous batches restored");
  assert.equal(tBot.reentryGrantFiberId, undefined, "bot turns never get personal reentry hints");

  const renderAttachment = (turn: Extract<ConversationTurn, { role: "agent" }>) =>
    renderToStaticMarkup(React.createElement(QueryClientProvider, { client: qc }, React.createElement(S2TurnAttachment, { turn })));

  // 2. Render C3 re-entry with valid server GET /fibers payload -> renders C3 card, ZERO timeline bypass
  const validC3Fiber: S2FiberReadSummary = {
    fiberId: "fib-c3", spaceId: "sp-1", kind: "confirmation", status: "suspended", batchId: null,
    summary: "收回 /tmp/winter 目录持续托付权限", unifiedDiffs: [], authorityEpoch: 1, mandateFingerprint: fp,
    hasResumeSnapshot: true, explicitOnceEligible: true, targetMountRoot: "/tmp/winter", conversationId: "conv-1", turnId: "t-c3",
    grantRevokeProposal: {
      spaceId: "sp-1", ownerActorId: "human:owner", actorScope: "silan:brain",
      actionClass: "s2.files_patch_batch", effectClass: "reversible",
      grantId: "wgr-1", expectedGrantVersion: 1, canonicalMountRoot: "/tmp/winter",
      term: { kind: "until_revoked" }, authorityEpoch: 1, mandateFingerprint: fp, proposalDigestSha256: digest,
    },
    createdAtMs: 1000, updatedAtMs: 1000,
  };
  qc.setQueryData(s2FiberQueryKey("sp-1", "fib-c3"), validC3Fiber);
  const c3Html = renderAttachment(tC3);
  assert.match(c3Html, /data-a3-card-mode="c3_revoke"/);
  assert.match(c3Html, /确认收回权限/);
  assert.doesNotMatch(c3Html, /暂停 \/ 插话/);

  // Ordinary request_confirmation (no C2/C3 proposal) -> renders NO card/buttons (zero leaked general confirmation!)
  qc.setQueryData(s2FiberQueryKey("sp-1", "fib-c3"), { ...validC3Fiber, grantRevokeProposal: undefined });
  assert.equal(renderAttachment(tC3), '<div class="flex flex-col gap-2"></div>');

  // Already resumed/stale fiber without local decisionState -> renders NO card/buttons (reentryOnly fail-closed!)
  qc.setQueryData(s2FiberQueryKey("sp-1", "fib-c3"), { ...validC3Fiber, status: "resumed" });
  assert.equal(renderAttachment(tC3), '<div class="flex flex-col gap-2"></div>');

  // 3. Render P1 #3 executed batch re-entry -> shows grant-hit committed card with Undo & Revoke, ZERO confirm buttons
  const makeManifest = (overrides: Partial<BatchCoEditManifest>): BatchCoEditManifest => ({
    manifestVersion: 1, batchId: "b-commit", spaceId: "sp-1", compartmentId: "cmp-1",
    summary: "已按持续托付更新稿件", fiberId: null, fiberGeneration: 1, programHash: "p",
    actorScope: "silan:brain", noteAuthor: "silan", actorId: "human:owner",
    botId: null, botCompartmentId: null, targetScope: "/tmp/winter", manifestDigestSha256: digest,
    authorityEpoch: 1, mandateFingerprint: fp, trustCellEligible: false, trustCellId: null,
    authorizationMode: "explicit_default_b", explicitOnceEligible: true, grantId: "wgr-1",
    status: "committed",
    files: [{ path: "a.md", canonicalPath: "/tmp/winter/a.md", preassignedEffectId: "eff-1", expectedPreState: { existed: true, sha256: "h1" }, newContent: "ok", createParents: false, unifiedDiff: "@@ -1 +1 @@\n-旧\n+新", bytesChanged: 4, commitState: "committed" }],
    notes: [], priorNoteSnapshots: [], notesRestored: false, ambiguousEffectIds: [], conflictPaths: [],
    ownership: { ownerSpaceId: "sp-1", ownerBotId: null, runId: "run_b" },
    createdAtMs: 1000, updatedAtMs: 2000,
    ...overrides,
  });

  qc.setQueryData(workspaceGrantsQueryKey("sp-1"), {
    spaceId: "sp-1", authorizationMode: "explicit_default_b",
    grants: [{
      id: "wgr-1", spaceId: "sp-1", compartmentId: "cmp-1", ownerActorId: "human:owner",
      actorScope: "silan:brain", actionClass: "s2.files_patch_batch", effectClass: "reversible",
      canonicalMountRoot: "/tmp/winter", term: { kind: "until_revoked" }, status: "active",
      grantVersion: 1, authorityEpoch: 1, mandateFingerprint: fp, createdAtMs: 900, updatedAtMs: 900,
      revokedAtMs: null, revokedReason: null, sourceFiberId: "fib-1", sourceBatchId: "b-1",
    }],
  });
  qc.setQueryData(queryKeys.s2Batch("sp-1", "b-commit"), makeManifest({ batchId: "b-commit", status: "committed" }));
  qc.setQueryData(queryKeys.s2Batch("sp-1", "b-undone"), makeManifest({ batchId: "b-undone", status: "undone", summary: "已撤回的稿件批次" }));

  const batchHtml = renderAttachment(tBatch);
  assert.match(batchHtml, /已保存 · 持续托付/);
  assert.match(batchHtml, /撤回改动/);
  assert.match(batchHtml, /收回目录权限/);
  assert.match(batchHtml, /已撤回的稿件批次/);
  assert.doesNotMatch(batchHtml, /批准并执行|只做这一次|确认托付并继续|暂停 \/ 插话/);

  // Defense-in-depth: if real GET /batches ever returns staged or ambiguous for a reentryBatchId -> MUST NOT render confirm buttons!
  qc.setQueryData(queryKeys.s2Batch("sp-1", "b-commit"), makeManifest({ batchId: "b-commit", status: "staged", fiberId: "fib-sneaky" }));
  qc.setQueryData(queryKeys.s2Batch("sp-1", "b-undone"), makeManifest({ batchId: "b-undone", status: "committed", ambiguousEffectIds: ["eff-unk"] }));
  assert.equal(renderAttachment(tBatch), '<div class="flex flex-col gap-2"></div>');
});

test("A3-2b Web-10: closing audit #1 (stale/settled/fetching fiber fail-closed + WS s2Fiber invalidation + multi-hop attemptCount) & #2 (inFlightSync trailing refresh + self-loop & space-switch guard)", async (t) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.after(() => qc.clear());

  const bootstrap = makeBootstrap({ serverEnabled: true });
  const fp = "a".repeat(64);
  const digest = "b".repeat(64);
  qc.setQueryData(queryKeys.workspaceBootstrap, bootstrap);

  // --- #1a: WS invalidation map covers s2.*, batch_coedit.*, shred/delete, contract/mandate for s2Fiber ---
  for (const type of ["s2.fiber_resumed", "batch_coedit.committed", "compartment.shredded", "space.deleted", "contract.changed", "mandate.updated"] as const) {
    const keys = getV05DomainInvalidationKeys({ cursor: 1, type, spaceId: "sp-1", authorityEpoch: 1, timestampMs: 1000, payload: {} });
    assert.ok(
      keys.some((k) => k[0] === "s2Fiber" && k[1] === "sp-1"),
      `WS event ${type} must invalidate ["s2Fiber", "sp-1"]`,
    );
  }
  assert.equal(s2FiberQueryOptions("sp-1", "fib-1", { enabled: false }).staleTime, 0, "s2Fiber must revalidate on re-entry");

  // --- #1b: S2ExecutionTimeline disables interjection on stale/settled/invalidated/404-missing/fetching/C3-stale fibers, keeps ordinary suspended & legacy 501 ---
  const baseFiber: S2FiberReadSummary = {
    fiberId: "fib-ord", spaceId: "sp-1", kind: "confirmation", status: "suspended", batchId: null,
    summary: "普通确认", unifiedDiffs: [], authorityEpoch: 1, mandateFingerprint: fp,
    hasResumeSnapshot: true, explicitOnceEligible: true, targetMountRoot: "/tmp/winter", conversationId: "conv-1", turnId: "t-1",
    createdAtMs: 1000, updatedAtMs: 1000,
  };
  const renderTl = (fiberId: string) =>
    renderToStaticMarkup(
      React.createElement(QueryClientProvider, { client: qc }, React.createElement(S2ExecutionTimeline, { spaceId: "sp-1", suspendedFiberId: fiberId, conversationInline: true })),
    );

  qc.setQueryData(s2FiberQueryKey("sp-1", "fib-ord"), baseFiber);
  assert.match(renderTl("fib-ord"), /暂停 \/ 插话/, "fresh ordinary suspended fiber keeps interjection");

  // WS s2.fiber_resumed invalidates s2Fiber -> immediately disables interjection even before refetch finishes
  applyDaemonEventToQueryClient(qc, { cursor: 2, type: "s2.fiber_resumed", spaceId: "sp-1", authorityEpoch: 1, timestampMs: 1001, payload: { fiberId: "fib-ord" } });
  assert.equal(qc.getQueryState(s2FiberQueryKey("sp-1", "fib-ord"))?.isInvalidated, true);
  assert.doesNotMatch(renderTl("fib-ord"), /暂停 \/ 插话/, "invalidated s2Fiber must not keep interjection active");

  // Stale / resumed / rejected fibers disable interjection and show honest copy
  for (const status of ["stale", "resumed", "rejected"] as const) {
    qc.setQueryData(s2FiberQueryKey("sp-1", `fib-${status}`), { ...baseFiber, fiberId: `fib-${status}`, status });
    const html = renderTl(`fib-${status}`);
    assert.doesNotMatch(html, /暂停 \/ 插话/, `${status} fiber must disable interjection`);
    assert.match(html, status === "stale" ? /已过期或失效/ : /已在其他位置处理/);
  }

  // C3 fiber turning stale must NEVER hand ownership back to Timeline
  const staleC3: S2FiberReadSummary = {
    ...baseFiber, fiberId: "fib-c3-stale", status: "stale",
    grantRevokeProposal: {
      spaceId: "sp-1", ownerActorId: "human:owner", actorScope: "silan:brain",
      actionClass: "s2.files_patch_batch", effectClass: "reversible",
      grantId: "wgr-1", expectedGrantVersion: 1, canonicalMountRoot: "/tmp/winter",
      term: { kind: "until_revoked" }, authorityEpoch: 1, mandateFingerprint: fp, proposalDigestSha256: digest,
    },
  };
  qc.setQueryData(s2FiberQueryKey("sp-1", "fib-c3-stale"), staleC3);
  assert.doesNotMatch(renderTl("fib-c3-stale"), /暂停 \/ 插话/);

  // Real 404 SuspendedFiberNotFound disables interjection; legacy 501 degrades cleanly
  await qc.fetchQuery(s2FiberQueryOptions("sp-1", "fib-404", {
    enabled: true,
    requester: { async request() { throw new SilanApiError(404, "SuspendedFiberNotFound", "SuspendedFiberNotFound: 'fib-404'"); } },
  })).catch(() => {});
  assert.doesNotMatch(renderTl("fib-404"), /暂停 \/ 插话/);
  await qc.fetchQuery(s2FiberQueryOptions("sp-1", "fib-leg501", {
    enabled: true,
    requester: { async request() { throw new SilanApiError(501, "HTTP_501", "Not supported"); } },
  })).catch(() => {});
  assert.match(renderTl("fib-leg501"), /暂停 \/ 插话/, "legacy daemon 501 keeps ordinary confirmation working");

  // --- #1c: submitS2Decision blocks stale/resumed/revalidating/invalidated fibers with ZERO POSTs ---
  let postCount = 0;
  const staleSubRes = await submitS2Decision(qc, {
    spaceId: "sp-1", fiberId: "fib-stale", approved: true, continueRun: true,
    requester: { async request<T>(): Promise<T> { postCount += 1; return {} as T; } },
  });
  assert.equal(postCount, 0, "stale fiber must fire 0 POST /resume");
  assert.equal(staleSubRes.error?.code, "FiberStale");
  assert.equal(staleSubRes.error?.shouldDisableDecision, true);

  // Invalidated fiber revalidates via GET /fibers and blocks if server says resumed
  let getFiberCalls = 0;
  qc.setQueryData(s2FiberQueryKey("sp-1", "fib-reval"), { ...baseFiber, fiberId: "fib-reval", status: "suspended" });
  applyDaemonEventToQueryClient(qc, { cursor: 3, type: "s2.fiber_resumed", spaceId: "sp-1", authorityEpoch: 1, timestampMs: 1002, payload: { fiberId: "fib-reval" } });
  const revalRes = await submitS2Decision(qc, {
    spaceId: "sp-1", fiberId: "fib-reval", approved: true, continueRun: true,
    requester: {
      async request<T>(method: string): Promise<T> {
        if (method === "GET") { getFiberCalls += 1; return { fiber: { ...baseFiber, fiberId: "fib-reval", status: "resumed" } } as T; }
        postCount += 1;
        return {} as T;
      },
    },
  });
  assert.equal(getFiberCalls, 1);
  assert.equal(postCount, 0, "revalidated resumed fiber must fire 0 POST /resume");
  assert.equal(revalRes.error?.code, "FiberAlreadySettled");

  // Actively fetching s2Fiber disables Timeline interjection AND blocks submitS2Decision with FiberRevalidating (0 POSTs)
  let releaseFetchingFiber!: () => void;
  qc.setQueryData(s2FiberQueryKey("sp-1", "fib-fetching"), { ...baseFiber, fiberId: "fib-fetching", status: "suspended" });
  const fetchingPromise = qc.fetchQuery(s2FiberQueryOptions("sp-1", "fib-fetching", {
    enabled: true,
    requester: {
      async request<T>(): Promise<T> {
        await new Promise<void>((r) => { releaseFetchingFiber = r; });
        return { fiber: { ...baseFiber, fiberId: "fib-fetching", status: "resumed" } } as T;
      },
    },
  }));
  assert.equal(qc.getQueryState(s2FiberQueryKey("sp-1", "fib-fetching"))?.fetchStatus, "fetching");
  assert.doesNotMatch(renderTl("fib-fetching"), /暂停 \/ 插话/, "fetching s2Fiber must disable Timeline interjection");
  const fetchingSubmitRes = await submitS2Decision(qc, {
    spaceId: "sp-1", fiberId: "fib-fetching", approved: true, continueRun: true,
    requester: { async request<T>(): Promise<T> { postCount += 1; return {} as T; } },
  });
  assert.equal(postCount, 0, "fetching s2Fiber must fire 0 POST /resume");
  assert.equal(fetchingSubmitRes.error?.code, "FiberRevalidating");
  assert.equal(fetchingSubmitRes.error?.shouldDisableDecision, false);
  releaseFetchingFiber();
  await fetchingPromise;
  assert.doesNotMatch(renderTl("fib-fetching"), /暂停 \/ 插话/, "resolved resumed fiber keeps interjection disabled");

  // --- #1d: multi-hop attemptCount (att_2 -> att_3) & mapPersistedDetachedRuns preferFresherDetachedRun ---
  ensureS2DecisionDetachedRunBridge(qc);
  const att2Prev = makeRunView({
    runId: "run-mh", attemptId: "att_2", attemptCount: 2, spaceId: "sp-1", conversationId: "conv-1", turnId: "t-mh",
    attemptStatus: "suspended", runStatus: "suspended", suspendedFiberId: "fib-mh-2", hasCommittedTurn: true,
    startedAtMs: 5000, endedAtMs: 5000,
  });
  publishDetachedRunStatus(qc, att2Prev, "reentry");
  const mhRes = await submitS2Decision(qc, {
    spaceId: "sp-1", fiberId: "fib-mh-2", approved: true, continueRun: true, detachedRunsClientEnabled: true,
    requester: {
      async request<T>(): Promise<T> {
        return {
          status: "confirmed", fiberId: "fib-mh-2", batchId: null,
          continuationDetached: true, continuationStatus: "running",
          continuationRunId: "run-mh", continuationAttemptId: "att_3",
        } as T;
      },
    },
  });
  assert.equal(mhRes.state?.priorAttemptId, "att_2");
  assert.equal(mhRes.state?.priorAttemptCount, 2);
  // Out-of-order att_2 (attemptCount: 2, NOT <= 1!) must NOT overwrite running att_3!
  publishDetachedRunStatus(qc, { ...att2Prev, attemptStatus: "failed", runStatus: "failed_clean", suspendedFiberId: null, endedAtMs: 5100 }, "ws");
  assert.equal(getS2DecisionState(qc, "sp-1", "fib-mh-2")?.receipt?.continuation.kind, "running_detached");
  // Real att_3 terminal reconciles cleanly
  publishDetachedRunStatus(
    qc,
    { ...att2Prev, attemptId: "att_3", attemptCount: 3, attemptStatus: "completed", runStatus: "completed", suspendedFiberId: null, endedAtMs: 5200, replyText: "多跳续跑已完成" },
    "ws",
  );
  assert.equal(getS2DecisionState(qc, "sp-1", "fib-mh-2")?.receipt?.continuation.kind, "reply_received");

  const dedupedRuns = mapPersistedDetachedRuns(
    [
      { ...att2Prev, attemptId: "att_2", attemptCount: 2, attemptStatus: "completed", runStatus: "completed", startedAtMs: 5000 },
      { ...att2Prev, attemptId: "att_1", attemptCount: 1, attemptStatus: "suspended", runStatus: "suspended", startedAtMs: 5000 },
    ],
    { spaceId: "sp-1", conversationId: "conv-1", allowRuns: true },
  );
  assert.equal(dedupedRuns.length, 1);
  assert.equal(dedupedRuns[0]!.attemptId, "att_2", "mapPersistedDetachedRuns must prefer fresher attemptCount over same startedAtMs");

  // --- #1e: still_staged is NOT a handled anchor; reentryGrantFiberId-only strips prev.s2Trace.suspendedFiberId; fresh settled s2Fiber suppresses reentryGrantFiberId ---
  const stillStagedReceipt = describeS2ResumeReceipt({ status: "suspended", fiberId: "fib-ss", batchId: "b-ss" }, { approved: true, requestedContinueRun: true });
  assert.equal(stillStagedReceipt.action.kind, "still_staged");
  qc.setQueryData(s2DecisionQueryKey("sp-1", "fib-ss"), {
    spaceId: "sp-1", fiberId: "fib-ss", batchId: "b-ss", phase: "settled", pendingAction: null,
    requestedContinueRun: true, legacyFallback: false, outcome: null, nextTrace: null, receipt: stillStagedReceipt, error: null, updatedAtMs: 1000,
  });
  const prevSs: ConversationTurn[] = [{
    id: "t-ss", role: "agent", speaker: "Silan", speakerBotId: null, turnSpaceId: "sp-1", isRole: false,
    content: { kind: "answer", text: "草稿" }, citations: [], l1Count: 0, suspendedFiberId: "fib-ss", batchIds: ["b-ss"],
  }];
  const loadedCleared: ConversationTurn[] = [{
    id: "t-ss", role: "agent", speaker: "Silan", speakerBotId: null, turnSpaceId: "sp-1", isRole: false,
    content: { kind: "answer", text: "草稿" }, citations: [], l1Count: 0,
  }];
  const mergedSs = mergeSyncedThreadTurns(prevSs, loadedCleared, [], { queryClient: qc, spaceId: "sp-1" });
  assert.ok(mergedSs);
  assert.equal(mergedSs[0]!.role === "agent" ? mergedSs[0]!.suspendedFiberId : null, undefined, "still_staged must never resurrect cleared card anchor");

  const prevTraceTurn: ConversationTurn[] = [{
    id: "t-re", role: "agent", speaker: "Silan", speakerBotId: null, turnSpaceId: "sp-1", isRole: false,
    content: { kind: "answer", text: "请确认" }, citations: [], l1Count: 0,
    suspendedFiberId: "fib-re",
    s2Trace: {
      runId: "r-re", stepsExecuted: 1, modelCalls: 1, compactionsTriggered: 0, compactedResultCount: 0,
      suspendedFiberId: "fib-re", batchIds: [], toolCalls: [], pcTaint: "L_public", remainingFuel: 5,
    },
  }];
  const loadedReentryOnly: ConversationTurn[] = [{
    id: "t-re", role: "agent", speaker: "Silan", speakerBotId: null, turnSpaceId: "sp-1", isRole: false,
    content: { kind: "answer", text: "请确认" }, citations: [], l1Count: 0, reentryGrantFiberId: "fib-re",
  }];
  const mergedRe = mergeSyncedThreadTurns(prevTraceTurn, loadedReentryOnly, [], { queryClient: qc, spaceId: "sp-1" });
  assert.ok(mergedRe && mergedRe[0]!.role === "agent");
  assert.equal(mergedRe[0]!.suspendedFiberId, undefined);
  assert.equal(mergedRe[0]!.reentryGrantFiberId, "fib-re");
  assert.equal(mergedRe[0]!.s2Trace?.suspendedFiberId, null, "reentryGrantFiberId-only turn must clear prev.s2Trace.suspendedFiberId");

  qc.setQueryData(s2FiberQueryKey("sp-1", "fib-already-resumed"), { ...baseFiber, fiberId: "fib-already-resumed", status: "resumed" });
  const hintTurn = attachDetachedRunReentryHints(
    [{ id: "t-hint", role: "agent", speaker: "Silan", speakerBotId: null, turnSpaceId: "sp-1", isRole: false, content: { kind: "answer", text: "ok" }, citations: [], l1Count: 0 }],
    [{
      ...att2Prev, runId: "run-hint", turnId: "t-hint", runStatus: "suspended", suspendedFiberId: "fib-already-resumed",
      tools: [{ toolName: "request_confirmation", status: "suspended" }], batches: [],
    }],
    { spaceId: "sp-1", conversationId: "conv-1", allowRuns: true, queryClient: qc },
  )[0] as Extract<ConversationTurn, { role: "agent" }>;
  assert.equal(hintTurn.reentryGrantFiberId, undefined, "fresh non-suspended s2Fiber suppresses reentryGrantFiberId");

  // --- #2: inFlightSync coalescing, 1 trailing refresh on late terminal WS, zero self-loop, and post-space-switch write-back block ---
  const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.after(() => qc2.clear());
  const boot2 = makeBootstrap({ serverEnabled: true });
  boot2.spaces.push({
    ...boot2.spaces[0]!, id: "sp-2", name: "Space 2",
  });
  qc2.setQueryData(queryKeys.workspaceBootstrap, boot2);
  ensureS2DecisionDetachedRunBridge(qc2);

  // Seed active running_detached decision for run-tail / att_2
  const contReceipt = describeS2ResumeReceipt(
    {
      status: "confirmed", fiberId: "fib-tail", batchId: null,
      continuationDetached: true, continuationStatus: "running",
      continuationRunId: "run-tail", continuationAttemptId: "att_2",
    },
    { approved: true, requestedContinueRun: true },
  );
  qc2.setQueryData(s2DecisionQueryKey("sp-1", "fib-tail"), {
    spaceId: "sp-1", fiberId: "fib-tail", batchId: null, phase: "settled", pendingAction: null,
    requestedContinueRun: true, legacyFallback: false, outcome: null, nextTrace: null,
    continuationRunId: "run-tail", continuationAttemptId: "att_2", detachedRunStatus: null,
    receipt: contReceipt, error: null, updatedAtMs: 1000,
  });
  registerTrackedDetachedRun(qc2, { spaceId: "sp-1", runId: "run-tail", conversationId: "conv-1", attemptId: "att_2" });

  let ctx2 = {
    spaceId: "sp-1" as string | null,
    conversationId: "conv-1" as string | undefined,
    persona: MAIN_BRAIN_PERSONA,
    spaces: boot2.spaces,
    bots: [],
    session: boot2.session,
    inFlight: false,
    turns: [] as ConversationTurn[],
    threadRuns: [] as DetachedRunStatusView[],
    sessionGen: 1,
    historyLoadGen: 1,
    clientEnabled: true,
    serverEnabled: true,
  };
  const appliedTurns: ConversationTurn[][] = [];
  let turnsReqCount = 0;
  const deferreds: Array<() => void> = [];
  let scriptedResponses: Array<{ spaceId: string; conversationId: string; turns: unknown[]; runs: unknown[] }> = [];

  const ctrl = createDetachedThreadSyncController({
    queryClient: qc2,
    getContext: () => ctx2,
    applySyncedTurns: (next) => { ctx2 = { ...ctx2, turns: next }; appliedTurns.push(next); },
    setThreadRuns: (upd) => { ctx2 = { ...ctx2, threadRuns: typeof upd === "function" ? upd(ctx2.threadRuns) : upd }; },
    client: {
      async listSpaceTurns(spId) {
        turnsReqCount += 1;
        const idx = turnsReqCount - 1;
        await new Promise<void>((resolve) => {
          deferreds[idx] = resolve;
          if (!scriptedResponses[idx]) resolve();
        });
        return (scriptedResponses[idx] ?? { spaceId: spId, conversationId: ctx2.conversationId ?? "conv-1", turns: [], runs: [] }) as never;
      },
      async listBotTurns() { return { turns: [] } as never; },
      async request<T>(): Promise<T> { return {} as T; },
    },
  });

  // Wire QueryCache invalidation subscription just like useDetachedThreadSync to prove zero self-invalidation loop
  const unsubCache = qc2.getQueryCache().subscribe((ev) => {
    if (ev.type === "updated" && (ev as { action?: { type?: string } }).action?.type === "invalidate") {
      ctrl.handleQueryCacheInvalidation(ev.query.queryKey);
    }
  });
  t.after(() => unsubCache());

  const runRunning = makeRunView({
    runId: "run-tail", attemptId: "att_2", attemptCount: 2, spaceId: "sp-1", conversationId: "conv-1", turnId: null,
    attemptStatus: "running", runStatus: "running", suspendedFiberId: null, hasCommittedTurn: false,
    knownCostUsd: 0.005, costState: "unsettled", startedAtMs: 6000, endedAtMs: null,
  });
  const runFailed: DetachedRunStatusView = {
    ...runRunning, attemptStatus: "failed", runStatus: "failed_clean", costState: "reported", endedAtMs: 6500,
  };

  // 2a: Same-tick identical concurrent requests merge into 1 single fetch (no spurious trailing pass)
  scriptedResponses = [{ spaceId: "sp-1", conversationId: "conv-1", turns: [], runs: [runRunning] }];
  const sameTickP = Promise.all([ctrl.syncNow("focus"), ctrl.syncNow("focus")]);
  assert.equal(turnsReqCount, 1);
  deferreds[0]!();
  await sameTickP;
  assert.equal(turnsReqCount, 1, "same-tick identical requests must merge into 1 fetch");

  // 2b: Late terminal WS burst while Pass 0 is in-flight -> EXACTLY 1 trailing Pass 1, terminal state reconciled, ZERO infinite loop
  turnsReqCount = 0;
  deferreds.length = 0;
  scriptedResponses = [
    { spaceId: "sp-1", conversationId: "conv-1", turns: [], runs: [runRunning] },
    { spaceId: "sp-1", conversationId: "conv-1", turns: [], runs: [runFailed] },
  ];
  const pass0 = ctrl.syncNow("ws");
  await Promise.resolve(); // let Pass 0 begin awaiting HTTP #1
  assert.equal(turnsReqCount, 1);
  // Burst of 3 late events while Pass 0 is in-flight
  ctrl.handleWsEvent({ cursor: 10, type: "s2.fiber_resumed", spaceId: "sp-1", authorityEpoch: 1, timestampMs: 6501, payload: {} });
  ctrl.handleWsEvent({ cursor: 11, type: "runtime.turn", spaceId: "sp-1", authorityEpoch: 1, timestampMs: 6502, payload: {} });
  const lateCaller = ctrl.syncNow("ws");
  await Promise.resolve();
  deferreds[0]!(); // Pass 0 finishes with stale "running"
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(turnsReqCount, 2, "late WS burst must trigger exactly 1 trailing pass");
  deferreds[1]!(); // Pass 1 finishes with terminal "failed_clean"
  await Promise.all([pass0, lateCaller]);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(turnsReqCount, 2, "terminal reconciliation invalidations must NEVER trigger an extra pass or infinite loop");
  assert.equal(getS2DecisionState(qc2, "sp-1", "fib-tail")?.receipt?.continuation.kind, "failed", "trailing pass must deliver terminal failure to useS2Decision");
  assert.equal(ctx2.threadRuns[0]?.runStatus, "failed_clean");

  // 2c: Space switch + cancelPending() during in-flight Pass 0 cancels trailing sync, blocks stale write-back, and unblocks Space B
  turnsReqCount = 0;
  deferreds.length = 0;
  const runSp2 = makeRunView({
    runId: "run-sp2", attemptId: "att_1", attemptCount: 1, spaceId: "sp-2", conversationId: "conv-2",
    attemptStatus: "completed", runStatus: "completed", hasCommittedTurn: true, startedAtMs: 7000, endedAtMs: 7100,
  });
  scriptedResponses = [
    { spaceId: "sp-1", conversationId: "conv-1", turns: [{ id: "t-stale-sp1", userMessage: "u", assistantReply: "stale sp1", createdAtMs: 1 }], runs: [runRunning] },
    { spaceId: "sp-2", conversationId: "conv-2", turns: [{ id: "t-sp2", userMessage: "u2", assistantReply: "fresh sp2", createdAtMs: 2 }], runs: [runSp2] },
  ];
  const sp1InFlight = ctrl.syncNow("ws");
  await Promise.resolve();
  assert.equal(turnsReqCount, 1);
  // Queue a late WS for sp-1, then switch to sp-2 and cancelPending()
  ctrl.handleWsEvent({ cursor: 12, type: "s2.fiber_resumed", spaceId: "sp-1", authorityEpoch: 1, timestampMs: 7000, payload: {} });
  ctx2 = { ...ctx2, spaceId: "sp-2", conversationId: "conv-2", sessionGen: 2, historyLoadGen: 2, threadRuns: [], turns: [] };
  ctrl.cancelPending();

  // Space B syncs immediately without being blocked by Space A
  const sp2Sync = ctrl.syncNow("reentry");
  await Promise.resolve();
  assert.equal(turnsReqCount, 2);
  deferreds[1]!();
  await sp2Sync;
  assert.equal(ctx2.threadRuns.length, 1);
  assert.equal(ctx2.threadRuns[0]!.spaceId, "sp-2");
  assert.equal(ctx2.turns.some((t) => t.id === "t-sp2"), true);

  // Now resolve stale Space A response -> must NOT overwrite Space B or run any trailing pass!
  deferreds[0]!();
  await sp1InFlight;
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(turnsReqCount, 2, "cancelled Space A must not fire trailing pass");
  assert.equal(ctx2.threadRuns.every((r) => r.spaceId === "sp-2"), true, "stale Space A must never write back into Space B threadRuns");
  assert.equal(ctx2.turns.some((t) => t.id === "t-stale-sp1"), false, "stale Space A must never write back into Space B turns");
});

test("A3-2b Web-11: event-driven trailing drain never drops Phase-2 terminal WS arriving during Pass 1+, preserves dedup/self-loop guard & same-scope explicitRun inheritance", async (t) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.after(() => qc.clear());
  const boot = makeBootstrap({ serverEnabled: true });
  boot.spaces.push({ ...boot.spaces[0]!, id: "sp-2", name: "Space 2" });
  qc.setQueryData(queryKeys.workspaceBootstrap, boot);
  ensureS2DecisionDetachedRunBridge(qc);

  const seedDecision = (fiberId: string, runId: string, attemptId: string) => {
    const receipt = describeS2ResumeReceipt(
      {
        status: "confirmed", fiberId, batchId: null,
        continuationDetached: true, continuationStatus: "running",
        continuationRunId: runId, continuationAttemptId: attemptId,
      },
      { approved: true, requestedContinueRun: true },
    );
    qc.setQueryData(s2DecisionQueryKey("sp-1", fiberId), {
      spaceId: "sp-1", fiberId, batchId: null, phase: "settled", pendingAction: null,
      requestedContinueRun: true, legacyFallback: false, outcome: null, nextTrace: null,
      continuationRunId: runId, continuationAttemptId: attemptId, detachedRunStatus: null,
      receipt, error: null, updatedAtMs: 1000,
    });
    registerTrackedDetachedRun(qc, { spaceId: "sp-1", runId, conversationId: "conv-1", attemptId });
  };

  let ctx = {
    spaceId: "sp-1" as string | null,
    conversationId: "conv-1" as string | undefined,
    persona: MAIN_BRAIN_PERSONA,
    spaces: boot.spaces,
    bots: [],
    session: boot.session,
    inFlight: false,
    turns: [] as ConversationTurn[],
    threadRuns: [] as DetachedRunStatusView[],
    sessionGen: 1,
    historyLoadGen: 1,
    clientEnabled: true,
    serverEnabled: true,
  };

  let turnsReqCount = 0;
  const runStatusReqs: string[] = [];
  const gates: Array<() => void> = [];
  let scripted: Array<{ spaceId: string; conversationId: string; turns: unknown[]; runs: DetachedRunStatusView[] }> = [];

  const ctrl = createDetachedThreadSyncController({
    queryClient: qc,
    getContext: () => ctx,
    applySyncedTurns: (next) => { ctx = { ...ctx, turns: next }; },
    setThreadRuns: (upd) => { ctx = { ...ctx, threadRuns: typeof upd === "function" ? upd(ctx.threadRuns) : upd }; },
    client: {
      async listSpaceTurns(spId) {
        const idx = turnsReqCount;
        turnsReqCount += 1;
        await new Promise<void>((resolve) => { gates[idx] = resolve; });
        return (scripted[idx] ?? { spaceId: spId, conversationId: ctx.conversationId ?? "conv-1", turns: [], runs: [] }) as never;
      },
      async listBotTurns() { return { turns: [] } as never; },
      async request<T>(_method: string, reqPath: string): Promise<T> {
        runStatusReqs.push(reqPath);
        const runId = reqPath.split("/").pop() ?? "run-explicit";
        const spId = reqPath.split("/")[3] ?? "sp-1";
        return {
          run: makeRunView({
            runId, spaceId: spId, conversationId: ctx.conversationId ?? "conv-1",
            attemptId: "att_exp", attemptCount: 2, attemptStatus: "completed", runStatus: "completed",
            hasCommittedTurn: true, startedAtMs: 8000, endedAtMs: 8100,
          }),
        } as T;
      },
    },
  });

  // Wire QueryCache invalidation subscription (including terminal reconciliation invalidations & synchronous publish-time invalidations) to prove zero self-trigger loops
  const unsubCache = qc.getQueryCache().subscribe((ev) => {
    if (ev.type === "updated" && (ev as { action?: { type?: string } }).action?.type === "invalidate") {
      ctrl.handleQueryCacheInvalidation(ev.query.queryKey);
    }
  });
  const unsubSelfPublishProbe = subscribeS2RunStatusEvents(qc, (ev) => {
    if (ev.type === "run_updated" && ev.spaceId === "sp-1") {
      ctrl.handleQueryCacheInvalidation(["s2Fiber", ev.spaceId]);
    }
  });
  t.after(() => {
    unsubCache();
    unsubSelfPublishProbe();
  });

  const waitForReqCount = async (expected: number) => {
    for (let i = 0; i < 40 && turnsReqCount < expected; i += 1) {
      await new Promise((r) => setTimeout(r, 2));
    }
    assert.equal(turnsReqCount, expected, `expected turnsReqCount=${expected}, got ${turnsReqCount}`);
  };

  // --- Scenario A: Phase-1 WS (Pass 0) -> HTTP 202/batch during Pass 0 (Pass 1) -> Phase-2 terminal s2.fiber_resumed during Pass 1 (Pass 2) ---
  seedDecision("fib-two-stage", "run-two-stage", "att_2");
  const runPhase1 = makeRunView({
    runId: "run-two-stage", attemptId: "att_2", attemptCount: 2, spaceId: "sp-1", conversationId: "conv-1",
    turnId: null, attemptStatus: "running", runStatus: "running", hasCommittedTurn: false, startedAtMs: 9000, endedAtMs: null,
  });
  const runMidBatch = { ...runPhase1, tools: [{ callId: "c1", toolName: "files_patch_batch", status: "ok" as const }] };
  const runPhase2Done: DetachedRunStatusView = {
    ...runPhase1, attemptStatus: "completed", runStatus: "completed", hasCommittedTurn: true,
    endedAtMs: 9500, replyText: "阶段二终态已完成",
  };
  scripted = [
    { spaceId: "sp-1", conversationId: "conv-1", turns: [], runs: [runPhase1] },
    { spaceId: "sp-1", conversationId: "conv-1", turns: [], runs: [runMidBatch] },
    { spaceId: "sp-1", conversationId: "conv-1", turns: [], runs: [runPhase2Done] },
  ];

  // Pass 0 triggered by Phase-1 WS
  const drainP = ctrl.syncNow("ws");
  await waitForReqCount(1);
  // While Pass 0 is in-flight: HTTP 202 + intermediate batch update arrive (coalesced into Pass 1)
  ctrl.handleQueryCacheInvalidation(["s2Fiber", "sp-1"]);
  ctrl.handleWsEvent({ cursor: 20, type: "batch_coedit.committed", spaceId: "sp-1", authorityEpoch: 1, timestampMs: 9100, payload: {} });
  await Promise.resolve();
  gates[0]!(); // Pass 0 resolves with Phase-1 running

  // Wait until Pass 1 is actively in-flight
  await waitForReqCount(2);
  // While Pass 1 is in-flight: intermediate note update + Phase-2 terminal s2.fiber_resumed arrive!
  ctrl.handleWsEvent({ cursor: 21, type: "note.updated", spaceId: "sp-1", authorityEpoch: 1, timestampMs: 9300, payload: {} });
  ctrl.handleWsEvent({ cursor: 22, type: "s2.fiber_resumed", spaceId: "sp-1", authorityEpoch: 1, timestampMs: 9500, payload: {} });
  await Promise.resolve();
  gates[1]!(); // Pass 1 resolves with mid-batch running -> MUST NOT drop Pass 2!

  // Pass 2 MUST run to observe Phase-2 terminal state, then settle cleanly with ZERO extra passes
  await waitForReqCount(3);
  gates[2]!();
  await drainP;
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(turnsReqCount, 3, "quiet after terminal Pass 2 must fire 0 extra passes (no self-loop, no polling)");
  assert.equal(
    getS2DecisionState(qc, "sp-1", "fib-two-stage")?.receipt?.continuation.kind,
    "reply_received",
    "Phase-2 terminal s2.fiber_resumed arriving during Pass 1 must reach useS2Decision",
  );
  assert.equal(ctx.threadRuns.find((r) => r.runId === "run-two-stage")?.runStatus, "completed");

  // --- Scenario B: Multi-wave (5 sequential waves across Pass 0..3 -> final terminal Pass 4) proves no fixed cap cliff ---
  turnsReqCount = 0;
  gates.length = 0;
  seedDecision("fib-multi-wave", "run-multi-wave", "att_2");
  const runWaveRunning = makeRunView({
    runId: "run-multi-wave", attemptId: "att_2", attemptCount: 2, spaceId: "sp-1", conversationId: "conv-1",
    turnId: null, attemptStatus: "running", runStatus: "running", hasCommittedTurn: false, startedAtMs: 10_000, endedAtMs: null,
  });
  const runWaveStopped: DetachedRunStatusView = {
    ...runWaveRunning, attemptStatus: "aborted", runStatus: "stopped", stopReason: "user_stop", endedAtMs: 10_500,
  };
  scripted = [
    { spaceId: "sp-1", conversationId: "conv-1", turns: [], runs: [runWaveRunning] },
    { spaceId: "sp-1", conversationId: "conv-1", turns: [], runs: [runWaveRunning] },
    { spaceId: "sp-1", conversationId: "conv-1", turns: [], runs: [runWaveRunning] },
    { spaceId: "sp-1", conversationId: "conv-1", turns: [], runs: [runWaveRunning] },
    { spaceId: "sp-1", conversationId: "conv-1", turns: [], runs: [runWaveStopped] },
  ];
  const waveP = ctrl.syncNow("ws");
  for (let pass = 0; pass < 4; pass += 1) {
    await waitForReqCount(pass + 1);
    ctrl.handleWsEvent({ cursor: 30 + pass, type: pass === 3 ? "s2.fiber_resumed" : "batch_coedit.committed", spaceId: "sp-1", authorityEpoch: 1, timestampMs: 10_100 + pass * 100, payload: {} });
    await Promise.resolve();
    gates[pass]!();
  }
  await waitForReqCount(5);
  gates[4]!();
  await waveP;
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(turnsReqCount, 5, "5-wave event sequence must reach final terminal pass then stay quiet");
  assert.equal(getS2DecisionState(qc, "sp-1", "fib-multi-wave")?.receipt?.continuation.kind, "failed");
  assert.equal(ctx.threadRuns.find((r) => r.runId === "run-multi-wave")?.runStatus, "stopped");

  // --- Scenario C: Same-tick WS dedup + same-scope explicitRun inheritance (NO cross-scope leak even without cancelPending) ---
  turnsReqCount = 0;
  gates.length = 0;
  runStatusReqs.length = 0;
  scripted = [{ spaceId: "sp-1", conversationId: "conv-1", turns: [], runs: [runWaveStopped] }];
  const dedupWs = Promise.all([ctrl.syncNow("ws"), ctrl.syncNow("ws")]);
  await waitForReqCount(1);
  gates[0]!();
  await dedupWs;
  assert.equal(turnsReqCount, 1, "same-tick concurrent ws requests must merge into 1 fetch");

  // Cross-scope switch WITHOUT cancelPending(): pending sp-1 explicitRun must NOT leak into sp-2
  turnsReqCount = 0;
  gates.length = 0;
  runStatusReqs.length = 0;
  const runSp2Done = makeRunView({
    runId: "run-sp2-clean", attemptId: "att_1", attemptCount: 1, spaceId: "sp-2", conversationId: "conv-2",
    attemptStatus: "completed", runStatus: "completed", hasCommittedTurn: true, startedAtMs: 11_000, endedAtMs: 11_100,
  });
  scripted = [
    { spaceId: "sp-1", conversationId: "conv-1", turns: [{ id: "t-sp1-old", userMessage: "u", assistantReply: "old", createdAtMs: 1 }], runs: [runWaveRunning] },
    { spaceId: "sp-2", conversationId: "conv-2", turns: [{ id: "t-sp2-new", userMessage: "u2", assistantReply: "new", createdAtMs: 2 }], runs: [runSp2Done] },
  ];
  const crossP0 = ctrl.syncNow("ws");
  await waitForReqCount(1);
  // First enqueue sp-1 explicitRun while sp-1 Pass 0 is in-flight
  const expSp1 = ctrl.syncNow("stop_run", { spaceId: "sp-1", runId: "run-sp1-leaked", conversationId: "conv-1" });
  // Switch context to sp-2 WITHOUT calling cancelPending(), then sync sp-2
  ctx = { ...ctx, spaceId: "sp-2", conversationId: "conv-2", sessionGen: 2, historyLoadGen: 2, threadRuns: [], turns: [] };
  const sp2Ws = ctrl.syncNow("ws");
  gates[0]!();
  await waitForReqCount(2);
  gates[1]!();
  await Promise.all([crossP0, expSp1, sp2Ws]);
  assert.equal(runStatusReqs.some((p) => p.includes("run-sp1-leaked")), false, "cross-scope sync must NEVER inherit stale sp-1 explicitRun");
  assert.equal(ctx.turns.some((t) => t.id === "t-sp1-old"), false, "stale sp-1 Pass 0 must NEVER write back into sp-2");
  assert.equal(ctx.turns.some((t) => t.id === "t-sp2-new"), true, "sp-2 trailing pass must apply cleanly");

  // Same-scope explicitRun inheritance DOES work when followed by same-scope WS
  turnsReqCount = 0;
  gates.length = 0;
  runStatusReqs.length = 0;
  scripted = [
    { spaceId: "sp-2", conversationId: "conv-2", turns: [], runs: [runSp2Done] },
    { spaceId: "sp-2", conversationId: "conv-2", turns: [], runs: [runSp2Done] },
  ];
  const sameP0 = ctrl.syncNow("ws");
  await waitForReqCount(1);
  const expSp2 = ctrl.syncNow("stop_run", { spaceId: "sp-2", runId: "run-sp2-keep", conversationId: "conv-2" });
  const sameWs = ctrl.syncNow("ws");
  gates[0]!();
  await waitForReqCount(2);
  gates[1]!();
  await Promise.all([sameP0, expSp2, sameWs]);
  assert.equal(
    runStatusReqs.filter((p) => p.includes("run-sp2-keep")).length,
    1,
    "same-scope trailing ws must inherit pending explicitRun exactly once",
  );

  // --- Scenario D: Cross-space epoch race — A (epoch 0) resolves AFTER cancelPending() + B (epoch 1) queues terminal WS -> A must NOT clear B's pendingTrailingSync ---
  turnsReqCount = 0;
  gates.length = 0;
  runStatusReqs.length = 0;
  const sp2RaceReceipt = describeS2ResumeReceipt(
    {
      status: "confirmed", fiberId: "fib-sp2-race", batchId: null,
      continuationDetached: true, continuationStatus: "running",
      continuationRunId: "run-sp2-race", continuationAttemptId: "att_2",
    },
    { approved: true, requestedContinueRun: true },
  );
  qc.setQueryData(s2DecisionQueryKey("sp-2", "fib-sp2-race"), {
    spaceId: "sp-2", fiberId: "fib-sp2-race", batchId: null, phase: "settled", pendingAction: null,
    requestedContinueRun: true, legacyFallback: false, outcome: null, nextTrace: null,
    continuationRunId: "run-sp2-race", continuationAttemptId: "att_2", detachedRunStatus: null,
    receipt: sp2RaceReceipt, error: null, updatedAtMs: 12_000,
  });
  registerTrackedDetachedRun(qc, { spaceId: "sp-2", runId: "run-sp2-race", conversationId: "conv-2", attemptId: "att_2" });

  const runSp2RaceRunning = makeRunView({
    runId: "run-sp2-race", attemptId: "att_2", attemptCount: 2, spaceId: "sp-2", conversationId: "conv-2",
    turnId: null, attemptStatus: "running", runStatus: "running", hasCommittedTurn: false, startedAtMs: 12_000, endedAtMs: null,
  });
  const runSp2RaceCompleted: DetachedRunStatusView = {
    ...runSp2RaceRunning, attemptStatus: "completed", runStatus: "completed", hasCommittedTurn: true,
    turnId: "t-sp2-done", endedAtMs: 12_500, replyText: "空间B终态已送达",
  };
  scripted = [
    { spaceId: "sp-1", conversationId: "conv-1", turns: [], runs: [runWaveRunning] },
    { spaceId: "sp-2", conversationId: "conv-2", turns: [], runs: [runSp2RaceRunning] },
    {
      spaceId: "sp-2", conversationId: "conv-2",
      turns: [{ id: "t-sp2-done", userMessage: "继续", assistantReply: "空间B终态已送达", createdAtMs: 12_500 }],
      runs: [runSp2RaceCompleted],
    },
  ];

  // 1. Space A syncNow in-flight (epoch N)
  ctx = { ...ctx, spaceId: "sp-1", conversationId: "conv-1", sessionGen: 3, historyLoadGen: 3, threadRuns: [], turns: [] };
  const spaceAOldP = ctrl.syncNow("ws");
  await waitForReqCount(1);

  // 2. Switch to Space B, cancelPending() (epoch N+1), and start Space B syncNow
  ctx = { ...ctx, spaceId: "sp-2", conversationId: "conv-2", sessionGen: 4, historyLoadGen: 4, threadRuns: [], turns: [] };
  ctrl.cancelPending();
  const spaceBNewP = ctrl.syncNow("ws");
  await waitForReqCount(2);

  // 3. While Space B Pass 0 is in-flight, terminal WS arrives for Space B -> writes pendingTrailingSync
  ctrl.handleWsEvent({ cursor: 40, type: "s2.fiber_resumed", spaceId: "sp-2", authorityEpoch: 1, timestampMs: 12_500, payload: {} });
  await Promise.resolve();

  // 4. Space A's old epoch request resolves FIRST while Space B is still in-flight!
  gates[0]!();
  await spaceAOldP;

  // 5. Space B Pass 0 resolves with "running" -> MUST still run Space B trailing Pass 1 and observe terminal state!
  gates[1]!();
  await waitForReqCount(3);
  gates[2]!();
  await spaceBNewP;
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(turnsReqCount, 3, "Space B trailing pass must execute once and then go quiet");
  assert.equal(ctx.threadRuns.find((r) => r.runId === "run-sp2-race")?.runStatus, "completed", "Space B threadRuns must actually reach terminal completed");
  assert.equal(
    getS2DecisionState(qc, "sp-2", "fib-sp2-race")?.receipt?.continuation.kind,
    "reply_received",
    "Space B useS2Decision must actually transition from running_detached to reply_received",
  );
  assert.equal(ctx.turns.some((t) => t.id === "t-sp2-done"), true, "Space B committed terminal turn must be applied");
});
