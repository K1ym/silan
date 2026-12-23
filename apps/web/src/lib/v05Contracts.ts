/**
 * Pure TypeScript contracts for Silan v0.5 Wave E4 (5 Pillars).
 * Mirrors `packages/contracts/src/v05-{s2,handoff,playbook,shared-space,mcp-memory}.ts`
 * and `apps/daemon/src/routes-{s2,playbooks,shared-spaces,mcp-memory}.ts` (zero DOM/Node imports).
 */

import type { BotHarness, DaemonNoteBlock, DaemonNoteBlockKind } from "../api/silanTypes.ts";
import type { E2eeEnvelopeV1, IsolationMaskConfig, NodePublicIdentity, PlanEffectClass, PlanStepActionKind } from "./v04Contracts.ts";

// --- Pillar 1: S2 Co-Edit Batch, Suspended Fibers & Trust Cell Envelope (`v05-s2.ts`) ---
export const S2_MAX_COEDIT_TARGETS = 10;
export const S2_TOOL_NAMES = [
  "doc_catalog", "doc_read_window", "doc_search", "recall_evidence", "sandbox_compute",
  "note_patch_blocks", "files_patch_batch", "verify_recipe", "request_confirmation",
] as const;
export type S2ToolName = (typeof S2_TOOL_NAMES)[number];

export type S2NoteEditOp =
  | { op: "insert"; id?: string; afterBlockId?: string | null; kind: DaemonNoteBlockKind; headingLevel?: number | null; content: string; sourceRef?: string }
  | { op: "update"; blockId: string; content: string; kind?: DaemonNoteBlockKind; headingLevel?: number | null; sourceRef?: string }
  | { op: "delete"; blockId: string }
  | { op: "move"; blockId: string; afterBlockId: string | null };

export interface S2FileExpectedPreState { existed: boolean; sha256: string | null }
export interface S2BatchFilePatch { path: string; newContent: string; expectedPreState: S2FileExpectedPreState; createParents?: boolean }
export interface S2BatchNotePatch { noteId: string; baseRevision: number; operations: S2NoteEditOp[]; title?: string; tags?: string[] }
export interface S2FilesPatchBatchInput { summary: string; files?: S2BatchFilePatch[]; notes?: S2BatchNotePatch[] }
export interface StageS2BatchBody extends S2FilesPatchBatchInput { botId?: string; forceAsk?: boolean; ineligibleReason?: string }
export interface ResumeS2FiberBody { approved: boolean; reason?: string }
export interface S2PriorNoteSnapshot { noteId: string; title: string; tags: string[]; priorRevision: number; newRevision: number; blocks: DaemonNoteBlock[] }

export type BatchCoEditStatus =
  | "staged" | "committing" | "committed" | "rolling_back" | "rolled_back"
  | "compensation_incomplete" | "undone" | "undo_partial_conflict" | "rejected";
export type BatchCoEditFileCommitState = "pending" | "confirmed" | "failed" | "outcome_unknown" | "undone" | "conflict";

export interface BatchCoEditFileRecord {
  path: string; canonicalPath: string; preassignedEffectId: string; expectedPreState: S2FileExpectedPreState;
  newContent: string; createParents: boolean; unifiedDiff: string; bytesChanged: number; commitState: BatchCoEditFileCommitState;
}
export interface BatchCoEditNoteRecord {
  noteId: string; baseRevision: number; operations: S2NoteEditOp[]; title?: string; tags?: string[];
  unifiedDiff: string; bytesChanged: number;
}
export interface BatchCoEditOwnership { ownerSpaceId: string; ownerBotId: string | null; runId: string | null }

export const WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS = 253_402_300_799_999;
export type WorkspaceGrantDurationKind = "until_revoked" | "finite";
export type WorkspaceGrantTerm = { kind: "until_revoked" } | { kind: "finite"; expiresAtMs: number };
export interface WorkspaceGrantProposal {
  spaceId: string; ownerActorId: string; actorScope: "silan:brain";
  actionClass: "s2.files_patch_batch"; effectClass: "reversible"; canonicalMountRoot: string;
  authorityEpoch: number; mandateFingerprint: string; term: WorkspaceGrantTerm; proposalDigestSha256: string;
}
export interface WorkspaceGrantRevokeProposal {
  spaceId: string; ownerActorId: string; actorScope: "silan:brain";
  actionClass: "s2.files_patch_batch"; effectClass: "reversible";
  grantId: string; expectedGrantVersion: number; canonicalMountRoot: string;
  term: WorkspaceGrantTerm; authorityEpoch: number; mandateFingerprint: string; proposalDigestSha256: string;
}
export type WorkspaceGrantDecision =
  | { mode: "entrust"; proposalDigestSha256: string }
  | { mode: "revoke"; proposalDigestSha256: string };
