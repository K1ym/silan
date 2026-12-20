/**
 * Pure TypeScript contracts for Silan v0.4 Web Closure & Wave E0 additive endpoints.
 * Mirrors `packages/contracts/src/` and `apps/daemon/src/routes-*.ts` (zero DOM/Node imports).
 */

import type {
  BotCapPreset,
  BotDisclosurePolicy,
  BotHarness,
  DaemonDeliberation,
  DaemonWorkstream,
  EffectStateContract,
  LifecycleState,
  SpeakerAttribution,
} from "../api/silanTypes.ts";

// --- Wave E0 Additive Model Contracts ---
export type ModelApiFormat =
  | "openai-completions"
  | "openai-responses"
  | "anthropic-messages"
  | "google-generative-ai";

export type ThinkingEffort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface FetchUpstreamModelsRequest {
  baseUrl: string;
  apiFormat?: ModelApiFormat;
  secretName?: string;
  apiKey?: string;
  providerId?: string;
}

export interface UpstreamModelDescriptor {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  thinkingEfforts?: ThinkingEffort[];
  ownedBy?: string;
}

export interface FetchUpstreamModelsResponse {
  supported: boolean;
  models: UpstreamModelDescriptor[];
  fetchedAtMs?: number;
  apiFormat?: ModelApiFormat;
  reason?: string;
}

// --- Local Files 2PC & Conflict-Safe Undo (`routes-files.ts`) ---
export interface TrustCellEnvelope {
  maxBytesChanged: number;
  maxFilesPerAction: number;
  maxCostUsdPerOp: number;
  maxOpsPerHour: number;
}

export interface WriteFileBody {
  path: string;
  content: string;
  effectId?: string;
  createParents?: boolean;
  requireApproval?: boolean;
  declaredClass?: "reversible" | "irreversible";
  confirm?: boolean;
  actorScope?: string;
  botId?: string;
  trustEnvelope?: Partial<TrustCellEnvelope>;
  requiredConfirmations?: number;
  sourceWorkstreamId?: string;
  verifyHint?: string | null;
}

export interface WriteFileResponse {
  effectId: string;
  spaceId: string;
  compartmentId: string;
  targetPath: string;
  effectiveClass: "pure_read" | "reversible" | "compensatable" | "irreversible";
  state: EffectStateContract;
  pendingApproval: boolean;
  preHash: string;
  postHash: string;
  preimagePath: string;
  originalExisted: boolean;
  conflictPath?: string;
  outcomeDetail?: string;
  trustCell?: Record<string, unknown>;
}

export interface DispatchFileBody {
  effectId: string;
  content: string;
  sourceWorkstreamId?: string;
  verifyHint?: string | null;
}

export interface UndoFileBody {
  effectId: string;
  undoEffectId?: string;
  confirm?: boolean;
  sourceWorkstreamId?: string;
  verifyHint?: string | null;
}

export interface UndoDispatchBody {
  effectId: string;
  undoEffectId: string;
  sourceWorkstreamId?: string;
  verifyHint?: string | null;
}

export type UndoFileOutcome =
  | {
      status: "Undone";
      effectId: string;
      undoEffectId: string;
      targetPath: string;
      restoredAction: "restored_content" | "deleted_created_file";
      preHash: string;
      postHash: string;
    }
  | {
      status: "PendingApproval";
      effectId: string;
      undoEffectId: string;
      targetPath: string;
      state: EffectStateContract;
      effectiveClass: "pure_read" | "reversible" | "compensatable" | "irreversible";
    }
  | {
      status: "ConflictPreservedUserEdit";
      effectId: string;
      targetPath: string;
      conflictPath: string;
      expectedPostHash: string;
      observedHash: string | null;
      originalExisted: boolean;
    };

// --- Multi-Step Plans (`routes-plans.ts`, `v04-waveD1.ts`) ---
export type PlanRunStatus = "draft" | "running" | "replanning" | "paused_epoch_flip" | "hysteresis_blocked" | "completed" | "abandoned";
export type PlanAssumptionProvenance = "declared" | "observed" | "inferred";
export type PlanAssumptionStatus = "assumed" | "verified" | "falsified" | "superseded";
export type PlanStepActionKind = "inspect" | "compute" | "draft" | "verify" | "external_effect";
export type PlanEffectClass = "pure_read" | "reversible" | "compensatable" | "irreversible";
export type PlanStepStatus = "pending" | "ready" | "running" | "verified" | "invalidated" | "superseded" | "failed" | "skipped";
export type PlanEdgeKind = "causal" | "data";

