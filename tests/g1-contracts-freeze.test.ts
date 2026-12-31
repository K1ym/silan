import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  APPROVAL_HORIZON_TIERS,
  ApiConflictErrorSchema,
  ApprovalConfirmationCardMetaSchema,
  ApprovalHorizonTierSchema,
  ApprovalTimeHorizonSchema,
  BackgroundCognitionBudgetPolicySchema,
  BackgroundCognitionHarnessSecuritySpecSchema,
  BackgroundCognitionInferenceRequestSchema,
  BackgroundCognitionInferenceResultSchema,
  CompartmentShreddedDaemonEventSchema,
  CompartmentShreddedErrorSchema,
  ConversationTurnsResponseSchema,
  DAEMON_EVENT_TYPES,
  DaemonEventSchema,
  DaemonEventTypeSchema,
  DetachedRunStatusViewSchema,
  NoteDocumentSchema,
  OutboxDeliveryBatchSchema,
  OutboxDeliveryCursorSchema,
  PyramidSummarySchema,
  RelaySessionControlDraftSchema,
  S2_CONTROL_MESSAGE_MAX_BYTES,
  S2_HARD_KERNEL_CEILINGS,
  S2ControlMessageTextSchema,
  S2ExecutionTraceSchema,
  S2FollowUpRequestBodySchema,
  S2ResumeRequestBodySchema,
  S2ResumeResponseSchema,
  S2RunStopResponseSchema,
  S2SandboxComputeArgsSchema,
  S2SteerRequestBodySchema,
  S2SuspendedFiberStateSchema,
  S2TaintStateSchema,
  SnapshotCursorMetaSchema,
  StandbyE2eeMsgTypeDraftSchema,
  SurfaceDataBindingDraftSchema,
  SurfaceSpecV1Schema,
  THREAD_LEDGER_RULE_IDS,
  ThreadLedgerEventSchema,
  ThreadLedgerReconcileResultSchema,
  ThreadLedgerSnapshotSchema,
  WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS,
  WORKSPACE_GRANT_TERM_OVERRIDE_PRESETS,
  WorkspaceGrantDecisionSchema,
  WorkspaceGrantListResponseSchema,
  WorkspaceGrantProposalSchema,
  WorkspaceGrantSchema,
  WorkspaceGrantScopeCandidateSchema,
  WorkspaceGrantTermOverridePresetSchema,
} from "../packages/contracts/src/index.ts";
import {
  G1_B02_D3_TAINT_COGNITION_FIXTURES,
  G1_C1_RECONCILE_FIXTURES,
  G1_C2_DETACHED_OUTBOX_FIXTURES,
  G1_C3_WORKSPACE_GRANTS_FIXTURES,
  G1_C4_NOTE_SURFACE_FIXTURES,
  G1_C5_RELAY_DRAFT_FIXTURES,
  G1_CONTRACT_FIXTURES,
  G1_FIXTURE_T0,
} from "../packages/contracts/src/fixtures/g1-contract-fixtures.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const ALL_THREAD_LEDGER_EVENT_KINDS = [
  "conflict_409",
  "explicit_stop",
  "fiber_decision_started",
  "http_snapshot",
  "observer_detached",
  "outbox_batch",
  "shredded_410",
  "stream_chunk",
  "ws_event",
] as const;

test("G1-PKG: packages/contracts/package.json declares browser-safe metadata and valid export targets", () => {
  const pkgPath = path.join(ROOT, "packages/contracts/package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
    name: string;
    private: boolean;
    type: string;
    sideEffects: boolean;
    license: string;
    exports: Record<string, { types: string; browser: string; default: string }>;
  };
  assert.equal(pkg.name, "@silan/contracts");
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, "module");
  assert.equal(pkg.sideEffects, false);
  assert.equal(pkg.license, "Apache-2.0");
  assert.deepStrictEqual(Object.keys(pkg.exports), [".", "./browser", "./fixtures", "./*"]);
  for (const key of [".", "./browser", "./fixtures"] as const) {
    const target = pkg.exports[key]!;
    assert.ok(fs.existsSync(path.join(ROOT, "packages/contracts", target.default)), `Missing export target for ${key}`);
    assert.equal(target.browser, target.default);
    assert.equal(target.types, target.default);
  }
});

