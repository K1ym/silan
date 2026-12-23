import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createDaemon, type DaemonAuthContext, type DaemonVariables } from "../apps/daemon/src/index.ts";
import { registerS2RunRoutes } from "../apps/daemon/src/routes/s2-runs.ts";
import type { ActiveS2RunAbort, RouteSafeDaemonDeps } from "../apps/daemon/src/types.ts";

function createA3StopHarness(t: test.TestContext, opts?: { withBackupModel?: boolean }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a3-stop-"));
  const faux = fauxProvider({ api: "openai-responses", provider: "faux-a3-stop" });
  const backup = opts?.withBackupModel
    ? fauxProvider({ api: "openai-responses", provider: "faux-a3-backup" })
    : null;
  const models = createModels();
  models.setProvider(faux.provider);
  if (backup) models.setProvider(backup.provider);

  const open = () =>
    createDaemon({
      dataDir: path.join(dir, "data"),
      port: 0,
      models,
      disableExternalHarnesses: true,
      watchS2Assets: false,
      defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
      authenticator({ authorization }): DaemonAuthContext {
        if (authorization === "Bearer owner") return { ok: true, principal: "editor", isHuman: true };
        if (authorization === "Bearer other") return { ok: true, principal: "other", isHuman: true };
        if (authorization === "Bearer scoped") return { ok: true, principal: "editor", isHuman: true, spaceId: "winter" };
        if (authorization === "Bearer anon") return { ok: true, principal: "anonymous", isHuman: true };
        if (authorization === "Bearer bot") return { ok: true, principal: "worker", isHuman: false, spaceId: "winter" };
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

  async function rawApi(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    route: string,
    body?: unknown,
    token = "owner",
  ) {
    const res = await fetch(daemon.url + route, {
      method,
      ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    });
    return { status: res.status, ok: res.ok, json: (await res.json()) as Record<string, unknown> };
  }

  async function waitForAttemptSettled(spaceId: string, runId: string, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const rec = daemon.store.attempts.getLatestByRunId(spaceId, runId);
      if (rec && rec.status !== "running") return rec;
      await new Promise((r) => setTimeout(r, 15));
    }
    return daemon.store.attempts.getLatestByRunId(spaceId, runId);
  }

  async function openSseMeta(body: Record<string, unknown>, token = "owner", signal?: AbortSignal) {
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
    const frames: Array<{ event: string; data: Record<string, unknown> }> = [];
    const drain = () => {
      let sep = buf.indexOf("\n\n");
      while (sep !== -1) {
        const block = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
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
        sep = buf.indexOf("\n\n");
      }
    };

    let runId = "";
    while (!runId) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buf += dec.decode(chunk.value, { stream: true });
      drain();
      const meta = frames.find((f) => f.event === "meta");
      if (meta && typeof meta.data.runId === "string") runId = meta.data.runId;
    }
    assert.ok(runId, "SSE meta frame must include runId");

    return {
      runId,
      async readRest() {
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            buf += dec.decode(chunk.value, { stream: true });
            drain();
          }
        } catch {
          // client-initiated disconnect aborts reader cleanly
        }
        return frames;
      },
    };
  }

  return {
    dataDir: path.join(dir, "data"),
    faux,
    backup,
    start,
    restart,
    rawApi,
    openSseMeta,
    waitForAttemptSettled,
    get daemon() {
      return daemon;
    },
  };
}

function createSyntheticStopApp(
  daemon: Awaited<ReturnType<typeof createDaemon>>,
  dataDir: string,
  activeS2RunAborts: Map<string, ActiveS2RunAbort>,
) {
  const app = new Hono<{ Variables: DaemonVariables }>();
  app.use("/api/*", async (c, next) => {
    c.set("auth", { ok: true, principal: "editor", isHuman: true });
    await next();
  });
  registerS2RunRoutes(app, {
    dataDir,
    kernel: daemon.kernel,
    store: daemon.store,
    memoryStore: daemon.memoryStore,
    envelopeStore: daemon.envelopeStore,
    activeS2RunAborts,
  } as unknown as RouteSafeDaemonDeps);
  return app;
}

