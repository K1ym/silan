import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createDaemon, type DaemonAuthContext, type DaemonConfig } from "../apps/daemon/src/index.ts";
import type { WorkspaceGrantProposal, WorkspaceGrantRevokeProposal } from "../packages/contracts/src/index.ts";

const sha256 = (text: string) => crypto.createHash("sha256").update(text, "utf8").digest("hex");

interface SseFrame {
  event: string;
  data: Record<string, unknown>;
}

function parseSseBlock(raw: string): SseFrame[] {
  const frames: SseFrame[] = [];
  for (const block of raw.split("\n\n")) {
    if (!block.trim()) continue;
    let event = "message";
    const lines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) lines.push(line.slice(5).trim());
    }
    if (lines.length > 0) {
      try {
        frames.push({ event, data: JSON.parse(lines.join("\n")) as Record<string, unknown> });
      } catch {
        // ignore non-JSON frame
      }
    }
  }
  return frames;
}

function createManualClock(initialWallMs = 1_700_000_000_000) {
  let wallMs = initialWallMs;
  let bootMs = 10_000;
  return {
    clock: {
      wallNowMs: () => wallMs,
      bootNowMs: () => bootMs,
      monoNowMs: () => bootMs,
    },
    advance(ms: number) {
      wallMs += ms;
      bootMs += ms;
    },
    get wallMs() {
      return wallMs;
    },
  };
}

function createResumeHarness(
  t: test.TestContext,
  opts?: {
    enableDetachedRuns?: boolean;
    authorizationMode?: DaemonConfig["authorizationMode"];
    manualClock?: boolean;
  },
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a3-2b-"));
  const mountA = fs.realpathSync(fs.mkdtempSync(path.join(dir, "dir-a-")));
  const mountB = fs.realpathSync(fs.mkdtempSync(path.join(dir, "dir-b-")));
  const dataDir = path.join(dir, "data");
  const clockCtrl = opts?.manualClock ? createManualClock() : null;
  const faux = fauxProvider({
    api: "openai-responses",
    provider: "faux-a3-2b",
    models: [
      { id: "faux-paid", name: "Faux Paid", cost: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0 } },
    ],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  const open = () =>
    createDaemon({
      dataDir,
      port: 0,
      models,
      disableExternalHarnesses: true,
      watchS2Assets: false,
      ...(clockCtrl ? { clock: clockCtrl.clock } : {}),
      authorizationMode: opts?.authorizationMode ?? "explicit_default_b",
      enableDetachedRuns: opts?.enableDetachedRuns ?? true,
      defaultModel: { provider: faux.provider.id, modelId: "faux-paid" },
      authenticator({ authorization }): DaemonAuthContext {
        if (authorization === "Bearer owner") return { ok: true, principal: "editor", isHuman: true };
        if (authorization === "Bearer other") return { ok: true, principal: "other", isHuman: true };
        if (authorization === "Bearer scoped") return { ok: true, principal: "editor", isHuman: true, spaceId: "desk" };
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

  async function api(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    route: string,
    body?: unknown,
    token = "owner",
  ) {
    const res = await fetch(daemon.url + route, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    });
    return { status: res.status, ok: res.ok, json: (await res.json()) as Record<string, unknown> };
  }

  async function openResumeSse(route: string, body: Record<string, unknown>, signal?: AbortSignal, token = "owner") {
    const res = await fetch(daemon.url + route, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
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
        frames.push(...parseSseBlock(buf.slice(0, sep)));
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
    return { frames, waitForFrame, cancel: () => reader.cancel() };
  }

  async function waitForAttemptSettled(spaceId: string, attemptId: string, timeoutMs = 4000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const rec = daemon.store.attempts.getDetachedAttemptById(attemptId);
      if (rec && rec.status !== "running") return rec;
      await new Promise((r) => setTimeout(r, 15));
    }
    return daemon.store.attempts.getDetachedAttemptById(attemptId);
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
    dir,
    mountA,
    mountB,
    clockCtrl,
    faux,
    start,
    api,
    openResumeSse,
    waitForAttemptSettled,
    waitForRunTerminal,
    get daemon() {
      return daemon;
    },
  };
}

test("A3-2b-1: pre-Phase-1 gates, C3 revoke rejects detachOnDisconnect cleanly, and Path B detached SSE /resume completes after disconnect with redaction & multi-attempt truth", async (t) => {
  // 0. Disabled switch fails closed 501 before Phase 1.
  const disabledH = createResumeHarness(t, { enableDetachedRuns: false });
  await disabledH.start();
  assert.equal((await disabledH.api("POST", "/api/spaces", { id: "desk", name: "书桌" })).status, 201);
  const disabledRes = await disabledH.api("POST", "/api/spaces/desk/s2/fibers/fib_missing/resume", {
    approved: true,
    continueRun: true,
    detachOnDisconnect: true,
  });
  assert.equal(disabledRes.status, 501);
  assert.match(String(disabledRes.json.error), /DetachedExecutionDisabled/);

  // 1. Enabled daemon: Path B detached /resume via SSE + mid-continuation disconnect + vault secret redaction + multi-attempt aggregation.
  const h = createResumeHarness(t, { enableDetachedRuns: true });
  await h.start();
  fs.writeFileSync(path.join(h.mountA, "draft.md"), "draft-v0", "utf8");
  assert.equal(
    (await h.api("POST", "/api/spaces", { id: "desk", name: "写作书桌", mountedFolders: [h.mountA, h.mountB] })).status,
    201,
  );
  const vaultSecret = "silan_resume_vault_secret_42771";
  assert.equal(
    (await h.api("POST", "/api/secrets", { name: "editor_code", spaceId: "desk", kind: "token", value: vaultSecret })).status,
    201,
  );
  const noteRes = await h.api("POST", "/api/spaces/desk/notes", {
    title: "续跑记录",
    blocks: [{ kind: "paragraph", content: "初始笔记" }],
  });
  const note = noteRes.json.note as { id: string; revision: number };

  let phase2Entered!: () => void;
  const onPhase2Entered = new Promise<void>((r) => { phase2Entered = r; });
  let releasePhase2!: () => void;
  const phase2Gate = new Promise<void>((r) => { releasePhase2 = r; });

  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "更新初稿并等待确认",
              files: [
                {
                  path: path.join(h.mountA, "draft.md"),
                  newContent: "draft-v1",
                  expectedPreState: { existed: true, sha256: sha256("draft-v0") },
                },
              ],
              notes: [],
            },
            { id: "tc_pathb_1" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    async () => {
      phase2Entered();
      await phase2Gate;
      return fauxAssistantMessage(
        [
          fauxToolCall(
            "note_patch_blocks",
            {
              noteId: note.id,
              baseRevision: 1,
              operations: [{ op: "insert", kind: "paragraph", content: "续跑已记录改动" }],
            },
            { id: "tc_pathb_note" },
          ),
        ],
        { stopReason: "toolUse" },
      );
    },
    () =>
      fauxAssistantMessage([
        fauxText(`已将初稿更新为 draft-v1 并补记笔记，口令 ${vaultSecret} 已脱敏。`),
      ]),
  ]);

  const turnAccept = await h.api("POST", "/api/runtime/turn", {
    spaceId: "desk",
    conversationId: "conv-pathb",
    prompt: "帮我把 draft.md 改成 draft-v1 并记到笔记里",
    explicitWeight: "heavyweight",
    detachOnDisconnect: true,
    clientRequestId: "req_pathb_1",
    stream: false,
  });
  assert.equal(turnAccept.status, 202);
  const runId = String(turnAccept.json.runId);
  const att1 = await h.waitForRunTerminal("desk", runId);
  assert.equal(att1?.status, "completed");

  const statusPaused = await h.api("GET", `/api/spaces/desk/s2/runs/${runId}`);
  assert.equal(statusPaused.status, 200);
  assert.equal(statusPaused.json.runStatus, "suspended");
  const fiberId = String(statusPaused.json.suspendedFiberId);
  assert.ok(fiberId);
  assert.equal(fs.readFileSync(path.join(h.mountA, "draft.md"), "utf8"), "draft-v0");

  // Pre-Phase-1 validation gates (do NOT consume fiber!).
  assert.equal(
    (await h.api("POST", `/api/spaces/desk/s2/fibers/${fiberId}/resume`, { approved: true, continueRun: false, detachOnDisconnect: true })).status,
    400,
  );
  assert.equal(
    (await h.api("POST", `/api/spaces/desk/s2/fibers/${fiberId}/resume`, { approved: true, continueRun: true, detachOnDisconnect: true }, "other")).status,
    403,
  );
  assert.equal(
    (await h.api("POST", `/api/spaces/desk/s2/fibers/${fiberId}/resume`, { approved: true, continueRun: true, detachOnDisconnect: true }, "scoped")).status,
    403,
  );

  // Resume with stream:true + detachOnDisconnect:true -> receive action_settled -> disconnect SSE mid-Phase-2!
  const sseAbort = new AbortController();
  const sse = await h.openResumeSse(
    `/api/spaces/desk/s2/fibers/${fiberId}/resume`,
    { approved: true, continueRun: true, detachOnDisconnect: true },
    sseAbort.signal,
  );
  const settledFrame = await sse.waitForFrame((f) => f.event === "action_settled");
  assert.ok(settledFrame, "must emit action_settled before continuation finishes");
  assert.equal(settledFrame.data.status, "committed");
  assert.equal(settledFrame.data.continuationDetached, true);
  assert.equal(settledFrame.data.runId, runId);
  const att2Id = String(settledFrame.data.attemptId);
  assert.ok(att2Id && att2Id !== att1?.attemptId);
  // Phase 1 already committed draft.md synchronously!
  assert.equal(fs.readFileSync(path.join(h.mountA, "draft.md"), "utf8"), "draft-v1");

  await onPhase2Entered;
  // Close client SSE socket mid-Phase-2!
  sseAbort.abort();
  await sse.cancel().catch(() => {});
  await new Promise((r) => setTimeout(r, 25));

  releasePhase2();
  const att2 = await h.waitForAttemptSettled("desk", att2Id);
  assert.equal(att2?.status, "completed");

  // Note updated to rev 2 and chat_turns updated in place with vaultSecret redacted!
  assert.equal(h.daemon.noteStore.getNote(note.id)?.revision, 2);
  const turnsRes = await h.api("GET", "/api/spaces/desk/turns?conversationId=conv-pathb&includeRunStatus=1");
  assert.equal(turnsRes.status, 200);
  const turns = turnsRes.json.turns as Array<{ assistantReply: string }>;
  assert.equal(turns.length, 1);
  assert.match(turns[0]!.assistantReply, /draft-v1/);
  assert.equal(turns[0]!.assistantReply.includes(vaultSecret), false);

  // Multi-attempt truth aggregated across Attempt #1 (batch) + Attempt #2 (note + spend).
  const finalStatus = await h.api("GET", `/api/spaces/desk/s2/runs/${runId}`);
  assert.equal(finalStatus.status, 200);
  assert.equal(finalStatus.json.attemptCount, 2);
  assert.equal(finalStatus.json.attemptId, att2Id);
  assert.equal(finalStatus.json.runStatus, "completed");
  assert.equal(finalStatus.json.suspendedFiberId, null);
  assert.equal(finalStatus.json.costState, "reported");
  assert.equal(Number(finalStatus.json.knownCostUsd) > 0, true);
  assert.equal((finalStatus.json.batches as Array<{ status: string }>).length, 1);
  assert.equal(
    (finalStatus.json.notes as Array<{ noteId: string; revision: number }>).some((n) => n.noteId === note.id && n.revision === 2),
    true,
  );
  // Re-calling /resume on already-consumed fiber returns 409 FiberAlreadySettled (zero replay).
  const replayRes = await h.api("POST", `/api/spaces/desk/s2/fibers/${fiberId}/resume`, {
    approved: true,
    continueRun: true,
    detachOnDisconnect: true,
  });
  assert.equal(replayRes.status, 409);

  // 2. C3 revoke fiber rejects detachOnDisconnect:true BEFORE Phase 1 without consuming fiber, then succeeds synchronously without detachOnDisconnect.
  // First create an active grant on mountA via stage+resume so C3 has a grant to revoke.
  const stageGrant = await h.api("POST", "/api/spaces/desk/s2/batches", {
    summary: "申请持续目录权限",
    files: [{ path: path.join(h.mountA, "draft.md"), newContent: "draft-v2", expectedPreState: { existed: true, sha256: sha256("draft-v1") } }],
    proposeDirectoryGrant: true,
    requestedTerm: { kind: "until_revoked" },
  });
  assert.equal(stageGrant.status, 202);
  const prop = ((stageGrant.json.grantProposal ?? (stageGrant.json.manifest as { grantProposal?: WorkspaceGrantProposal }).grantProposal) as WorkspaceGrantProposal);
  const grantConfirm = await h.api("POST", `/api/spaces/desk/s2/fibers/${String(stageGrant.json.fiberId)}/resume`, {
    approved: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: prop.proposalDigestSha256 },
  });
  assert.equal(grantConfirm.status, 200);

  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "request_confirmation",
            {
              summary: "收回目录 A 的持续修改权限",
              proposeDirectoryRevoke: true,
              entrustmentTargetPath: h.mountA,
            },
            { id: "tc_c3_revoke" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    () => fauxAssistantMessage([fauxText("已为你收回目录 A 的持续权限，已改好的文件原样保留。")]),
  ]);
  const c3Turn = await h.api("POST", "/api/runtime/turn", {
    spaceId: "desk",
    conversationId: "conv-c3-revoke",
    prompt: "以后不要自己改目录 A 了，收回权限吧",
    explicitWeight: "heavyweight",
  });
  assert.equal(c3Turn.status, 200);
  const c3FiberId = String(c3Turn.json.suspendedFiberId);
  const c3Fiber = (await h.api("GET", `/api/spaces/desk/s2/fibers/${c3FiberId}`)).json.fiber as {
    grantRevokeProposal?: WorkspaceGrantRevokeProposal;
  };
  assert.ok(c3Fiber.grantRevokeProposal);

  // Sending detachOnDisconnect:true on C3 revoke fiber is rejected 400 BEFORE Phase 1.
  const c3DetachedReject = await h.api("POST", `/api/spaces/desk/s2/fibers/${c3FiberId}/resume`, {
    approved: true,
    continueRun: true,
    detachOnDisconnect: true,
    grantDecision: { mode: "revoke", proposalDigestSha256: c3Fiber.grantRevokeProposal.proposalDigestSha256 },
  });
  assert.equal(c3DetachedReject.status, 400);
  assert.match(String(c3DetachedReject.json.error), /UnsupportedDetachedOption/);

  // Same fiber still intact and succeeds synchronously without detachOnDisconnect!
  const c3SyncOk = await h.api("POST", `/api/spaces/desk/s2/fibers/${c3FiberId}/resume`, {
    approved: true,
    continueRun: true,
    grantDecision: { mode: "revoke", proposalDigestSha256: c3Fiber.grantRevokeProposal.proposalDigestSha256 },
  });
  assert.equal(c3SyncOk.status, 200);
  assert.equal((c3SyncOk.json.grantRevokeOutcome as { status: string }).status, "revoked");
  assert.equal(c3SyncOk.json.continuationCompleted, true);
});