test("G1-BROWSER-SAFE: UTF-8 ceilings on S2ControlMessageTextSchema and S2SandboxComputeArgsSchema.stdin work with globalThis.Buffer = undefined", () => {
  const globalObj = globalThis as { Buffer?: unknown };
  const savedBuffer = globalObj.Buffer;
  try {
    globalObj.Buffer = undefined;
    assert.equal(globalObj.Buffer, undefined);

    const cjkOk = "冬".repeat(10_922); // 32,766 UTF-8 bytes <= 32,768
    const cjkTooLong = "冬".repeat(10_923); // 32,769 UTF-8 bytes > 32,768
    assert.equal(S2_CONTROL_MESSAGE_MAX_BYTES, 32_768);
    assert.equal(S2ControlMessageTextSchema.safeParse(cjkOk).success, true);
    assert.equal(S2ControlMessageTextSchema.safeParse(cjkTooLong).success, false);
    assert.equal(S2SteerRequestBodySchema.safeParse({ message: cjkOk, mode: "all" }).success, true);
    assert.equal(S2SteerRequestBodySchema.safeParse({ message: cjkTooLong }).success, false);
    assert.equal(S2FollowUpRequestBodySchema.safeParse({ message: cjkOk }).success, true);
    assert.equal(S2FollowUpRequestBodySchema.safeParse({ message: cjkTooLong }).success, false);

    assert.equal(S2ControlMessageTextSchema.safeParse("🧭".repeat(8_192)).success, true);
    assert.equal(S2ControlMessageTextSchema.safeParse("🧭".repeat(8_193)).success, false);

    // S2SandboxComputeArgsSchema.stdin exact multibyte UTF-8 boundary (262,144 bytes)
    const stdinOk = "冬".repeat(87_381); // 262,143 bytes <= 262,144
    const stdinTooLong = "冬".repeat(87_382); // 262,146 bytes > 262,144
    assert.equal(S2_HARD_KERNEL_CEILINGS.absoluteMaxSandboxStdinBytes, 262_144);
    assert.equal(S2SandboxComputeArgsSchema.safeParse({ language: "node", code: "1+1", stdin: stdinOk }).success, true);
    assert.equal(
      S2SandboxComputeArgsSchema.safeParse({ language: "node", code: "1+1", stdin: stdinTooLong }).success,
      false,
    );
  } finally {
    globalObj.Buffer = savedBuffer;
  }
});

