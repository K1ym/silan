import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createDaemon, type ActiveS2RunAbort, type DaemonAuthContext, type DaemonConfig, type DaemonVariables } from "../apps/daemon/src/index.ts";
import { registerTrustCellRoutes } from "../apps/daemon/src/routes/trust-cells.ts";
import { abortS2RunsForTarget, createS2BatchSagaBackend, mintSpaceS2Cap } from "../apps/daemon/src/s2/saga-backend.ts";
import { loadS2ResumeSnapshot } from "../apps/daemon/src/s2/trajectory-store.ts";
import {
  isExplicitSingleFolderFileBatchEligible,
  resumeSuspendedBatchCoEdit,
  S2_COEDIT_ACTION_CLASS,
  S2MessageQueue,
} from "../packages/cognition/src/index.ts";
import { S2SuspendedFiberStateSchema } from "../packages/contracts/src/index.ts";

const sha256 = (text: string) => crypto.createHash("sha256").update(text, "utf8").digest("hex");

function createA3Harness(
  t: test.TestContext,
  opts?: {
    authorizationMode?: DaemonConfig["authorizationMode"];
    kernelConfig?: DaemonConfig["kernelConfig"];
  },
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a3-once-"));
  const mountA = path.join(dir, "folder-a");
  const mountB = path.join(dir, "folder-b");
  fs.mkdirSync(mountA, { recursive: true });
  fs.mkdirSync(mountB, { recursive: true });
  const faux = fauxProvider({ api: "openai-responses", provider: "faux-a3" });
  const models = createModels();
  models.setProvider(faux.provider);
  const open = () =>
    createDaemon({
      dataDir: path.join(dir, "data"),
      port: 0,
      models,
      disableExternalHarnesses: true,
      watchS2Assets: false,
      authorizationMode: opts?.authorizationMode,
      kernelConfig: opts?.kernelConfig,
      defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
      authenticator({ authorization }): DaemonAuthContext {
        if (authorization === "Bearer owner") return { ok: true, principal: "writer", isHuman: true };
        if (authorization === "Bearer scoped") return { ok: true, principal: "writer", isHuman: true, spaceId: "personal" };
        if (authorization === "Bearer anon") return { ok: true, principal: "anonymous", isHuman: true };
        if (authorization === "Bearer bot") return { ok: true, principal: "bot:helper", isHuman: false, spaceId: "personal" };
        return { ok: false };
      },
    });
  let daemon: Awaited<ReturnType<typeof open>>;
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
  async function rawApi(method: "GET" | "POST" | "PATCH" | "DELETE", route: string, body?: unknown, token = "owner") {
    const res = await fetch(daemon.url + route, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    });
    return { status: res.status, ok: res.ok, json: (await res.json()) as Record<string, unknown> };
  }
  async function api(route: string, body?: unknown, token = "owner", expectedStatus?: number) {
    const res = await rawApi(body !== undefined ? "POST" : "GET", route, body, token);
    assert.ok(expectedStatus === undefined ? res.ok : res.status === expectedStatus, JSON.stringify(res));
    return res.json;
  }
  return {
    dir,
    mountA,
    mountB,
    faux,
    start,
    rawApi,
    api,
    get daemon() {
      return daemon;
    },
  };
}