export type WorkspaceGrantOutcome =
  | { status: "created"; grantId: string; grantVersion: number; term: WorkspaceGrantTerm }
  | { status: "failed"; reason: string };
export type WorkspaceGrantRevokeOutcome =
  | { status: "revoked"; grantId: string; grantVersion: number; canonicalMountRoot: string; abortedRunCount?: number; staledFiberIds?: string[] }
  | { status: "already_revoked"; grantId: string; grantVersion: number; canonicalMountRoot: string }
  | { status: "failed"; reason: string };

export type S2AuthorizationMode = "legacy_trust_cell" | "explicit_default_b";
export interface BatchCoEditManifest {
  manifestVersion: 1; batchId: string; spaceId: string; compartmentId: string; summary: string;
  fiberId: string | null; fiberGeneration: number; programHash: string; actorScope: string;
  noteAuthor: "silan" | "persona"; actorId: string; botId: string | null; botCompartmentId: string | null;
  targetScope: string; manifestDigestSha256: string; authorityEpoch: number; mandateFingerprint: string;
  trustCellEligible: boolean; trustCellId: string | null;
  authorizationMode?: S2AuthorizationMode; explicitOnceEligible?: boolean;
  grantId?: string | null; grantVersion?: number | null; grantProposal?: WorkspaceGrantProposal | null;
  status: BatchCoEditStatus;
  files: BatchCoEditFileRecord[]; notes: BatchCoEditNoteRecord[]; priorNoteSnapshots: S2PriorNoteSnapshot[];
  notesRestored: boolean; ambiguousEffectIds: string[]; conflictPaths: string[];
  ownership: BatchCoEditOwnership; createdAtMs: number; updatedAtMs: number;
}
export interface S2SuspendedFiberState {
  version: 1; fiberId: string; generation: number; programHash: string; spaceId: string; compartmentId: string;
  kind: "batch_coedit" | "confirmation" | "mcp_effect"; batchId: string | null;
  effectId?: string | null; connectorId?: string | null; toolName?: string | null;
  pendingToolCallId?: string | null; conversationId?: string | null; turnId?: string | null;
  hasResumeSnapshot?: boolean; summary: string;
  unifiedDiffs: { target: string; diff: string }[]; authorityEpoch: number; mandateFingerprint: string;
  status: "suspended" | "resumed" | "rejected" | "stale"; staleReason?: string | null;
  explicitOnceEligible?: boolean; grantId?: string | null; grantVersion?: number | null;
  grantProposal?: WorkspaceGrantProposal | null; grantRevokeProposal?: WorkspaceGrantRevokeProposal | null;
  targetMountRoot?: string | null;
  ownership: BatchCoEditOwnership; createdAtMs: number; updatedAtMs: number;
}
/** Projected wire shape returned by `GET /api/spaces/:id/s2/fibers/:fiberId` (compatible with full `S2SuspendedFiberState`). */
export interface S2FiberReadSummary {
  fiberId: string; spaceId: string; kind: "batch_coedit" | "confirmation" | "mcp_effect";
  status: "suspended" | "resumed" | "rejected" | "stale"; batchId: string | null; summary: string;
  unifiedDiffs: { target: string; diff: string }[]; authorityEpoch: number; mandateFingerprint: string;
  hasResumeSnapshot?: boolean; staleReason?: string | null; explicitOnceEligible?: boolean;
  grantProposal?: WorkspaceGrantProposal | null; grantRevokeProposal?: WorkspaceGrantRevokeProposal | null;
  targetMountRoot?: string | null;
  conversationId?: string | null; turnId?: string | null; toolName?: string | null;
  ownership?: BatchCoEditOwnership; createdAtMs: number; updatedAtMs: number;
}
export interface S2ToolCallTrace {
  stepIndex: number; callId: string; toolName: string; effectClass: "pure_read" | "reversible" | "irreversible";
  status: "ok" | "error" | "blocked" | "suspended"; durationMs: number;
  vaultResultId?: string; compacted: boolean; batchId?: string; fiberId?: string;
}
export interface S2ExecutionTrace {
  runId: string; stepsExecuted: number; modelCalls: number; compactionsTriggered: number;
  compactedResultCount: number; suspendedFiberId: string | null; batchIds: string[];
  toolCalls: S2ToolCallTrace[]; pcTaint: "L_public" | "L_secret"; remainingFuel: number;
}
export interface CoEditStageOutcome {
  status: "committed" | "suspended" | "rolled_back" | "compensation_incomplete";
  batchId: string; fiberId: string | null; manifest: BatchCoEditManifest;
  unifiedDiffs: { target: string; diff: string }[]; error?: string;
}
export interface S2WakeRejectedOutcome { status: "wake_rejected"; fiberId: string; wakeState: string; reason?: string }
export interface S2McpDispatchedOutcome {
  status: "dispatched"; fiberId: string; kind?: "mcp_effect"; effectId?: string;
  connectorId?: string; toolName?: string | null; witnessSha256?: string; effectState?: string; result?: unknown;
}
export interface S2FiberContinuationFields {
  continuationCompleted?: boolean; continuationError?: string; replyText?: string;
  continuationDetached?: boolean; continuationRunId?: string; continuationAttemptId?: string;
  toolsRemoved?: string[]; s2Trace?: S2ExecutionTrace; batchIds?: string[]; suspendedFiberId?: string | null;
  grantOutcome?: WorkspaceGrantOutcome; grantRevokeOutcome?: WorkspaceGrantRevokeOutcome;
}
export type S2FiberResumeActionOutcome =
  | CoEditStageOutcome
  | { status: "rejected"; fiberId: string; batchId?: string | null; kind?: "mcp_effect"; effectId?: string | null }
  | { status: "confirmed"; fiberId: string; batchId: null }
  | S2McpDispatchedOutcome;
