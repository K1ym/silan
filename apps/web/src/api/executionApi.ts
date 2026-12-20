/**
 * Silan v0.4 Execution Domain API Client (33 routes):
 * files write/dispatch/undo/undo-dispatch (4), plans (8), recipes & playbooks (4),
 * isolated-runs (6), collaborations (7), browser (4).
 */

import { silanClient } from "./silanClient.ts";
import { SilanApiError, type DaemonSseEvent } from "./silanTransport.ts";
import type { JsonRequester } from "./workspaceApi.ts";
import type {
  BrowserActionBody,
  BrowserDispatchBody,
  BrowserSessionCreateBody,
  CollaborationCreateBody,
  CollaborationListItem,
  CollaborationParticipant,
  CollaborationRound,
  CollaborationRun,
  CollaborationStepBody,
  CollaborationSummary,
  CreateIsolatedRunInput,
  CreatePlanRunInput,
  DispatchFileBody,
  DispatchPlanStepInput,
  DomWitness,
  ExecuteIsolatedRunInput,
  FalsifyPlanAssumptionInput,
  IsolatedRunManifest,
  IsolatedRunMeta,
  IsolatedRunOutput,
  PlanAssumption,
  PlanRun,
  PlanRunBundle,
  PlanStep,
  PlaybookDefinition,
  RegroundPlanInput,
  ReplanInput,
  RunDeepReadRecalcBody,
  RunVerificationRecipeBody,
  RunVerificationRecipeResponse,
  StarterSpaceRecipeTemplate,
  UndoDispatchBody,
  UndoFileBody,
  UndoFileOutcome,
  VerifyPlanStepInput,
  WriteFileBody,
  WriteFileResponse,
} from "../lib/v04Contracts.ts";

export interface ExecutionRequester extends JsonRequester {
  streamSse?: (
    path: string,
    body: unknown,
    onEvent: (ev: DaemonSseEvent) => void,
    signal?: AbortSignal,
  ) => Promise<void>;
}

const enc = encodeURIComponent;

// --- Local Files 2PC & Conflict-Safe Undo (4) ---
export function writeSpaceFile(spaceId: string, body: WriteFileBody, requester: JsonRequester = silanClient): Promise<WriteFileResponse> {
  return requester.request<WriteFileResponse>("POST", `/api/spaces/${enc(spaceId)}/files/write`, body);
}

export function dispatchSpaceFile(spaceId: string, body: DispatchFileBody, requester: JsonRequester = silanClient): Promise<WriteFileResponse> {
  return requester.request<WriteFileResponse>("POST", `/api/spaces/${enc(spaceId)}/files/dispatch`, body);
}

export function undoSpaceFile(spaceId: string, body: UndoFileBody, requester: JsonRequester = silanClient): Promise<UndoFileOutcome> {
  return requester.request<UndoFileOutcome>("POST", `/api/spaces/${enc(spaceId)}/files/undo`, body);
}

export function undoDispatchSpaceFile(spaceId: string, body: UndoDispatchBody, requester: JsonRequester = silanClient): Promise<UndoFileOutcome> {
  return requester.request<UndoFileOutcome>("POST", `/api/spaces/${enc(spaceId)}/files/undo-dispatch`, body);
}

// --- Multi-Step Plans (8) ---
export function createSpacePlan(spaceId: string, body: CreatePlanRunInput, requester: JsonRequester = silanClient): Promise<PlanRunBundle> {
  return requester.request<PlanRunBundle>("POST", `/api/spaces/${enc(spaceId)}/plans`, body);
}

export function listSpacePlans(spaceId: string, requester: JsonRequester = silanClient): Promise<{ plans: PlanRun[] }> {
  return requester.request<{ plans: PlanRun[] }>("GET", `/api/spaces/${enc(spaceId)}/plans`);
}

export function getPlanRun(runId: string, requester: JsonRequester = silanClient): Promise<PlanRunBundle> {
  return requester.request<PlanRunBundle>("GET", `/api/plans/${enc(runId)}`);
}

export function dispatchPlanStep(
  runId: string,
  stepId: string,
  body: DispatchPlanStepInput = {},
  requester: JsonRequester = silanClient,
): Promise<{ step: PlanStep }> {
  return requester.request("POST", `/api/plans/${enc(runId)}/steps/${enc(stepId)}/dispatch`, body);
}