test("A3-2a-0: explicit /stop halts subsequent note step, preserves rev 2 & dispatched effects, enforces ownership & idempotency", async (t) => {
  const h = createA3StopHarness(t);
  await h.start();

  const sp = await h.rawApi("POST", "/api/spaces", { id: "winter", name: "冬季刊" });
  assert.equal(sp.status, 201);
  const otherSp = await h.rawApi("POST", "/api/spaces", { id: "other-sp", name: "无关空间" });
  assert.equal(otherSp.status, 201);

  const createdNote = await h.rawApi("POST", "/api/spaces/winter/notes", {
    title: "工作核对说明",
    blocks: [{ kind: "paragraph", content: "初始草稿" }],
  });
  assert.equal(createdNote.status, 201);
  const note = createdNote.json.note as { id: string; revision: number };
  assert.equal(note.revision, 1);

  let step2Entered!: () => void;
  const onStep2Entered = new Promise<void>((r) => { step2Entered = r; });
  let releaseStep2!: () => void;
  const step2Gate = new Promise<void>((r) => { releaseStep2 = r; });
  let modelCalls = 0;

  h.faux.setResponses([
    () => {
      modelCalls += 1;
      return fauxAssistantMessage(
        [
          fauxToolCall(
            "note_patch_blocks",
            {
              noteId: note.id,
              baseRevision: 1,
              operations: [{ op: "insert", kind: "paragraph", content: "步骤 1 已写入" }],
            },
            { id: "call-note-1" },
          ),
        ],
        { stopReason: "toolUse" },
      );
    },
    async () => {
      modelCalls += 1;
      step2Entered();
      await step2Gate;
      return fauxAssistantMessage(
        [
          fauxToolCall(
            "note_patch_blocks",
            {
              noteId: note.id,
              baseRevision: 2,
              operations: [{ op: "insert", kind: "paragraph", content: "步骤 2 不应执行" }],
            },
            { id: "call-note-2" },
          ),
        ],
        { stopReason: "toolUse" },
      );
    },
    () => {
      modelCalls += 1;
      return fauxAssistantMessage([fauxText("不应到达步骤 3")]);
    },
  ]);

  const sse = await h.openSseMeta({
    spaceId: "winter",
    conversationId: "conv-stop",
    prompt: "分两步更新工作核对说明",
    explicitWeight: "heavyweight",
  });
  await onStep2Entered;

  // Step 1 already landed rev 1 -> 2 while step 2 is paused in-flight.
  const midNote = await h.rawApi("GET", `/api/spaces/winter/notes/${note.id}`);
  assert.equal((midNote.json.note as { revision: number }).revision, 2);

  // Isolation & malformed-scope checks while run is active (must NOT abort the run).
  for (const [token, expectedStatus] of [
    ["other", 403],
    ["scoped", 403],
    ["anon", 403],
    ["bot", 403],
  ] as const) {
    const denied = await h.rawApi("POST", `/api/spaces/winter/s2/runs/${sse.runId}/stop`, {}, token);
    assert.equal(denied.status, expectedStatus, `principal ${token} must be rejected`);
  }
  const crossSpace = await h.rawApi("POST", `/api/spaces/other-sp/s2/runs/${sse.runId}/stop`, {});
  assert.equal(crossSpace.status, 404);
  const smuggled = await h.rawApi("POST", `/api/spaces/winter/s2/runs/${sse.runId}/stop`, { humanStated: true });
  assert.equal(smuggled.status, 403);
  const badBody = await h.rawApi("POST", `/api/spaces/winter/s2/runs/${sse.runId}/stop`, { unexpected: 1 });
  assert.equal(badBody.status, 400);

  // Explicit owner stop -> 202 stop_requested (user_stop) confirms rejected probes did not abort the run.
  const firstStop = await h.rawApi("POST", `/api/spaces/winter/s2/runs/${sse.runId}/stop`, {});
  assert.equal(firstStop.status, 202);
  assert.equal(firstStop.json.state, "stop_requested");
  assert.equal(firstStop.json.stopRequested, true);
  assert.equal(firstStop.json.alreadyTerminal, false);
  assert.equal(firstStop.json.abortReason, "user_stop");

  // Duplicate stop while still unwinding -> 202 stop_requested (idempotent in-flight).
  const inFlightDup = await h.rawApi("POST", `/api/spaces/winter/s2/runs/${sse.runId}/stop`);
  assert.equal(inFlightDup.status, 202);
  assert.equal(inFlightDup.json.state, "stop_requested");
  assert.equal(inFlightDup.json.abortReason, "user_stop");

  releaseStep2();
  await sse.readRest();

  // Subsequent step 2 tool write & step 3 model call MUST NOT execute.
  assert.equal(modelCalls, 2);
  const finalNote = await h.rawApi("GET", `/api/spaces/winter/notes/${note.id}`);
  assert.equal((finalNote.json.note as { revision: number }).revision, 2);

  // Attempt settled as `aborted` (NOT overwritten to `failed_dirty`) and preserved dispatchedEffectIds.
  const attempt = await h.waitForAttemptSettled("winter", sse.runId);
  assert.ok(attempt);
  assert.equal(attempt.status, "aborted");
  assert.ok(attempt.dispatchedEffectIds.includes(`note:${note.id}`));
  assert.ok(attempt.endedAtMs !== null);
  assert.equal(h.daemon.store.attempts.settleAttempt(attempt.attemptId, "failed_dirty"), false);
  assert.equal(h.daemon.store.attempts.getAttempt(attempt.attemptId)?.status, "aborted");

  // Post-settlement duplicate /stop: owner gets idempotent 200 aborted; other principal gets 403.
  const settledOwner = await h.rawApi("POST", `/api/spaces/winter/s2/runs/${sse.runId}/stop`, {});
  assert.equal(settledOwner.status, 200);
  assert.equal(settledOwner.json.state, "aborted");
  assert.equal(settledOwner.json.alreadyTerminal, true);
  assert.equal(settledOwner.json.attemptStatus, "aborted");
  assert.equal(settledOwner.json.abortReason, "user_stop");

  const settledOther = await h.rawApi("POST", `/api/spaces/winter/s2/runs/${sse.runId}/stop`, {}, "other");
  assert.equal(settledOther.status, 403);

  // After restart, aborted run has no persisted s2_trace -> ownership cannot be verified -> fail closed 403.
  await h.restart();
  const afterRestart = await h.rawApi("POST", `/api/spaces/winter/s2/runs/${sse.runId}/stop`, {});
  assert.equal(afterRestart.status, 403);
  assert.match(String(afterRestart.json.error), /RunOwnershipUnverifiable/);
});

