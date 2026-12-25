import type {
  ApiConflictError,
  ApprovalConfirmationCardMeta,
  ApprovalTimeHorizon,
  BackgroundCognitionBudgetPolicy,
  BackgroundCognitionHarnessSecuritySpec,
  BackgroundCognitionInferenceRequest,
  BackgroundCognitionInferenceResult,
  DaemonEvent,
  NoteDocument,
  RelaySessionControlDraft,
  S2ExecutionTrace,
  S2ResumeRequestBody,
  S2ResumeResponse,
  S2SuspendedFiberState,
  StandbyE2eeMsgTypeDraft,
  SurfaceDataBindingDraft,
  SurfaceSpecV1,
  WorkspaceGrant,
  WorkspaceGrantDecision,
  WorkspaceGrantListResponse,
  WorkspaceGrantScopeCandidate,
  WorkspaceGrantTermOverridePreset,
} from "../index.ts";
import { G1_FIXTURE_T0 } from "./g1-c1-reconcile-fixtures.ts";

// ============================================================================
// Silan G1 Deterministic Fixtures: C-3 Grants & 4-Tier Horizons, C-4 Notes,
// B-02 Taint Superposition, D3③ Cognition Budget/Security & C-5 Drafts
// ============================================================================

const T0 = G1_FIXTURE_T0;
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);
const HASH_D = "d".repeat(64);

// --- 3. C-3: Default B Once / Standing (`until_revoked` & `finite`), 4-Tier Horizons & C3 Revocation ---

const C3_HORIZON_ONCE: ApprovalTimeHorizon = {
  kind: "once_this_turn",
  scopeLabel: "仅修改本次选中的 2 篇冬季刊初稿",
  targetCount: 2,
  promotesToStandingGrant: false,
};

const C3_HORIZON_FINITE: ApprovalTimeHorizon = {
  kind: "finite",
  expiresAtMs: T0 + 7 * 24 * 3_600_000,
  durationMs: 7 * 24 * 3_600_000,
  budgetCapDisplay: "单次任务上限 $2.00",
  revocable: true,
};

const C3_HORIZON_UNTIL_REVOKED: ApprovalTimeHorizon = {
  kind: "until_revoked",
  budgetCapDisplay: "单次任务上限 $2.00",
  excludesExternalAndPayment: true,
  revocable: true,
};

const C3_HORIZON_IRREVERSIBLE: ApprovalTimeHorizon = {
  kind: "irreversible_immediate",
  actionKind: "payment",
  revocable: false,
  recipientOrTarget: "晨光印务 · 冬季刊打样订金",
  amountDisplay: "¥1,200.00",
  recurrence: "one_time",
  taintedByExternalInput: false,
};

const C3_UNTIL_REVOKED_GRANT: WorkspaceGrant = {
  id: "grant_winter_dir_01",
  compartmentId: "cmp_winter_issue",
  spaceId: "sp_winter_issue",
  ownerActorId: "human:editor_lin",
  actorScope: "silan:brain",
  actionClass: "s2.files_patch_batch",
  effectClass: "reversible",
  canonicalMountRoot: "/workspace/winter-issue",
  authorityEpoch: 3,
  mandateFingerprint: HASH_A,
  status: "active",
  term: { kind: "until_revoked" },
  grantVersion: 1,
  sourceFiberId: "fiber_entrust_01",
  sourceBatchId: "batch_winter_01",
  proposalDigestSha256: HASH_B,
  grantedAtMs: T0 + 1_000,
  revokedAtMs: null,
  revokedReason: null,
  createdAtMs: T0 + 1_000,
  updatedAtMs: T0 + 1_000,
};

const C3_FINITE_GRANT: WorkspaceGrant = {
  ...C3_UNTIL_REVOKED_GRANT,
  id: "grant_quote_dir_02",
  canonicalMountRoot: "/workspace/shop-quotes",
  term: { kind: "finite", expiresAtMs: T0 + 7 * 24 * 3_600_000 },
  sourceFiberId: "fiber_entrust_02",
  sourceBatchId: "batch_quote_02",
  proposalDigestSha256: HASH_C,
};

const C3_GRANT_LIST_RESPONSE: WorkspaceGrantListResponse = {
  spaceId: "sp_winter_issue",
  authorizationMode: "explicit_default_b",
  grants: [C3_UNTIL_REVOKED_GRANT, C3_FINITE_GRANT],
  snapshotCursor: 75,
};