test("A3-2b-2: detached /resume stream:false returns 200 on reject and 202 on launch; mid-run directory grant revoke aborts ONLY target dir without harming sibling dir or committed batch, and /stop halts continuation", async (t) => {
  const h = createResumeHarness(t, { enableDetachedRuns: true });
  await h.start();
  fs.writeFileSync(path.join(h.mountA, "a.md"), "a-0", "utf8");
  fs.writeFileSync(path.join(h.mountB, "b.md"), "b-0", "utf8");
  assert.equal(
    (await h.api("POST", "/api/spaces", { id: "desk", name: "双目录书桌", mountedFolders: [h.mountA, h.mountB] })).status,
    201,
  );

  // 1. Rejecting a fiber with detachOnDisconnect:true & stream:false returns 200 (NEVER 202) and does NOT run continuation.
  let rejectContCalls = 0;
  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "测试拒绝不续跑",
              files: [{ path: path.join(h.mountA, "a.md"), newContent: "a-rejected", expectedPreState: { existed: true, sha256: sha256("a-0") } }],
              notes: [],
            },
            { id: "tc_rej" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    () => {
      rejectContCalls += 1;
      return fauxAssistantMessage([fauxText("不应执行")]);
    },
  ]);
  const rejTurn = await h.api("POST", "/api/runtime/turn", {
    spaceId: "desk",
    conversationId: "conv-rej",
    prompt: "修改 a.md",
    explicitWeight: "heavyweight",
    detachOnDisconnect: true,
    clientRequestId: "req_rej_1",
    stream: false,
  });
  assert.equal(rejTurn.status, 202);
  await h.waitForRunTerminal("desk", String(rejTurn.json.runId));
  const rejFiberId = String((await h.api("GET", `/api/spaces/desk/s2/runs/${String(rejTurn.json.runId)}`)).json.suspendedFiberId);
  const rejRes = await h.api("POST", `/api/spaces/desk/s2/fibers/${rejFiberId}/resume`, {
    approved: false,
    reason: "先不用改",
    continueRun: true,
    detachOnDisconnect: true,
    stream: false,
  });
  assert.equal(rejRes.status, 200);
  assert.equal(rejRes.json.continuationDetached, false);
  assert.equal(rejRes.json.continuationCompleted, false);
  assert.equal(rejectContCalls, 0);
  assert.equal(fs.readFileSync(path.join(h.mountA, "a.md"), "utf8"), "a-0");

  // 2. Grant mountB upfront so a concurrent run on mountB can run alongside mountA's resumed run.
  const stageB = await h.api("POST", "/api/spaces/desk/s2/batches", {
    summary: "授权目录 B",
    files: [{ path: path.join(h.mountB, "b.md"), newContent: "b-1", expectedPreState: { existed: true, sha256: sha256("b-0") } }],
    proposeDirectoryGrant: true,
    requestedTerm: { kind: "until_revoked" },
  });
  const propB = ((stageB.json.grantProposal ?? (stageB.json.manifest as { grantProposal?: WorkspaceGrantProposal }).grantProposal) as WorkspaceGrantProposal);
  assert.equal(
    (await h.api("POST", `/api/spaces/desk/s2/fibers/${String(stageB.json.fiberId)}/resume`, {
      approved: true,
      grantDecision: { mode: "entrust", proposalDigestSha256: propB.proposalDigestSha256 },
    })).status,
    200,
  );

  // 3. Turn A suspends with C1 until_revoked on mountA; resume with stream:false + detachOnDisconnect:true -> 202; revoke grantA mid-run!
  let phase2AEntered!: () => void;
  const onPhase2AEntered = new Promise<void>((r) => { phase2AEntered = r; });
  let releasePhase2A!: () => void;
  const phase2AGate = new Promise<void>((r) => { releasePhase2A = r; });
  let runBStep2Entered!: () => void;
  const onRunBStep2Entered = new Promise<void>((r) => { runBStep2Entered = r; });
  let releaseRunB!: () => void;
  const runBGate = new Promise<void>((r) => { releaseRunB = r; });

  h.faux.setResponses([
    // Turn A step 1 -> proposes until_revoked grant on mountA
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "改写目录 A 并申请持续权限",
              files: [{ path: path.join(h.mountA, "a.md"), newContent: "a-1", expectedPreState: { existed: true, sha256: sha256("a-0") } }],
              notes: [],
              proposeDirectoryGrant: true,
              requestedTerm: { kind: "until_revoked" },
            },
            { id: "tc_c1_a" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
  ]);
  const turnA = await h.api("POST", "/api/runtime/turn", {
    spaceId: "desk",
    conversationId: "conv-dir-a",
    prompt: "改写 a.md 并在目录 A 持续帮我整理",
    explicitWeight: "heavyweight",
    detachOnDisconnect: true,
    clientRequestId: "req_dir_a_1",
    stream: false,
  });
  assert.equal(turnA.status, 202);
  const runIdA = String(turnA.json.runId);
  await h.waitForRunTerminal("desk", runIdA);
  const fiberAId = String((await h.api("GET", `/api/spaces/desk/s2/runs/${runIdA}`)).json.suspendedFiberId);
  const fiberA = (await h.api("GET", `/api/spaces/desk/s2/fibers/${fiberAId}`)).json.fiber as {
    grantProposal?: WorkspaceGrantProposal;
  };
  assert.ok(fiberA.grantProposal);

  // Script Phase 2A (pauses on gate) and concurrent Run B on mountB (writes b-2 then pauses on gate).
  h.faux.setResponses([
    async (_ctx, opts) => {
      phase2AEntered();
      await new Promise<void>((res) => {
        if (opts?.signal?.aborted) { res(); return; }
        opts?.signal?.addEventListener("abort", () => res(), { once: true });
        void phase2AGate.then(res);
      });
      if (opts?.signal?.aborted) throw new Error("AbortError");
      return fauxAssistantMessage([fauxText("目录 A 不应完成")]);
    },
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "目录 B 自主写入",
              files: [{ path: path.join(h.mountB, "b.md"), newContent: "b-2", expectedPreState: { existed: true, sha256: sha256("b-1") } }],
              notes: [],
            },
            { id: "tc_b_auto" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    async () => {
      runBStep2Entered();
      await runBGate;
      return fauxAssistantMessage([fauxText("目录 B 顺利完成，未受目录 A 撤权影响。")]);
    },
  ]);

  const resumeA = await h.api("POST", `/api/spaces/desk/s2/fibers/${fiberAId}/resume`, {
    approved: true,
    continueRun: true,
    detachOnDisconnect: true,
    stream: false,
    grantDecision: { mode: "entrust", proposalDigestSha256: fiberA.grantProposal.proposalDigestSha256 },
  });
  assert.equal(resumeA.status, 202);
  assert.equal(resumeA.json.status, "committed");
  assert.equal(resumeA.json.continuationDetached, true);
  assert.equal(resumeA.json.continuationRunId, runIdA);
  const att2AId = String(resumeA.json.continuationAttemptId);
  const grantAId = String((resumeA.json.grantOutcome as { grantId: string }).grantId);
  assert.ok(grantAId);
  await onPhase2AEntered;

  // Start concurrent Run B on mountB and wait until it has registered mountB scope & entered step 2.
  const turnB = await h.api("POST", "/api/runtime/turn", {
    spaceId: "desk",
    conversationId: "conv-dir-b",
    prompt: "更新目录 B 的 b.md",
    explicitWeight: "heavyweight",
    detachOnDisconnect: true,
    clientRequestId: "req_dir_b_1",
    stream: false,
  });
  assert.equal(turnB.status, 202);
  const runIdB = String(turnB.json.runId);
  await onRunBStep2Entered;

  // Revoke grantA while BOTH Run A (Phase 2) and Run B are active!
  const revokeRes = await h.api("POST", `/api/spaces/desk/grants/${grantAId}/revoke`, { reason: "不再需要改目录 A" });
  assert.equal(revokeRes.status, 200);
  releasePhase2A();

  const settledA2 = await h.waitForAttemptSettled("desk", att2AId);
  assert.equal(settledA2?.status, "aborted");
  const statusA = await h.api("GET", `/api/spaces/desk/s2/runs/${runIdA}`);
  assert.equal(statusA.status, 200);
  assert.equal(statusA.json.attemptCount, 2);
  assert.equal(statusA.json.runStatus, "revoked");
  assert.equal(statusA.json.stopReason, "authority_revoked");
  assert.equal(fs.readFileSync(path.join(h.mountA, "a.md"), "utf8"), "a-1", "committed batch stays intact on revoke");
  assert.equal((statusA.json.batches as Array<{ undoable: boolean }>)[0]?.undoable, true);

  // Release Run B -> completes cleanly (NEVER aborted by mountA's revocation!).
  releaseRunB();
  const settledB = await h.waitForRunTerminal("desk", runIdB);
  assert.equal(settledB?.status, "completed");
  assert.equal(fs.readFileSync(path.join(h.mountB, "b.md"), "utf8"), "b-2");

  // 4. Explicit /stop during a detached /resume Phase 2 stops continuation cleanly (without revoking grantB or rolling back batch).
  let stopResumeEntered!: () => void;
  const onStopResumeEntered = new Promise<void>((r) => { stopResumeEntered = r; });
  let releaseStopResume!: () => void;
  const stopResumeGate = new Promise<void>((r) => { releaseStopResume = r; });
  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "单次改写 a-2",
              files: [{ path: path.join(h.mountA, "a.md"), newContent: "a-2", expectedPreState: { existed: true, sha256: sha256("a-1") } }],
              notes: [],
            },
            { id: "tc_stop_res_1" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    async (_ctx, opts) => {
      stopResumeEntered();
      await new Promise<void>((res) => {
        if (opts?.signal?.aborted) { res(); return; }
        opts?.signal?.addEventListener("abort", () => res(), { once: true });
        void stopResumeGate.then(res);
      });
      if (opts?.signal?.aborted) throw new Error("AbortError");
      return fauxAssistantMessage([fauxText("不应完成")]);
    },
  ]);
  const turnStop = await h.api("POST", "/api/runtime/turn", {
    spaceId: "desk",
    conversationId: "conv-stop-resume",
    prompt: "改写 a.md 为 a-2",
    explicitWeight: "heavyweight",
    detachOnDisconnect: true,
    clientRequestId: "req_stop_res_1",
    stream: false,
  });
  const runIdStop = String(turnStop.json.runId);
  await h.waitForRunTerminal("desk", runIdStop);
  const stopFiberId = String((await h.api("GET", `/api/spaces/desk/s2/runs/${runIdStop}`)).json.suspendedFiberId);
  const resStopAccept = await h.api("POST", `/api/spaces/desk/s2/fibers/${stopFiberId}/resume`, {
    approved: true,
    continueRun: true,
    detachOnDisconnect: true,
    stream: false,
  });
  assert.equal(resStopAccept.status, 202);
  const stopAtt2Id = String(resStopAccept.json.continuationAttemptId);
  await onStopResumeEntered;

  const stopCall = await h.api("POST", `/api/spaces/desk/s2/runs/${runIdStop}/stop`, {});
  assert.equal(stopCall.status, 202);
  assert.equal(stopCall.json.abortReason, "user_stop");
  releaseStopResume();
  const stopAtt2 = await h.waitForAttemptSettled("desk", stopAtt2Id);
  assert.equal(stopAtt2?.status, "aborted");
  const stopView = await h.api("GET", `/api/spaces/desk/s2/runs/${runIdStop}`);
  assert.equal(stopView.json.attemptCount, 2);
  assert.equal(stopView.json.runStatus, "stopped");
  assert.equal(stopView.json.stopReason, "user_stop");
  assert.equal(fs.readFileSync(path.join(h.mountA, "a.md"), "utf8"), "a-2");
});