export interface PlanRun {
  id: string; spaceId: string; compartmentId: string; goal: string; status: PlanRunStatus;
  authorityEpoch: number; runBasisJson: string; mandateIds: string[]; deliberationIds: string[];
  replanCount: number; maxReplans: number; createdAtMs: number; updatedAtMs: number;
}
export interface PlanAssumption {
  id: string; planRunId: string; spaceId: string; compartmentId: string; statement: string;
  provenance: PlanAssumptionProvenance; linkedDeliberationId: string | null; linkedMandateId: string | null;
  status: PlanAssumptionStatus; evidenceDigest: string | null; falsifiedReason: string | null;
  falsifiedByStepId: string | null; updatedAtMs: number;
}
export interface PlanStep {
  id: string; planRunId: string; spaceId: string; compartmentId: string; botId: string | null;
  botCompartmentId: string | null; revision: number; reusedFromStepId: string | null; title: string;
  actionKind: PlanStepActionKind; effectClass: PlanEffectClass; executorBinding?: "deterministic" | BotHarness; status: PlanStepStatus;
  executionCount: number; inputDigest: string | null; outputDigest: string | null;
  outputRef: Record<string, unknown> | null; undoRef: Record<string, unknown> | null;
  kernelEffectId: string | null; authorityEpoch: number; createdAtMs: number; updatedAtMs: number;
}
export interface PlanStepEdge { planRunId: string; fromStepId: string; toStepId: string; edgeKind: PlanEdgeKind }
export interface PlanStepAssumption { planRunId: string; stepId: string; assumptionId: string }
export interface PlanRunBundle {
  run: PlanRun; steps: PlanStep[]; assumptions: PlanAssumption[];
  edges: PlanStepEdge[]; stepAssumptions?: PlanStepAssumption[];
}
export interface CreatePlanRunInput {
  id?: string; goal: string; maxReplans?: number; mandateIds?: string[]; deliberationIds?: string[];
  assumptions?: { id: string; statement: string; provenance?: PlanAssumptionProvenance; linkedDeliberationId?: string; linkedMandateId?: string }[];
  steps: { id: string; title: string; actionKind: PlanStepActionKind; effectClass?: PlanEffectClass; executorBinding?: "deterministic" | BotHarness; botId?: string; assumptionIds?: string[]; kernelEffectId?: string }[];
  edges?: { fromStepId: string; toStepId: string; edgeKind?: PlanEdgeKind }[];
}
export interface DispatchPlanStepInput { kernelEffectId?: string; inputDigest?: string }
export interface VerifyPlanStepInput { outputDigest?: string; outputRef?: Record<string, unknown>; undoRef?: Record<string, unknown>; kernelEffectId?: string }
export interface FalsifyPlanAssumptionInput { reason: string; evidenceDigest?: string; falsifiedByStepId?: string }
export interface ReplanInput {
  replacementSteps: { id: string; replacesStepId?: string; title: string; actionKind: PlanStepActionKind; effectClass?: PlanEffectClass; executorBinding?: "deterministic" | BotHarness; botId?: string; assumptionIds?: string[] }[];
  edges?: { fromStepId: string; toStepId: string; edgeKind?: PlanEdgeKind }[];
  newAssumptions?: { id: string; statement: string; provenance?: PlanAssumptionProvenance; linkedDeliberationId?: string; linkedMandateId?: string }[];
}
export interface RegroundPlanInput { reason?: string; confirmCompensatingAction?: boolean }