test("A3 S0: trust-cell freeze/revoke stop wiring narrows target scope, preserves abortReason, and mintSpaceS2Cap honors strict ceiling", async (t) => {
  const h = createA3Harness(t);
  const daemon = await h.start();
  const { space } = (await h.api("/api/spaces", {
    id: "personal",
    name: "冬季刊",
    mountedFolders: [h.mountA],
  })) as { space: { id: string; compartmentId: string } };

  // 1. Direct trust-cell route stop wiring with observable activeS2RunAborts
  const aborts = new Map<string, ActiveS2RunAbort>();
  const app = new Hono<{ Variables: DaemonVariables }>();
  app.use("*", async (c, next) => {
    c.set("auth", { ok: true, principal: "writer", isHuman: true });
    await next();
  });
  registerTrustCellRoutes(app, {
    kernel: daemon.kernel,
    store: daemon.store,
    memoryStore: daemon.memoryStore,
    trustCellStore: daemon.trustCellStore,
    activeS2RunAborts: aborts,
  });

  const fp = "a".repeat(64);
  const epoch = daemon.kernel.getAuthorityEpoch();
  const makeCell = (actorScope: string, actionClass: string, botId: string | null = null) =>
    daemon.trustCellStore.recordHumanConfirm({
      spaceId: space.id,
      compartmentId: space.compartmentId,
      actorScope,
      botId,
      botCompartmentId: null,
      actionClass,
      targetScope: h.mountA,
      effectClass: "reversible",
      authorityEpoch: epoch,
      mandateFingerprint: fp,
      metrics: { bytesChanged: 12, filesCount: 1, costUsd: 0, opsInWindow: 1 },
    });

  const brainS2Cell = makeCell("silan:brain", S2_COEDIT_ACTION_CLASS, null);
  const botS2Cell = makeCell("bot:b1", S2_COEDIT_ACTION_CLASS, "b1");
  const plainFileCell = makeCell("silan:brain", "plain_folder.reversible_write", null);

  const mkRun = (spaceId: string | null, botId: string | null, ownerActorId?: string): ActiveS2RunAbort => ({
    spaceId,
    botId,
    ownerActorId,
    controller: new AbortController(),
    steerQueue: new S2MessageQueue({ steeringMode: "all", followUpMode: "one-at-a-time" }),
  });

  const resetRuns = () => {
    aborts.clear();
    aborts.set("run_brain_a", mkRun(space.id, null, "human:writer"));
    aborts.set("run_bot1_a", mkRun(space.id, "b1", "human:writer"));
    aborts.set("run_bot2_a", mkRun(space.id, "b2", "human:writer"));
    aborts.set("run_agent_a", mkRun(space.id, null, "agent:ci"));
    aborts.set("run_brain_other", mkRun("other_space", null, "human:writer"));
  };

  // Non-S2 plain_folder cell freeze/revoke must NOT abort any S2 runs
  resetRuns();
  const plainFreezeRes = await app.request(`/api/trust-cells/${plainFileCell.id}/freeze`, {
    method: "POST",
    body: JSON.stringify({ unfreeze: false }),
    headers: { "content-type": "application/json" },
  });
  assert.equal(plainFreezeRes.status, 200);
  for (const entry of aborts.values()) {
    assert.equal(entry.controller.signal.aborted, false, "non-S2 cell freeze must not abort S2 runs");
  }

  // Freeze (unfreeze: false) on silan:brain S2 cell aborts ONLY main-agent run in that space
  resetRuns();
  const freezeRes = await app.request(`/api/trust-cells/${brainS2Cell.id}/freeze`, {
    method: "POST",
    body: JSON.stringify({ unfreeze: false }),
    headers: { "content-type": "application/json" },
  });
  assert.equal(freezeRes.status, 200);
  assert.equal(aborts.get("run_brain_a")!.controller.signal.aborted, true);
  assert.equal(aborts.get("run_brain_a")!.steerQueue!.isClosed(), true);
  assert.equal(aborts.get("run_brain_a")!.abortReason, "authority_revoked");
  assert.equal(aborts.get("run_bot1_a")!.controller.signal.aborted, false);
  assert.equal(aborts.get("run_bot2_a")!.controller.signal.aborted, false);
  assert.equal(aborts.get("run_agent_a")!.controller.signal.aborted, false);
  assert.equal(aborts.get("run_brain_other")!.controller.signal.aborted, false);

  // Unfreeze (unfreeze: true) must NOT abort ANY active run
  resetRuns();
  const unfreezeRes = await app.request(`/api/trust-cells/${brainS2Cell.id}/freeze`, {
    method: "POST",
    body: JSON.stringify({ unfreeze: true }),
    headers: { "content-type": "application/json" },
  });
  assert.equal(unfreezeRes.status, 200);
  for (const entry of aborts.values()) {
    assert.equal(entry.controller.signal.aborted, false, "unfreeze must not abort any S2 runs");
  }

  // Revoke on bot:b1 S2 cell aborts ONLY bot b1 in that space
  resetRuns();
  const botRevokeRes = await app.request(`/api/trust-cells/${botS2Cell.id}/revoke`, {
    method: "POST",
    body: JSON.stringify({ reason: "Revoke helper bot" }),
    headers: { "content-type": "application/json" },
  });
  assert.equal(botRevokeRes.status, 200);
  assert.equal(aborts.get("run_bot1_a")!.controller.signal.aborted, true);
  assert.equal(aborts.get("run_bot1_a")!.abortReason, "authority_revoked");
  assert.equal(aborts.get("run_brain_a")!.controller.signal.aborted, false);
  assert.equal(aborts.get("run_bot2_a")!.controller.signal.aborted, false);
  assert.equal(aborts.get("run_agent_a")!.controller.signal.aborted, false);

  // abortS2RunsForTarget preserves pre-existing abortReason and avoids setting authority_revoked on non-revocation teardown
  resetRuns();
  aborts.get("run_brain_a")!.abortReason = "user_stop";
  abortS2RunsForTarget(aborts, { spaceId: space.id, botId: null, excludeAgentOwners: true }, "TrustCellRevoked");
  assert.equal(aborts.get("run_brain_a")!.abortReason, "user_stop", "must never overwrite existing abortReason");

  resetRuns();
  abortS2RunsForTarget(aborts, { spaceId: space.id }, "SpaceTeardownOrForget");
  assert.equal(aborts.get("run_brain_a")!.controller.signal.aborted, true);
  assert.equal(aborts.get("run_brain_a")!.abortReason, undefined, "non-revocation reason must not record authority_revoked");

  // 2. mintSpaceS2Cap strict expiration ceiling vs default behavior
  const depsStub = { kernel: daemon.kernel } as Parameters<typeof mintSpaceS2Cap>[0]["deps"];
  const bootBefore = daemon.kernel.clock.bootNowMs();
  const defaultCap = mintSpaceS2Cap({
    deps: depsStub,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    subject: "silan:brain",
    allowedRights: ["ReadPlain", "Commit"],
  });
  assert.ok(defaultCap.execExpiresBootMs >= bootBefore + 10 * 60_000, "default 10m TTL must stay intact");

  const floorCap = mintSpaceS2Cap({
    deps: depsStub,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    subject: "silan:brain",
    allowedRights: ["ReadPlain", "Commit"],
    ttlMs: 5_000,
  });
  assert.ok(floorCap.execExpiresBootMs >= bootBefore + 30_000, "omitting strict ceiling keeps legacy 30s floor");

  const wallNow = daemon.kernel.clock.wallNowMs();
  const bootStrictBefore = daemon.kernel.clock.bootNowMs();
  const shortCap = mintSpaceS2Cap({
    deps: depsStub,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    subject: "silan:brain",
    allowedRights: ["ReadPlain", "Commit"],
    maxExpiresAtMs: wallNow + 5_000,
  });
  const bootStrictAfter = daemon.kernel.clock.bootNowMs();
  assert.ok(shortCap.execExpiresBootMs >= bootStrictBefore + 1);
  assert.ok(shortCap.execExpiresBootMs <= bootStrictAfter + 5_000, "strict ceiling < 30s must not round up to 30s");

  const minMsCap = mintSpaceS2Cap({
    deps: depsStub,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    subject: "silan:brain",
    allowedRights: ["ReadPlain", "Commit"],
    strictMaxTtlMs: 1,
  });
  assert.ok(minMsCap.execExpiresBootMs <= daemon.kernel.clock.bootNowMs() + 1, "strict ceiling allows down to 1ms");

  const longDeadlineCap = mintSpaceS2Cap({
    deps: depsStub,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    subject: "silan:brain",
    allowedRights: ["ReadPlain", "Commit"],
    maxExpiresAtMs: daemon.kernel.clock.wallNowMs() + 3_600_000,
  });
  assert.ok(
    longDeadlineCap.execExpiresBootMs <= daemon.kernel.clock.bootNowMs() + 10 * 60_000,
    "strict ceiling far in future must not extend default 10m cap TTL",
  );

  assert.throws(
    () =>
      mintSpaceS2Cap({
        deps: depsStub,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        subject: "silan:brain",
        allowedRights: ["ReadPlain", "Commit"],
        maxExpiresAtMs: daemon.kernel.clock.wallNowMs(),
      }),
    /CapDeadlineExpired/,
  );
});