export function verifyPlanStep(
  runId: string,
  stepId: string,
  body: VerifyPlanStepInput = {},
  requester: JsonRequester = silanClient,
): Promise<{ step: PlanStep; promotedStepIds: string[]; runStatus: string }> {
  return requester.request("POST", `/api/plans/${enc(runId)}/steps/${enc(stepId)}/verify`, body);
}

export function falsifyPlanAssumption(
  runId: string,
  assumptionId: string,
  body: FalsifyPlanAssumptionInput,
  requester: JsonRequester = silanClient,
): Promise<{ assumption: PlanAssumption; closure: Record<string, unknown>; cancelledEffectIds: string[] }> {
  return requester.request("POST", `/api/plans/${enc(runId)}/assumptions/${enc(assumptionId)}/falsify`, body);
}

export function replanRun(runId: string, body: ReplanInput, requester: JsonRequester = silanClient): Promise<PlanRunBundle> {
  return requester.request<PlanRunBundle>("POST", `/api/plans/${enc(runId)}/replan`, body);
}

export function regroundPlanRun(
  runId: string,
  body: RegroundPlanInput = {},
  requester: JsonRequester = silanClient,
): Promise<{ run: PlanRun; tightenedCapId: string; authorityEpoch: number }> {
  return requester.request("POST", `/api/plans/${enc(runId)}/reground`, body);
}

// --- Verification Recipes & Playbooks (4) ---
export function listRecipeTemplates(requester: JsonRequester = silanClient): Promise<{ templates: StarterSpaceRecipeTemplate[] }> {
  return requester.request("GET", "/api/recipes/templates");
}

export function runVerificationRecipe(
  spaceId: string,
  recipeId: string,
  body: RunVerificationRecipeBody = {},
  requester: JsonRequester = silanClient,
): Promise<RunVerificationRecipeResponse> {
  return requester.request("POST", `/api/spaces/${enc(spaceId)}/recipes/verify/${enc(recipeId)}/run`, body);
}

export function listPlaybooks(requester: JsonRequester = silanClient): Promise<{ playbooks: PlaybookDefinition[] }> {
  return requester.request("GET", "/api/playbooks");
}

export function runDeepReadRecalcPlaybook(
  spaceId: string,
  body: RunDeepReadRecalcBody,
  requester: JsonRequester = silanClient,
): Promise<{ result: Record<string, unknown> }> {
  return requester.request("POST", `/api/spaces/${enc(spaceId)}/playbooks/deep-read-recalc/run`, body);
}

// --- Clean-Room Isolated Runs (6) ---
export function createIsolatedRun(body: CreateIsolatedRunInput, requester: JsonRequester = silanClient): Promise<{ run: IsolatedRunMeta }> {
  return requester.request("POST", "/api/isolated-runs", body);
}

export function listIsolatedRuns(opts?: { spaceId?: string | null }, requester: JsonRequester = silanClient): Promise<{ runs: IsolatedRunMeta[] }> {
  const q = opts?.spaceId ? `?spaceId=${enc(opts.spaceId)}` : "";
  return requester.request("GET", `/api/isolated-runs${q}`);
}

export function getIsolatedRun(runId: string, requester: JsonRequester = silanClient): Promise<{ run: IsolatedRunMeta; output: IsolatedRunOutput | null }> {
  return requester.request("GET", `/api/isolated-runs/${enc(runId)}`);
}

export function executeIsolatedRun(
  runId: string,
  body: ExecuteIsolatedRunInput = {},
  requester: JsonRequester = silanClient,
): Promise<{ run: IsolatedRunMeta; output: IsolatedRunOutput | null; manifest?: IsolatedRunManifest; inputShredded?: boolean; manifestShredded?: boolean }> {
  return requester.request("POST", `/api/isolated-runs/${enc(runId)}/execute`, body);
}

export function revealIsolatedRun(
  runId: string,
  requester: JsonRequester = silanClient,
): Promise<{ run: IsolatedRunMeta; output: IsolatedRunOutput; manifest: IsolatedRunManifest; inputShredded: boolean; manifestShredded: boolean }> {
  return requester.request("POST", `/api/isolated-runs/${enc(runId)}/reveal`, {});
}

export function shredIsolatedRun(runId: string, requester: JsonRequester = silanClient): Promise<{ run: IsolatedRunMeta | null; [key: string]: unknown }> {
  return requester.request("POST", `/api/isolated-runs/${enc(runId)}/shred`, {});
}