// --- Verification Recipes & Built-in Playbooks (`space-capabilities.ts`, `v03-cognition.ts`) ---
export type VerificationRecipeKind = "checklist" | "sandbox_command" | "artifact_schema" | "external_gate";
export interface VerificationRecipe { id: string; label: string; description?: string; kind: VerificationRecipeKind; commandArgv?: string[]; assertions?: string[]; requireHardSandbox?: true; timeoutMs?: number }
export interface ReviewRecipe { id: string; label: string; recipeTag: string; instructionTemplate: string; mask: IsolationMaskConfig; requiredBeforePublish: boolean }
export interface RemoteComputeGate { id: string; label: string; nodeId: string; maxEffectClass: "pure_read" | "reversible"; maxCostUsdPerRun: number; requireOutboundLeakFirewall: boolean }
export interface WorktreeIsolationConfig { enabled: boolean; allowNativeCliWorktreeWrite?: boolean; strategy: "copy_on_write" | "vcs_worktree" | "temp_snapshot"; requireCleanDiffBeforeMerge: boolean; requireOutboundLeakFirewall: boolean }
export interface SpaceCapabilities { verificationRecipes: VerificationRecipe[]; reviewRecipes: ReviewRecipe[]; remoteComputeGates: RemoteComputeGate[]; worktreeIsolation?: WorktreeIsolationConfig; allowedFallbackProviders?: string[] }
export interface StarterSpaceRecipeTemplate { id: string; label: string; audience: string; summary: string; capabilities: SpaceCapabilities }
export interface RunVerificationRecipeBody { checkedAssertions?: string[]; artifactText?: string; worktreeDir?: string; diffText?: string; timeoutMs?: number }
export interface RunVerificationRecipeResponse { spaceId: string; recipeId: string; kind: VerificationRecipeKind; passed: boolean; results?: { assertion: string; passed: boolean }[]; sandbox?: Record<string, unknown>; note?: string }
export type PlaybookStepKind = "ingest" | "extract" | "verify" | "flag" | "draft";
export interface PlaybookStep { id: string; title: string; description: string; kind: PlaybookStepKind; requiredInputs: string[]; replanHint?: string }
export interface PlaybookDefinition { id: string; version: string; name: string; description: string; inputs: { name: string; description: string; required: boolean }[]; steps: PlaybookStep[]; acceptanceChecklist: { id: string; label: string; required: boolean }[]; replanHints: string[] }
export interface RecalcRuleInput { id: string; label: string; operation: "sum" | "diff" | "product" | "ratio" | "equals"; operandKeys: string[]; targetKey?: string; expectedValue?: number; sourceId?: string; toleranceAbs?: number; toleranceRel?: number }
export interface RunDeepReadRecalcBody { sources?: { id: string; name: string; content: string }[]; noteIds?: string[]; filePaths?: string[]; recalcRules?: RecalcRuleInput[]; toleranceAbs?: number; toleranceRel?: number }

// --- Clean-Room Isolated Runs (`routes-isolated.ts`, `v04-waveB-isolated.ts`) ---
export type IsolatedRunStatus = "created" | "running" | "executed" | "revealed" | "shred_pending" | "shredded";
export interface IsolationMaskConfig { maskPaths?: boolean; maskIdentityHeaders?: boolean; stripPatterns?: string[]; sealBeforeReveal?: boolean }
export interface IsolatedArtifactInput { label?: string; path?: string; content?: string }
export interface CreateIsolatedRunInput { spaceId?: string | null; recipeTag?: string; subjectLabel?: string; instruction: string; artifacts: IsolatedArtifactInput[]; mask?: IsolationMaskConfig; retainInputOnReveal?: boolean; retainUntilMs?: number | null }
export interface ExecuteIsolatedRunInput { provider?: string; modelId?: string; maxTokens?: number }
export interface IsolatedRunOutput { summary: string; content: string; verdict: string | null; items: { label: string; severity?: "critical" | "high" | "medium" | "low" | "info"; artifactSlot?: string; detail: string }[] }
export interface IsolatedRunManifest { subjectLabel: string | null; artifacts: { slot: string; originalLabel: string | null; originalPath: string | null }[] }
export interface IsolatedRunMeta {
  id: string; spaceId: string | null; sourceCompartmentId: string | null; isolatedCompartmentId: string; recipeTag: string | null;
  status: IsolatedRunStatus; sealBeforeReveal: boolean; retainInputOnReveal: boolean; retainUntilMs: number | null;
  inputRecordId: string; manifestRecordId: string; outputRecordId: string | null; outputSha256: string | null;
  inputShredded: boolean; manifestShredded: boolean; authorityEpoch: number;
  createdAtMs: number; executedAtMs: number | null; revealedAtMs: number | null; shreddedAtMs: number | null;
}

