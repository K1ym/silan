import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createDaemon, type DaemonAuthContext } from "../apps/daemon/src/index.ts";
import {
  appendResumeDeltaContextToHistory,
  buildManualEditDeltaHint,
  buildPyramidSummary,
  buildTwoLineReceipt,
  openDeferredResumeSnapshot,
  prepareApprovalNoteForContinuation,
  resolveInPlaceGrantDecision,
  withDeferredResumeSnapshot,
} from "../apps/daemon/src/s2/resume-delta-context.ts";
import { loadS2ResumeSnapshot, saveS2ResumeSnapshot } from "../apps/daemon/src/s2/trajectory-store.ts";
import {
  computeWorkspaceGrantProposalDigest,
  computeWorkspaceGrantRevokeProposalDigest,
  type S2HistoryMessage,
} from "../packages/cognition/src/index.ts";
import {
  DetachedRunStatusViewSchema,
  PyramidSummarySchema,
  S2ResumeResponseSchema,
  S2SuspendedFiberStateSchema,
  TwoLineReceiptSchema,
  WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS,
  type S2ResumeSnapshot,
  type WorkspaceGrantProposal,
  type WorkspaceGrantRevokeProposal,
  type WorkspaceGrantScopeCandidate,
} from "../packages/contracts/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";

const sha256 = (text: string) => crypto.createHash("sha256").update(text, "utf8").digest("hex");

function createManualClock(initialWallMs = 1_766_600_000_000) {
  let wallMs = initialWallMs;
  let bootMs = 10_000;
  return {
    clock: { wallNowMs: () => wallMs, bootNowMs: () => bootMs, monoNowMs: () => bootMs },
    advance(ms: number) { wallMs += ms; bootMs += ms; },
    get wallMs() { return wallMs; },
  };
}

function makeResumeSnapshot(fiberId: string, compartmentId: string): S2ResumeSnapshot {
  return {
    version: 1, fiberId, runId: "run_turn_01", turnId: "turn_01", conversationId: "conv_01",
    spaceId: "sp_winter", compartmentId, botId: null, botCompartmentId: null,
    actorId: "human:editor", actorScope: "silan:brain", provider: "faux", modelId: "faux-1",
    turnWeight: "heavyweight", staticSystemPrefix: "STATIC_PREFIX_INVARIANT_V1", dynamicContext: "",
    pendingToolCallId: "tc_1", pendingToolName: "files_patch_batch",
    history: [
      { role: "user", content: "整理两份稿件", isCurrentTurn: true },
      { role: "assistant", content: "", toolCalls: [{ id: "tc_1", name: "files_patch_batch", arguments: {} }], isCurrentTurn: true },
      { role: "toolResult", toolCallId: "tc_1", toolName: "files_patch_batch", content: "suspended", isCurrentTurn: true },
    ],
    mountedToolNames: ["files_patch_batch", "note_patch_blocks"], authorizedToolNames: ["files_patch_batch", "note_patch_blocks"],
    promptBundleHash: "a".repeat(64), policyHash: "b".repeat(64), authorityEpoch: 1, mandateFingerprint: "c".repeat(64),
    priorStepsExecuted: 1, priorCostUsd: 0.01, maxSpendUsdPerTurn: 5, turnHistoryStartIndex: 0,
    vaultSnapshot: [], createdAtMs: 1_766_600_000_000,
  };
}