const C3_ALL_TERM_OVERRIDE_PRESETS: readonly WorkspaceGrantTermOverridePreset[] = [
  "once_this_turn",
  "today",
  "7d",
  "30d",
  "custom_date",
  "until_revoked",
];

const C3_ONCE_SCOPE_CANDIDATE: WorkspaceGrantScopeCandidate = {
  spaceId: "sp_winter_issue",
  ownerActorId: "human:editor_lin",
  actorScope: "silan:brain",
  actionClass: "s2.files_patch_batch",
  effectClass: "reversible",
  canonicalMountRoot: "/workspace/winter-issue",
  authorityEpoch: 3,
  mandateFingerprint: HASH_A,
  scopeDigestSha256: HASH_D,
};

const C3_CONFIRMATION_CARDS: readonly ApprovalConfirmationCardMeta[] = [
  {
    fiberId: "fiber_once_01",
    kind: "batch_coedit",
    summary: "更新卷首语与排版说明的打样日期（仅本回合）",
    approvalHorizon: C3_HORIZON_ONCE,
    targetMountRoot: "/workspace/winter-issue",
    batchId: "batch_once_01",
    allowInPlaceTermOverride: true,
    allowedTermOverridePresets: [...C3_ALL_TERM_OVERRIDE_PRESETS],
    entrustmentScopeCandidate: C3_ONCE_SCOPE_CANDIDATE,
  },
  {
    fiberId: "fiber_finite_01",
    kind: "batch_coedit",
    summary: "托付 /workspace/shop-quotes 目录 7 天内可逆改稿",
    approvalHorizon: C3_HORIZON_FINITE,
    targetMountRoot: "/workspace/shop-quotes",
    batchId: "batch_quote_02",
    allowInPlaceTermOverride: true,
    allowedTermOverridePresets: [...C3_ALL_TERM_OVERRIDE_PRESETS],
  },
  {
    fiberId: "fiber_standing_01",
    kind: "batch_coedit",
    summary: "持续托付 /workspace/winter-issue 目录可逆改稿，直到手动撤销",
    approvalHorizon: C3_HORIZON_UNTIL_REVOKED,
    targetMountRoot: "/workspace/winter-issue",
    batchId: "batch_winter_01",
    allowInPlaceTermOverride: true,
    allowedTermOverridePresets: [...C3_ALL_TERM_OVERRIDE_PRESETS],
  },
  {
    fiberId: "fiber_payment_01",
    kind: "mcp_effect",
    summary: "向晨光印务支付冬季刊打样订金 ¥1,200.00（点击即生效，无法撤回）",
    approvalHorizon: C3_HORIZON_IRREVERSIBLE,
    batchId: null,
    allowInPlaceTermOverride: false,
  },
];

const C3_IN_PLACE_OVERRIDE_DECISIONS: Readonly<Record<string, WorkspaceGrantDecision>> = {
  card1PromoteTo7d: {
    mode: "entrust",
    proposalDigestSha256: HASH_D,
    overrideTerm: { kind: "finite", expiresAtMs: T0 + 7 * 24 * 3_600_000 },
    selectedPreset: "7d",
  },
  card1PromoteToCustomDate: {
    mode: "entrust",
    proposalDigestSha256: HASH_D,
    overrideTerm: { kind: "finite", expiresAtMs: T0 + 14 * 24 * 3_600_000 },
    selectedPreset: "custom_date",
  },
  card1PromoteToUntilRevoked: {
    mode: "entrust",
    proposalDigestSha256: HASH_D,
    overrideTerm: { kind: "until_revoked" },
    selectedPreset: "until_revoked",
  },
  card2Extend7dTo30d: {
    mode: "entrust",
    proposalDigestSha256: HASH_C,
    overrideTerm: { kind: "finite", expiresAtMs: T0 + 30 * 24 * 3_600_000 },
    selectedPreset: "30d",
  },
  card3NarrowUntilRevokedToToday: {
    mode: "entrust",
    proposalDigestSha256: HASH_B,
    overrideTerm: { kind: "finite", expiresAtMs: T0 + 12 * 3_600_000 },
    selectedPreset: "today",
  },
  card2Downgrade7dToOnce: {
    mode: "once",
    proposalDigestSha256: HASH_C,
  },
};

const C3_ONCE_RESUME_REQUEST: S2ResumeRequestBody = {
  approved: true,
  reason: "仅修改这一次卷首语",
  continueRun: true,
  stream: false,
};

const C3_ENTRUST_DECISION: WorkspaceGrantDecision = {
  mode: "entrust",
  proposalDigestSha256: HASH_B,
};

