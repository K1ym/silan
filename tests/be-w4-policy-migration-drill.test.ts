import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { runCli } from "../apps/cli/src/index.ts";
import { createDaemon, type DaemonAuthContext, type DaemonConfig, type DaemonHandle } from "../apps/daemon/src/index.ts";
import { loadS2ResumeSnapshot } from "../apps/daemon/src/s2/trajectory-store.ts";
import { getLastAuthorizationMode, reconcileAuthorizationModeTransition } from "../apps/daemon/src/stores/settings.ts";
import { S2_COEDIT_ACTION_CLASS, hasWorkspaceGrantsTable } from "../packages/cognition/src/index.ts";
import { ApiConflictErrorSchema, S2SuspendedFiberStateSchema, type WorkspaceGrantProposal, type WorkspaceGrantRevokeProposal } from "../packages/contracts/src/index.ts";
import { PENDING_ROLLBACK_FILE_NAME, UPGRADE_SNAPSHOTS_DIR_NAME } from "../packages/ports/src/backup/index.ts";

const sha256 = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex");

function countBytesInDir(rootDir: string, needleText: string): number {
  const needle = Buffer.from(needleText, "utf8");
  let hits = 0;
  const walk = (d: string) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) {
        const buf = fs.readFileSync(full);
        for (let i = 0; (i = buf.indexOf(needle, i)) !== -1; i += needle.length) hits += 1;
      }
    }
  };
  walk(rootDir);
  return hits;
}

test("BE-W4-C CLI: daemon start parses --authorization-mode, --enable-detached-runs & env vars (default passthrough omitted)", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-cli-policy-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const captured: DaemonConfig[] = [];
  const fakeCreateDaemon = (async (cfg: DaemonConfig) => {
    captured.push(cfg);
    return {
      host: cfg.host ?? "127.0.0.1", port: 4731, url: "http://127.0.0.1:4731", wsUrl: "ws://127.0.0.1:4731/ws",
      authToken: null, startupReport: { phases: [], chainValid: true, chainCount: 1, unlockedKekIds: [], reconciledEffects: [] },
      close: async () => {},
    } as unknown as DaemonHandle;
  }) as unknown as typeof createDaemon;
  const baseDeps = { createDaemonImpl: fakeCreateDaemon, waitForShutdown: async () => {}, env: {} };

  const defRes = await runCli(["daemon", "start", "--data-dir", dataDir, "--json"], baseDeps);
  assert.equal(defRes.exitCode, 0, defRes.stderr);
  assert.equal("authorizationMode" in captured[0]!, false);
  assert.equal("enableDetachedRuns" in captured[0]!, false);
  const defJson = JSON.parse(defRes.stdout) as Record<string, unknown>;
  assert.deepEqual({ mode: defJson.authorizationMode, det: defJson.enableDetachedRuns }, { mode: "legacy_trust_cell", det: false });

  const flagRes = await runCli(["daemon", "start", "--data-dir", dataDir, "--authorization-mode", "explicit_default_b", "--enable-detached-runs"], baseDeps);
  assert.equal(flagRes.exitCode, 0, flagRes.stderr);
  assert.deepEqual({ mode: captured[1]!.authorizationMode, det: captured[1]!.enableDetachedRuns }, { mode: "explicit_default_b", det: true });
  assert.match(flagRes.stdout, /Authorization Mode\s*:\s*explicit_default_b/);
  assert.match(flagRes.stdout, /Detached Runs\s*:\s*true/);

  const envRes = await runCli(["daemon", "start", "--data-dir", dataDir, "--json"], { ...baseDeps, env: { SILAN_AUTHORIZATION_MODE: "explicit_default_b", SILAN_ENABLE_DETACHED_RUNS: "1" } });
  assert.equal(envRes.exitCode, 0, envRes.stderr);
  assert.deepEqual({ mode: captured[2]!.authorizationMode, det: captured[2]!.enableDetachedRuns }, { mode: "explicit_default_b", det: true });

  const rollbackRes = await runCli(["daemon", "start", "--data-dir", dataDir, "--authorization-mode", "legacy_trust_cell", "--json"], { ...baseDeps, env: { SILAN_AUTHORIZATION_MODE: "explicit_default_b", SILAN_ENABLE_DETACHED_RUNS: "false" } });
  assert.equal(rollbackRes.exitCode, 0, rollbackRes.stderr);
  assert.deepEqual({ mode: captured[3]!.authorizationMode, det: captured[3]!.enableDetachedRuns }, { mode: "legacy_trust_cell", det: false });

  const beforeBad = captured.length;
  for (const [argv, env, rx] of [
    [["daemon", "start", "--data-dir", dataDir, "--authorization-mode", "bogus"], {}, /InvalidAuthorizationMode/],
    [["daemon", "start", "--data-dir", dataDir], { SILAN_AUTHORIZATION_MODE: "unknown_mode" }, /InvalidAuthorizationMode/],
    [["daemon", "start", "--data-dir", dataDir], { SILAN_ENABLE_DETACHED_RUNS: "maybe" }, /InvalidEnableDetachedRuns/],
  ] as const) {
    const r = await runCli(argv, { ...baseDeps, env });
    assert.equal(r.exitCode, 2);
    assert.match(r.stderr, rx);
  }
  assert.equal(captured.length, beforeBad);
});