// --- Multi-Agent Collaborations (7) ---
export function createCollaboration(
  spaceId: string,
  body: CollaborationCreateBody,
  requester: JsonRequester = silanClient,
): Promise<{ run: CollaborationRun; participants: CollaborationParticipant[]; round?: CollaborationRound; summary: CollaborationSummary }> {
  return requester.request("POST", `/api/spaces/${enc(spaceId)}/collaborations`, body);
}

export function listCollaborations(spaceId: string, requester: JsonRequester = silanClient): Promise<{ collaborations: CollaborationListItem[] }> {
  return requester.request("GET", `/api/spaces/${enc(spaceId)}/collaborations`);
}

export function getCollaboration(
  runId: string,
  requester: JsonRequester = silanClient,
): Promise<{ run: CollaborationRun; participants: CollaborationParticipant[]; rounds: CollaborationRound[]; seenEvidenceDigests: string[]; summary: CollaborationSummary }> {
  return requester.request("GET", `/api/collaborations/${enc(runId)}`);
}

export function stepCollaboration(
  runId: string,
  body: CollaborationStepBody = {},
  requester: JsonRequester = silanClient,
): Promise<{ run: CollaborationRun; round: CollaborationRound; summary: CollaborationSummary; events: unknown[] }> {
  return requester.request("POST", `/api/collaborations/${enc(runId)}/step`, body);
}

export interface CollaborationRunDonePayload {
  run: CollaborationRun;
  summary: CollaborationSummary;
  [key: string]: unknown;
}

export async function runCollaboration(
  runId: string,
  onEvent?: (ev: DaemonSseEvent) => void,
  opts?: { signal?: AbortSignal },
  requester: ExecutionRequester = silanClient,
): Promise<CollaborationRunDonePayload | null> {
  if (typeof requester.streamSse !== "function") {
    throw new Error("IncompatibleExecutionTransport: runCollaboration requires a transport implementing streamSse");
  }
  if (opts?.signal?.aborted) return null;
  const path = `/api/collaborations/${enc(runId)}/run`;
  let donePayload: CollaborationRunDonePayload | null = null;
  let streamError: Record<string, unknown> | null = null;
  await requester.streamSse(
    path,
    {},
    (ev) => {
      if (opts?.signal?.aborted) return;
      if (ev.type === "done") donePayload = ev.data as CollaborationRunDonePayload;
      else if (ev.type === "error") streamError = ev.data;
      onEvent?.(ev);
    },
    opts?.signal,
  );
  if (opts?.signal?.aborted) return null;
  if (streamError) {
    const errData = streamError as Record<string, unknown>;
    const status = typeof errData.status === "number" ? errData.status : 500;
    const code = typeof errData.error === "string" && errData.error ? errData.error : "CollaborationStreamError";
    const message = typeof errData.message === "string" && errData.message ? errData.message : code;
    throw new SilanApiError(status, code, message, errData);
  }
  return donePayload;
}

export function resumeCollaboration(runId: string, requester: JsonRequester = silanClient): Promise<{ run: CollaborationRun; summary: CollaborationSummary }> {
  return requester.request("POST", `/api/collaborations/${enc(runId)}/resume`, {});
}

export function cancelCollaboration(runId: string, requester: JsonRequester = silanClient): Promise<{ run: CollaborationRun; summary: CollaborationSummary }> {
  return requester.request("POST", `/api/collaborations/${enc(runId)}/cancel`, {});
}

// --- Managed Browser (4) ---
export function createBrowserSession(
  spaceId: string,
  body: BrowserSessionCreateBody = {},
  requester: JsonRequester = silanClient,
): Promise<{ session: Record<string, unknown> }> {
  return requester.request("POST", `/api/spaces/${enc(spaceId)}/browser/session`, body);
}

export function executeBrowserAction(
  spaceId: string,
  body: BrowserActionBody,
  requester: JsonRequester = silanClient,
): Promise<{ staged?: boolean; witness?: DomWitness; [key: string]: unknown }> {
  return requester.request("POST", `/api/spaces/${enc(spaceId)}/browser/action`, body);
}

export function dispatchBrowserAction(spaceId: string, body: BrowserDispatchBody, requester: JsonRequester = silanClient): Promise<Record<string, unknown>> {
  return requester.request("POST", `/api/spaces/${enc(spaceId)}/browser/dispatch`, body);
}

export function closeBrowserSession(spaceId: string, sessionId: string, requester: JsonRequester = silanClient): Promise<{ closed: boolean; sessionId: string }> {
  return requester.request("DELETE", `/api/spaces/${enc(spaceId)}/browser/session/${enc(sessionId)}`);
}