test("G1-C1: 133 events, 9/9 ThreadLedgerEvent kinds, 9/9 rules, and live daemon 409/410 shapes pass and fail closed", () => {
  assert.equal(DAEMON_EVENT_TYPES.length, 133);
  assert.equal(DaemonEventTypeSchema.parse("system.locked"), "system.locked");
  for (const evType of [
    "s2.run_started",
    "s2.run_updated",
    "s2.run_settled",
    "outbox.item_enqueued",
    "outbox.batch_delivered",
    "canvas.created",
    "canvas.updated",
    "canvas.deleted",
    "surface.record_saved",
    "surface.rules_resolved",
    "collaboration.queued",
    "collaboration.running",
    "collaboration.step_progress",
    "collaboration.failed",
    "space.upgraded_to_shared",
  ] as const) {
    assert.equal(DaemonEventTypeSchema.parse(evType), evType);
  }
  assert.equal(THREAD_LEDGER_RULE_IDS.length, 9);

  const f = G1_C1_RECONCILE_FIXTURES;
  const coveredKinds = new Set<string>();
  const coveredRules = new Set<string>();
  for (const c of f.goldenCases) {
    ThreadLedgerSnapshotSchema.parse(c.initialState);
    const parsedEv = ThreadLedgerEventSchema.parse(c.event);
    const parsedRes = ThreadLedgerReconcileResultSchema.parse(c.expectedResult);
    coveredKinds.add(parsedEv.kind);
    for (const rule of parsedRes.triggeredRules) coveredRules.add(rule);
  }
  assert.deepStrictEqual([...coveredKinds].sort(), [...ALL_THREAD_LEDGER_EVENT_KINDS]);
  assert.deepStrictEqual([...coveredRules].sort(), [...THREAD_LEDGER_RULE_IDS].sort());

  // Live daemon 409 true shapes: wake_rejected (no `error`), notes/canvases revision_conflict, stale_run_basis
  ApiConflictErrorSchema.parse(f.conflict409AlreadySettled);
  ApiConflictErrorSchema.parse(f.conflict409WakeRejected);
  assert.equal(f.conflict409WakeRejected.error, undefined);
  ApiConflictErrorSchema.parse(f.conflict409StaleRunBasis);
  ApiConflictErrorSchema.parse(f.conflict409CanvasRevision);
  ApiConflictErrorSchema.parse(G1_C4_NOTE_SURFACE_FIXTURES.baseRevisionConflict409);

  DaemonEventSchema.parse(f.wsCatchUpValidEvent);
  CompartmentShreddedErrorSchema.parse(f.shredded410Error);
  CompartmentShreddedDaemonEventSchema.parse(f.shreddedPostEvent);
  S2RunStopResponseSchema.parse(f.explicitStopResponse);
  SnapshotCursorMetaSchema.parse({ snapshotCursor: 42, cursor: 42, streamCursor: 42 });

  // Fail-closed 409 / 410 / ReconcileResult negatives
  assert.equal(ApiConflictErrorSchema.safeParse({ code: "unknown_code", error: "bad" }).success, false);
  assert.equal(ApiConflictErrorSchema.safeParse({ code: "already_settled", status: "already_settled" }).success, false);
  assert.equal(ApiConflictErrorSchema.safeParse({ code: "stale_run_basis", stale: true }).success, false);
  assert.equal(ApiConflictErrorSchema.safeParse({ code: "wake_rejected", status: "wake_rejected" }).success, false);
  assert.equal(
    ApiConflictErrorSchema.safeParse({
      code: "revision_conflict",
      error: "same rev",
      expectedRevision: 4,
      actualRevision: 4,
    }).success,
    false,
  );
  assert.equal(
    ApiConflictErrorSchema.safeParse({
      code: "revision_conflict",
      error: "same current rev",
      expectedRevision: 4,
      currentRevision: 4,
    }).success,
    false,
  );
  assert.equal(CompartmentShreddedErrorSchema.safeParse({ code: "not_shredded", error: "bad" }).success, false);
  assert.equal(
    CompartmentShreddedDaemonEventSchema.safeParse({ ...f.shreddedPostEvent, spaceId: "sp_winter_issue" }).success,
    false,
  );
  assert.equal(
    ThreadLedgerReconcileResultSchema.safeParse({
      ...f.staleHttpRejectedResult,
      triggeredRules: [],
    }).success,
    false,
    "ThreadLedgerReconcileResultSchema must reject empty triggeredRules",
  );
});

