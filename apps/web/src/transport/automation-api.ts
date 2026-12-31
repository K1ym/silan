import type {
  AckWorkstreamInput, BackgroundCognitionBudgetPolicy, CanvasDocument,
  CollaborationParticipant, CollaborationRun, CollaborationSummary,
  ContractDriftAlert, CreatePlanRunInput, CreatePlaybookV2Input,
  FederationIdentityCard, FederationPeer, IncomingClaim, IncomingClaimDecision,
  IncomingClaimStatus, NoteDocument, PlanAssumption, PlanRun, PlanStep,
  PlanStepAssumption, PlanStepEdge, PlaybookDefinitionV2, PlaybookEvolutionProposal,
  PlaybookPatchOp, PlaybookRunV2, ProactiveTriggerConfig, ProactiveTriggerRunRecord,
  RegisterFederationPeerRequestInput, ReplanInput, RunPlaybookV2Input,
  ScanContractsInput, ScanContractsResult, SeamsActiveRevision,
  SeamsAgingPolicy, SeamsAtomicTargetPatch, SeamsConflictReport,
  SeamsEvolutionProposal, SeamsFailureAttributionInput, SeamsProposerResult,
  SeamsReplayTaskSpec, SeamsRevisionHealthVerdict, SeamsRevisionTelemetry,
  SeamsScopeProbeResult, SeamsTargetControlState, SeamsThreeTaskReplayReport,
  Space, SpaceCapabilities, SpaceRecipePackage,
  UpdateProactiveTriggerConfigBody, WorkstreamBinding,
} from "@silan/contracts";
import { SilanApiError, buildQueryString, clampInt, fetchJson } from "./http.ts";

const enc = (segment: string): string => encodeURIComponent(segment);
const hasKey = (value: unknown, key: string): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value) && key in value);

// ── 1. Playbook V2 ──

export interface PlaybookVersionInfoView {
  readonly id: string; readonly slug: string; readonly version: number;
  readonly status: PlaybookDefinitionV2["status"]; readonly name: string; readonly isActive: boolean;
  readonly createdAtMs: number; readonly updatedAtMs: number; readonly playbook: PlaybookDefinitionV2;
}

export interface PlaybookVersionsResponse {
  readonly slug: string; readonly activeVersion: number; readonly versions: PlaybookVersionInfoView[];
}

export interface PlaybookRollbackResponse {
  readonly slug: string; readonly previousVersion: number; readonly activeVersion: number;
  readonly playbook: PlaybookDefinitionV2; readonly versions: PlaybookVersionInfoView[];
}

export interface PlaybookShadowGateReportView {
  readonly passed: boolean; readonly structuralValid: boolean; readonly behavioralVerified: boolean;
  readonly verificationStatus: string; readonly evidenceLine: string;
  readonly observedBaselineInterventions?: number; readonly observedCandidateInterventions?: number | null;
  readonly pairedMetrics?: {
    readonly totalCases?: number; readonly fixes?: number; readonly breaks?: number;
    readonly negativeFlipRate?: number; readonly netGain?: number;
  };
  readonly overfitViolations?: ReadonlyArray<{ readonly category: string; readonly code: string; readonly message: string }>;
  readonly shadowAuditExecuted?: boolean; readonly shadowRecordId?: string | null; readonly evaluatedAtMs?: number;
}

export interface ListPlaybooksV2Response {
  readonly playbooks: PlaybookDefinitionV2[];
  readonly upcastedBuiltin?: PlaybookDefinitionV2[];
}

export interface PlaybookV2DetailResponse {
  readonly playbook: PlaybookDefinitionV2; readonly runs: PlaybookRunV2[]; readonly proposals: PlaybookEvolutionProposal[];
}

export interface ListPlaybookV2RunsResponse {
  readonly playbookId: string; readonly slug: string; readonly runs: PlaybookRunV2[];
}

export interface ProposePlaybookEvolutionInput {
  readonly maxRunsToAnalyze?: number; readonly contributorBotIds?: readonly string[];
  readonly candidatePatchOps?: readonly (PlaybookPatchOp | Record<string, unknown>)[];
  readonly evidenceTelemetryIds?: readonly string[]; readonly rationale?: string;
}

