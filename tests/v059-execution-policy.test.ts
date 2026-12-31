import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createDaemon, type DaemonAuthContext, type DaemonConfig, type DaemonHandle } from "../apps/daemon/src/index.ts";
import {
  enqueuePlannedAsyncSubtask,
  pauseAsyncSubtaskQueueDrain,
  scheduleSubtaskQueueDrain,
  shutdownAsyncSubtaskQueue,
} from "../apps/daemon/src/runtime/collaboration-queue.ts";
import { createS2BatchSagaBackend, createS2ToolBackend } from "../apps/daemon/src/s2/tool-backend.ts";
import { hasWorkspaceGrantsTable } from "../packages/cognition/src/index.ts";
import {
  DaemonHealthCapabilitiesSchema,
  ExecutionPolicyStateResponseSchema,
  S2SuspendedFiberStateSchema,
  type WorkspaceGrantProposal,
} from "../packages/contracts/src/index.ts";

const sha256 = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex");

test("ExecutionPolicy E2E: default safety, sovereign gate, hot enable/disable detached runs + in-flight settlement + /api/health truth", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-exec-policy-det-"));
  const dataDir = path.join(dir, "data");
  let wallMs = 1_771_000_000_000;
  let bootMs = 10_000;
  const clock = { wallNowMs: () => wallMs, bootNowMs: () => bootMs, monoNowMs: () => bootMs };
  const faux = fauxProvider({ api: "openai-responses", provider: "faux-policy-det" });
  const models = createModels();
  models.setProvider(faux.provider);

  let daemon: DaemonHandle | null = null;
  t.after(async () => {
    try {
      await daemon?.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  daemon = await createDaemon({
    dataDir,
    port: 0,
    clock,
    models,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    idleCognition: { enabled: false },
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
    authenticator({ authorization }): DaemonAuthContext {
      if (authorization === "Bearer owner") return { ok: true, principal: "owner", isHuman: true };
      if (authorization === "Bearer scoped") return { ok: true, principal: "scoped", isHuman: true, spaceId: "sp_pol" };
      if (authorization === "Bearer bot") return { ok: true, principal: "bot:b1", isHuman: false, spaceId: "sp_pol" };
      return { ok: false };
    },
  });

  const api = async (
    token: string,
    method: "GET" | "POST" | "PUT",
    route: string,
    body?: unknown,
  ) => {
    const res = await fetch(daemon!.url + route, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  // 1. Default factory state: legacy_trust_cell + enableDetachedRuns=false + ZERO detached/grant DDL
  const h0 = await api("owner", "GET", "/api/health");
  assert.equal(h0.status, 200);
  assert.equal(h0.json.authorizationMode, "legacy_trust_cell");
  assert.equal(h0.json.enableDetachedRuns, false);
  assert.equal(h0.json.executionPolicySource, "default");
  const caps0 = DaemonHealthCapabilitiesSchema.parse(h0.json.capabilities);
  assert.deepStrictEqual(caps0, {
    noteRevisions: true,
    canvasBlockTransclusion: true,
    workspaceGrantsEnabled: false,
    detachedStorageEnabled: false,
    eventsSse: true,
    cloudConnect: true,
    cloudConnectLinked: false,
  });
  assert.equal(hasWorkspaceGrantsTable(daemon.memoryStore.getDatabase()), false);
  assert.equal(daemon.outboxDeliveryStore.hasSchema(), false);
  const cols0 = (
    daemon.store.getDatabase().prepare(`PRAGMA table_info(executor_attempts)`).all() as Array<{ name: string }>
  ).map((c) => c.name);
  assert.equal(cols0.includes("stop_reason"), false);

  // 2. Sovereign gate: non-human & space-scoped tokens MUST get 403 on GET & PUT
  assert.equal((await api("bot", "GET", "/api/settings/execution-policy")).status, 403);
  assert.equal((await api("scoped", "GET", "/api/settings/execution-policy")).status, 403);
  assert.equal((await api("bot", "PUT", "/api/settings/execution-policy", { enableDetachedRuns: true })).status, 403);
  assert.equal((await api("scoped", "PUT", "/api/settings/execution-policy", { enableDetachedRuns: true })).status, 403);

  assert.equal((await api("owner", "POST", "/api/spaces", { id: "sp_pol", name: "Policy Space" })).status, 201);

  // Before hot-enable: detached turn returns 501
  const blockedBefore = await api("owner", "POST", "/api/runtime/turn", {
    spaceId: "sp_pol",
    conversationId: "conv_1",
    prompt: "detached before enable",
    detachOnDisconnect: true,
    clientRequestId: "creq_before_1",
  });
  assert.equal(blockedBefore.status, 501);

  // 3. Hot-enable enableDetachedRuns: false -> true (NO restart!)
  const enableRes = await api("owner", "PUT", "/api/settings/execution-policy", { enableDetachedRuns: true });
  assert.equal(enableRes.status, 200);
  const enabledState = ExecutionPolicyStateResponseSchema.parse(enableRes.json);
  assert.equal(enabledState.policy.enableDetachedRuns, true);
  assert.equal(enabledState.fieldSources.enableDetachedRuns, "persisted_setting");
  assert.equal(enabledState.runtime.detachedStorageEnabled, true);
  assert.equal(enabledState.runtime.outboxSchedulerRunning, true);
  assert.equal(enabledState.transition?.detachedRunsChanged, true);
  assert.equal(enabledState.transition?.requiresRestart, false);

  // /api/health & /api/workspace/bootstrap immediately reflect live truth
  const h1 = await api("owner", "GET", "/api/health");
  assert.equal(h1.json.enableDetachedRuns, true);
  assert.equal(h1.json.executionPolicySource, "persisted_setting");
  assert.equal((h1.json.capabilities as { detachedStorageEnabled: boolean }).detachedStorageEnabled, true);

  const boot1 = await api("owner", "GET", "/api/workspace/bootstrap");
  assert.equal(boot1.status, 200);
  assert.equal((boot1.json.health as { detachedRunsEnabled?: boolean }).detachedRunsEnabled, true);

  // Detached turn immediately succeeds (202) and settles + status endpoint works (200)
  faux.setResponses([() => fauxAssistantMessage([fauxText("Hot-enabled detached reply")])]);
  const detRun = await api("owner", "POST", "/api/runtime/turn", {
    spaceId: "sp_pol",
    conversationId: "conv_hot",
    prompt: "run detached right after hot enable",
    detachOnDisconnect: true,
    clientRequestId: "creq_hot_1",
  });
  assert.equal(detRun.status, 202);
  const runId1 = String(detRun.json.runId);
  for (let i = 0; i < 150 && daemon.store.attempts.getLatestByRunId("sp_pol", runId1)?.status === "running"; i++) {
    await new Promise((r) => setTimeout(r, 15));
  }
  const runStatus = await api("owner", "GET", `/api/spaces/sp_pol/s2/runs/${runId1}`);
  assert.equal(runStatus.status, 200);
  assert.equal(runStatus.json.runStatus, "completed");

  // 4. Hot-disable true -> false while an attempt is in-flight:
  //    new detached requests immediately return 501, while in-flight attempt still settles cleanly!
  const inFlightAccepted = daemon.store.attempts.acceptDetachedAttempt({
    runId: "run_inflight_hot_off",
    turnId: "turn_inflight_hot_off",
    conversationId: "conv_inflight",
    spaceId: "sp_pol",
    ownerActorId: "human:owner",
    clientRequestId: "creq_inflight_1",
    requestDigestSha256: sha256("inflight"),
    sourceCompartmentIds: ["cmp_sp_pol"],
  });
  assert.equal(inFlightAccepted.outcome, "accepted");

  const disableRes = await api("owner", "PUT", "/api/settings/execution-policy", { enableDetachedRuns: false });
  assert.equal(disableRes.status, 200);
  const disabledState = ExecutionPolicyStateResponseSchema.parse(disableRes.json);
  assert.equal(disabledState.policy.enableDetachedRuns, false);
  assert.equal(disabledState.runtime.detachedStorageEnabled, false);
  assert.equal(disabledState.runtime.outboxSchedulerRunning, false);

  const h2 = await api("owner", "GET", "/api/health");
  assert.equal(h2.json.enableDetachedRuns, false);
  assert.equal((h2.json.capabilities as { detachedStorageEnabled: boolean }).detachedStorageEnabled, false);

  // New detached requests immediately return 501
  const blockedAfterDisable = await api("owner", "POST", "/api/runtime/turn", {
    spaceId: "sp_pol",
    conversationId: "conv_after_off",
    prompt: "must be 501",
    detachOnDisconnect: true,
    clientRequestId: "creq_after_off",
  });
  assert.equal(blockedAfterDisable.status, 501);
  assert.equal((await api("owner", "GET", `/api/spaces/sp_pol/s2/runs/${runId1}`)).status, 501);

  // Already in-flight attempt settles cleanly without crashing or staying stuck in 'running'
  assert.equal(
    daemon.store.attempts.settleDetachedAttempt(inFlightAccepted.attempt.attemptId, { status: "completed" }),
    true,
  );
  assert.equal(daemon.store.attempts.getLatestByRunId("sp_pol", "run_inflight_hot_off")?.status, "completed");
});

test("ExecutionPolicy E2E: Default B hot toggle, atomic rollback revoke + epoch bump + fiber stale + no ghost revival + restart persistence + CLI/env lock", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-exec-policy-grant-"));
  const dataDir = path.join(dir, "data");
  const mountA = fs.realpathSync(fs.mkdtempSync(path.join(dir, "mount-a-")));
  const docPath = path.join(mountA, "notes.md");
  fs.writeFileSync(docPath, "v0", "utf8");

  let wallMs = 1_772_000_000_000;
  let bootMs = 20_000;
  const clock = { wallNowMs: () => wallMs, bootNowMs: () => bootMs, monoNowMs: () => bootMs };
  const faux = fauxProvider({ api: "openai-responses", provider: "faux-policy-grant" });
  const models = createModels();
  models.setProvider(faux.provider);

  let daemon: DaemonHandle | null = null;
  const openDaemon = async (opts?: Pick<DaemonConfig, "authorizationMode" | "enableDetachedRuns">) => {
    if (daemon) await daemon.close();
    wallMs += 1_000;
    bootMs += 1_000;
    daemon = await createDaemon({
      dataDir,
      port: 0,
      clock,
      models,
      disableExternalHarnesses: true,
      watchS2Assets: false,
      idleCognition: { enabled: false },
      defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
      ...opts,
      authenticator({ authorization }): DaemonAuthContext {
        return authorization === "Bearer owner" ? { ok: true, principal: "editor", isHuman: true } : { ok: false };
      },
    });
    return daemon;
  };

  t.after(async () => {
    try {
      await daemon?.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const api = async (method: "GET" | "POST" | "PUT", route: string, body?: unknown) => {
    const res = await fetch(daemon!.url + route, {
      method,
      headers: { authorization: "Bearer owner", "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  // Stage 1: Boot with defaults, create space, hot-enable Default B + Detached Runs
  let d = await openDaemon();
  assert.equal((await api("POST", "/api/spaces", { id: "sp_b", name: "Grant Space", mountedFolders: [mountA] })).status, 201);

  const up = await api("PUT", "/api/settings/execution-policy", {
    authorizationMode: "explicit_default_b",
    enableDetachedRuns: true,
  });
  assert.equal(up.status, 200);
  const upState = ExecutionPolicyStateResponseSchema.parse(up.json);
  assert.equal(upState.policy.authorizationMode, "explicit_default_b");
  assert.equal(upState.runtime.workspaceGrantsSchemaReady, true);

  const hUp = await api("GET", "/api/health");
  assert.equal(hUp.json.authorizationMode, "explicit_default_b");
  assert.equal((hUp.json.capabilities as { workspaceGrantsEnabled: boolean }).workspaceGrantsEnabled, true);

  // Stage & entrust a standing directory grant + suspend a revoke confirmation fiber
  const stageGrant = await api("POST", "/api/spaces/sp_b/s2/batches", {
    summary: "Entrust mountA",
    proposeDirectoryGrant: true,
    requestedTerm: { kind: "until_revoked" },
    files: [{ path: docPath, newContent: "v1", expectedPreState: { existed: true, sha256: sha256("v0") } }],
  });
  assert.equal(stageGrant.status, 202);
  const grantProp = (stageGrant.json.manifest as { grantProposal: WorkspaceGrantProposal }).grantProposal;
  const entrusted = await api("POST", `/api/spaces/sp_b/s2/fibers/${String(stageGrant.json.fiberId)}/resume`, {
    approved: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: grantProp.proposalDigestSha256 },
  });
  assert.equal(entrusted.status, 200);
  const grantId = (entrusted.json.grantOutcome as { grantId: string }).grantId;
  assert.equal(d.workspaceGrantStore.findActiveGrant({ spaceId: "sp_b", canonicalMountRoot: mountA })?.id, grantId);

  faux.setResponses([
    () =>
      fauxAssistantMessage(
        [fauxToolCall("request_confirmation", { summary: "Revoke grant", proposeDirectoryRevoke: true, entrustmentTargetPath: mountA }, { id: "tc_rev_hot" })],
        { stopReason: "toolUse" },
      ),
  ]);
  const revTurn = await api("POST", "/api/runtime/turn", {
    spaceId: "sp_b",
    conversationId: "conv_rev_hot",
    prompt: "revoke directory grant",
    explicitWeight: "heavyweight",
  });
  const revFibId = String(revTurn.json.suspendedFiberId);

  // Stage 2: Live atomic downgrade explicit_default_b -> legacy_trust_cell!
  const epochBefore = d.kernel.getAuthorityEpoch();
  const cursorBefore = d.store.getLatestCursor();
  const down = await api("PUT", "/api/settings/execution-policy", {
    authorizationMode: "legacy_trust_cell",
  });
  assert.equal(down.status, 200);
  const downState = ExecutionPolicyStateResponseSchema.parse(down.json);
  assert.equal(downState.transition?.rolledBackFromDefaultB, true);
  assert.equal(downState.transition?.revokedGrantCount, 1);
  assert.deepStrictEqual(downState.transition?.revokedGrantIds, [grantId]);
  assert.equal(downState.transition?.authorityEpochBumped, true);
  assert.ok(d.kernel.getAuthorityEpoch() > epochBefore, "Downgrade MUST bump authorityEpoch");
  assert.equal(downState.transition?.staledFiberCount, 1);

  // Verify grant is permanently revoked + workspace_grant.revoked event emitted + fiber staled
  const revokedGrant = d.workspaceGrantStore.getGrant(grantId);
  assert.equal(revokedGrant?.status, "revoked");
  assert.equal(revokedGrant?.revokedReason, "authorization_mode_rollback");
  assert.equal(revokedGrant?.grantVersion, 2);

  const evs = d.store.getEventsAfter(cursorBefore, 50).events;
  assert.ok(evs.some((e) => e.type === "workspace_grant.revoked" && e.entityId === grantId));

  const persistedFib = S2SuspendedFiberStateSchema.parse(
    d.envelopeStore.loadCompartmentArtifact("cmp_sp_b", "sessions", `s2_fiber_${revFibId}`),
  );
  assert.equal(persistedFib.status, "stale");
  assert.equal(persistedFib.staleReason, "AuthorizationModeChanged");
  assert.equal((await api("POST", `/api/spaces/sp_b/s2/fibers/${revFibId}/resume`, { approved: true })).status, 409);

  const hDown = await api("GET", "/api/health");
  assert.equal(hDown.json.authorizationMode, "legacy_trust_cell");
  assert.equal((hDown.json.capabilities as { workspaceGrantsEnabled: boolean }).workspaceGrantsEnabled, false);

  // Stage 3: Live re-enable explicit_default_b -> ZERO ghost revival!
  const reUp = await api("PUT", "/api/settings/execution-policy", {
    authorizationMode: "explicit_default_b",
  });
  assert.equal(reUp.status, 200);
  assert.equal(d.workspaceGrantStore.findActiveGrant({ spaceId: "sp_b", canonicalMountRoot: mountA }), undefined);
  assert.equal(d.workspaceGrantStore.getGrant(grantId)?.status, "revoked");
  const batchAfterReUp = await api("POST", "/api/spaces/sp_b/s2/batches", {
    summary: "Verify zero ghost revival",
    files: [{ path: docPath, newContent: "v2", expectedPreState: { existed: true, sha256: sha256("v1") } }],
  });
  assert.equal(batchAfterReUp.status, 202, "Revoked grant must NEVER revive on re-enable");

  // Stage 4: Restart WITHOUT explicit config flags -> persisted settings automatically restored!
  d = await openDaemon();
  const hRestart = await api("GET", "/api/health");
  assert.equal(hRestart.json.authorizationMode, "explicit_default_b");
  assert.equal(hRestart.json.enableDetachedRuns, true);
  assert.equal(hRestart.json.executionPolicySource, "persisted_setting");
  assert.equal(d.workspaceGrantStore.getGrant(grantId)?.status, "revoked");

  const getPersisted = await api("GET", "/api/settings/execution-policy");
  assert.equal(getPersisted.status, 200);
  const persistedState = ExecutionPolicyStateResponseSchema.parse(getPersisted.json);
  assert.equal(persistedState.source, "persisted_setting");
  assert.deepStrictEqual(persistedState.lockedFields, { authorizationMode: false, enableDetachedRuns: false });

  // Stage 5: Restart WITH explicit CLI/env override on authorizationMode only -> highest precedence + locked!
  d = await openDaemon({ authorizationMode: "legacy_trust_cell" });
  const hLocked = await api("GET", "/api/health");
  assert.equal(hLocked.json.authorizationMode, "legacy_trust_cell");
  assert.equal(hLocked.json.enableDetachedRuns, true);
  assert.equal(hLocked.json.executionPolicySource, "cli_or_env");

  const lockedState = ExecutionPolicyStateResponseSchema.parse((await api("GET", "/api/settings/execution-policy")).json);
  assert.deepStrictEqual(lockedState.fieldSources, {
    authorizationMode: "cli_or_env",
    enableDetachedRuns: "persisted_setting",
  });
  assert.deepStrictEqual(lockedState.lockedFields, {
    authorizationMode: true,
    enableDetachedRuns: false,
  });

  // Attempting to mutate CLI/env-locked authorizationMode returns 409 policy_locked_by_cli_or_env
  const lockedMut = await api("PUT", "/api/settings/execution-policy", {
    authorizationMode: "explicit_default_b",
  });
  assert.equal(lockedMut.status, 409);
  assert.equal(lockedMut.json.code, "policy_locked_by_cli_or_env");

  // Mutating unlocked enableDetachedRuns STILL succeeds (200)
  const unlockedMut = await api("PUT", "/api/settings/execution-policy", {
    enableDetachedRuns: false,
  });
  assert.equal(unlockedMut.status, 200);
  assert.equal((await api("GET", "/api/health")).json.enableDetachedRuns, false);
});

test("ExecutionPolicy R1 Red-Team Regressions: H3 live in-flight S2 downgrade + vault lease zeroing, H4/L2 hot-disable in-flight attempt settlement + conversation delete anti-ghost-revival + subtask queue pause", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-exec-policy-r1-"));
  const dataDir = path.join(dir, "data");
  const mountDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-exec-policy-r1-mnt-"));
  const docPath = path.join(mountDir, "draft.md");
  fs.writeFileSync(docPath, "v1");

  let wallMs = 1_773_000_000_000;
  let bootMs = 10_000;
  const clock = { wallNowMs: () => wallMs, bootNowMs: () => bootMs, monoNowMs: () => bootMs };
  const faux = fauxProvider({ api: "openai-responses", provider: "faux-policy-r1" });
  const models = createModels();
  models.setProvider(faux.provider);

  let daemon: DaemonHandle | null = null;
  t.after(async () => {
    try {
      await daemon?.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(mountDir, { recursive: true, force: true });
    }
  });

  daemon = await createDaemon({
    dataDir,
    port: 0,
    clock,
    models,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    idleCognition: { enabled: false },
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
    authenticator({ authorization }): DaemonAuthContext {
      if (authorization === "Bearer owner") return { ok: true, principal: "owner", isHuman: true };
      return { ok: false };
    },
  });

  const api = async (method: "GET" | "POST" | "PUT" | "DELETE", route: string, body?: unknown) => {
    const res = await fetch(daemon!.url + route, {
      method,
      headers: { authorization: "Bearer owner", "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  assert.equal(
    (await api("POST", "/api/spaces", { id: "sp_r1", name: "R1 Policy Space", mountedFolders: [mountDir] })).status,
    201,
  );

  // Hot-enable both Default B and Detached Runs
  assert.equal(
    (await api("PUT", "/api/settings/execution-policy", { authorizationMode: "explicit_default_b", enableDetachedRuns: true })).status,
    200,
  );

  // --- H3 Part 1: Vault lease MUST be invalidated & buffer zeroed on Default B hot downgrade ---
  daemon.vault.storeSecret({
    name: "H3_LEASE_SECRET",
    spaceId: "sp_r1",
    kind: "api_key",
    value: "sk_live_H3_ROLLBACK_ZERO_CHECK_1234",
  });
  const envLease = await daemon.vault.acquireEnvLease({
    callerSpaceId: "sp_r1",
    secretNames: ["H3_LEASE_SECRET"],
    purpose: "h3_rollback_test",
    getAuthorityEpoch: () => daemon!.kernel.getAuthorityEpoch(),
  });
  const leaseBuf = envLease.getBuffer("H3_LEASE_SECRET");
  assert.equal(envLease.isDisposed(), false);

  // --- H3 Part 2: In-flight S2 turn with ZERO existing grants starts in explicit_default_b,
  //     downgrades mid-flight to legacy_trust_cell BEFORE staging files_patch_batch -> MUST NOT propose Default B grant! ---
  let releaseDowngradeGate!: () => void;
  const downgradeGate = new Promise<void>((r) => {
    releaseDowngradeGate = r;
  });
  let reachedModelStep!: () => void;
  const modelStepReached = new Promise<void>((r) => {
    reachedModelStep = r;
  });

  let callIdx = 0;
  faux.setResponses([
    async () => {
      callIdx += 1;
      reachedModelStep();
      await downgradeGate;
      return fauxAssistantMessage([
        fauxToolCall("files_patch_batch", {
          summary: "Mid-flight patch after downgrade",
          files: [{ path: docPath, newContent: "v2", expectedPreState: { existed: true, sha256: sha256("v1") } }],
        }),
      ]);
    },
    () => fauxAssistantMessage([fauxText("Paused for confirmation")]),
  ]);

  const turnRes = await api("POST", "/api/runtime/turn", {
    spaceId: "sp_r1",
    conversationId: "conv_h3_inflight",
    prompt: "Edit draft.md",
    detachOnDisconnect: true,
    clientRequestId: "creq_h3_inflight",
  });
  assert.equal(turnRes.status, 202);
  const h3RunId = String(turnRes.json.runId);

  await modelStepReached;
  assert.equal(callIdx, 1);

  // Also construct live S2 tool & saga backends backed by live policy state to verify dynamic getters flip immediately!
  const liveSpaceObj = daemon.store.getSpace("sp_r1")!;
  const livePolicyDeps = {
    get authorizationMode() {
      return daemon!.getExecutionPolicyState!().policy.authorizationMode;
    },
    store: daemon.store,
    kernel: daemon.kernel,
    memoryStore: daemon.memoryStore,
    noteStore: daemon.noteStore,
    envelopeStore: daemon.envelopeStore,
    trustCellStore: daemon.trustCellStore,
    workspaceGrantStore: daemon.workspaceGrantStore,
    redactor: daemon.redactor,
    leakFirewall: daemon.leakFirewall,
    getRedactorForSpace: () => daemon!.redactor,
    getRedactorForAuth: () => daemon!.redactor,
    getLeakFirewallForSpace: () => daemon!.leakFirewall,
    getLeakFirewallForAuth: () => daemon!.leakFirewall,
    nowMs: () => wallMs,
  } as unknown as Parameters<typeof createS2BatchSagaBackend>[0]["deps"];
  const ownerAuth: DaemonAuthContext = { ok: true, principal: "owner", isHuman: true };
  const liveToolBackend = createS2ToolBackend({
    deps: livePolicyDeps,
    auth: ownerAuth,
    space: liveSpaceObj,
    bot: null,
    actorId: "human:owner",
    runId: "run_h3_live_backend",
  });
  const liveSagaBackend = createS2BatchSagaBackend({
    deps: livePolicyDeps,
    auth: ownerAuth,
    space: liveSpaceObj,
    bot: null,
    actorId: "human:owner",
    runId: "run_h3_live_backend",
  });
  assert.equal(liveToolBackend.enableExplicitDirectoryGrants, true);
  assert.equal(liveSagaBackend.authorizationMode, "explicit_default_b");
  assert.equal(liveSagaBackend.ownerGrantEligible, true);
  assert.equal(liveSagaBackend.isExplicitDefaultBEligible?.(), true);

  // Hot downgrade authorizationMode -> legacy_trust_cell WHILE turn is in flight (zero prior grants!)
  const downgradeRes = await api("PUT", "/api/settings/execution-policy", {
    authorizationMode: "legacy_trust_cell",
  });
  assert.equal(downgradeRes.status, 200);

  // H3 Part 1 verified: Vault lease immediately disposed & buffer zeroed!
  assert.equal(envLease.isDisposed(), true, "H3: Default B hot downgrade MUST invalidate active Vault leases");
  assert.equal(leaseBuf.every((b) => b === 0), true, "H3: invalidated Vault lease buffer MUST be zeroed");

  // H3 Part 2a verified: Live in-flight S2 tool/saga backends IMMEDIATELY reflect legacy_trust_cell dynamically!
  assert.equal(liveToolBackend.enableExplicitDirectoryGrants, false);
  assert.equal(liveSagaBackend.authorizationMode, "legacy_trust_cell");
  assert.equal(liveSagaBackend.ownerGrantEligible, false);
  assert.equal(liveSagaBackend.isExplicitDefaultBEligible?.(), false);
  assert.equal(liveSagaBackend.getWorkspaceGrantEvalContext?.().isUnrestrictedHuman, false);

  // Release in-flight turn -> it now invokes files_patch_batch on the SAME backend instance
  releaseDowngradeGate();
  for (let i = 0; i < 200 && daemon.store.attempts.getLatestByRunId("sp_r1", h3RunId)?.status === "running"; i++) {
    await new Promise((r) => setTimeout(r, 15));
  }
  const h3Attempt = daemon.store.attempts.getLatestByRunId("sp_r1", h3RunId);
  assert.ok(
    h3Attempt && (h3Attempt.status === "completed" || h3Attempt.status === "aborted"),
    `H3: expected in-flight turn to settle cleanly (got ${h3Attempt?.status})`,
  );
  // Zero file mutation & zero Default B grantProposal staged after downgrade!
  assert.equal(fs.readFileSync(docPath, "utf8"), "v1");
  const fiberIds = daemon.envelopeStore.listCompartmentArtifactIds("cmp_sp_r1", "sessions", "s2_fiber_");
  for (const fid of fiberIds) {
    const raw = daemon.envelopeStore.loadCompartmentArtifact<unknown>("cmp_sp_r1", "sessions", fid);
    const parsed = S2SuspendedFiberStateSchema.safeParse(raw);
    if (parsed.success && parsed.data.conversationId === "conv_h3_inflight") {
      assert.equal(parsed.data.grantProposal, undefined, "H3: suspended fiber must not carry Default B grantProposal after downgrade");
    }
  }

  // --- H4 & L2: Hot-disable enableDetachedRuns while an accepted attempt is pending execution ->
  //     prepareAcceptedAttemptForExecution reuses attempt cleanly, settles, queryRunSpendTotals works,
  //     AND deleting conversation while disabled prevents ghost revival upon re-enable! ---
  const accepted = daemon.store.attempts.acceptDetachedAttempt({
    attemptId: "att_h4_inflight",
    runId: "run_h4_inflight",
    turnId: "turn_h4_inflight",
    conversationId: "conv_h4_ghost",
    spaceId: "sp_r1",
    ownerActorId: "human:owner",
    clientRequestId: "req_h4_1",
    requestDigestSha256: sha256("h4-body"),
    sourceCompartmentIds: ["cmp_sp_r1"],
  });
  assert.equal(accepted.outcome, "accepted");

  // Hot-disable enableDetachedRuns BEFORE prepareAcceptedAttemptForExecution runs!
  assert.equal(
    (await api("PUT", "/api/settings/execution-policy", { enableDetachedRuns: false })).status,
    200,
  );
  assert.equal(daemon.store.attempts.hasDetachedSchema(), true);

  // H4: prepareAcceptedAttemptForExecution MUST succeed for the already-accepted attempt (zero orphaning!)
  const prepared = daemon.store.attempts.prepareAcceptedAttemptForExecution({
    attemptId: "att_h4_inflight",
    runId: "run_h4_inflight",
    spaceId: "sp_r1",
    botId: null,
  });
  assert.equal(prepared.attemptId, "att_h4_inflight");
  assert.equal(
    daemon.store.attempts.settleDetachedAttempt("att_h4_inflight", { status: "completed" }),
    true,
  );

  // L2: queryRunSpendTotals MUST NOT throw DetachedExecutionDisabled during post-disable in-flight settlement!
  const runSpend = daemon.store.queryRunSpendTotals("sp_r1", "run_h4_inflight", "turn_h4_inflight");
  assert.equal(runSpend.knownCostUsd, 0);

  // H4 Anti-Ghost-Revival: delete conversation while enableDetachedRuns is FALSE!
  const delConv = await api("DELETE", "/api/spaces/sp_r1/conversations/conv_h4_ghost");
  assert.equal(delConv.status, 200);

  // Hot re-enable enableDetachedRuns -> deleted conversation's attempt MUST NOT revive!
  assert.equal(
    (await api("PUT", "/api/settings/execution-policy", { enableDetachedRuns: true })).status,
    200,
  );
  assert.equal(daemon.store.attempts.getDetachedAttemptById("att_h4_inflight"), null, "H4: deleted conversation attempt must NOT ghost-revive");
  const convList = daemon.store.attempts.listDetachedConversationSummariesForOwner({
    spaceId: "sp_r1",
    ownerActorId: "human:owner",
  });
  assert.equal(
    convList.some((c) => c.conversationId === "conv_h4_ghost"),
    false,
    "H4: deleted conversation must NOT ghost-revive in sidebar detached conversation list",
  );

  // --- H4 Part 3: Async subtask queue MUST stop dispatching when enableDetachedRuns is hot-disabled ---
  const spObj = daemon.store.getSpace("sp_r1")!;
  const queuedCollab = daemon.store.collaborations.createRun({
    id: "run_h4_subtask_q",
    spaceId: "sp_r1",
    compartmentId: spObj.compartmentId,
    goal: "Queued async subtask",
    recipeTag: "async_subtask",
    initiatorActor: "human:owner",
    authorityEpoch: daemon.kernel.getAuthorityEpoch(),
    runBasisJson: JSON.stringify({ spaceId: "sp_r1", authorityEpoch: daemon.kernel.getAuthorityEpoch() }),
    requireHeterogeneous: false,
    allowHomogeneousOverride: true,
    maxRounds: 1,
    maxCostUsd: 0.1,
    participants: [],
  });
  // Build minimal RouteSafeDaemonDeps view for queue scheduler test
  const queueDeps = {
    enableDetachedRuns: true as boolean,
    dataDir,
    nowMs: () => wallMs,
    store: daemon.store,
    kernel: daemon.kernel,
    memoryStore: daemon.memoryStore,
    envelopeStore: daemon.envelopeStore,
    activeCollaborationAborts: new Map(),
    activeS2RunAborts: new Map(),
  } as unknown as Parameters<typeof enqueuePlannedAsyncSubtask>[0]["deps"];

  enqueuePlannedAsyncSubtask({
    deps: queueDeps,
    space: spObj,
    record: {
      version: 1,
      runId: queuedCollab.run.id,
      spaceId: "sp_r1",
      compartmentId: spObj.compartmentId,
      actorId: "human:owner",
      botId: null,
      harness: "silan",
      provider: faux.provider.id,
      modelId: faux.models[0]!.id,
      briefText: "Wait until enabled",
      scopeHint: "sp_r1",
      allowWorkspaceRead: false,
      allowedReadTools: [],
      allowedMcpReadTools: [],
      verbatimUserWordsRequired: false,
      allowQueue: true,
      parentRunId: "parent_run_h4",
      parentTurnId: "turn_parent_h4",
      parentConversationId: "conv_parent_h4",
      parentDelegationDepth: 0,
      requestedMaxCostUsd: 0.05,
      effectiveCapMaxCostUsd: 0.05,
      isExternalExecutor: false,
      queuedAtMs: wallMs,
      notBeforeMs: wallMs + 50,
      queueReason: "host_capacity_saturated",
      rateLimitRequeueCount: 0,
    },
  });
  // Immediately disable detached runs and pause queue drain, then try to schedule immediate drain (0ms)
  queueDeps.enableDetachedRuns = false;
  pauseAsyncSubtaskQueueDrain(queueDeps);
  scheduleSubtaskQueueDrain(queueDeps, 0);
  await new Promise((r) => setTimeout(r, 120));
  const afterPause = daemon.store.collaborations.getRun(queuedCollab.run.id);
  assert.equal(afterPause?.run.status, "planned", "H4: queued async subtask MUST NOT dispatch while enableDetachedRuns is false");
  shutdownAsyncSubtaskQueue(queueDeps);
});