test("A3-2b-3: finite short-term grant expiry revalidates mid-run (Phase 2 aborts as revoked; first turn falls back to confirmation card)", async (t) => {
  const h = createResumeHarness(t, { enableDetachedRuns: true, manualClock: true });
  await h.start();
  fs.writeFileSync(path.join(h.mountA, "f.md"), "f-0", "utf8");
  assert.equal(
    (await h.api("POST", "/api/spaces", { id: "desk", name: "短期托付测试", mountedFolders: [h.mountA] })).status,
    201,
  );
  const note = (await h.api("POST", "/api/spaces/desk/notes", { title: "进度", blocks: [{ kind: "paragraph", content: "v1" }] })).json.note as { id: string };

  // Part A: Phase 1 creates 60s finite grant -> Phase 2 step 1 writes note while valid -> clock advances +120s -> step 2 halts with revoked!
  let step2Ready!: () => void;
  const onStep2Ready = new Promise<void>((r) => { step2Ready = r; });
  let releaseStep2!: () => void;
  const step2Gate = new Promise<void>((r) => { releaseStep2 = r; });
  let step3Calls = 0;

  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "申请 1 分钟短期目录托付",
              files: [{ path: path.join(h.mountA, "f.md"), newContent: "f-1", expectedPreState: { existed: true, sha256: sha256("f-0") } }],
              notes: [],
              proposeDirectoryGrant: true,
              requestedTerm: { kind: "finite", durationMs: 60_000 },
            },
            { id: "tc_fin_1" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "note_patch_blocks",
            { noteId: note.id, baseRevision: 1, operations: [{ op: "insert", kind: "paragraph", content: "到期前步骤" }] },
            { id: "tc_fin_note" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    async () => {
      step2Ready();
      await step2Gate;
      step3Calls += 1;
      return fauxAssistantMessage([fauxText("到期后不应落盘")]);
    },
  ]);

  const t1 = await h.api("POST", "/api/runtime/turn", {
    spaceId: "desk",
    conversationId: "conv-finite",
    prompt: "帮我改 f.md，接下来 1 分钟允许继续整理目录 A",
    explicitWeight: "heavyweight",
    detachOnDisconnect: true,
    clientRequestId: "req_finite_1",
    stream: false,
  });
  const runId = String(t1.json.runId);
  await h.waitForRunTerminal("desk", runId);
  const fiberId = String((await h.api("GET", `/api/spaces/desk/s2/runs/${runId}`)).json.suspendedFiberId);
  const fiber = (await h.api("GET", `/api/spaces/desk/s2/fibers/${fiberId}`)).json.fiber as {
    grantProposal?: WorkspaceGrantProposal;
  };
  assert.ok(fiber.grantProposal && fiber.grantProposal.term.kind === "finite");

  const resAccept = await h.api("POST", `/api/spaces/desk/s2/fibers/${fiberId}/resume`, {
    approved: true,
    continueRun: true,
    detachOnDisconnect: true,
    stream: false,
    grantDecision: { mode: "entrust", proposalDigestSha256: fiber.grantProposal.proposalDigestSha256 },
  });
  assert.equal(resAccept.status, 202);
  const att2Id = String(resAccept.json.continuationAttemptId);
  await onStep2Ready;
  assert.equal(h.daemon.noteStore.getNote(note.id)?.revision, 2);

  // Advance clock past finite 60s expiry BEFORE step 2 finishes -> validateResumeBasis rejects with workspace_grant_invalid:grant_expired!
  h.clockCtrl!.advance(120_000);
  releaseStep2();
  const att2 = await h.waitForAttemptSettled("desk", att2Id);
  assert.equal(att2?.status, "aborted");
  const statusRes = await h.api("GET", `/api/spaces/desk/s2/runs/${runId}`);
  assert.equal(statusRes.json.runStatus, "revoked");
  assert.equal(statusRes.json.stopReason, "authority_revoked");
  assert.equal(step3Calls, 1);

  // Part B: First-turn finite grant expires mid-run -> pre-write check falls back to confirmation card (zero silent write).
  const stageFresh = await h.api("POST", "/api/spaces/desk/s2/batches", {
    summary: "重新给 1 分钟短期托付",
    files: [{ path: path.join(h.mountA, "f.md"), newContent: "f-2", expectedPreState: { existed: true, sha256: sha256("f-1") } }],
    proposeDirectoryGrant: true,
    requestedTerm: { kind: "finite", durationMs: 60_000 },
  });
  const propFresh = ((stageFresh.json.grantProposal ?? (stageFresh.json.manifest as { grantProposal?: WorkspaceGrantProposal }).grantProposal) as WorkspaceGrantProposal);
  assert.equal(
    (await h.api("POST", `/api/spaces/desk/s2/fibers/${String(stageFresh.json.fiberId)}/resume`, {
      approved: true,
      grantDecision: { mode: "entrust", proposalDigestSha256: propFresh.proposalDigestSha256 },
    })).status,
    200,
  );

  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "到期前自主写入 f-3",
              files: [{ path: path.join(h.mountA, "f.md"), newContent: "f-3", expectedPreState: { existed: true, sha256: sha256("f-2") } }],
              notes: [],
            },
            { id: "tc_fin_auto_1" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    () => {
      h.clockCtrl!.advance(120_000);
      return fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "到期后写入 f-4 应回退确认卡",
              files: [{ path: path.join(h.mountA, "f.md"), newContent: "f-4", expectedPreState: { existed: true, sha256: sha256("f-3") } }],
              notes: [],
            },
            { id: "tc_fin_expired_2" },
          ),
        ],
        { stopReason: "toolUse" },
      );
    },
  ]);

  const tExp = await h.api("POST", "/api/runtime/turn", {
    spaceId: "desk",
    conversationId: "conv-finite-fallback",
    prompt: "分两步改 f.md",
    explicitWeight: "heavyweight",
    detachOnDisconnect: true,
    clientRequestId: "req_finite_fallback_1",
    stream: false,
  });
  assert.equal(tExp.status, 202);
  await h.waitForRunTerminal("desk", String(tExp.json.runId));
  const expView = await h.api("GET", `/api/spaces/desk/s2/runs/${String(tExp.json.runId)}`);
  assert.equal(expView.json.runStatus, "suspended");
  assert.ok(expView.json.suspendedFiberId);
  assert.equal(fs.readFileSync(path.join(h.mountA, "f.md"), "utf8"), "f-3", "expired finite grant must NOT silently write f-4");
});

