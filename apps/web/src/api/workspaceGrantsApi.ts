/** Compact client for A3-1 standing directory grants (`GET /grants`, `POST /grants/:grantId/revoke`). */

import { silanClient } from "./silanClient.ts";
import type { JsonRequester } from "./workspaceApi.ts";
import type { S2AuthorizationMode, WorkspaceGrantTerm } from "../lib/v05Contracts.ts";

export type WorkspaceGrantStatus = "active" | "revoked" | "expired";

export interface WorkspaceGrant {
  id: string;
  compartmentId: string;
  spaceId: string;
  ownerActorId: string;
  actorScope: "silan:brain";
  actionClass: "s2.files_patch_batch";
  effectClass: "reversible";
  canonicalMountRoot: string;
  authorityEpoch: number;
  mandateFingerprint: string;
  status: WorkspaceGrantStatus;
  term: WorkspaceGrantTerm;
  grantVersion: number;
  sourceFiberId: string | null;
  sourceBatchId: string | null;
  proposalDigestSha256: string | null;
  grantedAtMs: number;
  revokedAtMs: number | null;
  revokedReason: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ListWorkspaceGrantsResponse {
  spaceId: string;
  authorizationMode: S2AuthorizationMode;
  grants: WorkspaceGrant[];
}

export interface RevokeWorkspaceGrantOutcome {
  grant: WorkspaceGrant;
  changed: boolean;
  alreadyRevoked: boolean;
  alreadyExpired: boolean;
  previousGrantVersion: number;
  revokedTrustCellIds: string[];
  abortedRunCount: number;
  conservativeSpaceAbortCount: number;
  staledFiberIds: string[];
}

const enc = encodeURIComponent;

export function listWorkspaceGrants(
  spaceId: string,
  opts: { status?: WorkspaceGrantStatus; activeOnly?: boolean } = {},
  requester: JsonRequester = silanClient,
): Promise<ListWorkspaceGrantsResponse> {
  const qs = new URLSearchParams();
  if (opts.status) qs.set("status", opts.status);
  if (opts.activeOnly) qs.set("activeOnly", "1");
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return requester.request<ListWorkspaceGrantsResponse>("GET", `/api/spaces/${enc(spaceId)}/grants${suffix}`);
}

export function revokeWorkspaceGrant(
  spaceId: string,
  grantId: string,
  body: { reason?: string } = {},
  requester: JsonRequester = silanClient,
): Promise<RevokeWorkspaceGrantOutcome> {
  return requester.request<RevokeWorkspaceGrantOutcome>(
    "POST",
    `/api/spaces/${enc(spaceId)}/grants/${enc(grantId)}/revoke`,
    body,
  );
}
