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
  S2ControlMessageTextSchema,
  S2ExecutionTraceSchema,
  S2FollowUpRequestBodySchema,
  S2ResumeRequestBodySchema,
  S2ResumeResponseSchema,
  S2RunStopResponseSchema,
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
  WorkspaceGrantDecisionSchema,
  WorkspaceGrantListResponseSchema,
  WorkspaceGrantSchema,
} from "../packages/contracts/src/index.ts";
import {
  G1_B02_D3_TAINT_COGNITION_FIXTURES,
  G1_C1_RECONCILE_FIXTURES,
  G1_C2_DETACHED_OUTBOX_FIXTURES,
  G1_C3_WORKSPACE_GRANTS_FIXTURES,
  G1_C4_NOTE_SURFACE_FIXTURES,
  G1_C5_RELAY_DRAFT_FIXTURES,
  G1_CONTRACT_FIXTURES,
} from "../packages/contracts/src/fixtures/g1-contract-fixtures.ts";

const ROOT = path.resolve(import.meta.dirname, "..");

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

test("G1-BROWSER-SAFE: S2ControlMessageTextSchema enforces UTF-8 byte ceiling on multibyte CJK/emoji with globalThis.Buffer = undefined", () => {
  const globalObj = globalThis as { Buffer?: unknown };
  const savedBuffer = globalObj.Buffer;
  try {
    globalObj.Buffer = undefined;
    assert.equal(globalObj.Buffer, undefined, "Precondition: globalThis.Buffer must be undefined during test");

    // 3-byte CJK character "冬": 10,922 chars = 32,766 UTF-8 bytes (<= 32,768); 10,923 chars = 32,769 bytes (> 32,768)
    const cjkOk = "冬".repeat(10_922);
    const cjkTooLong = "冬".repeat(10_923);
    assert.equal(new TextEncoder().encode(cjkOk).byteLength, 32_766);
    assert.equal(new TextEncoder().encode(cjkTooLong).byteLength, 32_769);
    assert.equal(S2_CONTROL_MESSAGE_MAX_BYTES, 32_768);

    assert.equal(S2ControlMessageTextSchema.safeParse(cjkOk).success, true);
    assert.equal(S2ControlMessageTextSchema.safeParse(cjkTooLong).success, false);
    assert.equal(S2SteerRequestBodySchema.safeParse({ message: cjkOk, mode: "all" }).success, true);
    assert.equal(S2SteerRequestBodySchema.safeParse({ message: cjkTooLong }).success, false);
    assert.equal(S2FollowUpRequestBodySchema.safeParse({ message: cjkOk }).success, true);
    assert.equal(S2FollowUpRequestBodySchema.safeParse({ message: cjkTooLong }).success, false);

    // 4-byte emoji "🧭": 8,192 chars = 32,768 bytes (exact boundary); 8,193 chars = 32,772 bytes (> ceiling)
    const emojiExact = "🧭".repeat(8_192);
    const emojiOver = "🧭".repeat(8_193);
    assert.equal(S2ControlMessageTextSchema.safeParse(emojiExact).success, true);
    assert.equal(S2ControlMessageTextSchema.safeParse(emojiOver).success, false);
  } finally {
    globalObj.Buffer = savedBuffer;
  }
});