test("A3 S0: stale fibers return 409 wake_rejected outside and inside mutex without falsely claiming settled or revoked", async (t) => {
  const h = createA3Harness(t, { authorizationMode: "explicit_default_b" });
  const daemon = await h.start();
  fs.writeFileSync(path.join(h.mountA, "note.md"), "v0", "utf8");
  const { space } = (await h.api("/api/spaces", {
    id: "personal",
    name: "冬季刊",
    mountedFolders: [h.mountA],
  })) as { space: { id: string; compartmentId: string } };
  const base = `/api/spaces/${space.id}/s2`;

  // 1. Mandate change -> first and second resume both return 409 wake_rejected with MandateFingerprintChanged
  const staged1 = await h.api(`${base}/batches`, {
    summary: "Stale via mandate",
    files: [{ path: "note.md", newContent: "v1", expectedPreState: { existed: true, sha256: sha256("v0") } }],
  });
  const fiberId1 = String(staged1.fiberId);
  await h.api("/api/mandates", { spaceId: space.id, title: "新口径", statement: "先停审" }, "owner", 201);

  const first = await h.rawApi("POST", `${base}/fibers/${fiberId1}/resume`, { approved: true });
  assert.equal(first.status, 409);
  assert.equal(first.json.status, "wake_rejected");
  assert.equal(first.json.reason, "MandateFingerprintChanged");

  const stored1 = S2SuspendedFiberStateSchema.parse(
    daemon.envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "sessions", `s2_fiber_${fiberId1}`),
  );
  assert.equal(stored1.status, "stale");
  assert.equal(stored1.staleReason, "MandateFingerprintChanged");

  const second = await h.rawApi("POST", `${base}/fibers/${fiberId1}/resume`, { approved: true });
  assert.equal(second.status, 409);
  assert.equal(second.json.status, "wake_rejected");
  assert.equal(second.json.reason, "MandateFingerprintChanged");
  assert.equal(second.json.error, undefined, "stale fiber must not report FiberAlreadySettled");

  // 2. Stale fiber with unknown/missing staleReason -> neutral FiberStale (never FiberAlreadySettled, never lying GrantRevoked)
  const staged2 = await h.api(`${base}/batches`, {
    summary: "Stale unknown reason",
    files: [{ path: "note.md", newContent: "v2", expectedPreState: { existed: true, sha256: sha256("v0") } }],
  });
  const fiberId2 = String(staged2.fiberId);
  const raw2 = S2SuspendedFiberStateSchema.parse(
    daemon.envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "sessions", `s2_fiber_${fiberId2}`),
  );
  const { staleReason: _omit, ...withoutReason } = raw2;
  daemon.envelopeStore.saveCompartmentArtifact(space.compartmentId, "sessions", `s2_fiber_${fiberId2}`, {
    ...withoutReason,
    status: "stale",
  });

  // Outside mutex (resume-runner.ts loadSuspendedFiberChecked)
  const outsideRes = await h.rawApi("POST", `${base}/fibers/${fiberId2}/resume`, { approved: true });
  assert.equal(outsideRes.status, 409);
  assert.equal(outsideRes.json.status, "wake_rejected");
  assert.equal(outsideRes.json.wakeState, "NeedsReauthorization");
  assert.equal(outsideRes.json.reason, "FiberStale");
  assert.equal(/revok|settled/i.test(String(outsideRes.json.reason)), false);

  // Inside mutex (s2-coedit-recovery.ts resumeSuspendedBatchCoEdit)
  const spaceObj = daemon.store.getSpace(space.id)!;
  const backend = createS2BatchSagaBackend({
    deps: {
      kernel: daemon.kernel,
      store: daemon.store,
      noteStore: daemon.noteStore,
      envelopeStore: daemon.envelopeStore,
      kekManager: daemon.kekManager,
      redactor: daemon.redactor,
      getRedactorForSpace: () => daemon.redactor,
      getLeakFirewallForSpace: () => daemon.leakFirewall,
      getLeakFirewallForAuth: () => daemon.leakFirewall,
      prestateBudgetBytes: 1024 * 1024,
      authorizationMode: "explicit_default_b",
      nowMs: () => Date.now(),
    } as unknown as Parameters<typeof createS2BatchSagaBackend>[0]["deps"],
    auth: { ok: true, principal: "writer", isHuman: true },
    space: spaceObj,
    actorId: "human:writer",
    runId: null,
  });
  const cap = mintSpaceS2Cap({
    deps: { kernel: daemon.kernel } as Parameters<typeof mintSpaceS2Cap>[0]["deps"],
    spaceId: space.id,
    compartmentId: space.compartmentId,
    subject: "human:writer",
    allowedRights: ["ReadPlain", "Propose", "Commit"],
  });
  const insideRes = await resumeSuspendedBatchCoEdit({
    fiberId: fiberId2,
    approved: true,
    backend,
    kernel: daemon.kernel,
    trustCellStore: daemon.trustCellStore,
    cap,
  });
  assert.equal(insideRes.status, "wake_rejected");
  assert.equal(insideRes.wakeState, "NeedsReauthorization");
  assert.equal(insideRes.reason, "FiberStale");

  // 3. Settled (rejected) fiber STILL returns 409 FiberAlreadySettled
  const staged3 = await h.api(`${base}/batches`, {
    summary: "Rejected settled fiber",
    files: [{ path: "note.md", newContent: "v3", expectedPreState: { existed: true, sha256: sha256("v0") } }],
  });
  const fiberId3 = String(staged3.fiberId);
  const rejRes = await h.api(`${base}/fibers/${fiberId3}/resume`, { approved: false });
  assert.equal(rejRes.status, "rejected");
  const settledReplay = await h.rawApi("POST", `${base}/fibers/${fiberId3}/resume`, { approved: true });
  assert.equal(settledReplay.status, 409);
  assert.match(String(settledReplay.json.error ?? ""), /FiberAlreadySettled/);
});