// --- Multi-Agent Collaborations & Managed Browser (`v04-waveC.ts`, `v04-waveC2.ts`) ---
export type CollaborationRunStatus = "planned" | "running" | "paused_recoverable" | "converged" | "stalled_no_new_evidence" | "budget_exhausted" | "revoked_by_epoch" | "cancelled" | "failed";
export type CollaborationPosition = "propose" | "verify" | "challenge" | "refine" | "synthesize";
export type CollaborationEvidenceKind = "file_diff" | "note_diff" | "file_excerpt" | "browser_capture" | "tool_output" | "falsifiable_counterexample";
export type CollaborationRejectionReason = "missing_external_evidence" | "duplicate_evidence_hash" | "unverifiable_ref";
export type CollaborationEntityKind = "deliberation" | "mandate" | "memory" | "note_block" | "external_artifact";
export interface CollaborationEvidenceItem { id: string; kind: CollaborationEvidenceKind; sourceRef: string; verifiedContentHash: string; summary: string; preSha256?: string; postSha256?: string; fromRevision?: number; toRevision?: number; noteId?: string; blockIds?: string[]; lineStart?: number; lineEnd?: number; entityKind?: CollaborationEntityKind; entityId?: string; quote?: string; connectorId?: string; toolName?: string; statusCode?: number; screenshotSha256?: string; capturedAtMs?: number; artifactRef?: string }
export interface CollaborationEvidenceHint { kind: CollaborationEvidenceKind; sourceRef: string; summary?: string; preContent?: string; fromRevision?: number; toRevision?: number; noteId?: string; sectionId?: string; lineStart?: number; lineEnd?: number; entityKind?: CollaborationEntityKind; entityId?: string; quote?: string; connectorId?: string; toolName?: string; statusCode?: number; outputText?: string; screenshotSha256?: string; capturedAtMs?: number; artifactRef?: string; verifiedContentHash?: string }
export interface CollaborationParticipant { runId: string; botId: string; botCompartmentId: string; roleLabel: string; harness: BotHarness; provider: string; modelId: string; adapterSessionId: string | null; capCeiling: BotCapPreset; disclosureGrant: BotDisclosurePolicy; joinedAtMs: number }
export interface CollaborationRound { id: string; runId: string; roundIndex: number; idempotencyKey: string; botId: string; botCompartmentId: string; speaker: SpeakerAttribution; harness: BotHarness; provider: string; modelId: string; position: CollaborationPosition; summary: string; claims: string[]; evidenceBundle: CollaborationEvidenceItem[]; evidenceDigestSha256: string | null; evidenceAccepted: boolean; rejectionReason: CollaborationRejectionReason | null; costUsd: number; authorityEpoch: number; createdAtMs: number }
export interface CollaborationRun { id: string; spaceId: string; compartmentId: string; goal: string; recipeTag: string | null; status: CollaborationRunStatus; displayStatus: string; initiatorActor: string; authorityEpochStart: number; authorityEpochLatest: number; requireHeterogeneous: boolean; allowHomogeneousOverride: boolean; maxRounds: number; maxCostUsd: number; spentUsd: number; currentRound: number; consecutiveRejections: number; consensusSummary: string | null; disagreements: { topic: string; positions: string[]; evidenceRefs: string[] }[]; createdAtMs: number; updatedAtMs: number; completedAtMs: number | null }
export interface CollaborationSummary { runId: string; spaceId: string; goal: string; recipeTag: string | null; status: CollaborationRunStatus; displayStatus: string; currentRound: number; maxRounds: number; spentUsd: number; maxCostUsd: number; allowHomogeneousOverride: boolean; acceptedEvidenceCount: number; verifiedDiffs: string[]; consensusSummary: string | null; openDisagreements: { topic: string; positions: string[]; evidenceRefs: string[] }[]; nextHumanDecision: string | null }
export interface CollaborationCreateBody { id?: string; goal: string; recipeTag?: string; participants: { botId: string; roleLabel?: string; harness?: BotHarness; provider?: string; modelId?: string }[]; requireHeterogeneous?: boolean; allowHomogeneousOverride?: boolean; maxRounds?: number; maxCostUsd?: number; autoStart?: boolean }
export interface CollaborationStepBody { position?: CollaborationPosition; botId?: string; promptOverride?: string; synthesize?: boolean; evidenceHints?: CollaborationEvidenceHint[] }
export interface CollaborationListItem { run: CollaborationRun; participants: CollaborationParticipant[]; summary: CollaborationSummary }