test("A4-Resume-1: deferred snapshot cleanup preserves snapshot on StaleResumeBasis/validation/crash and deletes only on terminal or new suspension", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a4-deferred-snap-"));
  const dataDir = path.join(dir, "data");
  const kernel = new Microkernel({ dir: path.join(dataDir, "kernel") });
  const cmp = "cmp_sp_winter";
  kernel.registerKek(cmp, crypto.randomBytes(32), 60_000);
  t.after(() => {
    kernel.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // 1. StaleResumeBasis / pre-execution validation failure MUST preserve snapshot on disk
  const fibPreserve = "fib_preserve_1";
  saveS2ResumeSnapshot({ dataDir, kernel, snapshot: makeResumeSnapshot(fibPreserve, cmp) });
  const handle1 = openDeferredResumeSnapshot({ dataDir, kernel, compartmentId: cmp, fiberId: fibPreserve });
  assert.ok(handle1);
  assert.equal(handle1.isCleaned(), false);
  assert.ok(loadS2ResumeSnapshot({ dataDir, kernel, compartmentId: cmp, fiberId: fibPreserve }), "open must not delete eagerly");

  assert.equal(handle1.commitCleanup({ kind: "preserve", reason: "stale_resume_basis" }), false);
  assert.equal(handle1.isCleaned(), false);
  assert.ok(loadS2ResumeSnapshot({ dataDir, kernel, compartmentId: cmp, fiberId: fibPreserve }), "preserve must keep snapshot intact");

  // Same fiberId as new_suspension must NOT delete active snapshot
  assert.equal(handle1.commitCleanup({ kind: "new_suspension", newSuspendedFiberId: fibPreserve }), false);
  assert.ok(loadS2ResumeSnapshot({ dataDir, kernel, compartmentId: cmp, fiberId: fibPreserve }));

  // 2. Uncaught crash inside scoped runner MUST preserve snapshot on disk
  await assert.rejects(
    () =>
      withDeferredResumeSnapshot({ dataDir, kernel, compartmentId: cmp, fiberId: fibPreserve }, async () => {
        throw new Error("SimulatedCrashBeforeSettle");
      }),
    /SimulatedCrashBeforeSettle/,
  );
  assert.ok(loadS2ResumeSnapshot({ dataDir, kernel, compartmentId: cmp, fiberId: fibPreserve }), "crash must preserve snapshot");

  // 3. Reaching a genuinely new suspension point cleans up old snapshot
  assert.equal(handle1.commitCleanup({ kind: "new_suspension", newSuspendedFiberId: "fib_next_2" }), true);
  assert.equal(handle1.isCleaned(), true);
  assert.equal(loadS2ResumeSnapshot({ dataDir, kernel, compartmentId: cmp, fiberId: fibPreserve }), null);
  assert.equal(handle1.commitCleanup({ kind: "terminal", reason: "idempotent" }), false);

  // 4. Terminal settlement cleans up snapshot
  const fibTerm = "fib_term_1";
  saveS2ResumeSnapshot({ dataDir, kernel, snapshot: makeResumeSnapshot(fibTerm, cmp) });
  const scopedRes = await withDeferredResumeSnapshot({ dataDir, kernel, compartmentId: cmp, fiberId: fibTerm }, async (h) => ({
    value: h.snapshot.runId,
    cleanup: { kind: "terminal", reason: "completed" },
  }));
  assert.equal(scopedRes.found, true);
  assert.equal(scopedRes.snapshotCleaned, true);
  assert.equal(loadS2ResumeSnapshot({ dataDir, kernel, compartmentId: cmp, fiberId: fibTerm }), null);
});

test("A4-Resume-2: approval note forwarding (approvalNoteApplied) & pause-window manual-edit delta strictly tail-append with byte-identical static prefix", () => {
  // 1. Approval note honesty rules
  const applied = prepareApprovalNoteForContinuation({
    approved: true,
    continueRun: true,
    reason: "保留周一上午打样窗口，口令 secret_123 勿泄露",
    redact: (s) => s.replace("secret_123", "[REDACTED]"),
    nowMs: 1_766_600_100_000,
  });
  assert.equal(applied.approvalNoteApplied, true);
  assert.equal(applied.noteText, "保留周一上午打样窗口，口令 [REDACTED] 勿泄露");
  assert.match(applied.trailingContextMessage!.content, /保留周一上午打样窗口/);
  assert.equal(applied.trailingContextMessage!.content.includes("secret_123"), false);

  // Not applied when continueRun=false, approved=false, or blank
  const noContinue = prepareApprovalNoteForContinuation({ approved: true, continueRun: false, reason: "仅记录" });
  assert.equal(noContinue.approvalNoteApplied, false);
  assert.equal(noContinue.trailingContextMessage, null);
  assert.equal(prepareApprovalNoteForContinuation({ approved: false, continueRun: true, reason: "不要执行" }).approvalNoteApplied, false);
  assert.equal(prepareApprovalNoteForContinuation({ approved: true, continueRun: true, reason: "   " }).approvalNoteApplied, false);

  // 2. Manual-edit delta detection across notes & files
  const delta = buildManualEditDeltaHint({
    notes: [
      { noteId: "note_a", title: "冬季刊核对说明", preSuspendRevision: 2 },
      { noteId: "note_same", title: "未修改笔记", preSuspendRevision: 3 },
      { noteId: "note_gone", title: "已删草稿", preSuspendRevision: 1 },
    ],
    files: [
      { path: "drafts/cover.md", preSuspendExisted: true, preSuspendSha256: sha256("v0") },
      { path: "drafts/unchanged.md", preSuspendExisted: true, preSuspendSha256: sha256("same") },
      { path: "drafts/new.md", preSuspendExisted: false, preSuspendSha256: null },
    ],
    getCurrentNote: (id) => {
      if (id === "note_a") return { title: "冬季刊核对说明", revision: 4, updatedAtMs: 1_766_600_110_000 };
      if (id === "note_same") return { title: "未修改笔记", revision: 3 };
      return null;
    },
    getCurrentFile: (p) => {
      if (p === "drafts/cover.md") return { existed: true, sha256: sha256("v1-human") };
      if (p === "drafts/unchanged.md") return { existed: true, sha256: sha256("same") };
      if (p === "drafts/new.md") return { existed: true, sha256: sha256("created-by-human") };
      return null;
    },
  });
  assert.equal(delta.hasChanges, true);
  assert.equal(delta.changes.length, 4);
  assert.match(delta.promptText, /冬季刊核对说明.*v2 -> v4/);
  assert.match(delta.promptText, /已移除/);
  assert.match(delta.promptText, /drafts\/cover\.md/);
  assert.match(delta.promptText, /新建/);
  assert.equal(delta.promptText.includes("note_same"), false);
  assert.equal(delta.promptText.includes("unchanged.md"), false);

  // 3. Strict tail append preserves staticSystemPrefix & prior history byte-for-byte
  const basePrefix = "IMMUTABLE_STATIC_SYSTEM_PREFIX_CACHE_KEY";
  const baseHistory: S2HistoryMessage[] = [
    { role: "user", content: "请修改初稿" },
    { role: "assistant", content: "正在准备" },
  ];
  const merged = appendResumeDeltaContextToHistory({
    history: baseHistory,
    staticSystemPrefix: basePrefix,
    approvalNote: applied,
    manualEditDelta: delta,
    nowMs: 1_766_600_120_000,
  });
  assert.equal(merged.staticSystemPrefix, basePrefix);
  assert.equal(merged.approvalNoteApplied, true);
  assert.equal(merged.manualEditDeltaApplied, true);
  assert.equal(merged.history.length, 3);
  assert.deepEqual(merged.history.slice(0, 2), baseHistory);
  assert.equal(merged.history[2]!.role, "user");
  assert.match(merged.history[2]!.content, /\[批准附言\]/);
  assert.match(merged.history[2]!.content, /\[暂停期间人工修改增量\]/);
});

test("A4-Resume-3: honest twoLineReceipt never collapses partial/interrupted/unknown to completed, and pyramidSummary has ZERO 450-char cap", () => {
  const noteRef = [{ noteId: "note_1", title: "冬季刊核对说明", revision: 3, source: "note_patch_blocks" as const }];

  // Pending suspension ALWAYS takes priority
  const suspended = buildTwoLineReceipt({
    runStatus: "suspended",
    touchedNotes: noteRef,
    pendingSuspension: { fiberId: "fib_next", kind: "batch_coedit", summary: "同步更新 2 份目录稿", batchId: "batch_2" },
  });
  assert.deepEqual(TwoLineReceiptSchema.parse(suspended), suspended);
  assert.equal(suspended.pendingSuspension?.fiberId, "fib_next");
  assert.match(suspended.remainingLine, /等待确认/);

  // Non-completed states MUST NEVER collapse to "已完成" / "无未完成步骤"
  const nonCompletedCases = [
    buildTwoLineReceipt({ resumeStatus: "rejected", touchedNotes: noteRef }),
    buildTwoLineReceipt({ resumeStatus: "rolled_back" }),
    buildTwoLineReceipt({ resumeStatus: "compensation_incomplete" }),
    buildTwoLineReceipt({ resumeStatus: "committed", continuationRequested: false, touchedNotes: noteRef }),
    buildTwoLineReceipt({ resumeStatus: "committed", continuationCompleted: false, continuationError: "网络中断", touchedNotes: noteRef }),
    buildTwoLineReceipt({ runStatus: "interrupted", stopReason: "daemon_restart", touchedNotes: noteRef }),
    buildTwoLineReceipt({ runStatus: "stopped", touchedNotes: noteRef }),
    buildTwoLineReceipt({ runStatus: "revoked", touchedNotes: noteRef }),
    buildTwoLineReceipt({ runStatus: "failed_dirty", effectState: "outcome_unknown", unknownEffectIds: ["eff_9"], replayForbidden: true }),
  ];
  for (const r of nonCompletedCases) {
    assert.deepEqual(TwoLineReceiptSchema.parse(r), r);
    assert.doesNotMatch(r.remainingLine, /无未完成步骤/);
    assert.doesNotMatch(r.actionLine, /^已完成/);
  }
  const unknownReceipt = nonCompletedCases[nonCompletedCases.length - 1]!;
  assert.match(unknownReceipt.actionLine, /停用自动重试/);

  // Pyramid summary: > 650-char natural headline & 6 long bullets MUST NOT be truncated at 450 chars!
  const longHeadline = "离页整理总览：".concat("已核对四家供应商的纸张规格、交期窗口与样张签收条款，并保留你手改的预算约束与下期恢复口径。".repeat(16));
  assert.ok(longHeadline.length > 650);
  const longBullets = Array.from({ length: 6 }, (_, i) => `依据 ${i + 1}：${"详细核对记录与原件出处说明。".repeat(38)}`);
  assert.ok(longBullets[0]!.length > 500);

  const pyramid = buildPyramidSummary({
    headline: longHeadline,
    touchedNotes: noteRef,
    extraArtifactRefs: [
      { kind: "note", id: "note_1", label: "duplicate must dedup", revision: 3 },
      { kind: "file", id: "drafts/cover.md", label: "封面初稿" },
    ],
    evidenceBullets: longBullets,
    pendingDecision: null,
  });
  assert.deepEqual(PyramidSummarySchema.parse(pyramid), pyramid);
  assert.equal(pyramid.headline, longHeadline, "headline > 650 chars must NOT be mechanically truncated at 450 chars");
  assert.equal(pyramid.evidenceBullets.length, 6);
  assert.equal(pyramid.evidenceBullets[0], longBullets[0]);
  assert.deepEqual(
    pyramid.artifactRefs.map((r) => `${r.kind}:${r.id}`),
    ["note:note_1", "file:drafts/cover.md"],
  );
  assert.equal(pyramid.pendingDecision, null);
});

test("A4-Resume-4: C-3 resolveInPlaceGrantDecision enforces server clock, digest match, once downgrade, and irreversible/C3-revoke hard bans", () => {
  const nowMs = 1_766_600_000_000;
  const DAY = 24 * 3_600_000;
  const baseScope = {
    spaceId: "sp_winter",
    ownerActorId: "human:editor",
    actorScope: "silan:brain" as const,
    actionClass: "s2.files_patch_batch" as const,
    effectClass: "reversible" as const,
    canonicalMountRoot: "/workspace/winter",
    authorityEpoch: 2,
    mandateFingerprint: "a".repeat(64),
  };
  const propBase = { ...baseScope, term: { kind: "finite" as const, expiresAtMs: nowMs + 7 * DAY } };
  const grantProposal: WorkspaceGrantProposal = {
    ...propBase,
    proposalDigestSha256: computeWorkspaceGrantProposalDigest(propBase),
  };
  const scopeCandidate: WorkspaceGrantScopeCandidate = {
    ...baseScope,
    scopeDigestSha256: "d".repeat(64),
  };
  const revBase = {
    ...baseScope,
    grantId: "wgr_1",
    expectedGrantVersion: 1,
    term: { kind: "until_revoked" as const },
  };
  const revokeProposal: WorkspaceGrantRevokeProposal = {
    ...revBase,
    proposalDigestSha256: computeWorkspaceGrantRevokeProposalDigest(revBase),
  };

  // 7d -> 30d override succeeds with effectiveTerm = 30d
  const ext30d = resolveInPlaceGrantDecision({
    decision: { mode: "entrust", proposalDigestSha256: grantProposal.proposalDigestSha256, overrideTerm: { kind: "finite", expiresAtMs: nowMs + 30 * DAY }, selectedPreset: "30d" },
    nowMs,
    fiberKind: "batch_coedit",
    grantProposal,
  });
  assert.equal(ext30d.ok, true);
  assert.equal(ext30d.action, "entrust");
  assert.equal(ext30d.overridden, true);
  assert.deepEqual(ext30d.effectiveTerm, { kind: "finite", expiresAtMs: nowMs + 30 * DAY });

  // 7d -> once explicit downgrade creates ZERO standing grant
  const toOnce = resolveInPlaceGrantDecision({
    decision: { mode: "once", proposalDigestSha256: grantProposal.proposalDigestSha256 },
    nowMs,
    fiberKind: "batch_coedit",
    grantProposal,
  });
  assert.equal(toOnce.ok, true);
  assert.equal(toOnce.action, "once_only");
  assert.equal(toOnce.createStandingGrant, false);

  // once_this_turn scope candidate promoted in place with explicit overrideTerm (missing overrideTerm fails closed!)
  const missingOverride = resolveInPlaceGrantDecision({
    decision: { mode: "entrust", proposalDigestSha256: scopeCandidate.scopeDigestSha256 },
    nowMs,
    fiberKind: "batch_coedit",
    entrustmentScopeCandidate: scopeCandidate,
  });
  assert.equal(missingOverride.ok, false);
  assert.equal(missingOverride.code, "GrantOverrideTermInvalid");

  const promoted = resolveInPlaceGrantDecision({
    decision: { mode: "entrust", proposalDigestSha256: scopeCandidate.scopeDigestSha256, overrideTerm: { kind: "until_revoked" }, selectedPreset: "until_revoked" },
    nowMs,
    fiberKind: "batch_coedit",
    entrustmentScopeCandidate: scopeCandidate,
  });
  assert.equal(promoted.ok, true);
  assert.equal(promoted.action, "entrust");
  assert.equal(promoted.sourceKind, "scope_candidate");

  // Hard rejects: irreversible_immediate, C3 revoke with mode:"once", expired overrideTerm, sentinel max, wrong digest
  const irrev = resolveInPlaceGrantDecision({
    decision: { mode: "once", proposalDigestSha256: grantProposal.proposalDigestSha256 },
    nowMs,
    fiberKind: "confirmation",
    approvalHorizon: { kind: "irreversible_immediate", actionKind: "external_send", revocable: false, recipientOrTarget: "a@b.com" },
    grantProposal,
  });
  assert.equal(irrev.ok, false);
  assert.equal(irrev.code, "GrantIrreversibleOverrideForbidden");

  const revokeWithOnce = resolveInPlaceGrantDecision({
    decision: { mode: "once", proposalDigestSha256: revokeProposal.proposalDigestSha256 },
    nowMs,
    fiberKind: "confirmation",
    grantRevokeProposal: revokeProposal,
  });
  assert.equal(revokeWithOnce.ok, false);
  assert.equal(revokeWithOnce.code, "GrantDecisionModeMismatch");

  const expired = resolveInPlaceGrantDecision({
    decision: { mode: "entrust", proposalDigestSha256: grantProposal.proposalDigestSha256, overrideTerm: { kind: "finite", expiresAtMs: nowMs }, selectedPreset: "today" },
    nowMs,
    fiberKind: "batch_coedit",
    grantProposal,
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.code, "GrantOverrideTermExpired");

  const sentinel = resolveInPlaceGrantDecision({
    decision: { mode: "entrust", proposalDigestSha256: grantProposal.proposalDigestSha256, overrideTerm: { kind: "finite", expiresAtMs: WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS + 1 } },
    nowMs,
    fiberKind: "batch_coedit",
    grantProposal,
  });
  assert.equal(sentinel.ok, false);

  const badDigest = resolveInPlaceGrantDecision({
    decision: { mode: "once", proposalDigestSha256: "f".repeat(64) },
    nowMs,
    fiberKind: "batch_coedit",
    grantProposal,
  });
  assert.equal(badDigest.ok, false);
  assert.equal(badDigest.code, "GrantProposalDigestMismatch");
});

test("A4-Resume-5: live E2E C-3 in-place overrides (7d->30d, until_revoked->today, 7d->once, fail-closed negatives) & detached resume touchedNotes", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a4-e2e-"));
  const mountA = fs.realpathSync(fs.mkdtempSync(path.join(dir, "dir-a-")));
  const mountB = fs.realpathSync(fs.mkdtempSync(path.join(dir, "dir-b-")));
  const mountC = fs.realpathSync(fs.mkdtempSync(path.join(dir, "dir-c-")));
  const clockCtrl = createManualClock();
  const faux = fauxProvider({ api: "openai-responses", provider: "faux-a4-e2e" });
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir: path.join(dir, "data"),
    port: 0,
    models,
    clock: clockCtrl.clock,
    kekTtlMs: 48 * 3_600_000,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    authorizationMode: "explicit_default_b",
    enableDetachedRuns: true,
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
    authenticator({ authorization }): DaemonAuthContext {
      if (authorization === "Bearer owner") return { ok: true, principal: "editor", isHuman: true };
      return { ok: false };
    },
  });
  t.after(async () => {
    try { await daemon.close(); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  const api = async (method: "GET" | "POST", route: string, body?: unknown) => {
    const res = await fetch(daemon.url + route, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: { authorization: "Bearer owner", "content-type": "application/json" },
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  fs.writeFileSync(path.join(mountA, "a.md"), "a-v0", "utf8");
  fs.writeFileSync(path.join(mountB, "b.md"), "b-v0", "utf8");
  fs.writeFileSync(path.join(mountC, "c.md"), "c-v0", "utf8");
  assert.equal((await api("POST", "/api/spaces", { id: "winter", name: "冬季刊", mountedFolders: [mountA, mountB, mountC] })).status, 201);

  const DAY = 24 * 3_600_000;
  const stage = (mount: string, file: string, from: string, to: string, requestedTerm: { kind: "until_revoked" } | { kind: "finite"; durationMs: number }) =>
    api("POST", "/api/spaces/winter/s2/batches", {
      summary: `更新 ${file}`,
      files: [{ path: path.join(mount, file), newContent: to, expectedPreState: { existed: true, sha256: sha256(from) } }],
      proposeDirectoryGrant: true,
      requestedTerm,
    });

  // 1. 7d -> 30d in-place extension + fail-closed expired override & wrong digest preserve wake
  const stA = await stage(mountA, "a.md", "a-v0", "a-v1", { kind: "finite", durationMs: 7 * DAY });
  assert.equal(stA.status, 202);
  const fibA = String(stA.json.fiberId);
  const propA = (stA.json.grantProposal ?? (stA.json.manifest as { grantProposal: WorkspaceGrantProposal }).grantProposal) as WorkspaceGrantProposal;

  const expFail = await api("POST", `/api/spaces/winter/s2/fibers/${fibA}/resume`, {
    approved: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: propA.proposalDigestSha256, overrideTerm: { kind: "finite", expiresAtMs: clockCtrl.wallMs }, selectedPreset: "today" },
  });
  assert.equal(expFail.status, 409);
  assert.match(String(expFail.json.error), /GrantProposalExpired/);

  const badDigFail = await api("POST", `/api/spaces/winter/s2/fibers/${fibA}/resume`, {
    approved: true,
    grantDecision: { mode: "once", proposalDigestSha256: "f".repeat(64) },
  });
  assert.equal(badDigFail.status, 409);
  assert.match(String(badDigFail.json.error), /GrantProposalDigestMismatch/);

  // Wake MUST still be intact and file untouched!
  assert.equal(fs.readFileSync(path.join(mountA, "a.md"), "utf8"), "a-v0");
  const fiberCheckA = S2SuspendedFiberStateSchema.parse(daemon.envelopeStore.loadCompartmentArtifact("cmp_winter", "sessions", `s2_fiber_${fibA}`));
  assert.equal(fiberCheckA.status, "suspended");

  const expires30d = clockCtrl.wallMs + 30 * DAY;
  const ok30d = await api("POST", `/api/spaces/winter/s2/fibers/${fibA}/resume`, {
    approved: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: propA.proposalDigestSha256, overrideTerm: { kind: "finite", expiresAtMs: expires30d }, selectedPreset: "30d" },
  });
  assert.equal(ok30d.status, 200);
  assert.equal(ok30d.json.status, "committed");
  assert.deepEqual((ok30d.json.grantOutcome as { term: unknown }).term, { kind: "finite", expiresAtMs: expires30d });
  assert.deepEqual(daemon.workspaceGrantStore.findActiveGrant({ spaceId: "winter", canonicalMountRoot: mountA })?.term, { kind: "finite", expiresAtMs: expires30d });

  // 2. until_revoked -> today in-place narrowing
  const stB = await stage(mountB, "b.md", "b-v0", "b-v1", { kind: "until_revoked" });
  assert.equal(stB.status, 202);
  const propB = (stB.json.grantProposal ?? (stB.json.manifest as { grantProposal: WorkspaceGrantProposal }).grantProposal) as WorkspaceGrantProposal;
  const expiresToday = clockCtrl.wallMs + 8 * 3_600_000;
  const okToday = await api("POST", `/api/spaces/winter/s2/fibers/${String(stB.json.fiberId)}/resume`, {
    approved: true,
    grantDecision: { mode: "entrust", proposalDigestSha256: propB.proposalDigestSha256, overrideTerm: { kind: "finite", expiresAtMs: expiresToday }, selectedPreset: "today" },
  });
  assert.equal(okToday.status, 200);
  assert.deepEqual((okToday.json.grantOutcome as { term: unknown }).term, { kind: "finite", expiresAtMs: expiresToday });

  // 3. 7d -> once explicit downgrade commits batch with ZERO standing grant created
  const stC = await stage(mountC, "c.md", "c-v0", "c-v1", { kind: "finite", durationMs: 7 * DAY });
  assert.equal(stC.status, 202);
  const propC = (stC.json.grantProposal ?? (stC.json.manifest as { grantProposal: WorkspaceGrantProposal }).grantProposal) as WorkspaceGrantProposal;
  const okOnce = await api("POST", `/api/spaces/winter/s2/fibers/${String(stC.json.fiberId)}/resume`, {
    approved: true,
    grantDecision: { mode: "once", proposalDigestSha256: propC.proposalDigestSha256 },
  });
  assert.equal(okOnce.status, 200);
  assert.equal(okOnce.json.status, "committed");
  assert.equal(okOnce.json.grantOutcome, undefined);
  assert.equal(fs.readFileSync(path.join(mountC, "c.md"), "utf8"), "c-v1");
  assert.equal(daemon.workspaceGrantStore.findActiveGrant({ spaceId: "winter", canonicalMountRoot: mountC }), undefined);

  // 4. C3 revoke fiber hard-rejects mode:"once" without consuming wake
  faux.setResponses([
    () =>
      fauxAssistantMessage(
        [fauxToolCall("request_confirmation", { summary: "收回目录 A 持续权限", proposeDirectoryRevoke: true, entrustmentTargetPath: mountA }, { id: "tc_rev" })],
        { stopReason: "toolUse" },
      ),
  ]);
  const revTurn = await api("POST", "/api/runtime/turn", {
    spaceId: "winter",
    conversationId: "conv_rev",
    prompt: "帮我收回目录 A 权限",
    explicitWeight: "heavyweight",
  });
  const revFiberId = String(revTurn.json.suspendedFiberId);
  assert.ok(revFiberId && revFiberId !== "undefined");
  const revFiber = (await api("GET", `/api/spaces/winter/s2/fibers/${revFiberId}`)).json.fiber as { grantRevokeProposal: WorkspaceGrantRevokeProposal };
  assert.ok(revFiber.grantRevokeProposal);
  const badOnceOnRev = await api("POST", `/api/spaces/winter/s2/fibers/${revFiberId}/resume`, {
    approved: true,
    grantDecision: { mode: "once", proposalDigestSha256: revFiber.grantRevokeProposal.proposalDigestSha256 },
  });
  assert.equal(badOnceOnRev.status, 400);
  assert.match(String(badOnceOnRev.json.error), /GrantDecisionModeMismatch/);
  assert.ok(daemon.workspaceGrantStore.findActiveGrant({ spaceId: "winter", canonicalMountRoot: mountA }), "grant must stay active after rejected mode:once");

  // 5. Detached resume aggregates touchedNotes across Attempt #1 (batch) + Attempt #2 (note_patch_blocks)
  const note1 = ((await api("POST", "/api/spaces/winter/notes", { title: "批次笔记", blocks: [{ id: "b1", kind: "paragraph", content: "v1" }] })).json.note as { id: string });
  const note2 = ((await api("POST", "/api/spaces/winter/notes", { title: "续跑笔记", blocks: [{ id: "b2", kind: "paragraph", content: "v1" }] })).json.note as { id: string });
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("files_patch_batch", {
      summary: "离页批改文件与笔记",
      files: [{ path: path.join(mountC, "c.md"), newContent: "c-v2", expectedPreState: { existed: true, sha256: sha256("c-v1") } }],
      notes: [{ noteId: note1.id, baseRevision: 1, operations: [{ op: "insert", afterBlockId: "b1", kind: "paragraph", content: "批次落盘" }] }],
    }, { id: "tc_det_1" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxToolCall("note_patch_blocks", {
      noteId: note2.id, baseRevision: 1, operations: [{ op: "insert", afterBlockId: "b2", kind: "paragraph", content: "续跑补充" }],
    }, { id: "tc_det_2" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxText("离页续跑已完成：批次笔记与续跑笔记均已保存最新版本。")]),
  ]);

  const detTurn = await api("POST", "/api/runtime/turn", {
    spaceId: "winter", conversationId: "conv_det_a4", prompt: "离页批改并续跑更新两份笔记",
    explicitWeight: "heavyweight", detachOnDisconnect: true, clientRequestId: "creq_det_a4", stream: false,
  });
  assert.equal(detTurn.status, 202);
  const runId = String(detTurn.json.runId);
  const waitRun = async () => {
    const end = Date.now() + 4_000;
    while (Date.now() < end) {
      const a = daemon.store.attempts.getLatestByRunId("winter", runId);
      if (a && a.status !== "running") return a;
      await new Promise((r) => setTimeout(r, 15));
    }
    return daemon.store.attempts.getLatestByRunId("winter", runId);
  };
  await waitRun();

  const pausedView = DetachedRunStatusViewSchema.parse((await api("GET", `/api/spaces/winter/s2/runs/${runId}`)).json);
  assert.equal(pausedView.runStatus, "suspended");
  assert.ok(pausedView.twoLineReceipt?.pendingSuspension?.fiberId);
  assert.equal(pausedView.pyramidSummary?.pendingDecision?.urgency, "immediate_approval");
  assert.deepEqual(pausedView.touchedNotes, []);

  const resumed = await api("POST", `/api/spaces/winter/s2/fibers/${pausedView.suspendedFiberId!}/resume`, {
    approved: true, continueRun: true, detachOnDisconnect: true,
  });
  assert.ok(resumed.status === 200 || resumed.status === 202);
  // [B-1] HTTP 200/202 /resume MUST strictly match frozen S2ResumeResponseSchema (.strict())
  S2ResumeResponseSchema.parse(resumed.json);
  assert.equal("pyramidSummary" in resumed.json, false, "/resume must never emit non-contract pyramidSummary");
  S2ResumeResponseSchema.parse(ok30d.json);
  S2ResumeResponseSchema.parse(okOnce.json);
  await waitRun();

  const finalView = DetachedRunStatusViewSchema.parse((await api("GET", `/api/spaces/winter/s2/runs/${runId}`)).json);
  assert.equal(finalView.runStatus, "completed");
  assert.equal(finalView.effectState, "confirmed");
  assert.equal(typeof finalView.snapshotCursor, "number");
  assert.deepEqual(
    finalView.touchedNotes?.map((n) => ({ noteId: n.noteId, revision: n.revision, source: n.source })),
    [{ noteId: note1.id, revision: 2, source: "batch_coedit" }, { noteId: note2.id, revision: 2, source: "note_patch_blocks" }],
  );
  assert.ok(finalView.pyramidSummary?.artifactRefs.some((r) => r.kind === "note" && r.id === note1.id));
  assert.ok(finalView.pyramidSummary?.artifactRefs.some((r) => r.kind === "note" && r.id === note2.id));
});

test("A4-Resume-6: R1 regressions — Card-1 once_this_turn->7d in-place promotion, non-completed pyramidSummary headline honesty, and OriginatingActorUnavailable phase1 callback", async (t) => {
  // [R1-m2] Non-completed pyramidSummary headline MUST use honest twoLineReceipt.actionLine, never replyText
  for (const runStatus of ["suspended", "interrupted", "failed_clean", "stopped"] as const) {
    const receipt = buildTwoLineReceipt({ runStatus });
    const summary = buildPyramidSummary({
      runStatus,
      replyText: "看似已完成的模型草稿文本",
      twoLineReceipt: receipt,
    });
    assert.equal(summary.headline, receipt.actionLine, `${runStatus} headline must use actionLine`);
    assert.equal(summary.headline.includes("看似已完成"), false);
  }

  // [R1-M3] Real HTTP GET /s2/fibers/:fiberId exposes entrustmentScopeCandidate & POST /resume promotes Card-1 once_this_turn -> 7d
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a4-r1-"));
  const mountCard1 = path.join(dir, "card1-mount");
  const mountCard1Once = path.join(dir, "card1-once-mount");
  fs.mkdirSync(mountCard1, { recursive: true });
  fs.mkdirSync(mountCard1Once, { recursive: true });
  fs.writeFileSync(path.join(mountCard1, "plan.md"), "plan-v0", "utf8");
  fs.writeFileSync(path.join(mountCard1Once, "once.md"), "once-v0", "utf8");
  const clockCtrl = createManualClock();
  const faux = fauxProvider({ api: "openai-responses", provider: "faux-a4-r1" });
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir: path.join(dir, "data"),
    port: 0,
    clock: clockCtrl.clock,
    models,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    authorizationMode: "explicit_default_b",
    enableDetachedRuns: true,
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
    authenticator({ authorization }): DaemonAuthContext {
      return authorization === "Bearer owner" ? { ok: true, principal: "editor", isHuman: true } : { ok: false };
    },
  });
  t.after(async () => {
    try { await daemon.close(); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  const api = async (method: "GET" | "POST", route: string, body?: unknown) => {
    const res = await fetch(daemon.url + route, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: { authorization: "Bearer owner", "content-type": "application/json" },
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  assert.equal((await api("POST", "/api/spaces", { id: "sp_card1", name: "Card1 Space", mountedFolders: [mountCard1, mountCard1Once] })).status, 201);
  // Stage personal single-folder once_this_turn batch (NO proposeDirectoryGrant!)
  const stageRes = await api("POST", "/api/spaces/sp_card1/s2/batches", {
    summary: "Card-1 single-folder batch",
    files: [{ path: path.join(mountCard1, "plan.md"), newContent: "plan-v1", expectedPreState: { existed: true, sha256: sha256("plan-v0") } }],
  });
  assert.equal(stageRes.status, 202);
  const fibId = String(stageRes.json.fiberId);

  const fibDetail = await api("GET", `/api/spaces/sp_card1/s2/fibers/${fibId}`);
  assert.equal(fibDetail.status, 200);
  const fibObj = fibDetail.json.fiber as {
    allowInPlaceTermOverride?: boolean;
    entrustmentScopeCandidate?: WorkspaceGrantScopeCandidate | null;
  };
  assert.equal(fibObj.allowInPlaceTermOverride, true);
  const candidate = fibObj.entrustmentScopeCandidate ?? null;
  assert.ok(candidate?.scopeDigestSha256, "GET /s2/fibers/:fiberId must expose entrustmentScopeCandidate");
  assert.equal(candidate.canonicalMountRoot, fs.realpathSync(mountCard1));

  const DAY = 24 * 3_600_000;
  const expires7d = clockCtrl.wallMs + 7 * DAY;
  const promoted = await api("POST", `/api/spaces/sp_card1/s2/fibers/${fibId}/resume`, {
    approved: true,
    grantDecision: {
      mode: "entrust",
      proposalDigestSha256: candidate.scopeDigestSha256,
      overrideTerm: { kind: "finite", expiresAtMs: expires7d },
      selectedPreset: "7d",
    },
  });
  assert.equal(promoted.status, 200, JSON.stringify(promoted.json));
  const parsedPromoted = S2ResumeResponseSchema.parse(promoted.json);
  assert.equal(parsedPromoted.status, "committed");
  assert.equal(parsedPromoted.grantOutcome?.status, "created");
  assert.deepEqual(daemon.workspaceGrantStore.findActiveGrant({ spaceId: "sp_card1", canonicalMountRoot: fs.realpathSync(mountCard1) })?.term, {
    kind: "finite",
    expiresAtMs: expires7d,
  });
  assert.equal(fs.readFileSync(path.join(mountCard1, "plan.md"), "utf8"), "plan-v1");

  // [R2-M1] Card-1 once_this_turn submitted with grantDecision: { mode: "once", proposalDigestSha256: candidate.scopeDigestSha256 }
  // MUST commit cleanly (HTTP 200, S2ResumeResponseSchema valid) with ZERO standing grant created!
  const stageOnceCard1 = await api("POST", "/api/spaces/sp_card1/s2/batches", {
    summary: "Card-1 once_this_turn explicit mode:once",
    files: [{ path: path.join(mountCard1Once, "once.md"), newContent: "once-v1", expectedPreState: { existed: true, sha256: sha256("once-v0") } }],
  });
  assert.equal(stageOnceCard1.status, 202);
  const onceFibId = String(stageOnceCard1.json.fiberId);
  const onceDetail = await api("GET", `/api/spaces/sp_card1/s2/fibers/${onceFibId}`);
  assert.equal(onceDetail.status, 200);
  const candOnce = (onceDetail.json.fiber as { entrustmentScopeCandidate?: WorkspaceGrantScopeCandidate | null }).entrustmentScopeCandidate ?? null;
  assert.ok(candOnce?.scopeDigestSha256);
  const onceCommitted = await api("POST", `/api/spaces/sp_card1/s2/fibers/${onceFibId}/resume`, {
    approved: true,
    grantDecision: { mode: "once", proposalDigestSha256: candOnce.scopeDigestSha256 },
  });
  assert.equal(onceCommitted.status, 200, JSON.stringify(onceCommitted.json));
  const parsedOnceCard1 = S2ResumeResponseSchema.parse(onceCommitted.json);
  assert.equal(parsedOnceCard1.status, "committed");
  assert.equal(parsedOnceCard1.grantOutcome, undefined);
  assert.equal(fs.readFileSync(path.join(mountCard1Once, "once.md"), "utf8"), "once-v1");
  assert.equal(daemon.workspaceGrantStore.findActiveGrant({ spaceId: "sp_card1", canonicalMountRoot: fs.realpathSync(mountCard1Once) }), undefined);

  // [R1-m1] SSE /resume on phase-2 OriginatingActorUnavailable MUST emit `event: action_settled` via onPhase1Settled!
  faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("request_confirmation", { summary: "Confirm personal step" }, { id: "tc_m1_phase2" })], { stopReason: "toolUse" }),
  ]);
  const m1Turn = await api("POST", "/api/runtime/turn", {
    spaceId: "sp_card1", conversationId: "conv_m1_phase2", prompt: "pause before phase2", explicitWeight: "heavyweight",
  });
  assert.equal(m1Turn.status, 200);
  const m1FibId = String(m1Turn.json.suspendedFiberId);
  assert.ok(m1FibId && m1FibId !== "undefined");
  // Simulate originating bot disappearing between Phase 1 and Phase 2 continuation
  const snapBefore = loadS2ResumeSnapshot({ dataDir: path.join(dir, "data"), kernel: daemon.kernel, compartmentId: "cmp_sp_card1", fiberId: m1FibId });
  assert.ok(snapBefore);
  saveS2ResumeSnapshot({
    dataDir: path.join(dir, "data"),
    kernel: daemon.kernel,
    snapshot: { ...snapBefore, botId: "bot_disappeared_mid_resume" },
  });
  const sseRes = await fetch(`${daemon.url}/api/spaces/sp_card1/s2/fibers/${m1FibId}/resume`, {
    method: "POST",
    headers: { authorization: "Bearer owner", "content-type": "application/json" },
    body: JSON.stringify({ approved: true, continueRun: true, stream: true }),
  });
  assert.equal(sseRes.status, 200);
  const sseText = await sseRes.text();
  assert.ok(sseText.includes("event: action_settled"), `[R1-m1] SSE must emit action_settled on OriginatingActorUnavailable, got: ${sseText}`);
  assert.ok(sseText.includes("OriginatingActorUnavailable"));
});
