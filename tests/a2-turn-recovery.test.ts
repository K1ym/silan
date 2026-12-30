import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createDaemon, HUMAN_PORT_ID, type DaemonAuthContext, type DaemonConfig } from "../apps/daemon/src/index.ts";
import { loadS2ResumeSnapshot } from "../apps/daemon/src/s2/trajectory-store.ts";

const sha256 = (text: string) => crypto.createHash("sha256").update(text, "utf8").digest("hex");

function createA2Harness(t: test.TestContext, opts?: { kernelConfig?: DaemonConfig["kernelConfig"] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a2-"));
  const mount = path.join(dir, "manuscripts");
  fs.mkdirSync(mount);
  const faux = fauxProvider({
    api: "openai-responses",
    provider: "faux-a2",
    models: [{ id: "faux-1", cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
  });
  const models = createModels();
  models.setProvider(faux.provider);
  const open = () => createDaemon({
    dataDir: path.join(dir, "data"),
    port: 0,
    models,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    kernelConfig: opts?.kernelConfig,
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0].id },
    authenticator({ authorization }): DaemonAuthContext {
      if (authorization === "Bearer owner") return { ok: true, principal: "editor", isHuman: true };
      if (authorization === "Bearer other") return { ok: true, principal: "other", isHuman: true };
      if (authorization === "Bearer scoped") return { ok: true, principal: "editor", isHuman: true, spaceId: "winter" };
      if (authorization === "Bearer anon") return { ok: true, principal: "anonymous", isHuman: true };
      if (authorization === "Bearer bot") return { ok: true, principal: "editor", isHuman: false, spaceId: "winter" };
      return { ok: false };
    },
  });
  let daemon: Awaited<ReturnType<typeof open>>;
  t.after(async () => {
    try { await daemon?.close(); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  const start = async () => { daemon = await open(); return daemon; };
  const restart = async () => { await daemon.close(); daemon = await open(); return daemon; };
  async function rawApi(method: "GET" | "POST" | "PATCH" | "DELETE", route: string, body?: unknown, token = "owner") {
    const res = await fetch(daemon.url + route, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    });
    return { status: res.status, ok: res.ok, json: await res.json() };
  }
  async function api(route: string, body?: unknown, token = "owner", status?: number) {
    const res = await rawApi(body !== undefined ? "POST" : "GET", route, body, token);
    assert.ok(status === undefined ? res.ok : res.status === status, JSON.stringify(res));
    return res.json;
  }
  return { dir, mount, faux, start, restart, rawApi, api, get daemon() { return daemon; } };
}

test("A2: only an owner's visible, intact pending batch is discoverable, without consuming the wake", async t => {
  const h = createA2Harness(t);
  await h.start();
  const { api, faux, mount } = h;
  const { space } = await api("/api/spaces", { id: "winter", name: "冬季刊", mountedFolders: [mount] });
  const base = "/api/spaces/winter";
  const history = base + "/turns?conversationId=issue";
  const query = history + "&includeRecovery=1";
  const readHint = async () => (await api(query)).turns[0].recovery;
  const files = ["cover.md", "contents.md"].map(name => ({
    path: name, newContent: "已核对", expectedPreState: { existed: false, sha256: null }, createParents: true,
  }));
  let calls = 0;
  faux.setResponses([
    () => {
      calls++;
      return fauxAssistantMessage([
        fauxToolCall("files_patch_batch", { summary: "核对两份稿件", files, notes: [] }, { id: "edit" }),
      ], { stopReason: "toolUse" });
    },
    () => { calls++; return fauxAssistantMessage([fauxText("封面和目录均已核对。")]); },
  ]);
  const turn = await api("/api/runtime/turn", {
    spaceId: space.id, conversationId: "issue", prompt: "核对封面和目录", explicitWeight: "heavyweight",
  });
  assert.ok(turn.suspendedFiberId);
  const expected = { batchId: turn.batchIds[0], suspendedFiberId: turn.suspendedFiberId };
  const ordinary = (await api(history)).turns[0];
  assert.equal(ordinary.id, turn.turnId);
  assert.ok(!("recovery" in ordinary));
  assert.deepEqual((await api(query)).turns, [{ ...ordinary, recovery: expected }]);
  // Repeated read-only query does not consume the wake or produce writes.
  assert.deepEqual((await api(query)).turns, [{ ...ordinary, recovery: expected }]);
  assert.equal((await api(base + "/turns?includeRecovery=1")).turns[0].recovery, undefined);
  for (const principal of ["other", "scoped", "anon", "bot"]) {
    assert.equal((await api(query, undefined, principal)).turns[0].recovery, undefined);
  }
  await h.restart();
  assert.deepEqual(await readHint(), expected, "survives a daemon restart while awaiting approval");

  // Exercise encrypted record validation, restoring the original evidence before actual approval.
  const corrupt = async (key: string, fields: Record<string, unknown>) => {
    const store = h.daemon.envelopeStore;
    const original = store.loadCompartmentArtifact<Record<string, unknown>>(space.compartmentId, "sessions", key);
    assert.ok(original);
    try {
      store.saveCompartmentArtifact(space.compartmentId, "sessions", key, { ...original, ...fields });
      assert.equal(await readHint(), undefined, Object.keys(fields).join(","));
    } finally {
      store.saveCompartmentArtifact(space.compartmentId, "sessions", key, original);
    }
  };
  await corrupt("batch_" + expected.batchId, { manifestDigestSha256: "0".repeat(64) });
  await corrupt("batch_" + expected.batchId, { conflictPaths: ["cover.md"] });
  await corrupt("s2_fiber_" + expected.suspendedFiberId, { hasResumeSnapshot: false });
  await corrupt("s2_fiber_" + expected.suspendedFiberId, { authorityEpoch: 0 });
  const snapshot = "s2_resume_" + expected.suspendedFiberId;
  await corrupt(snapshot, { priorCostUsd: 1000000 });
  await corrupt(snapshot, { conversationId: "other" });
  await corrupt(snapshot, { botId: "unexpected" });
  await corrupt(snapshot, { history: [] });
  assert.deepEqual(await readHint(), expected);
  assert.deepEqual(fs.readdirSync(mount), []);
  assert.equal(calls, 1);
  const resume = base + "/s2/fibers/" + expected.suspendedFiberId + "/resume";
  const body = { approved: true, continueRun: true };
  const result = await api(resume, body);
  assert.equal(result.status, "committed");
  assert.equal(result.continuationCompleted, true);
  assert.equal(result.replyText, "封面和目录均已核对。");
  const [finished] = (await api(query)).turns;
  assert.equal(finished.recovery, undefined);
  assert.equal(finished.assistantReply, result.replyText);
  await api(resume, body, "owner", 409);
  assert.equal(calls, 2);
  for (const file of files) assert.equal(fs.readFileSync(path.join(mount, file.path), "utf8"), file.newContent);
});

test("A2: two independent clients concurrently confirming the same pause point apply strictly once, and default resume does not continue", async t => {
  const h = createA2Harness(t);
  await h.start();
  const { api, rawApi, faux, mount } = h;
  fs.writeFileSync(path.join(mount, "cover.md"), "旧封面", "utf8");
  const { space } = await api("/api/spaces", { id: "winter", name: "冬季刊", mountedFolders: [mount] });
  const base = "/api/spaces/winter";
  const query = base + "/turns?conversationId=race&includeRecovery=1";
  const files = [
    { path: "cover.md", newContent: "新封面", expectedPreState: { existed: true, sha256: sha256("旧封面") }, createParents: true },
    { path: "contents.md", newContent: "新目录", expectedPreState: { existed: false, sha256: null }, createParents: true },
  ];
  let calls = 0;
  faux.setResponses([
    () => {
      calls++;
      return fauxAssistantMessage([
        fauxToolCall("files_patch_batch", { summary: "双端并发确认测试", files, notes: [] }, { id: "edit-race" }),
      ], { stopReason: "toolUse" });
    },
    () => {
      calls++;
      return fauxAssistantMessage([fauxText("双端并发确认后仅生效一次。")]);
    },
  ]);

  const turn = await api("/api/runtime/turn", {
    spaceId: space.id, conversationId: "race", prompt: "更新封面和目录", explicitWeight: "heavyweight",
  });
  assert.ok(turn.suspendedFiberId);
  const expected = { batchId: turn.batchIds[0], suspendedFiberId: turn.suspendedFiberId };

  // Restart daemon to ensure recovery and once-only concurrency do not rely on in-process cache.
  await h.restart();
  assert.deepEqual((await api(query)).turns[0].recovery, expected);

  const resumeUrl = base + "/s2/fibers/" + expected.suspendedFiberId + "/resume";
  const cursorBefore = h.daemon.store.getLatestCursor();
  const [clientA, clientB] = await Promise.all([
    rawApi("POST", resumeUrl, { approved: true, continueRun: true }, "owner"),
    rawApi("POST", resumeUrl, { approved: true, continueRun: true }, "owner"),
  ]);
  const responses = [clientA, clientB];
  const winners = responses.filter(r => r.status === 200);
  const losers = responses.filter(r => r.status === 409);
  assert.equal(winners.length, 1, JSON.stringify(responses));
  assert.equal(losers.length, 1, JSON.stringify(responses));
  assert.equal(winners[0]!.json.status, "committed");
  assert.equal(winners[0]!.json.continuationCompleted, true);
  assert.equal(winners[0]!.json.replyText, "双端并发确认后仅生效一次。");
  assert.match(String(losers[0]!.json.error ?? ""), /FiberAlreadySettled/);

  // Verify actual artifacts, execution count, single commit event, final reply, and re-entry state.
  assert.equal(calls, 2, "model must run once on initial turn and strictly once on continuation");
  assert.equal(fs.readFileSync(path.join(mount, "cover.md"), "utf8"), "新封面");
  assert.equal(fs.readFileSync(path.join(mount, "contents.md"), "utf8"), "新目录");
  const commitEvents = h.daemon.store
    .getEventsAfter(cursorBefore, 100)
    .events
    .filter(e => e.type === "batch_coedit.committed" && e.entityId === expected.batchId);
  assert.equal(commitEvents.length, 1, "batch_coedit.committed must fire strictly once");
  assert.equal(
    loadS2ResumeSnapshot({ dataDir: path.join(h.dir, "data"), kernel: h.daemon.kernel, compartmentId: space.compartmentId, fiberId: expected.suspendedFiberId }),
    null,
  );
  const { batch: settledBatch } = await api(`${base}/s2/batches/${expected.batchId}`);
  assert.equal(settledBatch.status, "committed");
  assert.deepEqual(settledBatch.ambiguousEffectIds, []);
  const [afterRace] = (await api(query)).turns;
  assert.equal(afterRace.recovery, undefined);
  assert.equal(afterRace.assistantReply, "双端并发确认后仅生效一次。");
  assert.equal((await rawApi("POST", resumeUrl, { approved: true, continueRun: true }, "owner")).status, 409);

  // Verify default continueRun=false is preserved and consumes the recovery hint cleanly.
  faux.setResponses([
    () => {
      calls++;
      return fauxAssistantMessage([
        fauxToolCall("files_patch_batch", {
          summary: "默认不续跑测试",
          files: [{ path: "default-only.md", newContent: "仅提交", expectedPreState: { existed: false, sha256: null }, createParents: true }],
          notes: [],
        }, { id: "edit-default" }),
      ], { stopReason: "toolUse" });
    },
    () => {
      calls++;
      return fauxAssistantMessage([fauxText("不应该被调用")]);
    },
  ]);
  const defaultTurn = await api("/api/runtime/turn", {
    spaceId: space.id, conversationId: "default-no-continue", prompt: "写入 default-only.md", explicitWeight: "heavyweight",
  });
  assert.ok(defaultTurn.suspendedFiberId);
  const defaultQuery = base + "/turns?conversationId=default-no-continue&includeRecovery=1";
  assert.deepEqual((await api(defaultQuery)).turns[0].recovery, {
    batchId: defaultTurn.batchIds[0], suspendedFiberId: defaultTurn.suspendedFiberId,
  });
  const defaultResume = await api(base + "/s2/fibers/" + defaultTurn.suspendedFiberId + "/resume", { approved: true });
  assert.equal(defaultResume.status, "committed");
  assert.equal(defaultResume.continuationCompleted, undefined);
  assert.equal(calls, 3, "omitting continueRun must not trigger a continuation model call");
  assert.equal(fs.readFileSync(path.join(mount, "default-only.md"), "utf8"), "仅提交");
  assert.equal((await api(defaultQuery)).turns[0].recovery, undefined);
  await api(base + "/s2/fibers/" + defaultTurn.suspendedFiberId + "/resume", { approved: true }, "owner", 409);
});

test("A2: authorization, lifecycle, consumed, and out-of-scope paths never expose actionable recovery", async t => {
  const h = createA2Harness(t);
  await h.start();
  const { api, rawApi, faux, mount } = h;
  const { space } = await api("/api/spaces", { id: "winter", name: "冬季刊", mountedFolders: [mount] });
  const base = "/api/spaces/winter";
  let calls = 0;

  const suspendBatch = async (conversationId: string, fileName: string, callId: string) => {
    faux.setResponses([
      () => {
        calls++;
        return fauxAssistantMessage([
          fauxToolCall("files_patch_batch", {
            summary: `写入 ${fileName}`,
            files: [{ path: fileName, newContent: `内容:${fileName}`, expectedPreState: { existed: false, sha256: null }, createParents: true }],
            notes: [],
          }, { id: callId }),
        ], { stopReason: "toolUse" });
      },
      () => {
        calls++;
        return fauxAssistantMessage([fauxText("意外续跑")]);
      },
    ]);
    const turn = await api("/api/runtime/turn", {
      spaceId: space.id, conversationId, prompt: `写 ${fileName}`, explicitWeight: "heavyweight",
    });
    assert.ok(turn.suspendedFiberId);
    return {
      turnId: String(turn.turnId),
      batchId: String(turn.batchIds[0]),
      fiberId: String(turn.suspendedFiberId),
      query: `${base}/turns?conversationId=${conversationId}&includeRecovery=1`,
      resume: `${base}/s2/fibers/${String(turn.suspendedFiberId)}/resume`,
    };
  };

  // 1. Mandate added (changes mandateFingerprint without bumping authorityEpoch) -> hidden & POST 409 wake_rejected
  const m1 = await suspendBatch("conv-mandate-add", "m1.md", "tc-m1");
  assert.deepEqual((await api(m1.query)).turns[0].recovery, { batchId: m1.batchId, suspendedFiberId: m1.fiberId });
  const { mandate } = await api("/api/mandates", {
    spaceId: space.id, title: "口径调整", statement: "先停一下，别直接改稿",
  }, "owner", 201);
  assert.equal((await api(m1.query)).turns[0].recovery, undefined, "mandateFingerprint change must hide recovery");
  const m1Res = await rawApi("POST", m1.resume, { approved: true, continueRun: true });
  assert.equal(m1Res.status, 409);
  assert.equal(m1Res.json.status, "wake_rejected");
  assert.equal(m1Res.json.reason, "MandateFingerprintChanged");
  assert.equal(fs.existsSync(path.join(mount, "m1.md")), false);
  assert.equal((await api(m1.query)).turns[0].recovery, undefined);

  // 2. Mandate flipped (bumps authorityEpoch) -> hidden & POST 409 wake_rejected
  const m2 = await suspendBatch("conv-mandate-flip", "m2.md", "tc-m2");
  assert.deepEqual((await api(m2.query)).turns[0].recovery, { batchId: m2.batchId, suspendedFiberId: m2.fiberId });
  await api(`/api/mandates/${mandate.id}/flip`, { reason: "反光", replacementStatement: "改用哑光纸" });
  assert.equal((await api(m2.query)).turns[0].recovery, undefined, "authorityEpoch bump must hide recovery");
  const m2Res = await rawApi("POST", m2.resume, { approved: true, continueRun: true });
  assert.equal(m2Res.status, 409);
  assert.equal(m2Res.json.status, "wake_rejected");
  assert.equal(m2Res.json.reason, "AuthorityEpochOrLeaseExpired");
  assert.equal(fs.existsSync(path.join(mount, "m2.md")), false);
  assert.equal((await api(m2.query)).turns[0].recovery, undefined);

  // 3. Space policy override & unmounted folders -> hidden in read-only recovery
  const m3 = await suspendBatch("conv-policy", "m3.md", "tc-m3");
  assert.deepEqual((await api(m3.query)).turns[0].recovery, { batchId: m3.batchId, suspendedFiberId: m3.fiberId });
  assert.equal((await rawApi("PATCH", base, { capabilities: { harnessPolicyOverride: { loop: { maxToolSteps: 4 } } } })).status, 200);
  assert.equal((await api(m3.query)).turns[0].recovery, undefined, "policy hash drift must hide recovery");
  assert.equal((await rawApi("PATCH", base, { capabilities: null })).status, 200);
  assert.deepEqual((await api(m3.query)).turns[0].recovery, { batchId: m3.batchId, suspendedFiberId: m3.fiberId });
  assert.equal((await rawApi("PATCH", base, { mountedFolders: [] })).status, 200);
  assert.equal((await api(m3.query)).turns[0].recovery, undefined, "removing mounted folders must hide file-batch recovery");
  assert.equal((await rawApi("PATCH", base, { mountedFolders: [mount] })).status, 200);

  // 4. Space archived -> hidden & POST 409 SpaceArchived
  await api(`${base}/archive`, { reason: "暂停冬季刊" });
  assert.equal((await api(m3.query)).turns[0].recovery, undefined, "archived space must hide recovery");
  const archRes = await rawApi("POST", m3.resume, { approved: true, continueRun: true });
  assert.equal(archRes.status, 409);
  assert.match(String(archRes.json.error ?? ""), /SpaceArchived/);
  await api(`${base}/wake`, { reason: "重新打开" });

  // 5. Rejected batch & failed continuation -> never re-exposed
  const rej = await api(m3.resume, { approved: false });
  assert.equal(rej.status, "rejected");
  assert.equal((await api(m3.query)).turns[0].recovery, undefined);
  assert.equal((await rawApi("POST", m3.resume, { approved: true })).status, 409);
  assert.equal(fs.existsSync(path.join(mount, "m3.md")), false);

  const failCont = await suspendBatch("conv-cont-fail", "m4.md", "tc-m4");
  const initialReply = (await api(failCont.query)).turns[0].assistantReply;
  faux.setResponses([
    () => fauxAssistantMessage([], { stopReason: "error", errorMessage: "simulated continuation failure" }),
  ]);
  const contFailRes = await api(failCont.resume, { approved: true, continueRun: true });
  assert.equal(contFailRes.status, "committed");
  assert.equal(contFailRes.continuationCompleted, false);
  assert.equal(fs.readFileSync(path.join(mount, "m4.md"), "utf8"), "内容:m4.md");
  const [afterContFail] = (await api(failCont.query)).turns;
  assert.equal(afterContFail.recovery, undefined, "failed continuation must not re-expose committed batch");
  assert.equal(afterContFail.assistantReply, initialReply);
  assert.equal((await rawApi("POST", failCont.resume, { approved: true, continueRun: true })).status, 409);

  // 6. Snapshot missing matching toolResult -> hidden in read-only recovery
  const m5 = await suspendBatch("conv-trunc-snap", "m5.md", "tc-m5");
  const snapKey = "s2_resume_" + m5.fiberId;
  const origSnap = h.daemon.envelopeStore.loadCompartmentArtifact<{ history: Array<{ role: string; toolCallId?: string }> }>(
    space.compartmentId, "sessions", snapKey,
  );
  assert.ok(origSnap);
  h.daemon.envelopeStore.saveCompartmentArtifact(space.compartmentId, "sessions", snapKey, {
    ...origSnap,
    history: origSnap.history.filter(msg => !(msg.role === "toolResult" && msg.toolCallId === "tc-m5")),
  });
  assert.equal((await api(m5.query)).turns[0].recovery, undefined, "snapshot missing pending toolResult must hide recovery");
  h.daemon.envelopeStore.saveCompartmentArtifact(space.compartmentId, "sessions", snapKey, origSnap);

  // 7. Shredding another compartment with a Ring-0 record bumps compartment_epoch -> POST 409 Tombstoned, then hidden
  const { space: disposable } = await api("/api/spaces", { id: "temp-shred", name: "临时空间" });
  h.daemon.kernel.appendRecord({
    id: "rec-temp-shred",
    compartment: disposable.compartmentId,
    worldScope: "real",
    modality: "Is",
    provenance: "stated",
    portId: HUMAN_PORT_ID,
    plaintext: "待彻底遗忘的记录",
    sensitive: false,
    indexInFts: false,
  });
  const delRes = await rawApi("DELETE", `/api/spaces/${disposable.id}`);
  assert.equal(delRes.status, 200);
  const tombRes = await rawApi("POST", m5.resume, { approved: true, continueRun: true });
  assert.equal(tombRes.status, 409);
  assert.equal(tombRes.json.status, "wake_rejected");
  assert.equal(tombRes.json.wakeState, "Tombstoned");
  assert.equal(tombRes.json.reason, "CompartmentShredEpochChanged");
  assert.equal(fs.existsSync(path.join(mount, "m5.md")), false);
  assert.equal((await api(m5.query)).turns[0].recovery, undefined, "stale fiber after Tombstoned wake must not remain discoverable");

  // 8. Standalone batch, request_confirmation fiber, and Bot turn -> excluded from A2 recovery
  const standalone = await api(`${base}/s2/batches`, {
    summary: "独立批次",
    files: [{ path: "standalone.md", newContent: "独立", expectedPreState: { existed: false, sha256: null }, createParents: true }],
    notes: [],
    forceAsk: true,
  }, "owner", 202);
  assert.ok(standalone.fiberId);
  faux.setResponses([
    () => {
      calls++;
      return fauxAssistantMessage([
        fauxToolCall("request_confirmation", { summary: "普通确认" }, { id: "tc-confirm" }),
      ], { stopReason: "toolUse" });
    },
  ]);
  const confTurn = await api("/api/runtime/turn", {
    spaceId: space.id, conversationId: "conv-confirm", prompt: "确认一下", explicitWeight: "heavyweight",
  });
  assert.ok(confTurn.suspendedFiberId);
  assert.equal((await api(`${base}/turns?conversationId=conv-confirm&includeRecovery=1`)).turns[0].recovery, undefined);

  const { bot } = await api("/api/bots", {
    name: "协作者", handle: "helperbot", personaPrompt: "协助整理",
    capPreset: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true, maxSpendUsdPerTurn: 1 },
  }, "owner", 201);
  await api(`${base}/bots`, { botId: bot.id }, "owner", 201);
  faux.setResponses([
    () => {
      calls++;
      return fauxAssistantMessage([
        fauxToolCall("files_patch_batch", {
          summary: "Bot 批改",
          files: [{ path: "bot-edit.md", newContent: "bot", expectedPreState: { existed: false, sha256: null }, createParents: true }],
          notes: [],
        }, { id: "tc-bot-batch" }),
      ], { stopReason: "toolUse" });
    },
  ]);
  const botTurn = await api("/api/runtime/turn", {
    spaceId: space.id, conversationId: "conv-bot", targetBotId: bot.id, prompt: "写一份草稿", explicitWeight: "heavyweight",
  });
  assert.ok(botTurn.suspendedFiberId);
  assert.equal((await api(`${base}/turns?conversationId=conv-bot&includeRecovery=1`)).turns[0].recovery, undefined);
  assert.equal(calls, 7, "rejected/stale/tombstoned paths must not trigger continuation LLM calls");

  // 9. Forgetting/deleting the space itself removes access to both turns and resume
  const forgot = await suspendBatch("conv-forgot", "forgot.md", "tc-forgot");
  assert.deepEqual((await api(forgot.query)).turns[0].recovery, { batchId: forgot.batchId, suspendedFiberId: forgot.fiberId });
  assert.equal((await rawApi("DELETE", base)).status, 200);
  assert.equal((await rawApi("GET", forgot.query)).status, 404);
  assert.equal((await rawApi("POST", forgot.resume, { approved: true, continueRun: true })).status, 404);
});

test("A2: OutcomeUnknown halts continuation without replay and blocks read-only recovery", async t => {
  let failDirFsync = false;
  const h = createA2Harness(t, {
    kernelConfig: {
      faultHooks: {
        failDirFsyncWithEio: () => failDirFsync,
      },
    },
  });
  await h.start();
  const { api, rawApi, faux, mount } = h;
  const { space } = await api("/api/spaces", { id: "winter", name: "冬季刊", mountedFolders: [mount] });
  const base = "/api/spaces/winter";

  // Part A: Live OutcomeUnknown during POST /resume with continueRun=true MUST halt continuation (0 replay, 0 extra LLM calls).
  let calls = 0;
  faux.setResponses([
    () => {
      calls++;
      return fauxAssistantMessage([
        fauxToolCall("files_patch_batch", {
          summary: "触发 OutcomeUnknown",
          files: [{ path: "unknown.md", newContent: "未知状态内容", expectedPreState: { existed: false, sha256: null }, createParents: true }],
          notes: [],
        }, { id: "tc-unk-live" }),
      ], { stopReason: "toolUse" });
    },
    () => {
      calls++;
      return fauxAssistantMessage([
        fauxToolCall("files_patch_batch", {
          summary: "禁止的自动重放",
          files: [{ path: "replayed.md", newContent: "不应该被重放", expectedPreState: { existed: false, sha256: null }, createParents: true }],
          notes: [],
        }, { id: "tc-unk-replay" }),
      ], { stopReason: "toolUse" });
    },
  ]);
  const liveTurn = await api("/api/runtime/turn", {
    spaceId: space.id, conversationId: "conv-unk-live", prompt: "写入 unknown.md", explicitWeight: "heavyweight",
  });
  assert.ok(liveTurn.suspendedFiberId);
  const liveQuery = `${base}/turns?conversationId=conv-unk-live&includeRecovery=1`;
  const initialReply = (await api(liveQuery)).turns[0].assistantReply;
  const liveBatchId = String(liveTurn.batchIds[0]);
  const liveFiberId = String(liveTurn.suspendedFiberId);
  const expectedEffectId = `eff_s2b_${liveBatchId}_f0`;

  failDirFsync = true;
  let resumeRes: Awaited<ReturnType<typeof rawApi>>;
  try {
    resumeRes = await rawApi("POST", `${base}/s2/fibers/${liveFiberId}/resume`, { approved: true, continueRun: true });
  } finally {
    failDirFsync = false;
  }
  assert.equal(resumeRes.status, 200);
  assert.equal(resumeRes.json.status, "compensation_incomplete");
  assert.deepEqual(resumeRes.json.manifest.ambiguousEffectIds, [expectedEffectId]);
  assert.equal(h.daemon.kernel.getEffect(expectedEffectId)?.state, "OutcomeUnknown");
  assert.equal(resumeRes.json.continuationCompleted, false, "OutcomeUnknown MUST halt continuation instead of running LLM");
  assert.match(String(resumeRes.json.continuationError ?? ""), /OutcomeUnknown|CompensationIncomplete/);
  assert.equal(calls, 1, "OutcomeUnknown MUST NOT trigger continuation LLM call or auto-replay");
  assert.equal(fs.existsSync(path.join(mount, "replayed.md")), false);
  assert.equal(
    loadS2ResumeSnapshot({ dataDir: path.join(h.dir, "data"), kernel: h.daemon.kernel, compartmentId: space.compartmentId, fiberId: liveFiberId }),
    null,
    "Resume snapshot must be deleted after OutcomeUnknown halt",
  );
  const [afterLive] = (await api(liveQuery)).turns;
  assert.equal(afterLive.recovery, undefined);
  assert.equal(afterLive.assistantReply, initialReply);
  assert.equal((await rawApi("POST", `${base}/s2/fibers/${liveFiberId}/resume`, { approved: true, continueRun: true })).status, 409);

  // Part B: Pre-existing Ring-0 OutcomeUnknown effect for a staged batch MUST hide read-only recovery.
  faux.setResponses([
    () => {
      calls++;
      return fauxAssistantMessage([
        fauxToolCall("files_patch_batch", {
          summary: "已有未知结果记录",
          files: [{ path: "pre-unk.md", newContent: "预置未知", expectedPreState: { existed: false, sha256: null }, createParents: true }],
          notes: [],
        }, { id: "tc-unk-pre" }),
      ], { stopReason: "toolUse" });
    },
  ]);
  const preTurn = await api("/api/runtime/turn", {
    spaceId: space.id, conversationId: "conv-unk-pre", prompt: "写入 pre-unk.md", explicitWeight: "heavyweight",
  });
  const preBatchId = String(preTurn.batchIds[0]);
  const preFiberId = String(preTurn.suspendedFiberId);
  const preQuery = `${base}/turns?conversationId=conv-unk-pre&includeRecovery=1`;
  assert.deepEqual((await api(preQuery)).turns[0].recovery, { batchId: preBatchId, suspendedFiberId: preFiberId });

  // Trigger a genuine Ring-0 OutcomeUnknown row for the batch's preassigned effectId while manifest/fiber still look staged/suspended.
  const preEffectId = `eff_s2b_${preBatchId}_f0`;
  const bootNow = h.daemon.kernel.clock.bootNowMs();
  const cap = {
    id: "cap_unk_probe",
    issuer: "test",
    subject: "human:editor",
    compartment: space.compartmentId,
    allowedActions: [{ right: "Commit" as const, target: "*", purpose: "file_write", worldScope: "real" as const }],
    issuedEpoch: h.daemon.kernel.getAuthorityEpoch(),
    execExpiresBootMs: bootNow + 60_000,
    kekExpiresBootMs: bootNow + 60_000,
    worldScope: "real" as const,
    maxDisclosureBits: 0,
  };
  h.daemon.kernel.prepareFileEffect({
    effectId: preEffectId,
    portId: HUMAN_PORT_ID,
    declaredClass: "reversible",
    mutexTuple: `file:${path.join(mount, "pre-unk.md")}`,
    targetPath: path.join(mount, "pre-unk.md"),
    newContent: Buffer.from("预置未知", "utf8"),
    cap,
    authorizedByHuman: true,
  });
  failDirFsync = true;
  try {
    const disp = h.daemon.kernel.dispatchFileEffect(preEffectId, Buffer.from("预置未知", "utf8"));
    assert.equal(disp.state, "OutcomeUnknown");
  } finally {
    failDirFsync = false;
  }
  assert.equal((await api(preQuery)).turns[0].recovery, undefined, "pre-existing Ring-0 OutcomeUnknown effect must block read-only recovery");
  // Even a direct POST /resume against that fiber must fail closed without running continuation/replay.
  faux.setResponses([
    () => {
      calls++;
      return fauxAssistantMessage([fauxText("禁止续跑")]);
    },
  ]);
  const preResumeRes = await rawApi("POST", `${base}/s2/fibers/${preFiberId}/resume`, { approved: true, continueRun: true });
  assert.equal(preResumeRes.status, 409, JSON.stringify(preResumeRes));
  assert.match(String(preResumeRes.json.error ?? ""), /PreStateMismatch/);
  assert.equal(calls, 2, "pre-existing OutcomeUnknown must never trigger continuation LLM call");
  assert.equal(
    loadS2ResumeSnapshot({ dataDir: path.join(h.dir, "data"), kernel: h.daemon.kernel, compartmentId: space.compartmentId, fiberId: preFiberId }),
    null,
  );
  assert.equal((await api(preQuery)).turns[0].recovery, undefined);
});