export type S2FiberResumeSuccessOutcome = S2FiberResumeActionOutcome & S2FiberContinuationFields;
export type S2FiberResumeOutcome = S2FiberResumeSuccessOutcome | S2WakeRejectedOutcome;
export interface S2BatchUndoOutcome {
  status: "undone" | "undo_partial_conflict"; alreadyUndone: boolean; batchId: string;
  conflictPaths: string[]; revokedCellIds: string[];
}
export interface UpdateTrustCellEnvelopeInput {
  maxBytesChanged?: number; maxFilesPerAction?: number; maxCostUsdPerOp?: number; maxOpsPerHour?: number;
}

// --- Pillar 2: 4-CLI Failover & Handoff Bundle (`v05-handoff.ts`) ---
export type FailoverReason = "quota_exhausted" | "rate_limited" | "overloaded" | "binary_unavailable" | "auth_expired";
export interface FailoverCandidate { harness: BotHarness; provider: string; modelId: string }
export interface HandoffMandateSnapshot { id: string; title: string; statement: string; constraints: string[]; userStatedConstraints: string[]; constraintsSha256: string }
export interface HandoffDeliberationSnapshot { id: string; question: string; chosenOption: string; rationale: string; flipConditionSummaries: string[] }
export interface HandoffPlanStepOutput { planRunId: string; stepId: string; title: string; status: string; outputSummary: string; outputSha256: string }
export interface HandoffToolSummary { toolName: string; status: "ok" | "error" | "blocked"; outputSha256: string; excerpt: string }
export interface HandoffBundleV1 {
  version: 1; handoffId: string; runId: string; spaceId: string | null; compartmentId: string;
  botId: string | null; sourceCompartmentIds: string[]; authorityEpoch: number; mandateFingerprint: string;
  fromHarness: BotHarness; fromProvider: string; fromModelId: string;
  toHarness: BotHarness; toProvider: string; toModelId: string; failoverReason: FailoverReason;
  livingSynthesisSummary: string; activeMandates: HandoffMandateSnapshot[];
  activeDeliberations: HandoffDeliberationSnapshot[]; situationFrameSummary: string;
  frozenPlanStepOutputs: HandoffPlanStepOutput[]; recentCheckpoints: string[];
  recentToolSummaries: HandoffToolSummary[]; committedEffectIds: string[];
  userStatedConstraintHash: string; bundleDigestSha256: string; createdAtMs: number;
}
export type ExecutorAttemptStatus = "running" | "completed" | "failed_clean" | "failed_dirty" | "aborted" | "failed_over";
export interface ExecutorAttemptRecord {
  attemptId: string; runId: string; spaceId: string | null; botId: string | null;
  sourceCompartmentIds: string[]; handoffArtifactId: string | null; status: ExecutorAttemptStatus;
  dispatchedEffectIds: string[]; startedAtMs: number; endedAtMs: number | null;
}