test("A3 S1: legacy vs explicit_default_b 6-round contrast, chat once-confirm continuation, zero TrustCell increment, and out-of-scope guards", async (t) => {
  // Part A: Legacy default mode (omitted authorizationMode) preserves 5/6 -> round-6 TrustCell auto-execution
  const legacy = createA3Harness(t);
  const legacyDaemon = await legacy.start();
  fs.writeFileSync(path.join(legacy.mountA, "draft.md"), "legacy-0", "utf8");
  const { space: legacySpace } = (await legacy.api("/api/spaces", {
    id: "personal",
    name: "Legacy",
    mountedFolders: [legacy.mountA],
  })) as { space: { id: string } };
  let legacyPrompts = 0;
  for (let round = 1; round <= 6; round++) {
    const before = `legacy-${round - 1}`;
    const after = `legacy-${round}`;
    const st = await legacy.api(`/api/spaces/${legacySpace.id}/s2/batches`, {
      summary: `Legacy round ${round}`,
      files: [{ path: "draft.md", newContent: after, expectedPreState: { existed: true, sha256: sha256(before) } }],
    });
    if (st.status === "suspended") {
      legacyPrompts++;
      const res = await legacy.api(`/api/spaces/${legacySpace.id}/s2/fibers/${String(st.fiberId)}/resume`, { approved: true });
      assert.equal(res.status, "committed");
    } else {
      assert.equal(st.status, "committed");
    }
    assert.equal(fs.readFileSync(path.join(legacy.mountA, "draft.md"), "utf8"), after);
  }
  assert.equal(legacyPrompts, 5, "legacy_trust_cell default must retain 5/6 promotion baseline");
  assert.equal(legacyDaemon.trustCellStore.listCells(legacySpace.id).length, 1);

  // Part B: explicit_default_b mode — 6/6 chat turns require explicit once-confirm, continue original task, zero TrustCell counting
  const exp = createA3Harness(t, {
    authorizationMode: "explicit_default_b",
    kernelConfig: { prestateBudgetBytes: 128 },
  });
  const expDaemon = await exp.start();
  fs.writeFileSync(path.join(exp.mountA, "chapter.md"), "draft-0", "utf8");
  fs.writeFileSync(path.join(exp.mountA, "notes.md"), "side-0", "utf8");
  fs.writeFileSync(path.join(exp.mountB, "other.md"), "other-0", "utf8");
  const { space } = (await exp.api("/api/spaces", {
    id: "personal",
    name: "冬季刊",
    mountedFolders: [exp.mountA, exp.mountB],
  })) as { space: { id: string; compartmentId: string } };

  let modelCalls = 0;
  for (let round = 1; round <= 6; round++) {
    const before = `draft-${round - 1}`;
    const after = `draft-${round}`;
    exp.faux.setResponses([
      () => {
        modelCalls++;
        return fauxAssistantMessage(
          [
            fauxToolCall(
              "files_patch_batch",
              {
                summary: `第 ${round} 轮修订`,
                files: [{ path: "chapter.md", newContent: after, expectedPreState: { existed: true, sha256: sha256(before) }, createParents: true }],
                notes: [],
              },
              { id: `tc_r${round}` },
            ),
          ],
          { stopReason: "toolUse" },
        );
      },
      () => {
        modelCalls++;
        return fauxAssistantMessage([fauxText(`第 ${round} 轮修订已完成。`)]);
      },
    ]);

    const turn = await exp.api("/api/runtime/turn", {
      spaceId: space.id,
      conversationId: `conv_r${round}`,
      prompt: `请执行第 ${round} 轮改稿`,
      explicitWeight: "heavyweight",
    });
    assert.ok(turn.suspendedFiberId, `round ${round}/6 MUST suspend in explicit_default_b without auto-promotion`);
    assert.equal(fs.readFileSync(path.join(exp.mountA, "chapter.md"), "utf8"), before, "disk must stay untouched before confirmation");

    const resumed = await exp.api(`/api/spaces/${space.id}/s2/fibers/${String(turn.suspendedFiberId)}/resume`, {
      approved: true,
      continueRun: true,
    });
    assert.equal(resumed.status, "committed");
    assert.equal(resumed.continuationCompleted, true);
    assert.equal(resumed.replyText, `第 ${round} 轮修订已完成。`);
    assert.equal(fs.readFileSync(path.join(exp.mountA, "chapter.md"), "utf8"), after);
  }
  assert.equal(modelCalls, 12, "each of 6 rounds runs strictly 1 initial + 1 continuation call");
  assert.equal(expDaemon.trustCellStore.listCells(space.id).length, 0, "explicit_default_b must never record TrustCell confirmations");

  // Default continueRun=false is preserved
  exp.faux.setResponses([
    () => {
      modelCalls++;
      return fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "默认不续跑验证",
              files: [{ path: "notes.md", newContent: "side-1", expectedPreState: { existed: true, sha256: sha256("side-0") }, createParents: true }],
              notes: [],
            },
            { id: "tc_no_cont" },
          ),
        ],
        { stopReason: "toolUse" },
      );
    },
    () => {
      modelCalls++;
      return fauxAssistantMessage([fauxText("should not run")]);
    },
  ]);
  const noContTurn = await exp.api("/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_no_cont",
    prompt: "只改 side",
    explicitWeight: "heavyweight",
  });
  const noContResume = await exp.api(`/api/spaces/${space.id}/s2/fibers/${String(noContTurn.suspendedFiberId)}/resume`, {
    approved: true,
  });
  assert.equal(noContResume.status, "committed");
  assert.equal(noContResume.continuationCompleted, undefined);
  assert.equal(modelCalls, 13, "omitting continueRun must preserve default false");
  assert.equal(fs.readFileSync(path.join(exp.mountA, "notes.md"), "utf8"), "side-1");

  // Pre-seeded amortized TrustCell (historical clicks) MUST NOT auto-execute or be incremented
  const seeded = expDaemon.trustCellStore.recordHumanConfirm({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    actorScope: "silan:brain",
    botId: null,
    botCompartmentId: null,
    actionClass: S2_COEDIT_ACTION_CLASS,
    targetScope: fs.realpathSync(exp.mountA),
    effectClass: "reversible",
    authorityEpoch: expDaemon.kernel.getAuthorityEpoch(),
    mandateFingerprint: "0".repeat(64),
    requiredConfirmations: 3,
    metrics: { bytesChanged: 10, filesCount: 1, costUsd: 0, opsInWindow: 1 },
  });
  for (let i = 0; i < 2; i++) {
    expDaemon.trustCellStore.recordHumanConfirm({
      spaceId: space.id,
      compartmentId: space.compartmentId,
      actorScope: "silan:brain",
      botId: null,
      botCompartmentId: null,
      actionClass: S2_COEDIT_ACTION_CLASS,
      targetScope: fs.realpathSync(exp.mountA),
      effectClass: "reversible",
      authorityEpoch: expDaemon.kernel.getAuthorityEpoch(),
      mandateFingerprint: seeded.mandateFingerprint,
      requiredConfirmations: 3,
      metrics: { bytesChanged: 10, filesCount: 1, costUsd: 0, opsInWindow: 1 },
    });
  }
  const beforeCell = expDaemon.trustCellStore.getCell(seeded.id)!;
  assert.equal(beforeCell.state, "amortized");
  const eventsBefore = expDaemon.trustCellStore.listCellEvents(seeded.id).length;

  const afterSeedStage = await exp.api(`/api/spaces/${space.id}/s2/batches`, {
    summary: "Historical trust cell must not auto-execute",
    files: [{ path: "chapter.md", newContent: "draft-7", expectedPreState: { existed: true, sha256: sha256("draft-6") } }],
  });
  assert.equal(afterSeedStage.status, "suspended");
  const afterSeedCommit = await exp.api(`/api/spaces/${space.id}/s2/fibers/${String(afterSeedStage.fiberId)}/resume`, {
    approved: true,
  });
  assert.equal(afterSeedCommit.status, "committed");
  assert.equal(expDaemon.trustCellStore.listCellEvents(seeded.id).length, eventsBefore, "seeded TrustCell must remain untouched");

  // Out-of-scope batches (notes, cross-mount, oversize, forceAsk) MUST suspend & never auto-execute
  const { note } = (await exp.api(`/api/spaces/${space.id}/notes`, {
    title: "核对说明",
    blocks: [{ kind: "paragraph", content: "周五打样" }],
  })) as { note: { id: string; revision: number } };

  const noteBatch = await exp.api(`/api/spaces/${space.id}/s2/batches`, {
    summary: "Contains note",
    files: [{ path: "chapter.md", newContent: "draft-8", expectedPreState: { existed: true, sha256: sha256("draft-7") } }],
    notes: [{ noteId: note.id, baseRevision: note.revision, operations: [{ op: "insert", kind: "paragraph", content: "补充" }] }],
  });
  assert.equal(noteBatch.status, "suspended");

  const crossMountBatch = await exp.api(`/api/spaces/${space.id}/s2/batches`, {
    summary: "Cross mount",
    files: [
      { path: path.join(exp.mountA, "chapter.md"), newContent: "draft-x", expectedPreState: { existed: true, sha256: sha256("draft-7") } },
      { path: path.join(exp.mountB, "other.md"), newContent: "other-x", expectedPreState: { existed: true, sha256: sha256("other-0") } },
    ],
  });
  assert.equal(crossMountBatch.status, "suspended");

  const oversizeBatch = await exp.api(`/api/spaces/${space.id}/s2/batches`, {
    summary: "Oversize > 128B",
    files: [{ path: "chapter.md", newContent: "Z".repeat(256), expectedPreState: { existed: true, sha256: sha256("draft-7") } }],
  });
  assert.equal(oversizeBatch.status, "suspended");

  const forceAskBatch = await exp.api(`/api/spaces/${space.id}/s2/batches`, {
    summary: "Force ask",
    files: [{ path: "chapter.md", newContent: "draft-f", expectedPreState: { existed: true, sha256: sha256("draft-7") } }],
    forceAsk: true,
  });
  assert.equal(forceAskBatch.status, "suspended");

  // Pure scope eligibility predicate check
  const baseEligibleBackend = {
    authorizationMode: "explicit_default_b" as const,
    isExplicitDefaultBEligible: () => true,
    botId: null,
    actorScope: "silan:brain",
  };
  assert.equal(
    isExplicitSingleFolderFileBatchEligible({
      backend: baseEligibleBackend,
      filesCount: 2,
      notesCount: 0,
      mountRootCount: 1,
      hasOversize: false,
      maxTargets: 10,
    }),
    true,
  );
  assert.equal(
    isExplicitSingleFolderFileBatchEligible({
      backend: baseEligibleBackend,
      filesCount: 1,
      notesCount: 1,
      mountRootCount: 1,
      hasOversize: false,
      maxTargets: 10,
    }),
    false,
  );
  assert.equal(
    isExplicitSingleFolderFileBatchEligible({
      backend: baseEligibleBackend,
      filesCount: 2,
      notesCount: 0,
      mountRootCount: 2,
      hasOversize: false,
      maxTargets: 10,
    }),
    false,
  );
  assert.equal(
    isExplicitSingleFolderFileBatchEligible({
      backend: baseEligibleBackend,
      filesCount: 1,
      notesCount: 0,
      mountRootCount: 1,
      hasOversize: true,
      maxTargets: 10,
    }),
    false,
  );
  assert.equal(
    isExplicitSingleFolderFileBatchEligible({
      backend: baseEligibleBackend,
      filesCount: 1,
      notesCount: 0,
      mountRootCount: 1,
      hasOversize: false,
      forceAsk: true,
      maxTargets: 10,
    }),
    false,
  );
  assert.equal(
    isExplicitSingleFolderFileBatchEligible({
      backend: { ...baseEligibleBackend, botId: "bot_1", actorScope: "bot:bot_1" },
      filesCount: 1,
      notesCount: 0,
      mountRootCount: 1,
      hasOversize: false,
      maxTargets: 10,
    }),
    false,
  );
});