test("G1-C2: Detached run, complexity-scaled pyramidSummary (no 450-char cap), resume, stop, and Outbox parse strictly", () => {
  const f = G1_C2_DETACHED_OUTBOX_FIXTURES;
  DetachedRunStatusViewSchema.parse(f.completedRunView);
  PyramidSummarySchema.parse(f.complexPyramidSummary);
  DetachedRunStatusViewSchema.parse(f.interruptedRestartView);
  OutboxDeliveryBatchSchema.parse(f.outboxCoalescedBatch);
  OutboxDeliveryBatchSchema.parse(f.outboxImmediateApprovalBatch);
  OutboxDeliveryCursorSchema.parse(f.outboxSuppressedCursor);
  S2ResumeResponseSchema.parse(f.resumeResponseWithNote);
  ConversationTurnsResponseSchema.parse(f.conversationTurnsSnapshot);

  // Relaxed dispatchedEffectIds ceiling (max 2048 for multi-note `note_batch:...` lists)
  const longNoteBatchRef = `note_batch:${Array.from({ length: 40 }, (_, i) => `note_${String(i).padStart(2, "0")}_${"a".repeat(16)}`).join(",")}`;
  assert.ok(longNoteBatchRef.length > 512 && longNoteBatchRef.length <= 2048);
  assert.equal(
    DetachedRunStatusViewSchema.safeParse({ ...f.completedRunView, dispatchedEffectIds: [longNoteBatchRef] }).success,
    true,
  );
  assert.equal(
    DetachedRunStatusViewSchema.safeParse({ ...f.completedRunView, dispatchedEffectIds: ["x".repeat(2049)] }).success,
    false,
  );

  // Voice-copy Stage 1b alignment: pyramidSummary scales naturally with task complexity (NO 450-char or 3-bullet hard cap)
  const richLongSummary = {
    headline: "长程调研摘要：".concat("已完成六组对照实验并整理出完整结论。".repeat(35)),
    artifactRefs: [{ kind: "note" as const, id: "note_research_01", label: "跨周调研总稿", revision: 9 }],
    evidenceBullets: Array.from({ length: 6 }, (_, i) => `关键依据 ${i + 1}：${"详实依据内容。".repeat(40)}`),
    pendingDecision: {
      prompt: "待决定项：".concat("请确认是否按新口径推进下一阶段方案。".repeat(20)),
      urgency: "when_convenient" as const,
    },
  };
  assert.ok(richLongSummary.headline.length > 500);
  assert.equal(PyramidSummarySchema.safeParse(richLongSummary).success, true);
  assert.equal(PyramidSummarySchema.safeParse({ ...richLongSummary, headline: "x".repeat(2_001) }).success, false);
  assert.equal(
    PyramidSummarySchema.safeParse({
      ...richLongSummary,
      evidenceBullets: Array.from({ length: 13 }, (_, i) => `bullet-${i}`),
    }).success,
    false,
  );

  const { snapshotCursor: _sc, twoLineReceipt: _tl, pyramidSummary: _ps, effectState: _es, touchedNotes: _tn, ...legacyRun } =
    f.completedRunView;
  assert.equal(DetachedRunStatusViewSchema.safeParse(legacyRun).success, true);

  // Fail-closed resume / stop / outbox negatives
  assert.equal(
    S2ResumeRequestBodySchema.safeParse({
      approved: false,
      grantDecision: { mode: "entrust", proposalDigestSha256: "a".repeat(64) },
    }).success,
    false,
  );
  assert.equal(
    S2RunStopResponseSchema.safeParse({
      ...G1_C1_RECONCILE_FIXTURES.explicitStopResponse,
      alreadyTerminal: true,
    }).success,
    false,
  );
  assert.equal(
    S2RunStopResponseSchema.safeParse({
      ...G1_C1_RECONCILE_FIXTURES.explicitStopResponse,
      state: "completed",
      stopRequested: false,
      alreadyTerminal: false,
      attemptStatus: "completed",
    }).success,
    false,
  );
  assert.equal(
    OutboxDeliveryBatchSchema.safeParse({ ...f.outboxImmediateApprovalBatch, coalesceWindowMs: 60_000 }).success,
    false,
  );
  assert.equal(
    OutboxDeliveryBatchSchema.safeParse({ ...f.outboxImmediateApprovalBatch, items: [] }).success,
    false,
    "immediate_approval batch must reject empty items array",
  );
  assert.equal(
    OutboxDeliveryBatchSchema.safeParse({
      ...f.outboxImmediateApprovalBatch,
      items: [{ ...f.outboxImmediateApprovalBatch.items[0]!, suspendedFiberId: null }],
    }).success,
    false,
  );
  assert.equal(
    OutboxDeliveryCursorSchema.safeParse({
      ...f.outboxSuppressedCursor,
      disposition: "immediate_approval",
      coalesceWindowMs: 60_000,
    }).success,
    false,
  );
});