// --- Pillar 3: Adaptive Playbook Engine V2 (`v05-playbook.ts`) ---
export type PlanStepExecutorBinding = "deterministic" | BotHarness;
export const PLAYBOOK_INPUT_SLOT_TYPES = [
  "source_bundle", "folder_glob", "note_ref", "file_list", "number", "string", "boolean", "table_rules", "enum",
] as const;
export type PlaybookInputSlotType = (typeof PLAYBOOK_INPUT_SLOT_TYPES)[number];
export interface PlaybookInlineSource { id: string; name: string; content: string }
export interface PlaybookSourceBundle { inlineSources?: PlaybookInlineSource[]; noteIds?: string[]; filePaths?: string[] }
export interface PlaybookInputSlot { name: string; slotType: PlaybookInputSlotType; description: string; required?: boolean; enumValues?: string[]; defaultValue?: unknown }
export interface PlaybookStepV2 {
  id: string; title: string; description: string; actionKind: PlanStepActionKind;
  effectClass?: PlanEffectClass; executorBinding?: PlanStepExecutorBinding; botId?: string | null;
  requiredInputs?: string[]; dependsOn?: string[]; replanHint?: string;
}
export type PlaybookAcceptancePredicate =
  | { id: string; kind: "deterministic_assertion"; label: string; required?: boolean; expression: "zero_discrepancies" | "all_steps_verified" | "min_evidence_count" | "numeric_tolerance_pass" | "non_empty_output"; threshold?: number }
  | { id: string; kind: "sandbox_recipe"; label: string; required?: boolean; recipeId?: string; recipeName?: string }
  | { id: string; kind: "isolated_rubric_review"; label: string; required?: boolean; rubric: string; minPassScore?: number; mask?: IsolationMaskConfig }
  | { id: string; kind: "human_signoff"; label: string; required?: boolean; prompt: string };
export type PlaybookStatus = "draft" | "published" | "archived";
export interface PlaybookDefinitionV2 {
  id: string; spaceId: string; compartmentId: string; slug: string; version: number; status: PlaybookStatus;
  name: string; description: string; inputs: PlaybookInputSlot[]; steps: PlaybookStepV2[];
  acceptancePredicates: PlaybookAcceptancePredicate[]; replanHints: string[]; contributorBotIds: string[];
  createdAtMs: number; updatedAtMs: number;
}
export interface CreatePlaybookV2Input {
  id?: string; slug: string; name: string; description: string; status?: "draft" | "published";
  inputs?: PlaybookInputSlot[]; steps: PlaybookStepV2[]; acceptancePredicates: PlaybookAcceptancePredicate[];
  replanHints?: string[]; contributorBotIds?: string[];
}
export type PlaybookTelemetryFrictionKind = "step_failed" | "replan_triggered" | "human_edit" | "human_pause" | "acceptance_failed" | "timeout" | "slow_step";
export interface PlaybookTelemetryEvent { telemetryId: string; stepIndex: number; frictionKind: PlaybookTelemetryFrictionKind; durationMs: number; humanActiveMs: number; interventionCount: number; recordedAtMs: number }
export interface PlaybookAcceptanceResult { predicateId: string; kind: PlaybookAcceptancePredicate["kind"]; passed: boolean; detail: string; isolatedRunId: string | null; score: number | null; evaluatedAtMs: number }
export type PlaybookRunStatus = "running" | "awaiting_signoff" | "completed" | "failed";
export interface PlaybookRunV2 {
  id: string; playbookId: string; playbookVersion: number; spaceId: string; compartmentId: string;
  planRunId: string; status: PlaybookRunStatus; inputsDigestSha256: string; humanActiveMs: number;
  interventionCount: number; telemetryEvents: PlaybookTelemetryEvent[]; acceptanceResults: PlaybookAcceptanceResult[];
  deliverableSummary: string; outputRef: Record<string, unknown>; contributorBotIds: string[];
  createdAtMs: number; completedAtMs: number | null;
}
export interface RunPlaybookV2Input {
  inputs?: Record<string, unknown>; humanApprovedSignoffIds?: string[];
  observedHumanActiveMs?: number; observedInterventionCount?: number; contributorBotIds?: string[];
  stepSimulations?: { stepIndex: number; frictionKind?: PlaybookTelemetryFrictionKind; durationMs?: number; humanActiveMs?: number; interventionCount?: number }[];
}
export type PlaybookPatchOp =
  | { op: "add_replan_hint"; stepIndex: number; hintCode: "prefer_deterministic_precheck" | "cache_intermediate_bundle" | "split_heavy_verification" | "tighten_input_validation" | "reuse_prior_verified_step" }
  | { op: "tighten_executor_binding"; stepIndex: number; binding: PlanStepExecutorBinding }
  | { op: "add_acceptance_predicate"; predicate: PlaybookAcceptancePredicate };