const C3_REVOKE_FIBER: S2SuspendedFiberState = {
  version: 1,
  fiberId: "fiber_revoke_01",
  generation: 1,
  programHash: HASH_D,
  spaceId: "sp_winter_issue",
  compartmentId: "cmp_winter_issue",
  kind: "confirmation",
  batchId: null,
  summary: "撤销 /workspace/winter-issue 目录持续托付并停止命中该目录的在跑任务",
  unifiedDiffs: [],
  authorityEpoch: 3,
  mandateFingerprint: HASH_A,
  status: "suspended",
  grantRevokeProposal: {
    spaceId: "sp_winter_issue",
    ownerActorId: "human:editor_lin",
    actorScope: "silan:brain",
    actionClass: "s2.files_patch_batch",
    effectClass: "reversible",
    canonicalMountRoot: "/workspace/winter-issue",
    authorityEpoch: 3,
    mandateFingerprint: HASH_A,
    grantId: "grant_winter_dir_01",
    expectedGrantVersion: 1,
    term: { kind: "until_revoked" },
    proposalDigestSha256: HASH_C,
  },
  approvalHorizon: C3_HORIZON_ONCE,
  targetMountRoot: "/workspace/winter-issue",
  ownership: { ownerSpaceId: "sp_winter_issue", ownerBotId: null, runId: "run_revoke_01" },
  createdAtMs: T0 + 80_000,
  updatedAtMs: T0 + 80_000,
};

const C3_REVOKE_RESUME_RESPONSE: S2ResumeResponse = {
  status: "confirmed",
  fiberId: "fiber_revoke_01",
  batchId: null,
  grantRevokeOutcome: {
    status: "revoked",
    grantId: "grant_winter_dir_01",
    grantVersion: 2,
    canonicalMountRoot: "/workspace/winter-issue",
    abortedRunCount: 1,
    staledFiberIds: ["fiber_old_card_01"],
  },
  snapshotCursor: 82,
};

const C3_STALE_OLD_CARD_409: ApiConflictError = {
  code: "wake_rejected",
  status: "wake_rejected",
  spaceId: "sp_winter_issue",
  fiberId: "fiber_old_card_01",
  wakeState: "NeedsReauthorization",
  reason: "GrantRevoked",
  snapshotCursor: 82,
};

export const G1_C3_WORKSPACE_GRANTS_FIXTURES = {
  horizons: {
    onceThisTurn: C3_HORIZON_ONCE,
    finite: C3_HORIZON_FINITE,
    untilRevoked: C3_HORIZON_UNTIL_REVOKED,
    irreversibleImmediate: C3_HORIZON_IRREVERSIBLE,
  },
  confirmationCards: C3_CONFIRMATION_CARDS,
  onceScopeCandidate: C3_ONCE_SCOPE_CANDIDATE,
  inPlaceOverrideDecisions: C3_IN_PLACE_OVERRIDE_DECISIONS,
  untilRevokedGrant: C3_UNTIL_REVOKED_GRANT,
  finiteGrant: C3_FINITE_GRANT,
  grantListResponse: C3_GRANT_LIST_RESPONSE,
  onceResumeRequest: C3_ONCE_RESUME_REQUEST,
  entrustDecision: C3_ENTRUST_DECISION,
  revokeFiber: C3_REVOKE_FIBER,
  revokeResumeResponse: C3_REVOKE_RESUME_RESPONSE,
  staleOldCard409: C3_STALE_OLD_CARD_409,
} as const;

// --- 4. C-4: Live `note.updated`, Untouched `surface` Block Fidelity & `baseRevision` Conflict ---

const C4_QUOTE_SURFACE_SPEC: SurfaceSpecV1 = {
  version: 1,
  id: "surf_shop_quote_01",
  title: "冬季供货核价表",
  summary: "单价与数量变化时离线本地重算，零 JS 执行。",
  primitive: {
    kind: "parameter_tuner",
    inputs: [
      { id: "qty", label: "数量", value: 12, min: 1, max: 1000, step: 1, unit: "箱" },
      { id: "unit_price", label: "单价", value: 30, min: 1, max: 5000, step: 1, unit: "元" },
    ],
    derived: [{ id: "subtotal", label: "小计", formula: "qty * unit_price", unit: "元", precision: 2 }],
  },
  state: { qty: 12, unit_price: 30 },
};