test("G1-C3 & C4: Four-tier horizons, in-place term overrides, grants, and note/surface fidelity", () => {
  const c3 = G1_C3_WORKSPACE_GRANTS_FIXTURES;
  assert.deepStrictEqual(APPROVAL_HORIZON_TIERS, ["once_this_turn", "finite", "until_revoked", "irreversible_immediate"]);
  for (const tier of APPROVAL_HORIZON_TIERS) assert.equal(ApprovalHorizonTierSchema.parse(tier), tier);
  assert.deepStrictEqual(WORKSPACE_GRANT_TERM_OVERRIDE_PRESETS, ["once_this_turn", "today", "7d", "30d", "custom_date", "until_revoked"]);
  for (const preset of WORKSPACE_GRANT_TERM_OVERRIDE_PRESETS) assert.equal(WorkspaceGrantTermOverridePresetSchema.parse(preset), preset);

  const finiteExpires = G1_FIXTURE_T0 + 7 * 24 * 3_600_000;
  const baseGrantProposal = {
    spaceId: "sp_winter_issue",
    ownerActorId: "human:editor_lin",
    actorScope: "silan:brain" as const,
    actionClass: "s2.files_patch_batch" as const,
    effectClass: "reversible" as const,
    canonicalMountRoot: "/workspace/shop-quotes",
    authorityEpoch: 3,
    mandateFingerprint: "a".repeat(64),
    term: { kind: "finite" as const, expiresAtMs: finiteExpires },
    proposalDigestSha256: "b".repeat(64),
  };

  // Positive 4-tier horizon, in-place term override cards/decisions & matching grantProposal cross-consistency
  assert.equal(ApprovalTimeHorizonSchema.parse(c3.horizons.onceThisTurn).kind, "once_this_turn");
  assert.equal(ApprovalTimeHorizonSchema.parse(c3.horizons.finite).kind, "finite");
  assert.equal(ApprovalTimeHorizonSchema.parse(c3.horizons.untilRevoked).kind, "until_revoked");
  const irrevParsed = ApprovalTimeHorizonSchema.parse(c3.horizons.irreversibleImmediate);
  assert.equal(irrevParsed.kind, "irreversible_immediate");
  assert.equal(irrevParsed.revocable, false);
  WorkspaceGrantScopeCandidateSchema.parse(c3.onceScopeCandidate);
  for (const card of c3.confirmationCards) ApprovalConfirmationCardMetaSchema.parse(card);
  for (const dec of Object.values(c3.inPlaceOverrideDecisions)) {
    WorkspaceGrantDecisionSchema.parse(dec);
    S2ResumeRequestBodySchema.parse({ approved: true, continueRun: true, grantDecision: dec });
  }
  WorkspaceGrantProposalSchema.parse({ ...baseGrantProposal, approvalHorizon: c3.horizons.finite });
  ApprovalConfirmationCardMetaSchema.parse({ ...c3.confirmationCards[1]!, grantProposal: baseGrantProposal });
  S2SuspendedFiberStateSchema.parse({
    ...c3.revokeFiber,
    kind: "batch_coedit",
    batchId: "batch_quote_02",
    grantRevokeProposal: undefined,
    grantProposal: baseGrantProposal,
    approvalHorizon: c3.horizons.finite,
  });

  // Fail-closed 4-tier & irreversible metadata negatives
  for (const badHorizon of [
    { kind: "once_this_turn", promotesToStandingGrant: true },
    { kind: "finite" },
    { kind: "finite", expiresAtMs: Number.MAX_SAFE_INTEGER },
    { kind: "finite", expiresAtMs: WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS + 1 },
    { kind: "finite", expiresAtMs: 0 },
    { kind: "finite", expiresAtMs: finiteExpires, revocable: false },
    { kind: "until_revoked", excludesExternalAndPayment: false },
    { kind: "until_revoked", revocable: false },
    { kind: "irreversible_immediate" },
    { kind: "irreversible_immediate", actionKind: "local_read" },
    { kind: "irreversible_immediate", actionKind: "external_send", revocable: true, recipientOrTarget: "a@b.com" },
    { kind: "irreversible_immediate", actionKind: "external_send" },
    { kind: "irreversible_immediate", actionKind: "public_publish" },
    { kind: "irreversible_immediate", actionKind: "payment", amountDisplay: "¥100", recurrence: "one_time" },
    { kind: "irreversible_immediate", actionKind: "payment", recipientOrTarget: "印厂", recurrence: "one_time" },
    { kind: "irreversible_immediate", actionKind: "payment", recipientOrTarget: "印厂", amountDisplay: "¥100" },
    { kind: "irreversible_immediate", actionKind: "subscription", recipientOrTarget: "SaaS", amountDisplay: "$20" },
    { kind: "irreversible_immediate", actionKind: "budget_increase", amountDisplay: "$50" },
    { kind: "irreversible_immediate", actionKind: "budget_increase", recurrence: "recurring" },
  ]) {
    assert.equal(ApprovalTimeHorizonSchema.safeParse(badHorizon).success, false, `Must reject horizon: ${JSON.stringify(badHorizon)}`);
  }

  // Cross-consistency & in-place override fail-closed negatives
  const mismatchedFinite = { kind: "finite" as const, expiresAtMs: finiteExpires + 60_000, revocable: true as const };
  for (const badH of [c3.horizons.onceThisTurn, c3.horizons.untilRevoked, mismatchedFinite]) {
    assert.equal(WorkspaceGrantProposalSchema.safeParse({ ...baseGrantProposal, approvalHorizon: badH }).success, false);
  }
  for (const badH of [c3.horizons.irreversibleImmediate, c3.horizons.onceThisTurn, c3.horizons.untilRevoked, mismatchedFinite]) {
    assert.equal(ApprovalConfirmationCardMetaSchema.safeParse({ ...c3.confirmationCards[1]!, approvalHorizon: badH, grantProposal: baseGrantProposal }).success, false);
    assert.equal(
      S2SuspendedFiberStateSchema.safeParse({
        ...c3.revokeFiber,
        kind: "batch_coedit",
        batchId: "batch_quote_02",
        grantRevokeProposal: undefined,
        grantProposal: baseGrantProposal,
        approvalHorizon: badH,
      }).success,
      false,
    );
  }
  const irrevCard = c3.confirmationCards[3]!;
  for (const badCard of [
    { ...irrevCard, allowInPlaceTermOverride: true },
    { ...irrevCard, allowInPlaceTermOverride: true, allowedTermOverridePresets: ["once_this_turn"] },
    { ...irrevCard, allowedTermOverridePresets: ["once_this_turn"] },
    { ...irrevCard, entrustmentScopeCandidate: c3.onceScopeCandidate },
    { ...c3.confirmationCards[1]!, allowInPlaceTermOverride: false, allowedTermOverridePresets: ["7d"] },
    { ...c3.confirmationCards[1]!, allowInPlaceTermOverride: true, allowedTermOverridePresets: ["7d", "7d"] },
    { ...c3.confirmationCards[1]!, allowInPlaceTermOverride: true, entrustmentScopeCandidate: c3.onceScopeCandidate },
    { ...c3.confirmationCards[0]!, allowInPlaceTermOverride: false, allowedTermOverridePresets: undefined, entrustmentScopeCandidate: c3.onceScopeCandidate },
  ]) {
    assert.equal(ApprovalConfirmationCardMetaSchema.safeParse(badCard).success, false, `Must reject card: ${JSON.stringify(badCard)}`);
  }
  const digest = "b".repeat(64);
  for (const badDec of [
    { mode: "entrust", proposalDigestSha256: digest, selectedPreset: "7d" },
    { mode: "entrust", proposalDigestSha256: digest, selectedPreset: "until_revoked", overrideTerm: { kind: "finite", expiresAtMs: finiteExpires } },
    { mode: "entrust", proposalDigestSha256: digest, selectedPreset: "30d", overrideTerm: { kind: "until_revoked" } },
    { mode: "entrust", proposalDigestSha256: digest, selectedPreset: "today", overrideTerm: { kind: "finite", expiresAtMs: Number.MAX_SAFE_INTEGER } },
    { mode: "entrust", proposalDigestSha256: digest, selectedPreset: "once_this_turn", overrideTerm: { kind: "until_revoked" } },
    { mode: "entrust", proposalDigestSha256: digest, overrideTerm: { kind: "finite" } },
    { mode: "entrust", proposalDigestSha256: digest, overrideTerm: {} },
  ]) {
    assert.equal(WorkspaceGrantDecisionSchema.safeParse(badDec).success, false, `Must reject decision: ${JSON.stringify(badDec)}`);
  }

  WorkspaceGrantSchema.parse(c3.untilRevokedGrant);
  WorkspaceGrantSchema.parse(c3.finiteGrant);
  WorkspaceGrantListResponseSchema.parse(c3.grantListResponse);
  S2ResumeRequestBodySchema.parse(c3.onceResumeRequest);
  WorkspaceGrantDecisionSchema.parse(c3.entrustDecision);
  S2SuspendedFiberStateSchema.parse(c3.revokeFiber);
  S2ResumeResponseSchema.parse(c3.revokeResumeResponse);
  ApiConflictErrorSchema.parse(c3.staleOldCard409);

  const c4 = G1_C4_NOTE_SURFACE_FIXTURES;
  const parsedSurface = SurfaceSpecV1Schema.parse(c4.quoteSurfaceSpec);
  const parsedNote = NoteDocumentSchema.parse(c4.noteWithSurfaceBlock);
  assert.equal(parsedNote.blocks[1]?.kind, "surface");
  assert.deepStrictEqual(SurfaceSpecV1Schema.parse(JSON.parse(parsedNote.blocks[1]!.content)), parsedSurface);
  DaemonEventSchema.parse(c4.noteUpdatedEvent);
});