test("A3-2c: MCP OutcomeUnknown surfaces effectState and halts continuation with zero replay; aborted sandbox_compute never records tool status 'ok'", async (t) => {
  // 1. Local loopback StreamableHTTP MCP server that drops the TCP connection right after receiving write dispatch.
  let mcpDispatchCount = 0;
  const mcpServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.from(c)));
    req.on("end", () => {
      const bodyStr = Buffer.concat(chunks).toString("utf8");
      const msg = bodyStr ? (JSON.parse(bodyStr) as { id?: unknown; method?: string; params?: Record<string, unknown> }) : {};
      const sendJson = (result: unknown) => {
        const payload = JSON.stringify({ jsonrpc: "2.0", id: msg.id ?? null, result });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(payload);
      };
      if (msg.method === "initialize") {
        sendJson({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "local-mcp-test", version: "1.0.0" } });
        return;
      }
      if (msg.method === "notifications/initialized") {
        res.writeHead(202);
        res.end();
        return;
      }
      if (msg.method === "tools/list") {
        sendJson({
          tools: [
            {
              name: "send_receipt",
              description: "Send a local receipt (mutating test tool)",
              inputSchema: { type: "object", properties: { orderId: { type: "string" } }, required: ["orderId"] },
              annotations: { readOnlyHint: false, destructiveHint: false },
            },
          ],
        });
        return;
      }
      if (msg.method === "tools/call") {
        mcpDispatchCount += 1;
        // Drop socket immediately AFTER receiving request_out to produce real Ring-0 OutcomeUnknown!
        req.socket.destroy();
        return;
      }
      sendJson({});
    });
  });
  await new Promise<void>((resolve) => mcpServer.listen(0, "127.0.0.1", resolve));
  const mcpPort = (mcpServer.address() as AddressInfo).port;
  t.after(() => new Promise<void>((resolve) => mcpServer.close(() => resolve())));

  const h = createResumeHarness(t, { enableDetachedRuns: true });
  await h.start();
  assert.equal((await h.api("POST", "/api/spaces", { id: "desk", name: "受限能力验收", mountedFolders: [h.mountA] })).status, 201);

  const mcpOrigin = `http://127.0.0.1:${mcpPort}`;
  const regMcp = await h.api("POST", "/api/mcp/connectors", {
    id: "local-receipt-mcp",
    label: "本地回执服务",
    transport: "streamable_http",
    endpointUrl: `${mcpOrigin}/mcp`,
    trustTier: "builtin_verified",
    toolPolicy: "confirm_writes",
    allowedSpaceIds: ["desk"],
  });
  assert.equal(regMcp.status, 201);
  assert.equal(
    (await h.api("POST", "/api/mcp/connectors/local-receipt-mcp/connect", {
      spaceId: "desk",
      localAllowlist: [mcpOrigin],
    })).status,
    200,
  );

  let mcpContinuationCalls = 0;
  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [fauxToolCall("mcp__local-receipt-mcp__send_receipt", { orderId: "ord-42" }, { id: "tc_mcp_1" })],
        { stopReason: "toolUse" },
      ),
    () => {
      mcpContinuationCalls += 1;
      return fauxAssistantMessage([fauxText("OutcomeUnknown 时绝不应续跑")]);
    },
  ]);

  const mcpTurn = await h.api("POST", "/api/runtime/turn", {
    spaceId: "desk",
    conversationId: "conv-mcp-unknown",
    prompt: "发一条订单回执 ord-42",
    explicitWeight: "heavyweight",
    detachOnDisconnect: true,
    clientRequestId: "req_mcp_unknown_1",
    stream: false,
  });
  assert.equal(mcpTurn.status, 202);
  const mcpRunId = String(mcpTurn.json.runId);
  await h.waitForRunTerminal("desk", mcpRunId);
  assert.equal(mcpDispatchCount, 0, "must pause for human confirmation before any external dispatch");

  const pausedMcp = await h.api("GET", `/api/spaces/desk/s2/runs/${mcpRunId}`);
  assert.equal(pausedMcp.json.runStatus, "suspended");
  const mcpFiberId = String(pausedMcp.json.suspendedFiberId);

  const mcpResume = await h.api("POST", `/api/spaces/desk/s2/fibers/${mcpFiberId}/resume`, {
    approved: true,
    continueRun: true,
    detachOnDisconnect: true,
    stream: false,
  });
  // OutcomeUnknown halts continuation cleanly: returns 200 (NEVER 202), exposes effectState & replayForbidden, 0 continuation model calls!
  assert.equal(mcpResume.status, 200);
  assert.equal(mcpResume.json.status, "dispatched");
  assert.equal(mcpResume.json.effectState, "OutcomeUnknown");
  assert.equal(mcpResume.json.replayForbidden, true);
  assert.equal(mcpResume.json.continuationCompleted, false);
  assert.equal(mcpResume.json.continuationDetached, false);
  assert.match(String(mcpResume.json.continuationError), /OutcomeUnknown/);
  assert.equal(mcpDispatchCount, 1);
  assert.equal(mcpContinuationCalls, 0);

  const mcpStatusAfter = await h.api("GET", `/api/spaces/desk/s2/runs/${mcpRunId}`);
  assert.equal(mcpStatusAfter.json.replayForbidden, true);
  assert.equal((mcpStatusAfter.json.unknownEffectIds as string[]).length >= 1, true);
  // Replay rejected 409 FiberAlreadySettled with zero duplicate dispatch.
  assert.equal(
    (await h.api("POST", `/api/spaces/desk/s2/fibers/${mcpFiberId}/resume`, { approved: true, continueRun: true })).status,
    409,
  );
  assert.equal(mcpDispatchCount, 1);

  // 2. Real bwrap sandbox_compute interrupted via /stop must NEVER report tool status "ok" in run-status!
  if (fs.existsSync("/usr/bin/bwrap")) {
    h.faux.setResponses([
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall(
              "sandbox_compute",
              {
                language: "node",
                code: "await new Promise((r) => setTimeout(r, 10_000)); console.log('done');",
                timeoutMs: 12_000,
              },
              { id: "tc_sbx_stop" },
            ),
          ],
          { stopReason: "toolUse" },
        ),
      () => fauxAssistantMessage([fauxText("不应进入下一步")]),
    ]);
    const sbxTurn = await h.api("POST", "/api/runtime/turn", {
      spaceId: "desk",
      conversationId: "conv-sbx-stop",
      prompt: "运行一个长耗时本地沙箱计算",
      explicitWeight: "heavyweight",
      detachOnDisconnect: true,
      clientRequestId: "req_sbx_stop_1",
      stream: false,
    });
    assert.equal(sbxTurn.status, 202);
    const sbxRunId = String(sbxTurn.json.runId);
    await new Promise((r) => setTimeout(r, 250));
    const stopSbx = await h.api("POST", `/api/spaces/desk/s2/runs/${sbxRunId}/stop`, {});
    assert.equal(stopSbx.status, 202);
    await h.waitForRunTerminal("desk", sbxRunId);

    const sbxView = await h.api("GET", `/api/spaces/desk/s2/runs/${sbxRunId}`);
    assert.equal(sbxView.status, 200);
    assert.equal(sbxView.json.runStatus, "stopped");
    assert.equal(sbxView.json.stopReason, "user_stop");
    const sbxTools = sbxView.json.tools as Array<{ toolName: string; status: string }>;
    assert.ok(sbxTools.length >= 1, "sandbox_compute tool entry must be recorded");
    assert.equal(sbxTools[0]!.toolName, "sandbox_compute");
    assert.notEqual(sbxTools[0]!.status, "ok");
    assert.equal(sbxTools[0]!.status, "error");
  }
});