export type BrowserActionKind = "navigate" | "snapshot" | "screenshot" | "scroll" | "wait_for" | "get_text" | "list_tabs" | "close_tab" | "click" | "fill" | "type" | "select_option" | "hover" | "press_key" | "file_upload";
export interface DomWitness { canonicalUrl: string; ariaRole: string; accessibleName: string; locatorSignature: string; formAction: string; formMethod: string; maskedFields: { key: string; value: string; sensitiveMasked: boolean }[]; controlCropSha256: string; topHitSignature: string; domWitnessSha256: string }
export interface BrowserSessionCreateBody { localAllowlist?: string[]; viewport?: { width?: number; height?: number }; botId?: string }
export interface BrowserActionBody { sessionId: string; action: BrowserActionKind; url?: string; selector?: string; ref?: string; elementLabel?: string; text?: string; secretRef?: string; key?: string; values?: string[]; paths?: string[]; submit?: boolean; deltaY?: number; waitMs?: number; waitText?: string; fullPage?: boolean; botId?: string; capCeiling?: BotCapPreset }
export interface BrowserDispatchBody { effectId: string; sessionId: string }

// --- Governance, Security, Trust Cells, Drift & Backup Restore ---
export interface ScanSecretInput { text: string; spaceId?: string | null }
export type SecretFindingKind = "github_pat_classic" | "github_pat_fine_grained" | "openai_api_key" | "anthropic_api_key" | "aws_access_key_id" | "google_api_key" | "slack_token" | "stripe_live_key" | "pem_private_key" | "credentialed_url" | "known_vault_secret";
export interface SecretScanFinding { kind: SecretFindingKind; start: number; end: number; maskedPreview: string; secretName?: string }
export interface ScanSecretResponse { clean: boolean; findings: SecretScanFinding[] }
export interface OutboundLeakFinding { ruleId: string; kind: string; view: "raw" | "normalized" | "percent_decoded" | "base64_decoded" | "hex_decoded"; confidence: "high" | "medium"; maskedPreview: string; secretName?: string; entropy?: number }
export interface OutboundLeakVerdict { action: "allow" | "redact" | "block"; findings: OutboundLeakFinding[]; scrubbedText: string }
export interface ScrubAccidentInput { spaceId: string; literalText: string; detectedKinds?: string[] }
export interface ScrubAccidentResult { scrubbedCountByStore: Record<string, number>; fingerprintSha256: string; detectedKinds: string[]; rotationWarning: string }

export type TrustCellState = "learning" | "amortized" | "revoked" | "frozen_by_user";
export type TrustCellEventKind = "human_confirm" | "human_reject" | "human_undo" | "auto_exec" | "drift_revoked" | "epoch_revoked" | "mandate_flip_revoked" | "ttl_expired" | "user_freeze" | "user_unfreeze";
export interface CapabilityCell { id: string; spaceId: string; compartmentId: string; actorScope: string; botId: string | null; botCompartmentId: string | null; actionClass: string; targetScope: string; effectClass: "pure_read" | "reversible"; state: TrustCellState; consecutiveConfirmations: number; requiredConfirmations: number; totalOverturns: number; envelope: TrustCellEnvelope; opsInWindow: number; windowStartMs: number; authorityEpoch: number; mandateFingerprint: string; grantedAtMs: number | null; expiresAtMs: number | null; lastUsedAtMs: number | null; revokedReason: string | null; createdAtMs: number; updatedAtMs: number }
export interface CapabilityCellEvent { id: string; cellId: string; spaceId: string; compartmentId: string; eventKind: TrustCellEventKind; observedMetrics: { bytesChanged: number; filesCount: number; costUsd: number; opsInWindow: number }; authorityEpoch: number; createdAtMs: number }
export interface FreezeTrustCellBody { unfreeze?: boolean }
export interface RevokeTrustCellBody { reason?: string }