test("G1-B02 & D3: 2D taint superposition, budget policy, 6 harness guardrails, and dual-layer redaction fail closed", () => {
  const f = G1_B02_D3_TAINT_COGNITION_FIXTURES;
  const trace = S2ExecutionTraceSchema.parse(f.taintSuperpositionTrace);
  assert.equal(trace.pcTaint, "L_secret");
  assert.equal(trace.s2TaintState?.confidentiality, "space_private");
  assert.equal(trace.s2TaintState?.integrity, "external_untrusted");

  const { s2TaintState: _omitted, ...legacyTrace } = f.taintSuperpositionTrace;
  assert.equal(S2ExecutionTraceSchema.safeParse(legacyTrace).success, true);
  assert.equal(
    S2TaintStateSchema.safeParse({ confidentiality: "secret", integrity: "trusted", sources: [] }).success,
    false,
  );

  BackgroundCognitionBudgetPolicySchema.parse(f.userOwnedBudgetPolicy);
  BackgroundCognitionBudgetPolicySchema.parse(f.controlledHarnessBudgetPolicy);
  BackgroundCognitionHarnessSecuritySpecSchema.parse(f.harnessSecuritySpec);
  BackgroundCognitionInferenceRequestSchema.parse(f.inferenceRequest);
  BackgroundCognitionInferenceResultSchema.parse(f.inferenceResult);

  assert.equal(
    BackgroundCognitionInferenceResultSchema.safeParse({ ...f.inferenceResult, redacted: false }).success,
    false,
    "Completed controlled_harness inference result must fail closed when redacted === false",
  );
  assert.equal(
    BackgroundCognitionBudgetPolicySchema.safeParse({
      ...f.userOwnedBudgetPolicy,
      dailyReminderLimitUsd: 5,
      monthlyReminderLimitUsd: 2,
    }).success,
    false,
  );
  assert.equal(
    BackgroundCognitionBudgetPolicySchema.safeParse({
      ...f.userOwnedBudgetPolicy,
      allowSilentOverThresholdSpend: true,
    }).success,
    false,
  );
  assert.equal(
    BackgroundCognitionBudgetPolicySchema.safeParse({
      ...f.controlledHarnessBudgetPolicy,
      paused: true,
      promptState: "confirmed_active",
    }).success,
    false,
  );

  for (const [label, mutation] of [
    ["requireHardIsolation=false", { requireHardIsolation: false }],
    ["non-empty mountedFolders", { mountedFolders: ["/workspace/winter-issue"] }],
    ["non-empty allowedTools", { allowedTools: ["doc_search"] }],
    ["allowFileWrite=true", { allowFileWrite: true }],
    ["allowBrowser=true", { allowBrowser: true }],
    ["allowExternalEgress=true", { allowExternalEgress: true }],
    ["non-origin egress URL with path", { allowedEgressOrigins: ["https://api.openai.com/v1"] }],
    ["host ~/.claude authProfileDir", { authProfileDir: "/home/user/.claude" }],
    ["host ~/.codex authProfileDir", { authProfileDir: "/home/user/.codex/auth" }],
    ["traversal authProfileDir", { authProfileDir: "/var/lib/silan/../.codex" }],
  ] as const) {
    assert.equal(
      BackgroundCognitionHarnessSecuritySpecSchema.safeParse({ ...f.harnessSecuritySpec, ...mutation }).success,
      false,
      `Harness security spec must fail closed on: ${label}`,
    );
  }

  const { harnessSecurity: _hs, ...missingSpecReq } = f.inferenceRequest;
  assert.equal(BackgroundCognitionInferenceRequestSchema.safeParse(missingSpecReq).success, false);
  assert.equal(
    BackgroundCognitionInferenceRequestSchema.safeParse({
      ...f.inferenceRequest,
      taintState: { confidentiality: "space_private", integrity: "external_untrusted", sources: ["mcp:untrusted"] },
    }).success,
    false,
  );
});

