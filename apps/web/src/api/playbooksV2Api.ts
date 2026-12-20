/**
 * Silan v0.5 Adaptive Playbook Engine V2 API Client (10 routes):
 * - GET  /api/spaces/:spaceId/playbooks/v2
 * - POST /api/spaces/:spaceId/playbooks/v2
 * - POST /api/spaces/:spaceId/playbooks/v2/upcast-v1
 * - GET  /api/spaces/:spaceId/playbooks/v2/:id
 * - GET  /api/spaces/:spaceId/playbooks/v2/:id/runs
 * - POST /api/spaces/:spaceId/playbooks/v2/:id/runs/:runId/signoff
 * - POST /api/spaces/:spaceId/playbooks/v2/:id/run
 * - POST /api/spaces/:spaceId/playbooks/v2/:id/reflect
 * - POST /api/spaces/:spaceId/playbooks/v2/:id/proposals/:proposalId/approve
 * - POST /api/spaces/:spaceId/playbooks/v2/:id/proposals/:proposalId/resolve
 */

import { silanClient } from "./silanClient.ts";
import { SilanApiError } from "./silanTransport.ts";
import type { JsonRequester } from "./workspaceApi.ts";
import type { PlanRunBundle } from "../lib/v04Contracts.ts";
import type {
  CreatePlaybookV2Input,
  PlaybookDefinitionV2,
  PlaybookEvolutionProposal,
  PlaybookRunV2,
  PlaybookV2DetailResponse,
  ReflectPlaybookInput,
  ResolvePlaybookProposalInput,
  ResolvePlaybookProposalResponse,
  RunPlaybookV2Input,
} from "../lib/v05Contracts.ts";

const enc = encodeURIComponent;

export function listSpacePlaybooksV2(
  spaceId: string,
  opts?: { allVersions?: boolean; includeUpcastV1?: boolean },
  requester: JsonRequester = silanClient,
): Promise<{ playbooks: PlaybookDefinitionV2[]; upcastedBuiltin?: PlaybookDefinitionV2[] }> {
  const params = new URLSearchParams();
  if (opts?.allVersions) params.set("allVersions", "true");
  if (opts?.includeUpcastV1) params.set("includeUpcastV1", "true");
  const q = params.toString();
  return requester.request<{ playbooks: PlaybookDefinitionV2[]; upcastedBuiltin?: PlaybookDefinitionV2[] }>(
    "GET",
    `/api/spaces/${enc(spaceId)}/playbooks/v2${q ? `?${q}` : ""}`,
  );
}

export function createPlaybookV2(
  spaceId: string,
  body: CreatePlaybookV2Input,
  requester: JsonRequester = silanClient,
): Promise<{ playbook: PlaybookDefinitionV2 }> {
  return requester.request<{ playbook: PlaybookDefinitionV2 }>(
    "POST",
    `/api/spaces/${enc(spaceId)}/playbooks/v2`,
    body,
  );
}

export function upcastPlaybookV1ToV2(
  spaceId: string,
  requester: JsonRequester = silanClient,
): Promise<{ playbook: PlaybookDefinitionV2; alreadyUpcasted: boolean }> {
  return requester.request<{ playbook: PlaybookDefinitionV2; alreadyUpcasted: boolean }>(
    "POST",
    `/api/spaces/${enc(spaceId)}/playbooks/v2/upcast-v1`,
    {},
  );
}

export function getPlaybookV2Detail(
  spaceId: string,
  idOrSlug: string,
  requester: JsonRequester = silanClient,
): Promise<PlaybookV2DetailResponse> {
  return requester.request<PlaybookV2DetailResponse>(
    "GET",
    `/api/spaces/${enc(spaceId)}/playbooks/v2/${enc(idOrSlug)}`,
  );
}

export function listPlaybookV2Runs(
  spaceId: string,
  idOrSlug: string,
  opts?: { limit?: number },
  requester: JsonRequester = silanClient,
): Promise<{ playbookId: string; slug: string; runs: PlaybookRunV2[] }> {
  const q = opts?.limit !== undefined ? `?limit=${Math.max(1, Math.min(200, Math.floor(opts.limit)))}` : "";
  return requester.request<{ playbookId: string; slug: string; runs: PlaybookRunV2[] }>(
    "GET",
    `/api/spaces/${enc(spaceId)}/playbooks/v2/${enc(idOrSlug)}/runs${q}`,
  );
}

export function signoffPlaybookV2Run(
  spaceId: string,
  idOrSlug: string,
  runId: string,
  body: { approvedPredicateIds: string[] },
  requester: JsonRequester = silanClient,
): Promise<{ run: PlaybookRunV2 }> {
  return requester.request<{ run: PlaybookRunV2 }>(
    "POST",
    `/api/spaces/${enc(spaceId)}/playbooks/v2/${enc(idOrSlug)}/runs/${enc(runId)}/signoff`,
    body,
  );
}

export function runPlaybookV2(
  spaceId: string,
  idOrSlug: string,
  body: RunPlaybookV2Input = {},
  requester: JsonRequester = silanClient,
): Promise<{ run: PlaybookRunV2; planRun?: PlanRunBundle | null }> {
  return requester.request<{ run: PlaybookRunV2; planRun?: PlanRunBundle | null }>(
    "POST",
    `/api/spaces/${enc(spaceId)}/playbooks/v2/${enc(idOrSlug)}/run`,
    body,
  );
}

export function reflectPlaybookV2(
  spaceId: string,
  idOrSlug: string,
  body: ReflectPlaybookInput = {},
  requester: JsonRequester = silanClient,
): Promise<{ proposal: PlaybookEvolutionProposal | null; reason?: string }> {
  return requester.request<{ proposal: PlaybookEvolutionProposal | null; reason?: string }>(
    "POST",
    `/api/spaces/${enc(spaceId)}/playbooks/v2/${enc(idOrSlug)}/reflect`,
    body,
  );
}

export function approvePlaybookV2Proposal(
  spaceId: string,
  idOrSlug: string,
  proposalId: string,
  requester: JsonRequester = silanClient,
): Promise<ResolvePlaybookProposalResponse> {
  return requester.request<ResolvePlaybookProposalResponse>(
    "POST",
    `/api/spaces/${enc(spaceId)}/playbooks/v2/${enc(idOrSlug)}/proposals/${enc(proposalId)}/approve`,
    {},
  );
}

export function resolvePlaybookV2Proposal(
  spaceId: string,
  idOrSlug: string,
  proposalId: string,
  body: ResolvePlaybookProposalInput,
  requester: JsonRequester = silanClient,
): Promise<ResolvePlaybookProposalResponse> {
  return requester.request<ResolvePlaybookProposalResponse>(
    "POST",
    `/api/spaces/${enc(spaceId)}/playbooks/v2/${enc(idOrSlug)}/proposals/${enc(proposalId)}/resolve`,
    body,
  );
}

export function isPlaybookVersionConflictError(err: unknown): boolean {
  if (!(err instanceof SilanApiError) || err.status !== 409) return false;
  const detailErr = typeof err.details?.error === "string" ? err.details.error : "";
  return (
    err.code.includes("PlaybookVersionConflict") ||
    err.message.includes("PlaybookVersionConflict") ||
    detailErr.includes("PlaybookVersionConflict")
  );
}