const C4_NOTE_WITH_SURFACE_BLOCK: NoteDocument = {
  id: "note_winter_01",
  spaceId: "sp_winter_issue",
  compartmentId: "cmp_winter_issue",
  title: "冬季刊核对说明",
  tags: ["winter-issue", "proof"],
  revision: 4,
  blocks: [
    {
      id: "blk_date_01",
      noteId: "note_winter_01",
      sectionId: null,
      position: 0,
      kind: "paragraph",
      headingLevel: null,
      content: "打样日期已手改为周一上午 10:00。",
      contentHash: "1111222233334444",
      author: "user",
      attribution: {
        author: "user",
        actorId: "human:editor_lin",
        createdAtMs: T0,
        updatedAtMs: T0 + 19_000,
        revision: 4,
      },
    },
    {
      id: "blk_surface_01",
      noteId: "note_winter_01",
      sectionId: null,
      position: 1,
      kind: "surface",
      headingLevel: null,
      content: JSON.stringify(C4_QUOTE_SURFACE_SPEC),
      contentHash: "5555666677778888",
      author: "silan",
      attribution: {
        author: "silan",
        actorId: "silan:brain",
        createdAtMs: T0,
        updatedAtMs: T0 + 18_000,
        revision: 3,
      },
    },
  ],
  sections: [],
  createdAtMs: T0,
  updatedAtMs: T0 + 19_000,
};

const C4_NOTE_UPDATED_EVENT: DaemonEvent = {
  cursor: 63,
  type: "note.updated",
  spaceId: "sp_winter_issue",
  entityId: "note_winter_01",
  authorityEpoch: 3,
  timestampMs: T0 + 19_000,
  payload: { noteId: "note_winter_01", revision: 4, source: "batch_coedit" },
};

const C4_BASE_REVISION_CONFLICT_409: ApiConflictError = {
  code: "revision_conflict",
  error: "NoteRevisionConflict: expected revision 3, actual revision 4",
  noteId: "note_winter_01",
  expectedRevision: 3,
  actualRevision: 4,
  conflicts: [
    {
      blockId: "blk_date_01",
      kind: "modified",
      currentAuthor: "user",
      currentContent: "打样日期已手改为周一上午 10:00。",
      attemptedContent: "打样日期拟定周五下午。",
      reason: "Concurrent human edit on blk_date_01",
    },
  ],
  snapshotCursor: 63,
};

export const G1_C4_NOTE_SURFACE_FIXTURES = {
  quoteSurfaceSpec: C4_QUOTE_SURFACE_SPEC,
  noteWithSurfaceBlock: C4_NOTE_WITH_SURFACE_BLOCK,
  noteUpdatedEvent: C4_NOTE_UPDATED_EVENT,
  baseRevisionConflict409: C4_BASE_REVISION_CONFLICT_409,
} as const;

// --- 5. B-02 Two-Dimensional Taint Superposition & D3③ Background Cognition ---

const B02_TAINT_SUPERPOSITION_TRACE: S2ExecutionTrace = {
  runId: "run_taint_01",
  stepsExecuted: 3,
  modelCalls: 2,
  compactionsTriggered: 0,
  compactedResultCount: 0,
  suspendedFiberId: "fiber_egress_confirm_01",
  batchIds: [],
  toolCalls: [],
  pcTaint: "L_secret",
  s2TaintState: {
    confidentiality: "space_private",
    integrity: "external_untrusted",
    sources: ["note:note_winter_01", "mcp:external_feed:item_09"],
  },
  remainingFuel: 17,
};

const D3_USER_OWNED_BUDGET_POLICY: BackgroundCognitionBudgetPolicy = {
  enabled: true,
  paused: false,
  runSchedule: "on_demand_only",
  routeMode: "direct_model",
  dailyReminderLimitUsd: 0.5,
  monthlyReminderLimitUsd: 10,
  exemptMeteredRatioCapForSubscriptionOrLocal: true,
  billingSource: "metered_api",
  promptState: "awaiting_threshold_decision",
  lastThresholdInquiryAtMs: T0 + 90_000,
  allowSilentOverThresholdSpend: false,
};

const D3_CONTROLLED_HARNESS_BUDGET_POLICY: BackgroundCognitionBudgetPolicy = {
  enabled: true,
  paused: false,
  runSchedule: "idle_auto",
  routeMode: "controlled_harness",
  dailyReminderLimitUsd: null,
  monthlyReminderLimitUsd: null,
  exemptMeteredRatioCapForSubscriptionOrLocal: true,
  billingSource: "subscription_harness",
  promptState: "confirmed_active",
  lastThresholdInquiryAtMs: null,
  allowSilentOverThresholdSpend: false,
};