export type MandateStatus = "active" | "flipped" | "superseded" | "revoked";
export interface DaemonMandate { id: string; spaceId: string; title: string; statement: string; constraints: string[]; status: MandateStatus; authorityEpoch: number; deliberationId?: string; flippedReason?: string; flippedAtMs?: number; createdAtMs: number; updatedAtMs: number }
export interface CreateMandateInput { id?: string; spaceId: string; title: string; statement: string; constraints?: string[]; deliberationId?: string }
export interface FlipMandateInput { reason: string; replacementStatement?: string }
export interface FlipDeliberationInput { flipConditionId: string; triggerEvidence: string; flipLinkedMandate?: boolean }
export interface FlipDeliberationResponse { deliberation: DaemonDeliberation; flippedMandate?: DaemonMandate | null; previousEpoch: number; authorityEpoch: number }

export interface ContractDiffstat { kind: "exact" | "net_delta_only" | "created" | "deleted"; addedLines: number | null; removedLines: number | null; netLineDelta: number | null; diffstatUnavailable: boolean }
export interface ContractDriftAlert { spaceId: string; mountId: string; relPath: string; prevSha256: string | null; nextSha256: string | null; diffstat: ContractDiffstat; sourceWorkstreamId: string | null; affectedWorkstreamIds: string[]; affectedBotIds: string[]; eventCursor: number; generation: number; verifyHint: string | null; detectedAtMs: number }
export interface ScanContractsInput { maxDepth?: number; maxEntries?: number; maxTotalBytes?: number; maxDurationMs?: number; seedBaseline?: boolean; verifyHint?: string | null; sourceWorkstreamId?: string }
export interface ScanContractsResult { spaceId: string; scannedFiles: number; matchedContracts: number; seededCount: number; driftEvents: ContractDriftAlert[]; partialScan: boolean; partialReason: string | null; skippedCount: number; durationMs: number }
export interface AckWorkstreamInput { generation: number; cursor: number }
export interface AckWorkstreamResponse { workstream: DaemonWorkstream; ackedCursor: number }
export interface BackupRestoreBody { archivePath: string; targetDir: string; passphrase: string }
export interface BackupRestoreResult { targetDir: string; formatVersion: 1; restoredEntries: number; verifiedChecksums: number; sqliteIntegrityChecked: number; kernelChainValid: boolean | null; kernelChainCount: number | null; includesSecrets: boolean; secretWarning?: string }