test("A3-2a-0: completed run preserves legacy path, returns 200 completed across restart, and guards terminal-state race", async (t) => {
  const h = createA3StopHarness(t);
  await h.start();

  const sp = await h.rawApi("POST", "/api/spaces", { id: "winter", name: "冬季刊" });
  assert.equal(sp.status, 201);

  h.faux.setResponses([() => fauxAssistantMessage([fauxText("已完成整理。")])]);
  const doneTurn = await h.rawApi("POST", "/api/runtime/turn", {
    spaceId: "winter",
    conversationId: "conv-done",
    prompt: "整理摘要",
    explicitWeight: "heavyweight",
  });
  assert.equal(doneTurn.status, 200);
  const runId = String(doneTurn.json.runId);
  const attempt = h.daemon.store.attempts.getLatestByRunId("winter", runId);
  assert.equal(attempt?.status, "completed");

  const stopCompleted = await h.rawApi("POST", `/api/spaces/winter/s2/runs/${runId}/stop`, {});
  assert.equal(stopCompleted.status, 200);
  assert.equal(stopCompleted.json.state, "completed");
  assert.equal(stopCompleted.json.alreadyTerminal, true);
  assert.equal(stopCompleted.json.attemptStatus, "completed");
  assert.equal(stopCompleted.json.abortReason, undefined);

  // Terminal-state race: active entry momentarily still present after signal-bound attempt settled `completed`.
  const raceCtrl = new AbortController();
  h.daemon.store.attempts.bindSignalAttempt(raceCtrl.signal, attempt!.attemptId);
  const raceAborts = new Map<string, ActiveS2RunAbort>([
    [runId, { spaceId: "winter", botId: null, ownerActorId: "human:editor", controller: raceCtrl }],
  ]);
  const raceApp = createSyntheticStopApp(h.daemon, h.dataDir, raceAborts);
  const raceRes = await raceApp.request(`/api/spaces/winter/s2/runs/${runId}/stop`, { method: "POST" });
  assert.equal(raceRes.status, 200);
  const raceJson = (await raceRes.json()) as Record<string, unknown>;
  assert.equal(raceJson.state, "completed");
  assert.equal(raceCtrl.signal.aborted, false, "already-settled run must not be aborted during cleanup race");

  // After restart, persisted s2_trace proves ownership -> owner gets 200 completed, other gets 403.
  await h.restart();
  const postRestartOwner = await h.rawApi("POST", `/api/spaces/winter/s2/runs/${runId}/stop`, {});
  assert.equal(postRestartOwner.status, 200);
  assert.equal(postRestartOwner.json.state, "completed");
  assert.equal(postRestartOwner.json.alreadyTerminal, true);

  const postRestartOther = await h.rawApi("POST", `/api/spaces/winter/s2/runs/${runId}/stop`, {}, "other");
  assert.equal(postRestartOther.status, 403);
});