export type PlaybookProposalStatus = "pending" | "approved" | "rejected" | "superseded";
export interface PlaybookEvolutionProposal {
  id: string; playbookId: string; spaceId: string; compartmentId: string; baseVersion: number;
  status: PlaybookProposalStatus; evidenceTelemetryIds: string[]; rationale: string;
  patchOps: PlaybookPatchOp[]; contributorBotIds: string[]; publishedVersion: number | null;
  createdAtMs: number; resolvedAtMs: number | null;
}
export interface ReflectPlaybookInput { maxRunsToAnalyze?: number; contributorBotIds?: string[] }
export interface ResolvePlaybookProposalInput { decision?: "approve" | "reject" }
export interface PlaybookV2DetailResponse { playbook: PlaybookDefinitionV2; runs: PlaybookRunV2[]; proposals: PlaybookEvolutionProposal[] }
export interface ResolvePlaybookProposalResponse { proposal: PlaybookEvolutionProposal; publishedPlaybook?: PlaybookDefinitionV2 }

// --- Pillar 4: 3–5 Person Shared Spaces & Mode B (`v05-shared-space.ts`) ---
export const SHARED_SPACE_MAX_MEMBERS = 5;
export const SHARED_SPACE_DEFAULT_DISCLOSURE_UNITS = 64;
export type SharedSpaceRole = "host" | "member";
export type SharedSpaceStatus = "active" | "tombstoned";
export type SharedSpaceMemberStatus = "active" | "evicted" | "left";

export interface SharedSpaceMember {
  pubId: string; displayName: string; ed25519PubB64: string; x25519PubB64: string;
  role: SharedSpaceRole; status: SharedSpaceMemberStatus; keyEpochAck: number; lastAckedSeq: number;
  endpointUrl?: string | null; joinedAtMs: number; evictedAtMs: number | null;
}
export interface SharedSpace {
  spaceId: string; compartmentId: string; name: string; description?: string; hostPubId: string;
  keyEpoch: number; maxMembers: number; maxSourceDisclosureUnits: number; relayUrl: string | null;
  allowPrivateLan: boolean; localAllowlist: string[]; status: SharedSpaceStatus;
  members: SharedSpaceMember[]; createdAtMs: number; updatedAtMs: number;
}
export interface CreateSharedSpaceInput {
  spaceId?: string; name: string; description?: string; displayName?: string; maxMembers?: number;
  maxSourceDisclosureUnits?: number; relayUrl?: string | null; allowPrivateLan?: boolean;
  localAllowlist?: string[]; hostEndpointUrl?: string | null;
}
export interface CreateSharedSpaceInviteInput { displayNameHint?: string; ttlSeconds?: number }
export interface SharedSpaceInviteResponse { inviteId: string; inviteToken: string; expiresAtMs: number; spaceId: string; hostIdentity: NodePublicIdentity }
export interface JoinSharedSpaceInput { inviteToken: string; pubId: string; displayName: string; ed25519PubB64: string; x25519PubB64: string; endpointUrl?: string | null }
export interface JoinSharedSpaceAsPeerInput {
  spaceId: string; name: string; description?: string; hostPubId: string; hostEd25519PubB64: string;
  hostX25519PubB64: string; keyEpoch: number; wrappedSpaceKeyB64?: string; spaceKeyHex?: string;
  members: SharedSpaceMember[]; relayUrl?: string | null; allowPrivateLan?: boolean;
  localAllowlist?: string[]; hostEndpointUrl?: string | null;
}
export interface EvictSharedSpaceMemberInput { pubId: string; reason?: string }
export interface PromoteSharedSpaceHostInput { newHostPubId?: string; reason?: string }
export type SharedSpaceDraftStatus = "private" | "staged" | "published" | "cancelled";
export interface SharedSpacePrivateDraft {
  id: string; sharedSpaceId: string; personalCompartmentId: string; title: string; excerptText: string;
  sourceCompartments: string[]; status: SharedSpaceDraftStatus; effectId: string | null;
  createdAtMs: number; updatedAtMs: number;
}
export interface CreateSharedSpaceModeBDraftInput { title: string; excerptText: string; sourceSpaceId?: string; sourceMemoryIds?: string[] }
export interface PublishSharedSpaceExcerptInput { draftId: string; effectId?: string; humanApproved?: boolean; cancelPreDispatch?: boolean; leaseTtlMs?: number; noteId?: string; baseRevision?: number }
export interface SharedSpaceSyncRecord {
  recordId: string; spaceId: string; compartmentId: string; spaceSeq: number; authorPubId: string;
  kind: "excerpt" | "note_patch" | "memory" | "decision"; title: string; body: string;
  sha256: string; keyEpoch: number; createdAtMs: number;
}
export interface SharedSpaceForgetReceipt {
  spaceId: string; compartmentId: string; localPurgeStatus: "Shredded" | "ShredPending";
  acknowledgedPeerPurges: string[]; pendingOfflinePeers: string[]; evictedWithoutRemoteRecall: string[];
  honestForgetDisclosure: string; tombstonedAtMs: number;
}
export interface SharedSpaceConflictDraftCard {
  noteId: string; spaceId: string; expectedRevision: number; actualRevision: number;
  localProposedMarkdown: string; remoteCurrentMarkdown: string; conflicts: Record<string, unknown>[]; createdAtMs: number;
}
export interface SharedSpaceNoteEditInput { baseRevision: number; blockId?: string; content: string; title?: string }
export interface SharedSpaceSyncPullResponse { pulled: number; ingested: number; errors: string[]; resumeStatus: string; localRecordCount: number }
export type SharedIngestResult =
  | { ok: true; msgType: string; spaceId: string; status: string; recordId?: string; spaceSeq?: number }
  | { ok: false; status: 400 | 403 | 404 | 409; code: string; error: string };