test("G1-C5 & C1 Drafts (@experimental): Relay takeover, standby msg types, and zero-JS surface binding fail closed", () => {
  const f = G1_C5_RELAY_DRAFT_FIXTURES;
  RelaySessionControlDraftSchema.parse(f.activePrimaryHost);
  RelaySessionControlDraftSchema.parse(f.replacedTakeover);
  for (const msgType of f.standbyMsgTypes) StandbyE2eeMsgTypeDraftSchema.parse(msgType);
  SurfaceDataBindingDraftSchema.parse(f.surfaceDataBindingDraft);
  assert.ok(G1_CONTRACT_FIXTURES.c5Drafts === f);

  assert.equal(
    RelaySessionControlDraftSchema.safeParse({
      role: "primary_host",
      state: "replaced",
      fencingToken: 7,
      authorityEpoch: 3,
      replacedByFencingToken: 7,
    }).success,
    false,
  );
  assert.equal(
    RelaySessionControlDraftSchema.safeParse({
      role: "primary_host",
      state: "active",
      fencingToken: 7,
      authorityEpoch: 3,
      replacedByFencingToken: 8,
    }).success,
    false,
  );
  assert.equal(
    SurfaceDataBindingDraftSchema.safeParse({ ...f.surfaceDataBindingDraft, readOnly: false }).success,
    false,
  );
  assert.equal(
    SurfaceDataBindingDraftSchema.safeParse({ ...f.surfaceDataBindingDraft, allowArbitraryJsExpression: true }).success,
    false,
  );
  assert.equal(
    SurfaceDataBindingDraftSchema.safeParse({
      ...f.surfaceDataBindingDraft,
      filters: [{ field: "status", op: "eq", value: "() => eval('1+1')" }],
    }).success,
    false,
  );
  assert.equal(
    SurfaceDataBindingDraftSchema.safeParse({
      ...f.surfaceDataBindingDraft,
      filters: [{ field: "__proto__", op: "eq", value: "active" }],
    }).success,
    false,
  );
});