test("A3-2a-0: aborted run never fails over to fallback executor and non-user aborts never claim user_stop", async (t) => {
  const h = createA3StopHarness(t, { withBackupModel: true });
  await h.start();

  const backupProvider = h.backup!.provider.id;
  const backupModelId = h.backup!.models[0]!.id;
  const sp = await h.rawApi("POST", "/api/spaces", {
    id: "winter",
    name: "冬季刊",
    capabilities: { allowedFallbackProviders: [backupProvider] },
  });
  assert.equal(sp.status, 201);

  let backupCalls = 0;
  h.backup!.setResponses([
    () => {
      backupCalls += 1;
      return fauxAssistantMessage([fauxText("fallback replay must never run")]);
    },
  ]);

  // 1. Explicit /stop with fallbackCandidates configured -> 0 fallback calls.
  let entered1!: () => void;
  const onEntered1 = new Promise<void>((r) => { entered1 = r; });
  let release1!: () => void;
  const gate1 = new Promise<void>((r) => { release1 = r; });
  h.faux.setResponses([
    async () => {
      entered1();
      await gate1;
      throw new Error("503 overloaded");
    },
  ]);
  const sse1 = await h.openSseMeta({
    spaceId: "winter",
    conversationId: "conv-no-failover",
    prompt: "测试禁换执行器重放",
    explicitWeight: "heavyweight",
    fallbackCandidates: [{ harness: "s2", provider: backupProvider, modelId: backupModelId }],
  });
  await onEntered1;
  const stop1 = await h.rawApi("POST", `/api/spaces/winter/s2/runs/${sse1.runId}/stop`, {});
  assert.equal(stop1.status, 202);
  release1();
  await sse1.readRest();
  assert.equal(backupCalls, 0, "aborted run must NEVER fail over to another executor");
  assert.equal((await h.waitForAttemptSettled("winter", sse1.runId))?.status, "aborted");

  // 2. Compat-mode SSE disconnect (NO /stop call) -> settles `aborted` with `signal_aborted` (NOT `user_stop`).
  let entered2!: () => void;
  const onEntered2 = new Promise<void>((r) => { entered2 = r; });
  let release2!: () => void;
  const gate2 = new Promise<void>((r) => { release2 = r; });
  h.faux.setResponses([
    async () => {
      entered2();
      await gate2;
      return fauxAssistantMessage([fauxText("disconnected")]);
    },
  ]);
  const clientDropCtrl = new AbortController();
  const sse2 = await h.openSseMeta(
    { spaceId: "winter", conversationId: "conv-drop", prompt: "断线对照", explicitWeight: "heavyweight" },
    "owner",
    clientDropCtrl.signal,
  );
  await onEntered2;
  clientDropCtrl.abort();
  await sse2.readRest();
  // Give the local TCP teardown a brief tick to reach http-bridge abort before releasing model step.
  await new Promise((r) => setTimeout(r, 40));
  release2();
  const settledDrop = await h.waitForAttemptSettled("winter", sse2.runId);
  assert.equal(settledDrop?.status, "aborted");
  const afterDrop = await h.rawApi("POST", `/api/spaces/winter/s2/runs/${sse2.runId}/stop`, {});
  assert.equal(afterDrop.status, 200);
  assert.equal(afterDrop.json.state, "aborted");
  assert.equal(afterDrop.json.abortReason, "signal_aborted");

  // 3. Real authority revocation (`POST /api/mandates/:id/flip` -> `abortS2RunsForTarget`) preserves `authority_revoked`.
  const createdMandate = await h.rawApi("POST", "/api/mandates", {
    spaceId: "winter",
    title: "编辑范围",
    statement: "仅限草稿整理",
  });
  assert.equal(createdMandate.status, 201);
  const mandateId = String((createdMandate.json.mandate as { id: string }).id);

  let entered3!: () => void;
  const onEntered3 = new Promise<void>((r) => { entered3 = r; });
  let release3!: () => void;
  const gate3 = new Promise<void>((r) => { release3 = r; });
  h.faux.setResponses([
    async () => {
      entered3();
      await gate3;
      return fauxAssistantMessage([fauxText("revoked")]);
    },
  ]);
  const sse3 = await h.openSseMeta({
    spaceId: "winter",
    conversationId: "conv-revoke",
    prompt: "撤权原因对照",
    explicitWeight: "heavyweight",
  });
  await onEntered3;
  const flipped = await h.rawApi("POST", `/api/mandates/${mandateId}/flip`, { reason: "停止当前权限" });
  assert.equal(flipped.status, 200);
  const stopDuringRevoke = await h.rawApi("POST", `/api/spaces/winter/s2/runs/${sse3.runId}/stop`, {});
  assert.equal(stopDuringRevoke.status, 202);
  assert.equal(stopDuringRevoke.json.abortReason, "authority_revoked");
  assert.equal(stopDuringRevoke.json.stopRequested, false);
  release3();
  await sse3.readRest();
  assert.equal((await h.waitForAttemptSettled("winter", sse3.runId))?.status, "aborted");
  const afterRevoke = await h.rawApi("POST", `/api/spaces/winter/s2/runs/${sse3.runId}/stop`, {});
  assert.equal(afterRevoke.status, 200);
  assert.equal(afterRevoke.json.state, "aborted");
  assert.equal(afterRevoke.json.abortReason, "authority_revoked");
});