export type SharedSpaceSyncEnvelope = E2eeEnvelopeV1;

// --- Pillar 5: External Audited Memory MCP (`v05-mcp-memory.ts`) ---
export const MCP_MEMORY_SCOPES = ["memory:read", "notes:read", "synthesis:read", "commitments:read", "memory:propose"] as const;
export type McpMemoryScope = (typeof MCP_MEMORY_SCOPES)[number];
export const DEFAULT_MCP_MEMORY_READ_SCOPES: McpMemoryScope[] = ["memory:read", "notes:read", "synthesis:read", "commitments:read"];
export type McpMemoryClientStatus = "active" | "revoked";

export interface McpMemoryClient {
  id: string; name: string; allowedSpaceIds: string[]; scopes: McpMemoryScope[]; allowPropose: boolean;
  redirectUris: string[]; tokenPrefix: string; status: McpMemoryClientStatus;
  createdAtMs: number; revokedAtMs: number | null; lastUsedAtMs: number | null;
}
export interface CreateMcpMemoryClientInput { id?: string; name: string; allowedSpaceIds: string[]; scopes?: McpMemoryScope[]; allowPropose?: boolean; redirectUris?: string[] }
export interface UpdateMcpMemoryClientInput { name?: string; allowedSpaceIds?: string[]; scopes?: McpMemoryScope[]; allowPropose?: boolean; redirectUris?: string[] }
export type ExternalProposalStatus = "pending" | "approved" | "rejected";
export interface MemoryExternalProposal {
  id: string; spaceId: string; compartmentId: string; clientId: string; title: string; content: string;
  evidenceQuote: string; sourceRef: string | null; tags: string[]; layer: "L0" | "L1" | "L2";
  status: ExternalProposalStatus; linkedConflictIds: string[]; approvedMemoryId: string | null;
  createdAtMs: number; resolvedAtMs: number | null; resolvedBy: string | null;
}
export interface ResolveExternalMemoryProposalInput { decision: "approve" | "reject"; reason?: string }
export type MemoryAccessOperation =
  | "assemble_l0" | "assemble_l1" | "open_memory" | "search_memory"
  | "read_evidence" | "list_memory" | "mcp_memory_read" | "mcp_memory_propose";
export interface MemoryAccessLogEntry {
  id: number | string; tsMs?: number; timestampMs?: number; actorId: string;
  operation: MemoryAccessOperation | string; layer: string;
  callerSpaceId: string | null; callerConversationId?: string | null;
  targetMemoryId?: string | null; targetSpaceId: string | null; targetCompartmentId?: string | null;
  crossSpace: boolean; allowed: boolean; resultCount: number;
  clientId?: string | null; toolName?: string | null; queryDigestSha256?: string | null;
  returnedIds?: string[] | null; responseBytes?: number | null; latencyMs?: number | null;
}