test("BE-W4-C Drill: real-disk SQLite 4-stage migration, rollback revoke, cross-mode 409, orphan reconcile, DEF-07 cleanup, & Forget", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-bew4c-drill-"));
  const dataDir = path.join(dir, "data");
  const mountA = fs.realpathSync(fs.mkdtempSync(path.join(dir, "mount-a-")));
  const docPath = path.join(mountA, "doc.md");
  fs.writeFileSync(docPath, "v0", "utf8");

  let wallMs = 1_767_000_000_000, bootMs = 20_000;
  const clock = { wallNowMs: () => wallMs, bootNowMs: () => bootMs, monoNowMs: () => bootMs };
  const faux = fauxProvider({ api: "openai-responses", provider: "faux-bew4c" });
  const models = createModels();
  models.setProvider(faux.provider);
  const CANARY = "BEW4C_MIGRATION_FORGET_CANARY_88241";

  let daemon: DaemonHandle | null = null;
  const openDaemon = async (opts?: Pick<DaemonConfig, "authorizationMode" | "enableDetachedRuns">) => {
    if (daemon) await daemon.close();
    wallMs += 1_000; bootMs += 1_000;
    daemon = await createDaemon({
      dataDir, port: 0, clock, models, disableExternalHarnesses: true, watchS2Assets: false,
      defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id }, ...opts,
      authenticator({ authorization }): DaemonAuthContext {
        return authorization === "Bearer owner" ? { ok: true, principal: "editor", isHuman: true } : { ok: false };
      },
    });
    return daemon;
  };
  t.after(async () => {
    try { await daemon?.close(); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  const api = async (method: "GET" | "POST" | "DELETE", route: string, body?: unknown) => {
    const res = await fetch(daemon!.url + route, {
      method, headers: { authorization: "Bearer owner", "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  const waitRunSettled = async (d: DaemonHandle, runId: string) => {
    for (let i = 0; i < 150 && d.store.attempts.getLatestByRunId("mig_sp", runId)?.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    return d.store.attempts.getLatestByRunId("mig_sp", runId);
  };

  // === Stage 1: legacy_trust_cell + enableDetachedRuns=false (defaults) ===
  let d = await openDaemon();
  const s1 = d.startupReport.authorizationModeTransition!;
  assert.deepEqual({ t: s1.transitioned, rb: s1.rolledBackFromDefaultB, n: s1.revokedGrantCount }, { t: false, rb: false, n: 0 });
  assert.equal(reconcileAuthorizationModeTransition({ settingsStore: d.store, workspaceGrantStore: d.workspaceGrantStore, currentMode: "legacy_trust_cell", nowMs: wallMs }).transitioned, false);
  const h1 = await api("GET", "/api/health");
  assert.equal(h1.status, 200);
  assert.deepEqual({ mode: h1.json.authorizationMode, det: h1.json.enableDetachedRuns }, { mode: "legacy_trust_cell", det: false });
  assert.equal(getLastAuthorizationMode(d.store.getDatabase()), "legacy_trust_cell");
  assert.equal(hasWorkspaceGrantsTable(d.memoryStore.getDatabase()), false);
  assert.equal(d.outboxDeliveryStore.hasSchema(), false);
  const s1Cols = (d.store.getDatabase().prepare(`PRAGMA table_info(executor_attempts)`).all() as Array<{ name: string }>).map((c) => c.name);
  assert.equal(s1Cols.includes("stop_reason"), false, "Stage 1 must execute 0 detached DDL");

  assert.equal((await api("POST", "/api/spaces", { id: "mig_sp", name: "迁移演练空间", mountedFolders: [mountA] })).status, 201);
  let cell;
  for (let i = 0; i < 3; i++) {
    cell = d.trustCellStore.recordHumanConfirm({
      spaceId: "mig_sp", compartmentId: "cmp_mig_sp", actorScope: "silan:brain", actionClass: S2_COEDIT_ACTION_CLASS,
      targetScope: mountA, effectClass: "reversible", authorityEpoch: d.kernel.getAuthorityEpoch(),
      mandateFingerprint: "0".repeat(64), requiredConfirmations: 3, metrics: { bytesChanged: 16, filesCount: 1, costUsd: 0, opsInWindow: 1 },
    });
  }
  assert.equal(cell!.state, "amortized");

  faux.setResponses([() => fauxAssistantMessage([fauxToolCall("request_confirmation", { summary: "阶段一普通待确认" }, { id: "tc_ord_1" })], { stopReason: "toolUse" })]);
  const ordTurn = await api("POST", "/api/runtime/turn", { spaceId: "mig_sp", conversationId: "conv_ord", prompt: `阶段一记录 ${CANARY}`, explicitWeight: "heavyweight" });
  const ordFibId = String(ordTurn.json.suspendedFiberId);
  assert.ok(loadS2ResumeSnapshot({ dataDir, kernel: d.kernel, compartmentId: "cmp_mig_sp", fiberId: ordFibId }));

  // === Stage 2: forward switch -> explicit_default_b + enableDetachedRuns=true ===
  d = await openDaemon({ authorizationMode: "explicit_default_b", enableDetachedRuns: true });
  const s2 = d.startupReport.authorizationModeTransition!;
  assert.deepEqual({ t: s2.transitioned, rb: s2.rolledBackFromDefaultB, n: s2.revokedGrantCount }, { t: true, rb: false, n: 0 });
  const h2 = await api("GET", "/api/health");
  assert.deepEqual({ mode: h2.json.authorizationMode, det: h2.json.enableDetachedRuns }, { mode: "explicit_default_b", det: true });
  assert.deepEqual(d.workspaceGrantStore.listGrants("mig_sp"), [], "amortized TrustCell must NEVER auto-upgrade to Grant");

  const stageGrant = await api("POST", "/api/spaces/mig_sp/s2/batches", {
    summary: "申请目录持续授权", proposeDirectoryGrant: true, requestedTerm: { kind: "until_revoked" },
    files: [{ path: docPath, newContent: "v1", expectedPreState: { existed: true, sha256: sha256("v0") } }],
  });
  assert.equal(stageGrant.status, 202);
  const grantProp = (stageGrant.json.manifest as { grantProposal: WorkspaceGrantProposal }).grantProposal;
  const entrusted = await api("POST", `/api/spaces/mig_sp/s2/fibers/${String(stageGrant.json.fiberId)}/resume`, {
    approved: true, grantDecision: { mode: "entrust", proposalDigestSha256: grantProp.proposalDigestSha256 },
  });
  assert.equal(entrusted.status, 200);
  const grantId = (entrusted.json.grantOutcome as { grantId: string }).grantId;
  assert.equal(d.workspaceGrantStore.findActiveGrant({ spaceId: "mig_sp", canonicalMountRoot: mountA })?.id, grantId);

  faux.setResponses([() => fauxAssistantMessage([fauxText("离页任务完成")])]);
  const detLaunch = await api("POST", "/api/runtime/turn", { spaceId: "mig_sp", conversationId: "conv_det", prompt: "运行脱离任务", detachOnDisconnect: true, clientRequestId: "creq_mig_1" });
  assert.equal(detLaunch.status, 202);
  assert.equal((await waitRunSettled(d, String(detLaunch.json.runId)))?.status, "completed");

  const orphanAcc = d.store.attempts.acceptDetachedAttempt({
    runId: "run_mig_orphan", turnId: "turn_mig_orphan", conversationId: "conv_orphan", spaceId: "mig_sp",
    ownerActorId: "human:editor", clientRequestId: "creq_orphan_1", requestDigestSha256: sha256("orphan"), sourceCompartmentIds: ["cmp_mig_sp"],
  });
  assert.equal(orphanAcc.outcome, "accepted");

  faux.setResponses([() => fauxAssistantMessage([fauxToolCall("request_confirmation", { summary: "收回目录持续权限", proposeDirectoryRevoke: true, entrustmentTargetPath: mountA }, { id: "tc_rev_1" })], { stopReason: "toolUse" })]);
  const revTurn = await api("POST", "/api/runtime/turn", { spaceId: "mig_sp", conversationId: "conv_rev", prompt: "撤销目录授权", explicitWeight: "heavyweight" });
  const revFibId = String(revTurn.json.suspendedFiberId);
  const revProp = ((await api("GET", `/api/spaces/mig_sp/s2/fibers/${revFibId}`)).json.fiber as { grantRevokeProposal: WorkspaceGrantRevokeProposal }).grantRevokeProposal;
  assert.ok(revProp?.proposalDigestSha256);

  // === Stage 3: rollback -> legacy_trust_cell + enableDetachedRuns=false ===
  d = await openDaemon({ authorizationMode: "legacy_trust_cell", enableDetachedRuns: false });
  const s3 = d.startupReport.authorizationModeTransition!;
  assert.deepEqual({ rb: s3.rolledBackFromDefaultB, n: s3.revokedGrantCount, ids: s3.revokedGrantIds }, { rb: true, n: 1, ids: [grantId] });
  const h3 = await api("GET", "/api/health");
  assert.deepEqual({ mode: h3.json.authorizationMode, det: h3.json.enableDetachedRuns }, { mode: "legacy_trust_cell", det: false });
  assert.equal(d.workspaceGrantStore.getGrant(grantId)?.status, "revoked");
  assert.equal(d.workspaceGrantStore.getGrant(grantId)?.revokedReason, "authorization_mode_rollback");

  const revRes = await api("POST", `/api/spaces/mig_sp/s2/fibers/${revFibId}/resume`, { approved: true, grantDecision: { mode: "revoke", proposalDigestSha256: revProp.proposalDigestSha256 } });
  assert.equal(revRes.status, 409);
  const conflict = ApiConflictErrorSchema.parse(revRes.json);
  assert.deepEqual({ code: conflict.code, reason: conflict.reason }, { code: "wake_rejected", reason: "AuthorizationModeChanged" });
  const persistedRev = S2SuspendedFiberStateSchema.parse(d.envelopeStore.loadCompartmentArtifact("cmp_mig_sp", "sessions", `s2_fiber_${revFibId}`));
  assert.deepEqual({ status: persistedRev.status, reason: persistedRev.staleReason }, { status: "stale", reason: "AuthorizationModeChanged" });
  assert.equal(loadS2ResumeSnapshot({ dataDir, kernel: d.kernel, compartmentId: "cmp_mig_sp", fiberId: revFibId }), null);
  assert.equal((await api("POST", `/api/spaces/mig_sp/s2/fibers/${revFibId}/resume`, { approved: true })).status, 409);

  assert.equal(d.startupReport.reconciledDetachedAttempts?.some((r) => r.runId === "run_mig_orphan"), true);
  const settledOrphan = d.store.attempts.getLatestByRunId("mig_sp", "run_mig_orphan");
  assert.equal(settledOrphan?.status, "interrupted");
  assert.notEqual(settledOrphan?.endedAtMs, null);
  assert.equal(d.outboxDeliveryStore.isEnabled(), false);

  faux.setResponses([() => { throw new Error("SimulatedPhase2ModelCrash"); }]);
  const def07Sync = await api("POST", `/api/spaces/mig_sp/s2/fibers/${ordFibId}/resume`, { approved: true, continueRun: true });
  assert.equal(def07Sync.status, 200);
  assert.equal(def07Sync.json.continuationCompleted, false);
  assert.match(String(def07Sync.json.continuationError), /SimulatedPhase2ModelCrash/);
  assert.equal(loadS2ResumeSnapshot({ dataDir, kernel: d.kernel, compartmentId: "cmp_mig_sp", fiberId: ordFibId }), null);

  // === Stage 4: re-switch -> explicit_default_b (zero ghost revival + detached DEF-07 + Forget 0-byte clean) ===
  d = await openDaemon({ authorizationMode: "explicit_default_b", enableDetachedRuns: true });
  const s4 = d.startupReport.authorizationModeTransition!;
  assert.deepEqual({ t: s4.transitioned, rb: s4.rolledBackFromDefaultB, n: s4.revokedGrantCount }, { t: true, rb: false, n: 0 });
  assert.equal(d.workspaceGrantStore.findActiveGrant({ spaceId: "mig_sp", canonicalMountRoot: mountA }), undefined);
  assert.equal(d.workspaceGrantStore.getGrant(grantId)?.status, "revoked");
  assert.equal((await api("POST", "/api/spaces/mig_sp/s2/batches", { summary: "确认旧授权不复活", files: [{ path: docPath, newContent: "v2", expectedPreState: { existed: true, sha256: sha256("v1") } }] })).status, 202);

  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("request_confirmation", { summary: "离页续跑异常清理验证" }, { id: "tc_def07_det" })], { stopReason: "toolUse" }),
    () => { throw new Error("SimulatedDetachedFailedClean"); },
  ]);
  const detSus = await api("POST", "/api/runtime/turn", { spaceId: "mig_sp", conversationId: "conv_def07", prompt: "验证离页失败清理", explicitWeight: "heavyweight", detachOnDisconnect: true, clientRequestId: "creq_def07" });
  const detSusRunId = String(detSus.json.runId);
  await waitRunSettled(d, detSusRunId);
  const detFibId = d.store.attempts.getDetachedAttemptForOwner({ spaceId: "mig_sp", runId: detSusRunId, ownerActorId: "human:editor" })!.suspendedFiberId!;
  assert.ok(loadS2ResumeSnapshot({ dataDir, kernel: d.kernel, compartmentId: "cmp_mig_sp", fiberId: detFibId }));
  await api("POST", `/api/spaces/mig_sp/s2/fibers/${detFibId}/resume`, { approved: true, continueRun: true, detachOnDisconnect: true });
  assert.equal((await waitRunSettled(d, detSusRunId))?.status, "failed_clean");
  assert.equal(loadS2ResumeSnapshot({ dataDir, kernel: d.kernel, compartmentId: "cmp_mig_sp", fiberId: detFibId }), null);

  assert.equal((await api("DELETE", "/api/spaces/mig_sp")).status, 200);
  assert.deepEqual(d.workspaceGrantStore.listGrants("mig_sp"), []);
  await d.close();
  daemon = null;
  assert.equal(countBytesInDir(dataDir, CANARY), 0, "Space Forget must leave 0 canary bytes on disk");
});

test("DEF-01 E2E: createDaemon auto-applies staged pending-rollback.json offline on restart and restores SQLite + artifacts", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-def01-e2e-"));
  const auth = ({ authorization }: { authorization?: string }): DaemonAuthContext =>
    authorization === "Bearer owner" ? { ok: true, principal: "owner", isHuman: true } : { ok: false };
  let d1: DaemonHandle | null = null, d2: DaemonHandle | null = null;
  t.after(async () => { try { await d2?.close(); } finally { try { await d1?.close(); } finally { fs.rmSync(dataDir, { recursive: true, force: true }); } } });
  d1 = await createDaemon({ dataDir, port: 0, authenticator: auth, watchS2Assets: false, idleCognition: { enabled: false } });
  const post = (url: string, route: string, body: unknown) =>
    fetch(url + route, { method: "POST", headers: { authorization: "Bearer owner", "content-type": "application/json" }, body: JSON.stringify(body) });

  assert.equal((await post(d1.url, "/api/spaces", { id: "sp_keep", name: "Keep" })).status, 201);
  const artDir = path.join(dataDir, "artifacts", "cmp_sp_keep");
  fs.mkdirSync(artDir, { recursive: true });
  const preArt = path.join(artDir, "pre.enc.json"), extraArt = path.join(artDir, "dangling.enc.json");
  fs.writeFileSync(preArt, '{"v":1}', "utf8");
  assert.equal((await post(d1.url, "/api/system/upgrade-snapshots", { fromVersion: "0.5.9", toVersion: "0.6.0", snapshotId: "def01_e2e" })).status, 201);
  assert.equal((await post(d1.url, "/api/spaces", { id: "sp_drop", name: "DropAfter" })).status, 201);
  fs.writeFileSync(preArt, '{"v":999}', "utf8");
  fs.writeFileSync(extraArt, '{"dangling":true}', "utf8");

  const rb = await post(d1.url, "/api/system/upgrade-snapshots/def01_e2e/rollback", {});
  assert.equal(rb.status, 200);
  assert.equal(((await rb.json()) as { staged: boolean }).staged, true);
  assert.equal(fs.existsSync(path.join(dataDir, UPGRADE_SNAPSHOTS_DIR_NAME, PENDING_ROLLBACK_FILE_NAME)), true);
  await d1.close();

  d2 = await createDaemon({ dataDir, port: 0, authenticator: auth, watchS2Assets: false, idleCognition: { enabled: false } });
  assert.deepEqual({ valid: d2.startupReport.chainValid, snap: d2.startupReport.appliedUpgradeRollback?.snapshotId }, { valid: true, snap: "def01_e2e" });
  assert.equal(fs.existsSync(path.join(dataDir, UPGRADE_SNAPSHOTS_DIR_NAME, PENDING_ROLLBACK_FILE_NAME)), false);
  assert.deepEqual({ keep: d2.store.getSpace("sp_keep")?.name, drop: d2.store.getSpace("sp_drop"), art: fs.readFileSync(preArt, "utf8"), extra: fs.existsSync(extraArt) }, { keep: "Keep", drop: undefined, art: '{"v":1}', extra: false });
});