// --- Connectors, MCP & Execution Nodes (`v04-waveD2.ts`, `v04-waveC2.ts`) ---
export type ConnectorKind = "email_imap_smtp" | "calendar_caldav";
export type ConnectorAuthMode = "oauth_pkce" | "app_password";
export type ConnectorAccountStatus = "active" | "paused" | "reauth_required" | "revoked";
export type ConnectorDraftKind = "email_send" | "calendar_create" | "calendar_update" | "calendar_delete";
export type ConnectorDraftStatus = "draft" | "prepared" | "dispatched" | "cancelled" | "failed";
export interface ConnectorAccountConfig { imapHost?: string; imapPort?: number; imapSecure?: boolean; smtpHost?: string; smtpPort?: number; smtpSecure?: boolean; mailbox?: string; caldavServerUrl?: string; calendarUrl?: string; username?: string; oauth?: { issuerUrl: string; authorizationEndpoint?: string; tokenEndpoint?: string; clientId: string; scopes?: string[]; redirectUri?: string; tokenEndpointAuthMethod?: "none" | "client_secret_basic" | "client_secret_post" }; localAllowlist?: string[]; tlsRejectUnauthorized?: boolean }
export interface ConnectorAccount { id: string; spaceId: string; compartmentId: string; kind: ConnectorKind; label: string; accountAddress: string; config: ConnectorAccountConfig; authMode: ConnectorAuthMode; allowPrivateLan: boolean; status: ConnectorAccountStatus; createdAtMs: number; updatedAtMs: number }
export interface CreateConnectorAccountBody { id?: string; spaceId: string; kind: ConnectorKind; label: string; accountAddress: string; config: ConnectorAccountConfig; authMode: ConnectorAuthMode; allowPrivateLan?: boolean; appPassword?: string; oauthClientSecret?: string }
export interface ConnectorOAuthStartBody { redirectUri?: string; scopes?: string[]; localAllowlist?: string[] }
export interface ConnectorOAuthCallbackBody { code: string; state: string; localAllowlist?: string[] }
export interface ConnectorSyncBody { resourceKey?: string; maxItems?: number; windowPastDays?: number; windowFutureDays?: number }
export interface ConnectorItem { id: string; accountId: string; spaceId: string; compartmentId: string; itemKind: "email_message" | "calendar_event"; remoteUid: string; remoteEtag: string | null; summaryText: string; bodyArtifactRel: string | null; occurredAtMs: number; updatedAtMs: number }
export interface ConnectorDraft { id: string; accountId: string; spaceId: string; compartmentId: string; draftKind: ConnectorDraftKind; status: ConnectorDraftStatus; targetEtag: string | null; payloadSha256: string; envelopeRelPath: string; kernelEffectId: string | null; authorityEpoch: number; createdAtMs: number; updatedAtMs: number }
export interface EmailDraftPayload { from?: string; to: string[]; cc?: string[]; bcc?: string[]; subject: string; text?: string; html?: string; attachments?: { filename: string; content: string; encoding?: "utf8" | "base64"; contentType?: string }[] }
export interface CalendarDraftPayload { calendarUrl?: string; objectUrl?: string; uid?: string; filename?: string; summary?: string; description?: string; location?: string; startIso?: string; endIso?: string; targetEtag?: string }
export interface StageConnectorDraftBody { draftId?: string; draftKind: ConnectorDraftKind; email?: EmailDraftPayload; calendar?: CalendarDraftPayload }
export interface DispatchConnectorDraftBody { draftId: string; effectId: string }

export type McpTransport = "stdio" | "streamable_http";
export type McpTrustTier = "builtin_verified" | "third_party";
export type McpToolPolicy = "read_only" | "confirm_writes" | "allowlist";
export interface McpOAuthMetadata { clientId?: string; scopes?: string[]; redirectUri?: string; authorizationServerUrl?: string; resourceMetadataUrl?: string; tokenEndpointAuthMethod?: "none" | "client_secret_basic" | "client_secret_post" }
export interface McpConnectorConfig { id: string; registryServerName: string | null; label: string; description: string | null; transport: McpTransport; command: string | null; args: string[]; endpointUrl: string | null; oauthConfig: McpOAuthMetadata | null; envSecretRefs: Record<string, string>; allowedSpaceIds: string[]; trustTier: McpTrustTier; toolPolicy: McpToolPolicy; allowedTools: string[]; lifecycleState: "active" | "paused" | "archived"; createdAtMs: number; updatedAtMs: number }
export interface CreateMcpConnectorBody { id: string; registryServerName?: string | null; label: string; description?: string | null; transport: McpTransport; command?: string | null; args?: string[]; endpointUrl?: string | null; oauthConfig?: McpOAuthMetadata | null; envSecretRefs?: Record<string, string>; allowedSpaceIds?: string[]; trustTier?: McpTrustTier; toolPolicy?: McpToolPolicy; allowedTools?: string[] }
export interface UpdateMcpConnectorBody { label?: string; description?: string | null; command?: string | null; args?: string[]; endpointUrl?: string | null; oauthConfig?: McpOAuthMetadata | null; envSecretRefs?: Record<string, string>; allowedSpaceIds?: string[]; trustTier?: McpTrustTier; toolPolicy?: McpToolPolicy; allowedTools?: string[]; lifecycleState?: "active" | "paused" | "archived" }
export interface McpCatalogEntry { name: string; suggestedId: string; title: string; description: string; version: string; category: string; transport: McpTransport; trustTier: McpTrustTier; requiresOAuth: boolean; suggestedToolPolicy: McpToolPolicy; remotes: { type: string; url: string }[]; packages: { registryType: string; identifier: string; transportType: string }[]; source: "offline_curated" | "remote_registry" }
export interface McpConnectBody { spaceId: string; localAllowlist?: string[] }
export interface McpOAuthStartBody { spaceId: string; redirectUri?: string; scope?: string; localAllowlist?: string[] }
export interface McpOAuthCallbackBody { spaceId: string; code: string; state: string; localAllowlist?: string[] }
export interface McpInvokeBody { toolName: string; arguments?: Record<string, unknown>; botId?: string; capCeiling?: BotCapPreset }
export interface McpDispatchBody { effectId: string; arguments?: Record<string, unknown> }
export interface McpToolDescriptor { name: string; description?: string; inputSchema?: Record<string, unknown> }