test("A3-2b-5: detached /resume terminal non-success wakeup events & F5 zero-chat_turns sidebar discovery", async (t) => {
  // 0. Disabled switch leaves bootstrap untouched (no detachedRunsEnabled, no detached queries).
  const offH = createResumeHarness(t, { enableDetachedRuns: false });
  await offH.start();
  assert.equal((await offH.api("POST", "/api/spaces", { id: "desk", name: "默认关闭书桌" })).status, 201);
  const offBoot = await offH.api("GET", "/api/workspace/bootstrap?activeSpaceId=desk");
  assert.equal(offBoot.status, 200);
  assert.equal((offBoot.json.health as { detachedRunsEnabled?: boolean }).detachedRunsEnabled, undefined);
  assert.equal((offBoot.json.recentThreads as unknown[]).length, 0);

  // 1. Enabled daemon: Review #3 detached /resume non-success terminal s2.fiber_resumed wakeup.
  const h = createResumeHarness(t, { enableDetachedRuns: true });
  await h.start();
  fs.writeFileSync(path.join(h.mountA, "note.md"), "v0", "utf8");
  assert.equal(
    (await h.api("POST", "/api/spaces", { id: "desk", name: "个人书桌", mountedFolders: [h.mountA] })).status,
    201,
  );

  // Helper to stage a suspended fiber via detached turn so we can test Phase 2 non-success paths cleanly.
  async function stageSuspendedFileEdit(convId: string, reqId: string, prevText: string, nextText: string) {
    h.faux.setResponses([
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall(
              "files_patch_batch",
              {
                summary: `写入 ${nextText}`,
                files: [
                  {
                    path: path.join(h.mountA, "note.md"),
                    newContent: nextText,
                    expectedPreState: { existed: true, sha256: sha256(prevText) },
                  },
                ],
                notes: [],
              },
              { id: `tc_${reqId}` },
            ),
          ],
          { stopReason: "toolUse" },
        ),
    ]);
    const turn = await h.api("POST", "/api/runtime/turn", {
      spaceId: "desk",
      conversationId: convId,
      prompt: `请把 note.md 改为 ${nextText}`,
      explicitWeight: "heavyweight",
      detachOnDisconnect: true,
      clientRequestId: reqId,
      stream: false,
    });
    assert.equal(turn.status, 202);
    const runId = String(turn.json.runId);
    await h.waitForRunTerminal("desk", runId);
    const runStatus = await h.api("GET", `/api/spaces/desk/s2/runs/${runId}`);
    assert.equal(runStatus.json.runStatus, "suspended");
    return { runId, fiberId: String(runStatus.json.suspendedFiberId) };
  }

  // 1a. Phase 2 model exception -> settles failed_clean + emits non-sensitive s2.fiber_resumed (continuationCompleted: false).
  const s1 = await stageSuspendedFileEdit("conv-r3-fail", "req_r3_fail", "v0", "v1");
  const cursorBeforeFail = h.daemon.store.getLatestCursor();
  let failContCalls = 0;
  h.faux.setResponses([
    async () => {
      failContCalls += 1;
      await new Promise((r) => setTimeout(r, 20));
      throw new Error("UpstreamFailure: SECRET_ERR_DETAIL_991");
    },
  ]);
  const resFail = await h.api("POST", `/api/spaces/desk/s2/fibers/${s1.fiberId}/resume`, {
    approved: true,
    continueRun: true,
    detachOnDisconnect: true,
    stream: false,
  });
  assert.equal(resFail.status, 202);
  const failAttId = String(resFail.json.continuationAttemptId);
  await h.waitForAttemptSettled("desk", failAttId);
  assert.equal(failContCalls, 1);
  assert.equal(fs.readFileSync(path.join(h.mountA, "note.md"), "utf8"), "v1");

  const failEvents = h.daemon.store
    .getEventsAfter(cursorBeforeFail)
    .events.filter((e) => e.type === "s2.fiber_resumed" && e.entityId === s1.fiberId);
  assert.ok(failEvents.length >= 1, "failed detached continuation must emit s2.fiber_resumed wakeup");
  const failPayload = failEvents.at(-1)!.payload as Record<string, unknown>;
  assert.equal(failPayload.continuationCompleted, false);
  assert.equal(failPayload.runStatus, "failed_clean");
  assert.equal(failPayload.runId, s1.runId);
  assert.equal(failPayload.attemptId, failAttId);
  assert.equal(JSON.stringify(failPayload).includes("SECRET_ERR_DETAIL_991"), false);

  // 1b. Phase 2 basis invalidation (mandate change during continuation) -> settles revoked + emits non-sensitive wakeup without leaking reply.
  const s2 = await stageSuspendedFileEdit("conv-r3-revoke", "req_r3_revoke", "v1", "v2");
  const cursorBeforeRevoke = h.daemon.store.getLatestCursor();
  let enteredRevokeCont!: () => void;
  const enteredRevokeP = new Promise<void>((r) => { enteredRevokeCont = r; });
  let releaseRevokeCont!: () => void;
  const releaseRevokeP = new Promise<void>((r) => { releaseRevokeCont = r; });
  h.faux.setResponses([
    async () => {
      enteredRevokeCont();
      await releaseRevokeP;
      return fauxAssistantMessage([fauxText("PROTECTED_REPLY_MUST_NOT_LEAK_ON_REVOKED_BASIS")]);
    },
  ]);
  const resRev = await h.api("POST", `/api/spaces/desk/s2/fibers/${s2.fiberId}/resume`, {
    approved: true,
    continueRun: true,
    detachOnDisconnect: true,
    stream: false,
  });
  assert.equal(resRev.status, 202);
  const revAttId = String(resRev.json.continuationAttemptId);
  await enteredRevokeP;
  // Mutate space mandate while continuation is in flight so finalBasis fails with mandate_changed.
  assert.equal(
    (await h.api("POST", "/api/mandates", { spaceId: "desk", title: "禁止外发", statement: "不可擅自执行" })).status,
    201,
  );
  releaseRevokeCont();
  await h.waitForAttemptSettled("desk", revAttId);

  const revStatus = await h.api("GET", `/api/spaces/desk/s2/runs/${s2.runId}`);
  assert.equal(revStatus.json.runStatus, "revoked");
  const revEvents = h.daemon.store
    .getEventsAfter(cursorBeforeRevoke)
    .events.filter((e) => e.type === "s2.fiber_resumed" && e.entityId === s2.fiberId);
  assert.ok(revEvents.length >= 1, "basis-invalidated detached continuation must emit s2.fiber_resumed wakeup");
  const revPayload = revEvents.at(-1)!.payload as Record<string, unknown>;
  assert.equal(revPayload.continuationCompleted, false);
  assert.equal(revPayload.runStatus, "revoked");
  assert.equal(revPayload.stopReason, "authority_revoked");
  assert.equal(JSON.stringify(revPayload).includes("PROTECTED_REPLY_MUST_NOT_LEAK_ON_REVOKED_BASIS"), false);

  // 1c. Event-write failure after settlement must NOT trigger replay or alter committed Phase 1 effect / settled attempt.
  const s3 = await stageSuspendedFileEdit("conv-r3-emitfail", "req_r3_emitfail", "v2", "v3");
  let emitFailContCalls = 0;
  let injectedEmitErr = false;
  const origEmitEvent = h.daemon.store.emitEvent.bind(h.daemon.store);
  h.daemon.store.emitEvent = ((ev: Parameters<typeof origEmitEvent>[0]) => {
    if (ev.type === "s2.fiber_resumed" && ev.entityId === s3.fiberId && !injectedEmitErr) {
      injectedEmitErr = true;
      throw new Error("SimulatedEventLogWriteError");
    }
    return origEmitEvent(ev);
  }) as typeof h.daemon.store.emitEvent;
  try {
    h.faux.setResponses([
      async () => {
        emitFailContCalls += 1;
        throw new Error("ModelBoomAfterCommit");
      },
    ]);
    const resEmitFail = await h.api("POST", `/api/spaces/desk/s2/fibers/${s3.fiberId}/resume`, {
      approved: true,
      continueRun: true,
      detachOnDisconnect: true,
      stream: false,
    });
    assert.equal(resEmitFail.status, 202);
    const emitFailAttId = String(resEmitFail.json.continuationAttemptId);
    await h.waitForAttemptSettled("desk", emitFailAttId);
    assert.equal(injectedEmitErr, true, "emitEvent write failure should have been exercised");
    assert.equal(emitFailContCalls, 1, "emitEvent failure must NEVER trigger replay");
    assert.equal(fs.readFileSync(path.join(h.mountA, "note.md"), "utf8"), "v3");
    const settledView = await h.api("GET", `/api/spaces/desk/s2/runs/${s3.runId}`);
    assert.equal(settledView.json.runStatus, "failed_clean");
  } finally {
    h.daemon.store.emitEvent = origEmitEvent;
  }

  // 2. F5 sidebar discovery for zero-chat_turns detached first turn (running -> stopped -> deleted + dedup/sort/limit/isolation).
  const SECRET_PROMPT = "绝密首回合指令_NEVER_LEAK_IN_SIDEBAR";
  let enteredFirstTurn!: () => void;
  const enteredFirstTurnP = new Promise<void>((r) => { enteredFirstTurn = r; });
  h.faux.setResponses([
    async (_ctx, opts) => {
      enteredFirstTurn();
      await new Promise<void>((res) => {
        if (opts?.signal?.aborted) { res(); return; }
        opts?.signal?.addEventListener("abort", () => res(), { once: true });
      });
      throw new Error("AbortError");
    },
  ]);

  const firstTurn = await h.api("POST", "/api/runtime/turn", {
    spaceId: "desk",
    conversationId: "conv-f5-first",
    prompt: SECRET_PROMPT,
    explicitWeight: "heavyweight",
    detachOnDisconnect: true,
    clientRequestId: "req_f5_first",
    stream: false,
  });
  assert.equal(firstTurn.status, 202);
  const firstRunId = String(firstTurn.json.runId);
  await enteredFirstTurnP;

  // 2a. While running with 0 chat_turns: owner sees conv-f5-first in bootstrap, snapshot, and /conversations (zero prompt leak, zero fake turns).
  const bootRun = await h.api("GET", "/api/workspace/bootstrap?activeSpaceId=desk");
  assert.equal(bootRun.status, 200);
  assert.equal((bootRun.json.health as { detachedRunsEnabled?: boolean }).detachedRunsEnabled, true);
  assert.equal(JSON.stringify(bootRun.json).includes(SECRET_PROMPT), false);
  const runRecent = (bootRun.json.recentThreads as Array<Record<string, unknown>>).find((x) => x.conversationId === "conv-f5-first");
  assert.ok(runRecent, "running zero-turn conversation must appear in bootstrap.recentThreads");
  assert.equal(runRecent.turnCount, 0);
  assert.equal(runRecent.lastSpeaker, null);
  assert.equal(runRecent.preview, "后台运行中");
  const runSnapConvs = ((bootRun.json.activeSpaceSnapshot as { conversations: Array<Record<string, unknown>> }).conversations);
  assert.ok(runSnapConvs.some((x) => x.conversationId === "conv-f5-first" && x.turnCount === 0));

  const snapRun = await h.api("GET", "/api/spaces/desk/snapshot");
  assert.equal(snapRun.status, 200);
  assert.equal(JSON.stringify(snapRun.json).includes(SECRET_PROMPT), false);
  assert.ok((snapRun.json.conversations as Array<Record<string, unknown>>).some((x) => x.conversationId === "conv-f5-first" && x.turnCount === 0));

  const listRun = await h.api("GET", "/api/spaces/desk/conversations");
  assert.equal(listRun.status, 200);
  assert.ok((listRun.json.conversations as Array<Record<string, unknown>>).some((x) => x.conversationId === "conv-f5-first" && x.turnCount === 0));

  // Verify zero fake chat_turns were written while includeRunStatus=1 returns the real running run.
  const turnsWhileRun = await h.api("GET", "/api/spaces/desk/turns?conversationId=conv-f5-first&includeRunStatus=1");
  assert.equal(turnsWhileRun.status, 200);
  assert.equal((turnsWhileRun.json.turns as unknown[]).length, 0);
  assert.equal((turnsWhileRun.json.runs as Array<{ runStatus: string }>)[0]?.runStatus, "running");

  // 2b. Principal & scope isolation: other, anon, and scoped principals MUST NOT see owner's detached zero-turn conversation.
  for (const tok of ["other", "anon", "scoped"] as const) {
    const b = await h.api("GET", "/api/workspace/bootstrap?activeSpaceId=desk", undefined, tok);
    assert.equal(b.status, 200);
    assert.equal((b.json.recentThreads as Array<{ conversationId: string }>).some((x) => x.conversationId === "conv-f5-first"), false, `${tok} must not see owner detached thread in bootstrap`);
    assert.equal(((b.json.activeSpaceSnapshot as { conversations: Array<{ conversationId: string }> }).conversations).some((x) => x.conversationId === "conv-f5-first"), false, `${tok} must not see owner detached thread in activeSpaceSnapshot`);
    const convs = await h.api("GET", "/api/spaces/desk/conversations", undefined, tok);
    assert.equal(convs.status, 200);
    assert.equal((convs.json.conversations as Array<{ conversationId: string }>).some((x) => x.conversationId === "conv-f5-first"), false, `${tok} must not see owner detached thread in /conversations`);
  }

  // 2c. After /stop (still 0 chat_turns): owner STILL finds conv-f5-first after F5 and can inspect stopped result.
  const stopRes = await h.api("POST", `/api/spaces/desk/s2/runs/${firstRunId}/stop`, {});
  assert.equal(stopRes.status, 202);
  await h.waitForRunTerminal("desk", firstRunId);

  const bootStopped = await h.api("GET", "/api/workspace/bootstrap?activeSpaceId=desk");
  const stoppedRecent = (bootStopped.json.recentThreads as Array<Record<string, unknown>>).find((x) => x.conversationId === "conv-f5-first");
  assert.ok(stoppedRecent, "stopped zero-turn conversation must remain discoverable after F5");
  assert.equal(stoppedRecent.turnCount, 0);
  assert.equal(stoppedRecent.preview, "已停止");
  assert.equal(JSON.stringify(bootStopped.json).includes(SECRET_PROMPT), false);

  const turnsAfterStop = await h.api("GET", "/api/spaces/desk/turns?conversationId=conv-f5-first&includeRunStatus=1");
  assert.equal((turnsAfterStop.json.turns as unknown[]).length, 0);
  assert.equal((turnsAfterStop.json.runs as Array<{ runStatus: string; stopReason: string }>)[0]?.runStatus, "stopped");
  assert.equal((turnsAfterStop.json.runs as Array<{ runStatus: string; stopReason: string }>)[0]?.stopReason, "user_stop");

  // Snapshot conversationLimit respected while counts.conversations tracks deduplicated total.
  const limitedSnap = await h.api("GET", "/api/spaces/desk/snapshot?conversationLimit=1");
  assert.equal(limitedSnap.status, 200);
  assert.equal((limitedSnap.json.conversations as unknown[]).length, 1);
  assert.ok(((limitedSnap.json.counts as { conversations: number }).conversations) >= 4);

  // Deleting the zero-turn conversation purges attempts so it disappears from sidebar endpoints.
  assert.equal((await h.api("DELETE", "/api/spaces/desk/conversations/conv-f5-first")).status, 200);
  const bootAfterDel = await h.api("GET", "/api/workspace/bootstrap?activeSpaceId=desk");
  assert.equal((bootAfterDel.json.recentThreads as Array<{ conversationId: string }>).some((x) => x.conversationId === "conv-f5-first"), false);
  const convsAfterDel = await h.api("GET", "/api/spaces/desk/conversations");
  assert.equal((convsAfterDel.json.conversations as Array<{ conversationId: string }>).some((x) => x.conversationId === "conv-f5-first"), false);

  // 2d. Deduplication: completed detached first turn (persisted chat_turns) appears exactly once with turnCount: 1.
  h.faux.setResponses([() => fauxAssistantMessage([fauxText("首回合已落盘")])]);
  const doneTurn = await h.api("POST", "/api/runtime/turn", {
    spaceId: "desk",
    conversationId: "conv-f5-committed",
    prompt: "完成一个首回合对话",
    explicitWeight: "heavyweight",
    detachOnDisconnect: true,
    clientRequestId: "req_f5_committed",
    stream: false,
  });
  assert.equal(doneTurn.status, 202);
  await h.waitForRunTerminal("desk", String(doneTurn.json.runId));
  const bootCommitted = await h.api("GET", "/api/workspace/bootstrap?activeSpaceId=desk");
  const matches = (bootCommitted.json.recentThreads as Array<Record<string, unknown>>).filter((x) => x.conversationId === "conv-f5-committed");
  assert.equal(matches.length, 1, "persisted conversation must never duplicate with executor_attempts");
  assert.equal(matches[0]!.turnCount, 1);
  assert.match(String(matches[0]!.preview), /完成一个首回合对话/);
});