test("A3-2a-0: rejects shared spaces, archived spaces, bot turns, unknown-owner active runs, and shredded spaces", async (t) => {
  const h = createA3StopHarness(t);
  await h.start();

  const personal = await h.rawApi("POST", "/api/spaces", { id: "winter", name: "冬季刊" });
  assert.equal(personal.status, 201);
  const shared = await h.rawApi("POST", "/api/shared-spaces", { name: "多人共享空间" });
  assert.equal(shared.status, 201);
  const sharedId = String((shared.json.space as { id: string }).id);

  assert.equal((await h.rawApi("POST", `/api/spaces/${sharedId}/s2/runs/run_any/stop`, {})).status, 403);

  // Real mounted Bot turn in personal space -> rejected 403 RunScopeUnsupported without aborting the bot turn.
  const createdBot = await h.rawApi("POST", "/api/bots", {
    name: "版式助手",
    handle: "layout",
    personaPrompt: "你是版式校对助手。",
  });
  assert.equal(createdBot.status, 201);
  const botId = String((createdBot.json.bot as { id: string }).id);
  const mountedBot = await h.rawApi("POST", "/api/spaces/winter/bots", { botId });
  assert.equal(mountedBot.status, 201);

  let botEntered!: () => void;
  const onBotEntered = new Promise<void>((r) => { botEntered = r; });
  let releaseBot!: () => void;
  const botGate = new Promise<void>((r) => { releaseBot = r; });
  h.faux.setResponses([
    async () => {
      botEntered();
      await botGate;
      return fauxAssistantMessage([fauxText("Bot 回合正常结束")]);
    },
  ]);
  const botSse = await h.openSseMeta({
    spaceId: "winter",
    conversationId: "conv-bot",
    targetBotId: botId,
    prompt: "检查排版",
    explicitWeight: "heavyweight",
  });
  await onBotEntered;
  const stopBot = await h.rawApi("POST", `/api/spaces/winter/s2/runs/${botSse.runId}/stop`, {});
  assert.equal(stopBot.status, 403);
  assert.match(String(stopBot.json.error), /RunScopeUnsupported/);
  releaseBot();
  const botFrames = await botSse.readRest();
  assert.ok(botFrames.some((f) => f.event === "done"), "rejected stop must not abort the bot run");

  // Unknown-owner active run -> rejected 403 RunOwnershipUnknown without aborting.
  const anonOwnerCtrl = new AbortController();
  const synthApp = createSyntheticStopApp(
    h.daemon,
    h.dataDir,
    new Map([["run_unknown_owner", { spaceId: "winter", botId: null, controller: anonOwnerCtrl }]]),
  );
  const unknownOwnerRes = await synthApp.request("/api/spaces/winter/s2/runs/run_unknown_owner/stop", { method: "POST" });
  assert.equal(unknownOwnerRes.status, 403);
  assert.equal(anonOwnerCtrl.signal.aborted, false);

  // Archived space -> 409; shredded space -> 410.
  assert.equal((await h.rawApi("POST", "/api/spaces/winter/archive", {})).status, 200);
  assert.equal((await h.rawApi("POST", "/api/spaces/winter/s2/runs/run_any/stop", {})).status, 409);

  const disposable = await h.rawApi("POST", "/api/spaces", { id: "forget-me", name: "待遗忘" });
  assert.equal(disposable.status, 201);
  const disposableSpace = disposable.json.space as { id: string; compartmentId: string };
  h.daemon.store.attempts.recordRunRuntimeMeta({
    spaceId: disposableSpace.id,
    runId: "run_shred_target",
    botId: null,
    ownerActorId: "human:editor",
    abortReason: "user_stop",
  });
  assert.equal((await h.rawApi("POST", `/api/compartments/${disposableSpace.compartmentId}/shred`, {})).status, 200);
  assert.equal(h.daemon.store.attempts.getRunRuntimeMeta(disposableSpace.id, "run_shred_target"), null);
  assert.equal((await h.rawApi("POST", "/api/spaces/forget-me/s2/runs/run_any/stop", {})).status, 410);
});