const D3_HARNESS_SECURITY_SPEC: BackgroundCognitionHarnessSecuritySpec = {
  harness: "codex",
  requireHardIsolation: true,
  mountedFolders: [],
  allowedTools: [],
  allowFileWrite: false,
  allowBrowser: false,
  allowExternalEgress: false,
  allowedEgressOrigins: ["https://api.openai.com"],
  scratchCwdMode: "ephemeral_0700",
  authProfileDir: "/var/lib/silan/managed-auth/codex-bg",
  authProfileDirMode: "0700",
  enforceOutboundLeakFirewall: true,
  enforceDualLayerRedaction: true,
  rejectExternalUntrustedInputs: true,
};

const D3_INFERENCE_REQUEST: BackgroundCognitionInferenceRequest = {
  requestId: "bg_req_wiki_01",
  taskKind: "wiki_compile",
  spaceId: "sp_winter_issue",
  compartmentId: "cmp_winter_issue",
  sourceCompartmentIds: ["cmp_winter_issue"],
  routeMode: "controlled_harness",
  budgetPolicy: D3_CONTROLLED_HARNESS_BUDGET_POLICY,
  harnessSecurity: D3_HARNESS_SECURITY_SPEC,
  systemPrompt: "将本空间已核对笔记增量整理为结构化个人 Wiki 候选卡片，仅输出 JSON。",
  inputText: "冬季刊纸张选用铜版纸作为本期例外，下期恢复哑光纸。",
  taintState: { confidentiality: "space_private", integrity: "trusted", sources: ["note:note_winter_01"] },
  maxOutputTokens: 2_048,
  timeoutMs: 45_000,
  requestedAtMs: T0 + 95_000,
};

const D3_INFERENCE_RESULT: BackgroundCognitionInferenceResult = {
  requestId: "bg_req_wiki_01",
  routeModeUsed: "controlled_harness",
  status: "completed",
  structuredCandidates: [
    { kind: "wiki_update", slug: "winter-issue-paper-policy", summary: "本期铜版纸例外，下期恢复哑光纸" },
  ],
  harnessUsed: "codex",
  usage: { inputTokens: 420, outputTokens: 160, estimatedCostUsd: 0, usageOrigin: "reported" },
  redacted: true,
  completedAtMs: T0 + 98_000,
};

export const G1_B02_D3_TAINT_COGNITION_FIXTURES = {
  taintSuperpositionTrace: B02_TAINT_SUPERPOSITION_TRACE,
  userOwnedBudgetPolicy: D3_USER_OWNED_BUDGET_POLICY,
  controlledHarnessBudgetPolicy: D3_CONTROLLED_HARNESS_BUDGET_POLICY,
  harnessSecuritySpec: D3_HARNESS_SECURITY_SPEC,
  inferenceRequest: D3_INFERENCE_REQUEST,
  inferenceResult: D3_INFERENCE_RESULT,
} as const;

// --- 6. C-5 & C1 Draft Placeholders (`@experimental`) ---

const C5_ACTIVE_PRIMARY_HOST: RelaySessionControlDraft = {
  role: "primary_host",
  state: "active",
  fencingToken: 7,
  authorityEpoch: 3,
  sessionId: "relay_sess_host_07",
  issuedAtMs: T0 + 100_000,
};

const C5_REPLACED_TAKEOVER: RelaySessionControlDraft = {
  role: "primary_host",
  state: "replaced",
  fencingToken: 7,
  authorityEpoch: 3,
  replacedByFencingToken: 8,
  sessionId: "relay_sess_host_07",
  issuedAtMs: T0 + 110_000,
};

const C5_STANDBY_MSG_TYPES: readonly StandbyE2eeMsgTypeDraft[] = [
  "STANDBY_MESSAGE",
  "STANDBY_STOP",
  "STANDBY_ACK",
];

const C1_SURFACE_DATA_BINDING_DRAFT: SurfaceDataBindingDraft = {
  source: "commitments",
  readOnly: true,
  allowArbitraryJsExpression: false,
  spaceId: "sp_winter_issue",
  limit: 20,
  refreshMode: "on_open",
  filters: [{ field: "direction", op: "eq", value: "owed_by_me" }],
  sortBy: { field: "dueAtMs", direction: "asc" },
};

export const G1_C5_RELAY_DRAFT_FIXTURES = {
  activePrimaryHost: C5_ACTIVE_PRIMARY_HOST,
  replacedTakeover: C5_REPLACED_TAKEOVER,
  standbyMsgTypes: C5_STANDBY_MSG_TYPES,
  surfaceDataBindingDraft: C1_SURFACE_DATA_BINDING_DRAFT,
} as const;