export interface ProposePlaybookEvolutionResponse {
  readonly proposal: PlaybookEvolutionProposal | null;
  readonly shadowGate: PlaybookShadowGateReportView | null;
  readonly reason?: string; readonly error?: string;
}

export interface ResolvePlaybookProposalResponse {
  readonly proposal: PlaybookEvolutionProposal; readonly publishedPlaybook?: PlaybookDefinitionV2;
}

export function listPlaybooksV2(
  spaceId: string,
  opts?: { readonly allVersions?: boolean; readonly includeUpcastV1?: boolean },
): Promise<ListPlaybooksV2Response> {
  const qs = buildQueryString({
    allVersions: opts?.allVersions ? "true" : undefined,
    includeUpcastV1: opts?.includeUpcastV1 ? "true" : undefined,
  });
  return fetchJson<ListPlaybooksV2Response>(`/api/spaces/${enc(spaceId)}/playbooks/v2${qs}`);
}

export function getPlaybookV2Detail(spaceId: string, idOrSlug: string): Promise<PlaybookV2DetailResponse> {
  return fetchJson<PlaybookV2DetailResponse>(`/api/spaces/${enc(spaceId)}/playbooks/v2/${enc(idOrSlug)}`);
}

export function createPlaybookV2(
  spaceId: string,
  input: CreatePlaybookV2Input,
): Promise<{ playbook: PlaybookDefinitionV2 }> {
  return fetchJson<{ playbook: PlaybookDefinitionV2 }>(`/api/spaces/${enc(spaceId)}/playbooks/v2`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function listPlaybookV2Versions(spaceId: string, slugOrId: string): Promise<PlaybookVersionsResponse> {
  return fetchJson<PlaybookVersionsResponse>(`/api/spaces/${enc(spaceId)}/playbooks/v2/${enc(slugOrId)}/versions`);
}

export function rollbackPlaybookV2(
  spaceId: string,
  slugOrId: string,
  input?: { readonly targetVersion?: number },
): Promise<PlaybookRollbackResponse> {
  return fetchJson<PlaybookRollbackResponse>(`/api/spaces/${enc(spaceId)}/playbooks/v2/${enc(slugOrId)}/rollback`, {
    method: "POST",
    body: JSON.stringify(input ?? {}),
  });
}

export function listPlaybookV2Runs(spaceId: string, idOrSlug: string, limit = 30): Promise<ListPlaybookV2RunsResponse> {
  const qs = buildQueryString({ limit: clampInt(limit, 1, 200) });
  return fetchJson<ListPlaybookV2RunsResponse>(`/api/spaces/${enc(spaceId)}/playbooks/v2/${enc(idOrSlug)}/runs${qs}`);
}

export function runPlaybookV2(
  spaceId: string,
  idOrSlug: string,
  input?: Partial<RunPlaybookV2Input>,
): Promise<{ run: PlaybookRunV2; planRun?: PlanRunBundleView }> {
  return fetchJson<{ run: PlaybookRunV2; planRun?: PlanRunBundleView }>(
    `/api/spaces/${enc(spaceId)}/playbooks/v2/${enc(idOrSlug)}/run`,
    { method: "POST", body: JSON.stringify(input ?? {}) },
  );
}

export function signoffPlaybookV2Run(
  spaceId: string,
  idOrSlug: string,
  runId: string,
  approvedPredicateIds: readonly string[],
): Promise<{ run: PlaybookRunV2 }> {
  return fetchJson<{ run: PlaybookRunV2 }>(
    `/api/spaces/${enc(spaceId)}/playbooks/v2/${enc(idOrSlug)}/runs/${enc(runId)}/signoff`,
    { method: "POST", body: JSON.stringify({ approvedPredicateIds }) },
  );
}

export async function proposePlaybookV2Evolution(
  spaceId: string,
  idOrSlug: string,
  input?: ProposePlaybookEvolutionInput,
): Promise<ProposePlaybookEvolutionResponse> {
  try {
    return await fetchJson<ProposePlaybookEvolutionResponse>(
      `/api/spaces/${enc(spaceId)}/playbooks/v2/${enc(idOrSlug)}/propose-evolution`,
      { method: "POST", body: JSON.stringify(input ?? {}) },
    );
  } catch (err) {
    if (err instanceof SilanApiError && err.status === 422 && hasKey(err.body, "shadowGate")) {
      return err.body as unknown as ProposePlaybookEvolutionResponse;
    }
    throw err;
  }
}

export function resolvePlaybookV2Proposal(
  spaceId: string,
  idOrSlug: string,
  proposalId: string,
  decision: "approve" | "reject",
): Promise<ResolvePlaybookProposalResponse> {
  return fetchJson<ResolvePlaybookProposalResponse>(
    `/api/spaces/${enc(spaceId)}/playbooks/v2/${enc(idOrSlug)}/proposals/${enc(proposalId)}/resolve`,
    { method: "POST", body: JSON.stringify({ decision }) },
  );
}

// ── 2. Portable Space Recipes & Starter Templates ──

export interface ExportSpaceRecipeResponse {
  readonly recipe: SpaceRecipePackage;
  readonly audit: { readonly scannedByOutboundLeakFirewall: true; readonly strippedHostPathsCount: number; readonly excludedPrivateData: true };
}

export interface ImportSpaceRecipeRequest {
  readonly recipe: SpaceRecipePackage; readonly spaceId?: string;
  readonly spaceName?: string; readonly targetSpaceId?: string;
}

export interface ImportSpaceRecipeResponse {
  readonly space: Space; readonly importedPlaybooks: PlaybookDefinitionV2[];
  readonly importedCanvases: CanvasDocument[]; readonly importedSurfaceCount: number;
  readonly proactiveTriggers: ProactiveTriggerConfig;
  readonly safetyPosture: {
    readonly externalConnectorsEnabled: false; readonly proactiveTriggersEnabled: false;
    readonly mountedFoldersCount: 0; readonly importedCredentialsCount: 0; readonly importedMemoriesCount: 0;
  };
  readonly reviewChecklist: string[];
}

export interface SpaceRecipeTemplateView {
  readonly id: string; readonly label: string; readonly audience: string;
  readonly summary: string; readonly capabilities: SpaceCapabilities;
}

export function exportSpaceRecipe(spaceId: string): Promise<ExportSpaceRecipeResponse> {
  return fetchJson<ExportSpaceRecipeResponse>(`/api/spaces/${enc(spaceId)}/recipe/export`);
}

export function importSpaceRecipe(input: ImportSpaceRecipeRequest | SpaceRecipePackage): Promise<ImportSpaceRecipeResponse> {
  return fetchJson<ImportSpaceRecipeResponse>("/api/spaces/recipes/import", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function listRecipeTemplates(): Promise<{ templates: SpaceRecipeTemplateView[] }> {
  return fetchJson<{ templates: SpaceRecipeTemplateView[] }>("/api/recipes/templates");
}

// ── 3. P2 CLS-RSI & SEAMS Soft-Framework Evolution ──

export interface SeamsStateResponse {
  readonly spaceId: string; readonly activeRevisions: SeamsActiveRevision[];
  readonly targetStates: SeamsTargetControlState[]; readonly proposals: SeamsEvolutionProposal[];
}

export interface ProbeSeamsScopeInput {
  readonly attribution: SeamsFailureAttributionInput; readonly stagnationUnfreezeThreshold?: number;
}

export interface CreateSeamsProposalInput {
  readonly probeId?: string; readonly originTaskIds: readonly string[];
  readonly patches: readonly SeamsAtomicTargetPatch[];
  readonly supersedesTargetIds?: readonly string[]; readonly rationale: string;
  readonly contributorBotIds?: readonly string[]; readonly supportingMemoryIds?: readonly string[];
  readonly maxActiveCharsCeiling?: number;
}

export interface CreateSeamsProposalResponse {
  readonly proposal: SeamsEvolutionProposal;
  readonly conflictReport?: SeamsConflictReport;
  readonly issues: ReadonlyArray<{ readonly index: number; readonly code: string; readonly message: string }>;
}

export interface SeamsDraftTrajectoryInput {
  readonly originTaskIds: readonly string[]; readonly failedPrompt: string;
  readonly failedDraftExcerpt?: string; readonly observedToolCalls?: readonly string[];
  readonly userCorrection: string; readonly adjacentSafetyHint?: string;
  readonly contributorBotIds?: readonly string[]; readonly supportingMemoryIds?: readonly string[];
}

export interface DraftSeamsProposalInput {
  readonly probeId: string; readonly trajectory: SeamsDraftTrajectoryInput;
  readonly provider?: string; readonly modelId?: string;
  readonly preferredProvider?: string; readonly preferredModelId?: string;
  readonly autoSubmit?: boolean; readonly timeoutMs?: number;
  readonly maxActiveCharsCeiling?: number;
}

export interface SeamsGovernanceBudgetView {
  readonly totalActiveChars: number; readonly estimatedActiveTokens: number;
  readonly maxActiveCharsCeiling: number; readonly utilizationRatio: number;
}

export interface SeamsGovernanceReportResponse {
  readonly spaceId: string; readonly evaluatedAtMs: number;
  readonly budget: SeamsGovernanceBudgetView; readonly conflictMatrix: SeamsConflictReport;
  readonly activeRevisions: SeamsActiveRevision[]; readonly retiredRevisions: SeamsActiveRevision[];
  readonly telemetry: SeamsRevisionTelemetry[]; readonly healthVerdicts: SeamsRevisionHealthVerdict[];
}

export interface PinSeamsRevisionInput {
  readonly pinned: boolean; readonly revision?: number;
}

export interface PinSeamsRevisionResponse {
  readonly targetId: string; readonly revision: number;
  readonly pinnedByHuman: boolean; readonly telemetry: SeamsRevisionTelemetry;
}

export interface ReconcileSeamsAgingInput {
  readonly dryRun?: boolean; readonly policy?: Partial<SeamsAgingPolicy>;
}

export interface ReconcileSeamsAgingResponse {
  readonly dryRun: boolean; readonly evaluatedAtMs: number;
  readonly verdicts: SeamsRevisionHealthVerdict[];
  readonly retiredRevisions: SeamsActiveRevision[];
  readonly unlockedStates: SeamsTargetControlState[];
}

export interface RestoreRetiredSeamsRevisionInput {
  readonly revision?: number; readonly resetOverrideCounters?: boolean;
  readonly maxActiveCharsCeiling?: number;
}

export interface RestoreRetiredSeamsRevisionResponse {
  readonly revision: SeamsActiveRevision; readonly targetState: SeamsTargetControlState;
  readonly telemetry: SeamsRevisionTelemetry; readonly conflictReport: SeamsConflictReport;
}

export interface RunSeamsReplayInput {
  readonly tasks: readonly SeamsReplayTaskSpec[]; readonly provider?: string;
  readonly modelId?: string; readonly maxCostUsd?: number | null; readonly cooldownMs?: number;
}

export interface RunSeamsReplayResponse {
  readonly proposal: SeamsEvolutionProposal; readonly replayReport: SeamsThreeTaskReplayReport;
  readonly updatedTargetStates: SeamsTargetControlState[]; readonly error?: string;
}

export interface PromoteSeamsProposalResponse {
  readonly proposal: SeamsEvolutionProposal; readonly revisions: SeamsActiveRevision[];
  readonly frozenStates: SeamsTargetControlState[];
}

export interface VerifySeamsModelSwitchInput {
  readonly provider: string; readonly modelId: string; readonly targetIds?: readonly string[];
  readonly tasks: readonly SeamsReplayTaskSpec[]; readonly maxCostUsd?: number | null; readonly cooldownMs?: number;
}

export interface SeamsRollbackEntry {
  readonly targetId: string; readonly fromRevision: number; readonly toRevision: number;
}

export interface VerifySeamsModelSwitchResponse {
  readonly compatible: boolean; readonly verifiedTargetIds: string[];
  readonly rolledBackTargets: SeamsRollbackEntry[]; readonly replayReport: SeamsThreeTaskReplayReport | null;
}

export interface RollbackSeamsTargetInput {
  readonly targetId: string; readonly targetRevision?: number;
  readonly enterCooldownMs?: number; readonly reason?: string;
}

export interface RollbackSeamsTargetResponse {
  readonly previousRevision: number; readonly activeRevision: number;
  readonly restored: SeamsActiveRevision | null; readonly targetState: SeamsTargetControlState;
}

export interface ReconcileSeamsCorrectionInput {
  readonly targetIds: readonly string[]; readonly restoreToBaseline?: boolean; readonly keepCurrentActive?: boolean;
}

export function getSeamsState(spaceId: string): Promise<SeamsStateResponse> {
  return fetchJson<SeamsStateResponse>(`/api/spaces/${enc(spaceId)}/seams/state`);
}

export function probeSeamsScope(spaceId: string, input: ProbeSeamsScopeInput): Promise<{ probe: SeamsScopeProbeResult }> {
  return fetchJson<{ probe: SeamsScopeProbeResult }>(`/api/spaces/${enc(spaceId)}/seams/probe`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function createSeamsProposal(spaceId: string, input: CreateSeamsProposalInput): Promise<CreateSeamsProposalResponse> {
  return fetchJson<CreateSeamsProposalResponse>(`/api/spaces/${enc(spaceId)}/seams/proposals`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function draftSeamsProposal(spaceId: string, input: DraftSeamsProposalInput): Promise<SeamsProposerResult> {
  return fetchJson<SeamsProposerResult>(`/api/spaces/${enc(spaceId)}/seams/draft-proposal`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function getSeamsGovernance(
  spaceId: string,
  opts?: { readonly maxActiveCharsCeiling?: number },
): Promise<SeamsGovernanceReportResponse> {
  const qs = buildQueryString({
    maxActiveCharsCeiling:
      opts?.maxActiveCharsCeiling !== undefined ? clampInt(opts.maxActiveCharsCeiling, 64, 64_000) : undefined,
  });
  return fetchJson<SeamsGovernanceReportResponse>(`/api/spaces/${enc(spaceId)}/seams/governance${qs}`);
}

export function pinSeamsRevision(
  spaceId: string,
  targetId: string,
  input: PinSeamsRevisionInput,
): Promise<PinSeamsRevisionResponse> {
  return fetchJson<PinSeamsRevisionResponse>(
    `/api/spaces/${enc(spaceId)}/seams/revisions/${enc(targetId)}/pin`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export function reconcileSeamsAging(
  spaceId: string,
  input?: ReconcileSeamsAgingInput,
): Promise<ReconcileSeamsAgingResponse> {
  return fetchJson<ReconcileSeamsAgingResponse>(`/api/spaces/${enc(spaceId)}/seams/reconcile-aging`, {
    method: "POST",
    body: JSON.stringify(input ?? {}),
  });
}

export function restoreRetiredSeamsRevision(
  spaceId: string,
  targetId: string,
  input?: RestoreRetiredSeamsRevisionInput,
): Promise<RestoreRetiredSeamsRevisionResponse> {
  return fetchJson<RestoreRetiredSeamsRevisionResponse>(
    `/api/spaces/${enc(spaceId)}/seams/revisions/${enc(targetId)}/restore-retired`,
    { method: "POST", body: JSON.stringify(input ?? {}) },
  );
}

export async function runSeamsProposalReplay(
  spaceId: string,
  proposalId: string,
  input: RunSeamsReplayInput,
): Promise<RunSeamsReplayResponse> {
  try {
    return await fetchJson<RunSeamsReplayResponse>(
      `/api/spaces/${enc(spaceId)}/seams/proposals/${enc(proposalId)}/replay`,
      { method: "POST", body: JSON.stringify(input) },
    );
  } catch (err) {
    if (err instanceof SilanApiError && err.status === 422 && hasKey(err.body, "replayReport")) {
      return err.body as unknown as RunSeamsReplayResponse;
    }
    throw err;
  }
}

export function promoteSeamsProposal(spaceId: string, proposalId: string): Promise<PromoteSeamsProposalResponse> {
  return fetchJson<PromoteSeamsProposalResponse>(
    `/api/spaces/${enc(spaceId)}/seams/proposals/${enc(proposalId)}/promote`,
    { method: "POST" },
  );
}

export function verifySeamsModelSwitch(
  spaceId: string,
  input: VerifySeamsModelSwitchInput,
): Promise<VerifySeamsModelSwitchResponse> {
  return fetchJson<VerifySeamsModelSwitchResponse>(`/api/spaces/${enc(spaceId)}/seams/verify-model`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function rollbackSeamsTarget(spaceId: string, input: RollbackSeamsTargetInput): Promise<RollbackSeamsTargetResponse> {
  return fetchJson<RollbackSeamsTargetResponse>(`/api/spaces/${enc(spaceId)}/seams/rollback`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function reconcileSeamsCorrection(
  spaceId: string,
  input: ReconcileSeamsCorrectionInput,
): Promise<{ reconciled: SeamsRollbackEntry[] }> {
  return fetchJson<{ reconciled: SeamsRollbackEntry[] }>(
    `/api/spaces/${enc(spaceId)}/seams/reconcile-correction`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

// ── 4. Proactive Triggers (Default OFF per Space) ──

export interface ProactiveTriggersStateResponse {
  readonly spaceId: string; readonly config: ProactiveTriggerConfig;
  readonly budget?: { readonly policy: BackgroundCognitionBudgetPolicy; readonly spend: Record<string, unknown> };
}

export function getProactiveTriggers(spaceId: string): Promise<ProactiveTriggersStateResponse> {
  return fetchJson<ProactiveTriggersStateResponse>(`/api/spaces/${enc(spaceId)}/proactive-triggers`);
}

export function updateProactiveTriggers(
  spaceId: string,
  patch: UpdateProactiveTriggerConfigBody,
): Promise<{ spaceId: string; config: ProactiveTriggerConfig }> {
  return fetchJson<{ spaceId: string; config: ProactiveTriggerConfig }>(
    `/api/spaces/${enc(spaceId)}/proactive-triggers`,
    { method: "PUT", body: JSON.stringify(patch) },
  );
}

export function listProactiveTriggerRuns(
  spaceId: string,
  limit = 50,
): Promise<{ spaceId: string; runs: ProactiveTriggerRunRecord[] }> {
  const qs = buildQueryString({ limit: clampInt(limit, 1, 200) });
  return fetchJson<{ spaceId: string; runs: ProactiveTriggerRunRecord[] }>(
    `/api/spaces/${enc(spaceId)}/proactive-triggers/runs${qs}`,
  );
}

// ── 5. Plans, Collaborations & Workstream Contract Drift ──

export interface PlanRunBundleView {
  readonly run: PlanRun; readonly assumptions: PlanAssumption[]; readonly steps: PlanStep[];
  readonly edges: PlanStepEdge[]; readonly stepAssumptions: PlanStepAssumption[];
}

export interface RegroundPlanInput {
  readonly reason?: string; readonly confirmCompensatingAction?: boolean;
}

export interface RegroundPlanResponse {
  readonly run: PlanRun; readonly tightenedCapId: string; readonly authorityEpoch: number;
}

export interface CollaborationListItemView {
  readonly run: CollaborationRun; readonly participants: CollaborationParticipant[]; readonly summary: CollaborationSummary;
}

export function listSpacePlans(spaceId: string): Promise<{ plans: PlanRun[] }> {
  return fetchJson<{ plans: PlanRun[] }>(`/api/spaces/${enc(spaceId)}/plans`);
}

export function createSpacePlan(spaceId: string, input: CreatePlanRunInput): Promise<PlanRunBundleView> {
  return fetchJson<PlanRunBundleView>(`/api/spaces/${enc(spaceId)}/plans`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function getPlanBundle(runId: string): Promise<PlanRunBundleView> {
  return fetchJson<PlanRunBundleView>(`/api/plans/${enc(runId)}`);
}

export function replanRun(runId: string, input: ReplanInput): Promise<PlanRunBundleView> {
  return fetchJson<PlanRunBundleView>(`/api/plans/${enc(runId)}/replan`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function regroundPlanRun(runId: string, input?: RegroundPlanInput): Promise<RegroundPlanResponse> {
  return fetchJson<RegroundPlanResponse>(`/api/plans/${enc(runId)}/reground`, {
    method: "POST",
    body: JSON.stringify(input ?? {}),
  });
}

export function listSpaceCollaborations(spaceId: string): Promise<{ collaborations: CollaborationListItemView[] }> {
  return fetchJson<{ collaborations: CollaborationListItemView[] }>(`/api/spaces/${enc(spaceId)}/collaborations`);
}

export function resumeCollaboration(runId: string): Promise<{ run: CollaborationRun; summary: CollaborationSummary }> {
  return fetchJson<{ run: CollaborationRun; summary: CollaborationSummary }>(`/api/collaborations/${enc(runId)}/resume`, {
    method: "POST",
  });
}

export function cancelCollaboration(runId: string): Promise<{ run: CollaborationRun; summary: CollaborationSummary }> {
  return fetchJson<{ run: CollaborationRun; summary: CollaborationSummary }>(`/api/collaborations/${enc(runId)}/cancel`, {
    method: "POST",
  });
}

export function scanWorkstreamContracts(spaceId: string, input?: Partial<ScanContractsInput>): Promise<ScanContractsResult> {
  return fetchJson<ScanContractsResult>(`/api/spaces/${enc(spaceId)}/workstreams/scan-contracts`, {
    method: "POST",
    body: JSON.stringify(input ?? {}),
  });
}

export function listWorkstreamDrift(
  spaceId: string,
  workstreamId?: string,
): Promise<{ spaceId: string; workstreamId: string | null; alerts: ContractDriftAlert[] }> {
  const qs = buildQueryString({ workstreamId });
  return fetchJson<{ spaceId: string; workstreamId: string | null; alerts: ContractDriftAlert[] }>(
    `/api/spaces/${enc(spaceId)}/workstreams/drift${qs}`,
  );
}

export function ackWorkstreamDrift(
  spaceId: string,
  bindingId: string,
  input: AckWorkstreamInput,
): Promise<{ workstream: WorkstreamBinding; ackedCursor: number }> {
  return fetchJson<{ workstream: WorkstreamBinding; ackedCursor: number }>(
    `/api/spaces/${enc(spaceId)}/workstreams/${enc(bindingId)}/ack`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

// ── 6. Federation Identity, Peers & Inbox ──

export function getFederationIdentity(): Promise<{ identity: FederationIdentityCard }> {
  return fetchJson<{ identity: FederationIdentityCard }>("/api/federation/identity");
}

export function listFederationPeers(includeRevoked = false): Promise<{ peers: FederationPeer[] }> {
  const qs = buildQueryString({ includeRevoked: includeRevoked ? "true" : undefined });
  return fetchJson<{ peers: FederationPeer[] }>(`/api/federation/peers${qs}`);
}

export function registerFederationPeer(input: RegisterFederationPeerRequestInput): Promise<{ peer: FederationPeer }> {
  return fetchJson<{ peer: FederationPeer }>("/api/federation/peers", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function revokeFederationPeer(peerId: string): Promise<{ peer: FederationPeer }> {
  return fetchJson<{ peer: FederationPeer }>(`/api/federation/peers/${enc(peerId)}`, { method: "DELETE" });
}

export function listFederationInbox(opts?: {
  readonly spaceId?: string; readonly status?: IncomingClaimStatus; readonly limit?: number;
}): Promise<{ claims: IncomingClaim[] }> {
  const qs = buildQueryString({
    spaceId: opts?.spaceId,
    status: opts?.status,
    limit: opts?.limit !== undefined ? clampInt(opts.limit, 1, 200) : undefined,
  });
  return fetchJson<{ claims: IncomingClaim[] }>(`/api/federation/inbox${qs}`);
}

export function decideFederationClaim(
  claimId: string,
  input: IncomingClaimDecision,
): Promise<{ claim: IncomingClaim; adoptedNote?: NoteDocument }> {
  return fetchJson<{ claim: IncomingClaim; adoptedNote?: NoteDocument }>(
    `/api/federation/inbox/${enc(claimId)}/decide`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export const automationApi = {
  listPlaybooksV2, getPlaybookV2Detail, createPlaybookV2, listPlaybookV2Versions,
  rollbackPlaybookV2, listPlaybookV2Runs, runPlaybookV2, signoffPlaybookV2Run,
  proposePlaybookV2Evolution, resolvePlaybookV2Proposal,
  exportSpaceRecipe, importSpaceRecipe, listRecipeTemplates,
  getSeamsState, probeSeamsScope, createSeamsProposal, draftSeamsProposal,
  runSeamsProposalReplay, promoteSeamsProposal, verifySeamsModelSwitch,
  rollbackSeamsTarget, reconcileSeamsCorrection, getSeamsGovernance,
  pinSeamsRevision, reconcileSeamsAging, restoreRetiredSeamsRevision,
  getProactiveTriggers, updateProactiveTriggers, listProactiveTriggerRuns,
  listSpacePlans, createSpacePlan, getPlanBundle, replanRun, regroundPlanRun,
  listSpaceCollaborations, resumeCollaboration, cancelCollaboration,
  scanWorkstreamContracts, listWorkstreamDrift, ackWorkstreamDrift,
  getFederationIdentity, listFederationPeers, registerFederationPeer,
  revokeFederationPeer, listFederationInbox, decideFederationClaim,
};