export type NodeTransportMode = "direct_private" | "standby_relay";
export type ExecutionNodeStatus = "active" | "offline" | "revoked";
export type NodeLeaseStatus = "leased" | "running" | "completed" | "fenced_revoked" | "expired" | "failed";
export type E2eeMsgType = "TASK_DISPATCH" | "TASK_CHUNK" | "TASK_RESULT" | "HEARTBEAT" | "RESUME" | "REVOKE_LEASE" | "SPACE_SYNC_DELTA" | "SPACE_SYNC_ACK" | "SPACE_KEY_ROTATE" | "SPACE_TOMBSTONE" | "SPACE_MEMBER_UPDATE";
export interface NodeCapCeiling { maxEffectClass?: "pure_read" | "reversible"; maxCostUsdPerTask?: number; maxRuntimeMs?: number }
export interface NodePublicIdentity { pubId: string; ed25519PubB64: string; x25519PubB64: string }
export interface ExecutionNode { id: string; name: string; ed25519PubB64: string; x25519PubB64: string; transportMode: NodeTransportMode; endpointUrl: string | null; relayUrl: string | null; allowedSpaceIds: string[]; allowPrivateLan: boolean; localAllowlist: string[]; capCeiling: Required<NodeCapCeiling>; status: ExecutionNodeStatus; lastHeartbeatMs: number | null; lastSeenEpoch: number; createdAtMs: number; updatedAtMs: number }
export interface NodePairTokenBody { allowedSpaceIds: string[]; capCeiling?: NodeCapCeiling; ttlSeconds?: number; allowPrivateLan?: boolean; localAllowlist?: string[] }
export interface NodePairTokenResponse { pairToken: string; expiresAtMs: number; primaryIdentity: NodePublicIdentity; [key: string]: unknown }
export interface NodePairBody { pairToken: string; nodeId?: string; name: string; ed25519PubB64: string; x25519PubB64: string; transportMode?: NodeTransportMode; endpointUrl?: string | null; relayUrl?: string | null }
export interface NodeTaskLease { leaseId: string; nodeId: string; spaceId: string; compartmentId: string; fencingToken: number; authorityEpoch: number; status: NodeLeaseStatus; leaseExpiresAtMs: number; lastCursorSeq: number; resultDigestSha256: string | null; artifactRelPath: string | null; createdAtMs: number; updatedAtMs: number; result?: unknown }
export interface NodeDispatchTaskBody { nodeId: string; taskKind?: string; effectClass?: PlanEffectClass; payload?: Record<string, unknown>; leaseTtlMs?: number; reassignLeaseId?: string }
export interface E2eeEnvelopeV1 { version: 1; envelopeId: string; senderPubId: string; recipientPubId: string; msgType: E2eeMsgType; leaseId: string | null; fencingToken: number; authorityEpoch: number; seqNo: number; expiresAtMs: number; ephemeralPubB64: string; nonceB64: string; ciphertextB64: string; signatureB64: string }
export interface SubmitNodeEnvelopeBody { envelope: E2eeEnvelopeV1 }
export interface RelayStatusResponse { ok: boolean; activeRelaySubscriptions: string[]; connectedDirectNodes: string[]; primaryPubId: string; lifecycleState?: LifecycleState }