test("A3 S1: pre-wake preflight rejects file and note version conflicts without consuming wake, preserving rejection path", async (t) => {
  const h = createA3Harness(t, { authorizationMode: "explicit_default_b" });
  const daemon = await h.start();
  fs.writeFileSync(path.join(h.mountA, "cover.md"), "cover-v0", "utf8");
  fs.writeFileSync(path.join(h.mountA, "toc.md"), "toc-v0", "utf8");
  const { space } = (await h.api("/api/spaces", {
    id: "personal",
    name: "冬季刊",
    mountedFolders: [h.mountA],
  })) as { space: { id: string; compartmentId: string } };
  const base = `/api/spaces/${space.id}/s2`;

  let calls = 0;
  h.faux.setResponses([
    () => {
      calls++;
      return fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "更新封面与目录",
              files: [
                { path: "cover.md", newContent: "cover-v1", expectedPreState: { existed: true, sha256: sha256("cover-v0") }, createParents: true },
                { path: "toc.md", newContent: "toc-v1", expectedPreState: { existed: true, sha256: sha256("toc-v0") }, createParents: true },
              ],
              notes: [],
            },
            { id: "tc_conflict" },
          ),
        ],
        { stopReason: "toolUse" },
      );
    },
    () => {
      calls++;
      return fauxAssistantMessage([fauxText("should never run on stale baseline")]);
    },
  ]);

  const turn = await h.api("/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_conflict",
    prompt: "更新封面与目录",
    explicitWeight: "heavyweight",
  });
  const fiberId = String(turn.suspendedFiberId);
  const batchId = String((turn.batchIds as string[])[0]);
  assert.ok(fiberId);

  // External hand edit on cover.md before human confirms
  fs.writeFileSync(path.join(h.mountA, "cover.md"), "cover-human-hand-edit", "utf8");

  const conflict1 = await h.rawApi("POST", `${base}/fibers/${fiberId}/resume`, { approved: true, continueRun: true });
  assert.equal(conflict1.status, 409);
  assert.match(String(conflict1.json.error ?? ""), /PreStateMismatch/);
  assert.equal(fs.readFileSync(path.join(h.mountA, "cover.md"), "utf8"), "cover-human-hand-edit");
  assert.equal(fs.readFileSync(path.join(h.mountA, "toc.md"), "utf8"), "toc-v0");
  assert.equal(calls, 1, "conflict before wake must not trigger continuation LLM call");

  // Wake must NOT have been consumed; fiber stays suspended, manifest stays staged, snapshot stays intact
  const fiberAfterConflict = S2SuspendedFiberStateSchema.parse(
    daemon.envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "sessions", `s2_fiber_${fiberId}`),
  );
  assert.equal(fiberAfterConflict.status, "suspended");
  const batchAfterConflict = (await h.api(`${base}/batches/${batchId}`)).batch as { status: string };
  assert.equal(batchAfterConflict.status, "staged");
  assert.ok(
    loadS2ResumeSnapshot({ dataDir: path.join(h.dir, "data"), kernel: daemon.kernel, compartmentId: space.compartmentId, fiberId }),
    "resume snapshot must survive pre-wake preflight conflict",
  );

  // Re-submitting approve while conflict persists STILL fails closed 409 (no stale execution / replay)
  const conflict2 = await h.rawApi("POST", `${base}/fibers/${fiberId}/resume`, { approved: true, continueRun: true });
  assert.equal(conflict2.status, 409);
  assert.match(String(conflict2.json.error ?? ""), /PreStateMismatch/);
  assert.equal(calls, 1);

  // Explicit rejection path remains intact after preflight conflict
  const rejAfterConflict = await h.api(`${base}/fibers/${fiberId}/resume`, { approved: false });
  assert.equal(rejAfterConflict.status, "rejected");
  assert.equal(fs.readFileSync(path.join(h.mountA, "cover.md"), "utf8"), "cover-human-hand-edit");
  assert.equal(fs.readFileSync(path.join(h.mountA, "toc.md"), "utf8"), "toc-v0");

  // Note revision conflict also fails closed BEFORE consuming wake and preserves rejection path
  const { note } = (await h.api(`/api/spaces/${space.id}/notes`, {
    title: "核对说明",
    blocks: [{ kind: "paragraph", content: "周五打样" }],
  })) as { note: { id: string; revision: number; blocks: Array<{ id: string }> } };
  const noteStage = await h.api(`${base}/batches`, {
    summary: "Update note",
    files: [],
    notes: [{ noteId: note.id, baseRevision: note.revision, operations: [{ op: "insert", kind: "paragraph", content: "待确认补充" }] }],
  });
  const noteFiberId = String(noteStage.fiberId);
  // Concurrent human edit bumps note revision
  const patchRes = await h.rawApi("PATCH", `/api/spaces/${space.id}/notes/${note.id}`, {
    baseRevision: note.revision,
    operations: [{ op: "update", blockId: note.blocks[0]!.id, content: "周一打样" }],
  });
  assert.equal(patchRes.status, 200);

  const noteConflict = await h.rawApi("POST", `${base}/fibers/${noteFiberId}/resume`, { approved: true });
  assert.equal(noteConflict.status, 409);
  assert.match(String(noteConflict.json.error ?? ""), /RevisionConflict/);
  const noteFiberAfter = S2SuspendedFiberStateSchema.parse(
    daemon.envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "sessions", `s2_fiber_${noteFiberId}`),
  );
  assert.equal(noteFiberAfter.status, "suspended");
  const noteReject = await h.api(`${base}/fibers/${noteFiberId}/resume`, { approved: false });
  assert.equal(noteReject.status, "rejected");
});