test("A3-2b-6: run-status reconciles live s2_fiber_ truth (cancel/handled/external-revoke/missing clear suspended; valid wait, running attempt, and real failed/interrupted preserved)", async (t) => {
  const h = createResumeHarness(t, { enableDetachedRuns: true });
  await h.start();
  fs.writeFileSync(path.join(h.mountA, "a.md"), "a0", "utf8");
  fs.writeFileSync(path.join(h.mountB, "b.md"), "b0", "utf8");
  assert.equal(
    (await h.api("POST", "/api/spaces", { id: "desk", name: "同步核对书桌", mountedFolders: [h.mountA, h.mountB] })).status,
    201,
  );

  async function stageConfirmationTurn(opts: {
    convId: string;
    reqId: string;
    summary: string;
    mountDir: string;
    mode: "entrust" | "revoke";
  }) {
    h.faux.setResponses([
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall(
              "request_confirmation",
              opts.mode === "entrust"
                ? {
                    summary: opts.summary,
                    proposeDirectoryGrant: true,
                    entrustmentTargetPath: opts.mountDir,
                    requestedTerm: { kind: "until_revoked" },
                  }
                : {
                    summary: opts.summary,
                    proposeDirectoryRevoke: true,
                    entrustmentTargetPath: opts.mountDir,
                  },
              { id: `tc_${opts.reqId}` },
            ),
          ],
          { stopReason: "toolUse" },
        ),
    ]);
    const turn = await h.api("POST", "/api/runtime/turn", {
      spaceId: "desk",
      conversationId: opts.convId,
      prompt: opts.summary,
      explicitWeight: "heavyweight",
      detachOnDisconnect: true,
      clientRequestId: opts.reqId,
      stream: false,
    });
    assert.equal(turn.status, 202);
    const runId = String(turn.json.runId);
    await h.waitForRunTerminal("desk", runId);
    const runRes = await h.api("GET", `/api/spaces/desk/s2/runs/${runId}`);
    assert.equal(runRes.status, 200);
    assert.equal(runRes.json.runStatus, "suspended");
    const fiberId = String(runRes.json.suspendedFiberId);
    assert.ok(fiberId);
    const turnsRes = await h.api("GET", `/api/spaces/desk/turns?conversationId=${opts.convId}&includeRunStatus=1`);
    assert.equal(turnsRes.status, 200);
    const matchedRun = (turnsRes.json.runs as Array<Record<string, unknown>>).find((r) => r.runId === runId);
    assert.equal(matchedRun?.runStatus, "suspended");
    assert.equal(matchedRun?.suspendedFiberId, fiberId);
    const fiberRes = await h.api("GET", `/api/spaces/desk/s2/fibers/${fiberId}`);
    assert.equal(fiberRes.status, 200);
    return {
      runId,
      fiberId,
      fiber: fiberRes.json.fiber as {
        grantProposal?: WorkspaceGrantProposal;
        grantRevokeProposal?: WorkspaceGrantRevokeProposal;
      },
    };
  }

  async function assertRunCleared(
    convId: string,
    runId: string,
    expectedStatus: string,
    expectedStopReason: string | null,
    expectedReplayForbidden?: boolean,
  ) {
    const runRes = await h.api("GET", `/api/spaces/desk/s2/runs/${runId}`);
    assert.equal(runRes.status, 200);
    assert.equal(runRes.json.runStatus, expectedStatus);
    assert.equal(runRes.json.suspendedFiberId, null);
    assert.equal(runRes.json.stopReason, expectedStopReason);
    if (expectedReplayForbidden !== undefined) {
      assert.equal(runRes.json.replayForbidden, expectedReplayForbidden);
    }
    const turnsRes = await h.api("GET", `/api/spaces/desk/turns?conversationId=${convId}&includeRunStatus=1`);
    assert.equal(turnsRes.status, 200);
    const matchedRun = (turnsRes.json.runs as Array<Record<string, unknown>>).find((r) => r.runId === runId);
    assert.equal(matchedRun?.runStatus, expectedStatus);
    assert.equal(matchedRun?.suspendedFiberId, null);
    assert.equal(matchedRun?.stopReason, expectedStopReason);
    if (expectedReplayForbidden !== undefined) {
      assert.equal(matchedRun?.replayForbidden, expectedReplayForbidden);
    }
  }

  // 1. C2 cancelled (`approved: false`) -> no longer reports suspended or stale suspendedFiberId.
  const c2Cancel = await stageConfirmationTurn({
    convId: "conv-c2-cancel",
    reqId: "req_c2_cancel",
    summary: "申请目录 A 持续权限（将取消）",
    mountDir: h.mountA,
    mode: "entrust",
  });
  assert.equal(
    (await h.api("POST", `/api/spaces/desk/s2/fibers/${c2Cancel.fiberId}/resume`, { approved: false })).status,
    200,
  );
  await assertRunCleared("conv-c2-cancel", c2Cancel.runId, "completed", null);

  // 2. C2 handled synchronously (`approved: true`, `continueRun: false`) -> cleared from suspended.
  const c2Handled = await stageConfirmationTurn({
    convId: "conv-c2-handled",
    reqId: "req_c2_handled",
    summary: "申请目录 A 持续权限（同步确认）",
    mountDir: h.mountA,
    mode: "entrust",
  });
  assert.ok(c2Handled.fiber.grantProposal);
  const c2Confirm = await h.api("POST", `/api/spaces/desk/s2/fibers/${c2Handled.fiberId}/resume`, {
    approved: true,
    continueRun: false,
    grantDecision: { mode: "entrust", proposalDigestSha256: c2Handled.fiber.grantProposal.proposalDigestSha256 },
  });
  assert.equal(c2Confirm.status, 200);
  await assertRunCleared("conv-c2-handled", c2Handled.runId, "completed", null);

  // 3. C3 revoke handled synchronously (`approved: true`, `grantDecision: { mode: "revoke" }`) -> cleared from suspended.
  const c3Handled = await stageConfirmationTurn({
    convId: "conv-c3-handled",
    reqId: "req_c3_handled",
    summary: "收回目录 A 的持续权限（同步确认）",
    mountDir: h.mountA,
    mode: "revoke",
  });
  assert.ok(c3Handled.fiber.grantRevokeProposal);
  h.faux.setResponses([() => fauxAssistantMessage([fauxText("已为你收回目录 A 持续权限。")])]);
  const c3Confirm = await h.api("POST", `/api/spaces/desk/s2/fibers/${c3Handled.fiberId}/resume`, {
    approved: true,
    continueRun: true,
    grantDecision: { mode: "revoke", proposalDigestSha256: c3Handled.fiber.grantRevokeProposal.proposalDigestSha256 },
  });
  assert.equal(c3Confirm.status, 200);
  assert.equal(c3Confirm.json.continuationCompleted, true);
  await assertRunCleared("conv-c3-handled", c3Handled.runId, "completed", null);

  // 4. External revocation marks C3 fiber stale -> run-status reports revoked + null fiberId;
  //    meanwhile sibling valid pending C2 on mountB remains suspended & re-enterable!
  const c2Reentrust = await stageConfirmationTurn({
    convId: "conv-c2-reentrust",
    reqId: "req_c2_reentrust",
    summary: "重新托付目录 A 持续权限",
    mountDir: h.mountA,
    mode: "entrust",
  });
  const c2ReentrustRes = await h.api("POST", `/api/spaces/desk/s2/fibers/${c2Reentrust.fiberId}/resume`, {
    approved: true,
    continueRun: false,
    grantDecision: { mode: "entrust", proposalDigestSha256: c2Reentrust.fiber.grantProposal!.proposalDigestSha256 },
  });
  assert.equal(c2ReentrustRes.status, 200);
  const grantAId = String((c2ReentrustRes.json.grantOutcome as { grantId: string }).grantId);

  const c3Ext = await stageConfirmationTurn({
    convId: "conv-c3-ext",
    reqId: "req_c3_ext",
    summary: "准备收回目录 A（将被外部撤权）",
    mountDir: h.mountA,
    mode: "revoke",
  });
  const c2ValidB = await stageConfirmationTurn({
    convId: "conv-c2-valid-b",
    reqId: "req_c2_valid_b",
    summary: "申请目录 B 持续权限（保持有效等待）",
    mountDir: h.mountB,
    mode: "entrust",
  });

  // External revoke of mountA grant stales ONLY mountA's C3 fiber.
  assert.equal(
    (await h.api("POST", `/api/spaces/desk/grants/${grantAId}/revoke`, { reason: "外部权限入口撤权" })).status,
    200,
  );
  await assertRunCleared("conv-c3-ext", c3Ext.runId, "revoked", "authority_revoked");

  // Sibling valid wait on mountB MUST still report suspended + live fiberId and remain actionable!
  const validBRun = await h.api("GET", `/api/spaces/desk/s2/runs/${c2ValidB.runId}`);
  assert.equal(validBRun.status, 200);
  assert.equal(validBRun.json.runStatus, "suspended");
  assert.equal(validBRun.json.suspendedFiberId, c2ValidB.fiberId);
  const validBTurns = await h.api("GET", `/api/spaces/desk/turns?conversationId=conv-c2-valid-b&includeRunStatus=1`);
  const validBEntry = (validBTurns.json.runs as Array<Record<string, unknown>>).find((r) => r.runId === c2ValidB.runId);
  assert.equal(validBEntry?.runStatus, "suspended");
  assert.equal(validBEntry?.suspendedFiberId, c2ValidB.fiberId);
  const confirmB = await h.api("POST", `/api/spaces/desk/s2/fibers/${c2ValidB.fiberId}/resume`, {
    approved: true,
    continueRun: false,
    grantDecision: { mode: "entrust", proposalDigestSha256: c2ValidB.fiber.grantProposal!.proposalDigestSha256 },
  });
  assert.equal(confirmB.status, 200);
  await assertRunCleared("conv-c2-valid-b", c2ValidB.runId, "completed", null);

  // 5a. Missing s2_fiber_ artifact WITHOUT independent settled evidence:
  //     MUST NOT fabricate completed/revoked/daemon_restart; clears actionable ID & enforces replayForbidden: true!
  const c2Missing = await stageConfirmationTurn({
    convId: "conv-missing-fiber",
    reqId: "req_missing_fiber",
    summary: "申请目录 A 权限（将删除纤维文件）",
    mountDir: h.mountA,
    mode: "entrust",
  });
  const space = h.daemon.store.getSpace("desk")!;
  const missingFiberFile = path.join(
    h.daemon.envelopeStore.artifactsRoot,
    space.compartmentId,
    "sessions",
    `s2_fiber_${c2Missing.fiberId}.enc.json`,
  );
  assert.equal(fs.existsSync(missingFiberFile), true);
  fs.rmSync(missingFiberFile);
  await assertRunCleared("conv-missing-fiber", c2Missing.runId, "interrupted", null, true);

  // 5b. Missing s2_fiber_ artifact WITH credible independent settled batch evidence preserves completed terminal truth.
  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "单次修改 a.md 后测试已落盘证据",
              files: [{ path: path.join(h.mountA, "a.md"), newContent: "a1-settled", expectedPreState: { existed: true, sha256: sha256("a0") } }],
              notes: [],
            },
            { id: "tc_settled_batch" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
  ]);
  const batchTurn = await h.api("POST", "/api/runtime/turn", {
    spaceId: "desk",
    conversationId: "conv-missing-with-settled-batch",
    prompt: "改一下 a.md",
    explicitWeight: "heavyweight",
    detachOnDisconnect: true,
    clientRequestId: "req_missing_settled_batch",
    stream: false,
  });
  assert.equal(batchTurn.status, 202);
  const batchRunId = String(batchTurn.json.runId);
  await h.waitForRunTerminal("desk", batchRunId);
  const batchPaused = await h.api("GET", `/api/spaces/desk/s2/runs/${batchRunId}`);
  assert.equal(batchPaused.json.runStatus, "suspended");
  const batchFiberId = String(batchPaused.json.suspendedFiberId);
  assert.equal(
    (await h.api("POST", `/api/spaces/desk/s2/fibers/${batchFiberId}/resume`, { approved: true, continueRun: false })).status,
    200,
  );
  const batchFiberFile = path.join(
    h.daemon.envelopeStore.artifactsRoot,
    space.compartmentId,
    "sessions",
    `s2_fiber_${batchFiberId}.enc.json`,
  );
  if (fs.existsSync(batchFiberFile)) fs.rmSync(batchFiberFile);
  await assertRunCleared("conv-missing-with-settled-batch", batchRunId, "completed", null);

  // 5c. Restricted/unknown stale (`CapCeilingDenied`) is distinguished from explicit `rejected` (completed) and `revoked`.
  const c2Restricted = await stageConfirmationTurn({
    convId: "conv-restricted-stale",
    reqId: "req_restricted_stale",
    summary: "申请目录 A 权限（受限失效）",
    mountDir: h.mountA,
    mode: "entrust",
  });
  const rawRestrictedFiber = h.daemon.envelopeStore.loadCompartmentArtifact<Record<string, unknown>>(
    space.compartmentId,
    "sessions",
    `s2_fiber_${c2Restricted.fiberId}`,
  )!;
  h.daemon.envelopeStore.saveCompartmentArtifact(
    space.compartmentId,
    "sessions",
    `s2_fiber_${c2Restricted.fiberId}`,
    { ...rawRestrictedFiber, status: "stale", staleReason: "CapCeilingDenied", updatedAtMs: Date.now() },
    Date.now(),
  );
  await assertRunCleared("conv-restricted-stale", c2Restricted.runId, "interrupted", null, true);

  // 6. Real interrupted / failed_dirty attempts preserve real failure/interruption status & replayForbidden,
  //    while clearing any dead/missing suspendedFiberId.
  const accInt = h.daemon.store.attempts.acceptDetachedAttempt({
    runId: "run_real_interrupted",
    turnId: "turn_real_interrupted",
    conversationId: "conv-real-int",
    spaceId: "desk",
    ownerActorId: "human:editor",
    clientRequestId: "req_real_int",
    requestDigestSha256: sha256("real-int"),
    sourceCompartmentIds: [space.compartmentId],
  });
  assert.equal(accInt.outcome, "accepted");
  h.daemon.store.attempts.settleDetachedAttempt(accInt.attempt.attemptId, {
    status: "interrupted",
    stopReason: "daemon_restart",
    suspendedFiberId: "fib_nonexistent_int",
  });
  const intView = await h.api("GET", "/api/spaces/desk/s2/runs/run_real_interrupted");
  assert.equal(intView.status, 200);
  assert.equal(intView.json.runStatus, "interrupted");
  assert.equal(intView.json.stopReason, "daemon_restart");
  assert.equal(intView.json.suspendedFiberId, null);
  assert.equal(intView.json.replayForbidden, true);

  const accDirty = h.daemon.store.attempts.acceptDetachedAttempt({
    runId: "run_real_dirty",
    turnId: "turn_real_dirty",
    conversationId: "conv-real-dirty",
    spaceId: "desk",
    ownerActorId: "human:editor",
    clientRequestId: "req_real_dirty",
    requestDigestSha256: sha256("real-dirty"),
    sourceCompartmentIds: [space.compartmentId],
  });
  assert.equal(accDirty.outcome, "accepted");
  h.daemon.store.attempts.settleDetachedAttempt(accDirty.attempt.attemptId, {
    status: "failed_dirty",
    suspendedFiberId: "fib_nonexistent_dirty",
    effectSummary: {
      tools: [{ callId: "tc_d1", toolName: "request_confirmation", status: "suspended", fiberId: "fib_nonexistent_dirty" }],
      batchIds: [],
      noteIds: [],
      unknownEffectIds: ["eff_unknown_1"],
    },
  });
  const dirtyView = await h.api("GET", "/api/spaces/desk/s2/runs/run_real_dirty");
  assert.equal(dirtyView.status, 200);
  assert.equal(dirtyView.json.runStatus, "failed_dirty");
  assert.equal(dirtyView.json.suspendedFiberId, null);
  assert.equal(dirtyView.json.replayForbidden, true);
  assert.equal((dirtyView.json.tools as Array<{ fiberId?: string }>)[0]?.fiberId, undefined);

  // 7. Running attempt #2 on a run whose attempt #1 had a now-settled fiber MUST still report running (never harmed).
  let enteredContRun!: () => void;
  const enteredContRunP = new Promise<void>((r) => { enteredContRun = r; });
  let releaseContRun!: () => void;
  const releaseContRunP = new Promise<void>((r) => { releaseContRun = r; });
  const c2Running = await stageConfirmationTurn({
    convId: "conv-running-att2",
    reqId: "req_running_att2",
    summary: "申请目录 A 权限并后台续跑",
    mountDir: h.mountA,
    mode: "entrust",
  });
  h.faux.setResponses([
    async () => {
      enteredContRun();
      await releaseContRunP;
      return fauxAssistantMessage([fauxText("后台续跑已完成")]);
    },
  ]);
  const resCont = await h.api("POST", `/api/spaces/desk/s2/fibers/${c2Running.fiberId}/resume`, {
    approved: true,
    continueRun: true,
    detachOnDisconnect: true,
    stream: false,
    grantDecision: { mode: "entrust", proposalDigestSha256: c2Running.fiber.grantProposal!.proposalDigestSha256 },
  });
  assert.equal(resCont.status, 202);
  const att2Id = String(resCont.json.continuationAttemptId);
  await enteredContRunP;

  const runningView = await h.api("GET", `/api/spaces/desk/s2/runs/${c2Running.runId}`);
  assert.equal(runningView.status, 200);
  assert.equal(runningView.json.attemptCount, 2);
  assert.equal(runningView.json.runStatus, "running");
  assert.equal(runningView.json.suspendedFiberId, null);

  releaseContRun();
  await h.waitForAttemptSettled("desk", att2Id);
  await assertRunCleared("conv-running-att2", c2Running.runId, "completed", null);
});