test("G1-C1: DAEMON_EVENT_TYPES adds 5 run/outbox events (total 122) and all C-1 reconcile fixtures parse strictly", () => {
  assert.equal(DAEMON_EVENT_TYPES.length, 122, "Expected 117 prior events + 5 G1 run/outbox events = 122");
  for (const evType of [
    "s2.run_started",
    "s2.run_updated",
    "s2.run_settled",
    "outbox.item_enqueued",
    "outbox.batch_delivered",
  ] as const) {
    assert.equal(DaemonEventTypeSchema.parse(evType), evType);
  }
  assert.equal(THREAD_LEDGER_RULE_IDS.length, 9);

  const f = G1_C1_RECONCILE_FIXTURES;
  ThreadLedgerSnapshotSchema.parse(f.activeStreamSnapshot);
  ThreadLedgerEventSchema.parse(f.staleHttpSnapshotEvent);
  ThreadLedgerReconcileResultSchema.parse(f.staleHttpRejectedResult);
  DaemonEventSchema.parse(f.wsOutOfOrderStaleEvent);
  DaemonEventSchema.parse(f.wsCatchUpValidEvent);
  ApiConflictErrorSchema.parse(f.conflict409AlreadySettled);
  ApiConflictErrorSchema.parse(f.conflict409WakeRejected);
  CompartmentShreddedErrorSchema.parse(f.shredded410Error);
  CompartmentShreddedDaemonEventSchema.parse(f.shreddedPostEvent);
  ThreadLedgerReconcileResultSchema.parse(f.shreddedPurgeResult);
  S2RunStopResponseSchema.parse(f.explicitStopResponse);
  ThreadLedgerEventSchema.parse(f.lateStreamChunkEvent);
  ThreadLedgerEventSchema.parse(f.observerDetachEvent);
  SnapshotCursorMetaSchema.parse({ snapshotCursor: 42, cursor: 42, streamCursor: 42 });

  // Negative fail-closed 409 / 410 invariants
  assert.equal(ApiConflictErrorSchema.safeParse({ code: "unknown_code", error: "bad" }).success, false);
  assert.equal(
    ApiConflictErrorSchema.safeParse({
      code: "revision_conflict",
      error: "bad revision",
      expectedRevision: 4,
      actualRevision: 4,
    }).success,
    false,
  );
  assert.equal(CompartmentShreddedErrorSchema.safeParse({ code: "not_shredded", error: "bad" }).success, false);
  assert.equal(
    CompartmentShreddedDaemonEventSchema.safeParse({ ...f.shreddedPostEvent, spaceId: "sp_winter_issue" }).success,
    false,
    "Post-shred compartment.shredded event must force spaceId: null to prevent self-deletion",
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

  // Voice-copy Stage 1b alignment: pyramidSummary scales naturally with task complexity (NO 450-char or 3-bullet hard cap!)
  const richLongSummary = {
    headline: "长程调研摘要：".concat("已完成六组对照实验并整理出完整结论。".repeat(35)),
    artifactRefs: [{ kind: "note" as const, id: "note_research_01", label: "跨周调研总稿", revision: 9 }],
    evidenceBullets: Array.from({ length: 6 }, (_, i) => `关键依据 ${i + 1}：${"详实依据内容。".repeat(40)}`),
    pendingDecision: {
      prompt: "待决定项：".concat("请确认是否按新口径推进下一阶段方案。".repeat(20)),
      urgency: "when_convenient" as const,
    },
  };
  assert.ok(richLongSummary.headline.length > 500, "Test must verify headline > 450 chars is accepted");
  assert.equal(PyramidSummarySchema.safeParse(richLongSummary).success, true);

  // Generous anti-DoS ceilings still protect wire bounds (> 2000 chars or > 12 bullets)
  assert.equal(
    PyramidSummarySchema.safeParse({ ...richLongSummary, headline: "x".repeat(2_001) }).success,
    false,
    "Anti-DoS ceiling must reject headline > 2000 chars",
  );
  assert.equal(
    PyramidSummarySchema.safeParse({
      ...richLongSummary,
      evidenceBullets: Array.from({ length: 13 }, (_, i) => `bullet-${i}`),
    }).success,
    false,
    "Anti-DoS ceiling must reject > 12 evidenceBullets",
  );

  // Backward compatibility: legacy DetachedRunStatusView without G1 optional fields still parses
  const { snapshotCursor: _sc, twoLineReceipt: _tl, pyramidSummary: _ps, effectState: _es, touchedNotes: _tn, ...legacyRun } =
    f.completedRunView;
  assert.equal(DetachedRunStatusViewSchema.safeParse(legacyRun).success, true);

  // Fail-closed resume / stop / outbox invariants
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
    "immediate_approval batch must bypass 60s coalescing (coalesceWindowMs === 0)",
  );
  assert.equal(
    OutboxDeliveryBatchSchema.safeParse({
      ...f.outboxImmediateApprovalBatch,
      items: [{ ...f.outboxImmediateApprovalBatch.items[0]!, suspendedFiberId: null }],
    }).success,
    false,
    "immediate_approval item must reference a non-null suspendedFiberId",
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

test("G1-C3 & C4: Four-tier ApprovalTimeHorizon, workspace grants, note.updated, surface fidelity, and revision conflict", () => {
  const c3 = G1_C3_WORKSPACE_GRANTS_FIXTURES;
  assert.deepStrictEqual(APPROVAL_HORIZON_TIERS, [
    "once_this_turn",
    "finite",
    "until_revoked",
    "irreversible_immediate",
  ]);
  for (const tier of APPROVAL_HORIZON_TIERS) {
    assert.equal(ApprovalHorizonTierSchema.parse(tier), tier);
  }

  // All 4 ApprovalTimeHorizon tiers positive checks
  assert.equal(ApprovalTimeHorizonSchema.parse(c3.horizons.onceThisTurn).kind, "once_this_turn");
  assert.equal(ApprovalTimeHorizonSchema.parse(c3.horizons.finite).kind, "finite");
  assert.equal(ApprovalTimeHorizonSchema.parse(c3.horizons.untilRevoked).kind, "until_revoked");
  assert.equal(ApprovalTimeHorizonSchema.parse(c3.horizons.irreversibleImmediate).kind, "irreversible_immediate");
  for (const card of c3.confirmationCards) {
    ApprovalConfirmationCardMetaSchema.parse(card);
  }

  // All 4 ApprovalTimeHorizon tiers fail-closed negative checks
  assert.equal(
    ApprovalTimeHorizonSchema.safeParse({
      kind: "once_this_turn",
      promotesToStandingGrant: true,
    }).success,
    false,
    "once_this_turn must reject promotesToStandingGrant: true",
  );
  assert.equal(
    ApprovalTimeHorizonSchema.safeParse({ kind: "finite" }).success,
    false,
    "finite horizon must require expiresAtMs",
  );
  assert.equal(
    ApprovalTimeHorizonSchema.safeParse({
      kind: "finite",
      expiresAtMs: Number.MAX_SAFE_INTEGER,
    }).success,
    false,
    "finite horizon must reject sentinel huge expiresAtMs",
  );
  assert.equal(
    ApprovalTimeHorizonSchema.safeParse({
      kind: "finite",
      expiresAtMs: WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS + 1,
    }).success,
    false,
  );
  assert.equal(
    ApprovalTimeHorizonSchema.safeParse({
      kind: "finite",
      expiresAtMs: 0,
    }).success,
    false,
  );
  assert.equal(
    ApprovalTimeHorizonSchema.safeParse({
      kind: "finite",
      expiresAtMs: 1_766_700_000_000,
      revocable: false,
    }).success,
    false,
    "finite horizon must remain revocable: true",
  );
  assert.equal(
    ApprovalTimeHorizonSchema.safeParse({
      kind: "until_revoked",
      excludesExternalAndPayment: false,
    }).success,
    false,
    "until_revoked horizon must reject excludesExternalAndPayment: false",
  );
  assert.equal(
    ApprovalTimeHorizonSchema.safeParse({
      kind: "until_revoked",
      revocable: false,
    }).success,
    false,
    "until_revoked horizon must reject revocable: false",
  );
  assert.equal(
    ApprovalTimeHorizonSchema.safeParse({ kind: "irreversible_immediate" }).success,
    false,
    "irreversible_immediate horizon must require actionKind",
  );
  assert.equal(
    ApprovalTimeHorizonSchema.safeParse({ kind: "irreversible_immediate", actionKind: "local_read" }).success,
    false,
  );

  // Existing WorkspaceGrant & C3 revoke contracts remain 100% compatible
  WorkspaceGrantSchema.parse(c3.untilRevokedGrant);
  WorkspaceGrantSchema.parse(c3.finiteGrant);
  WorkspaceGrantListResponseSchema.parse(c3.grantListResponse);
  S2ResumeRequestBodySchema.parse(c3.onceResumeRequest);
  WorkspaceGrantDecisionSchema.parse(c3.entrustDecision);
  S2SuspendedFiberStateSchema.parse(c3.revokeFiber);
  S2ResumeResponseSchema.parse(c3.revokeResumeResponse);
  ApiConflictErrorSchema.parse(c3.staleOldCard409);

  assert.equal(
    WorkspaceGrantListResponseSchema.safeParse({
      spaceId: c3.grantListResponse.spaceId,
      authorizationMode: "legacy_trust_cell",
      grants: [],
    }).success,
    true,
  );

  const c4 = G1_C4_NOTE_SURFACE_FIXTURES;
  const parsedSurface = SurfaceSpecV1Schema.parse(c4.quoteSurfaceSpec);
  const parsedNote = NoteDocumentSchema.parse(c4.noteWithSurfaceBlock);
  assert.equal(parsedNote.blocks[1]?.kind, "surface");
  assert.deepStrictEqual(SurfaceSpecV1Schema.parse(JSON.parse(parsedNote.blocks[1]!.content)), parsedSurface);
  DaemonEventSchema.parse(c4.noteUpdatedEvent);
  ApiConflictErrorSchema.parse(c4.baseRevisionConflict409);
});

test("G1-B02 & D3: 2D orthogonal taint superposition, budget policy, and 6 hard harness guardrails pass and fail closed", () => {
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
  for (const msgType of f.standbyMsgTypes) {
    StandbyE2eeMsgTypeDraftSchema.parse(msgType);
  }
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
