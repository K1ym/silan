/**
 * Strictly On-Demand Lazy React Query v5 Hooks for Silan v0.5 Domains (`<= 240 LOC`):
 * - Every hook requires an explicit `enabled: boolean` flag so cold boot fires ZERO extra requests.
 * - Pure `queryOptions` builders are exported alongside React hooks for direct QueryObserver testing.
 */

import { queryOptions, useQuery } from "@tanstack/react-query";
import { listMcpMemoryClients, listMcpMemoryProposals } from "../api/mcpMemoryApi.ts";
import { getPlaybookV2Detail, listPlaybookV2Runs, listSpacePlaybooksV2 } from "../api/playbooksV2Api.ts";
import { getS2Batch, listS2Batches } from "../api/s2Api.ts";
import {
  getSharedSpaceDetail,
  listSharedSpaces,
  type SharedSpaceDetailResponse,
} from "../api/sharedSpacesApi.ts";
import type { JsonRequester } from "../api/workspaceApi.ts";
import { queryKeys } from "../lib/queryKeys.ts";
import type { NodePublicIdentity } from "../lib/v04Contracts.ts";
import type {
  BatchCoEditManifest,
  ExternalProposalStatus,
  McpMemoryClient,
  MemoryExternalProposal,
  PlaybookDefinitionV2,
  PlaybookRunV2,
  PlaybookV2DetailResponse,
  SharedSpace,
} from "../lib/v05Contracts.ts";

export const V05_DOMAIN_STALE_MS = 30_000;

export interface V05LazyQueryOpts {
  enabled: boolean;
  requester?: JsonRequester;
}

// 1. S2 Co-Edit Batches
export function s2BatchesQueryOptions(spaceId: string | null, opts: V05LazyQueryOpts) {
  return queryOptions<BatchCoEditManifest[]>({
    queryKey: spaceId ? queryKeys.s2Batches(spaceId) : (["s2Batches", "__none__"] as const),
    enabled: Boolean(spaceId) && opts.enabled,
    staleTime: V05_DOMAIN_STALE_MS,
    queryFn: async () => (await listS2Batches(spaceId!, opts.requester)).batches,
  });
}

export function useS2BatchesQuery(spaceId: string | null, opts: V05LazyQueryOpts) {
  return useQuery(s2BatchesQueryOptions(spaceId, opts));
}

export function s2BatchQueryOptions(spaceId: string | null, batchId: string | null, opts: V05LazyQueryOpts) {
  return queryOptions<BatchCoEditManifest>({
    queryKey: spaceId && batchId ? queryKeys.s2Batch(spaceId, batchId) : (["s2Batch", "__none__"] as const),
    enabled: Boolean(spaceId && batchId) && opts.enabled,
    staleTime: V05_DOMAIN_STALE_MS,
    queryFn: async () => (await getS2Batch(spaceId!, batchId!, opts.requester)).batch,
  });
}

export function useS2BatchQuery(spaceId: string | null, batchId: string | null, opts: V05LazyQueryOpts) {
  return useQuery(s2BatchQueryOptions(spaceId, batchId, opts));
}

// 2. Space Playbooks V2 List
export function spacePlaybooksV2QueryOptions(
  spaceId: string | null,
  opts: V05LazyQueryOpts & { allVersions?: boolean; includeUpcastV1?: boolean },
) {
  return queryOptions<{ playbooks: PlaybookDefinitionV2[]; upcastedBuiltin?: PlaybookDefinitionV2[] }>({
    queryKey: spaceId
      ? queryKeys.playbooksV2(spaceId, {
          allVersions: Boolean(opts.allVersions),
          includeUpcastV1: Boolean(opts.includeUpcastV1),
        })
      : (["playbooksV2", "__none__"] as const),
    enabled: Boolean(spaceId) && opts.enabled,
    staleTime: V05_DOMAIN_STALE_MS,
    queryFn: () =>
      listSpacePlaybooksV2(
        spaceId!,
        { allVersions: opts.allVersions, includeUpcastV1: opts.includeUpcastV1 },
        opts.requester,
      ),
  });
}

export function useSpacePlaybooksV2Query(
  spaceId: string | null,
  opts: V05LazyQueryOpts & { allVersions?: boolean; includeUpcastV1?: boolean },
) {
  return useQuery(spacePlaybooksV2QueryOptions(spaceId, opts));
}

// 3. Playbook V2 Detail
export function playbookV2DetailQueryOptions(
  spaceId: string | null,
  idOrSlug: string | null,
  opts: V05LazyQueryOpts,
) {
  return queryOptions<PlaybookV2DetailResponse>({
    queryKey:
      spaceId && idOrSlug
        ? queryKeys.playbookV2Detail(spaceId, idOrSlug)
        : (["playbookV2Detail", "__none__"] as const),
    enabled: Boolean(spaceId && idOrSlug) && opts.enabled,
    staleTime: V05_DOMAIN_STALE_MS,
    queryFn: () => getPlaybookV2Detail(spaceId!, idOrSlug!, opts.requester),
  });
}

export function usePlaybookV2DetailQuery(
  spaceId: string | null,
  idOrSlug: string | null,
  opts: V05LazyQueryOpts,
) {
  return useQuery(playbookV2DetailQueryOptions(spaceId, idOrSlug, opts));
}

// 4. Playbook V2 Runs
export function playbookV2RunsQueryOptions(
  spaceId: string | null,
  idOrSlug: string | null,
  opts: V05LazyQueryOpts & { limit?: number },
) {
  return queryOptions<PlaybookRunV2[]>({
    queryKey:
      spaceId && idOrSlug
        ? queryKeys.playbookV2Runs(spaceId, idOrSlug, opts.limit !== undefined ? { limit: opts.limit } : undefined)
        : (["playbookV2Runs", "__none__"] as const),
    enabled: Boolean(spaceId && idOrSlug) && opts.enabled,
    staleTime: V05_DOMAIN_STALE_MS,
    queryFn: async () => (await listPlaybookV2Runs(spaceId!, idOrSlug!, { limit: opts.limit }, opts.requester)).runs,
  });
}

export function usePlaybookV2RunsQuery(
  spaceId: string | null,
  idOrSlug: string | null,
  opts: V05LazyQueryOpts & { limit?: number },
) {
  return useQuery(playbookV2RunsQueryOptions(spaceId, idOrSlug, opts));
}

// 5. Shared Spaces List
export function sharedSpacesQueryOptions(opts: V05LazyQueryOpts) {
  return queryOptions<{ sharedSpaces: SharedSpace[]; selfIdentity: NodePublicIdentity }>({
    queryKey: queryKeys.sharedSpaces,
    enabled: opts.enabled,
    staleTime: V05_DOMAIN_STALE_MS,
    queryFn: () => listSharedSpaces(opts.requester),
  });
}

export function useSharedSpacesQuery(opts: V05LazyQueryOpts) {
  return useQuery(sharedSpacesQueryOptions(opts));
}

// 6. Shared Space Detail
export function sharedSpaceDetailQueryOptions(spaceId: string | null, opts: V05LazyQueryOpts) {
  return queryOptions<SharedSpaceDetailResponse>({
    queryKey: spaceId ? queryKeys.sharedSpaceDetail(spaceId) : (["sharedSpaceDetail", "__none__"] as const),
    enabled: Boolean(spaceId) && opts.enabled,
    staleTime: V05_DOMAIN_STALE_MS,
    queryFn: () => getSharedSpaceDetail(spaceId!, opts.requester),
  });
}

export function useSharedSpaceDetailQuery(spaceId: string | null, opts: V05LazyQueryOpts) {
  return useQuery(sharedSpaceDetailQueryOptions(spaceId, opts));
}

// 7. External Memory MCP Clients
export function mcpMemoryClientsQueryOptions(opts: V05LazyQueryOpts) {
  return queryOptions<McpMemoryClient[]>({
    queryKey: queryKeys.mcpMemoryClients,
    enabled: opts.enabled,
    staleTime: V05_DOMAIN_STALE_MS,
    queryFn: async () => (await listMcpMemoryClients(opts.requester)).clients,
  });
}

export function useMcpMemoryClientsQuery(opts: V05LazyQueryOpts) {
  return useQuery(mcpMemoryClientsQueryOptions(opts));
}

// 8. External Memory MCP Proposals
export function mcpMemoryProposalsQueryOptions(
  opts: V05LazyQueryOpts & { spaceId?: string | null; status?: ExternalProposalStatus; limit?: number },
) {
  return queryOptions<MemoryExternalProposal[]>({
    queryKey: queryKeys.mcpMemoryProposals(
      opts.spaceId ?? null,
      opts.status,
      opts.limit !== undefined ? { limit: opts.limit } : undefined,
    ),
    enabled: opts.enabled,
    staleTime: V05_DOMAIN_STALE_MS,
    queryFn: async () =>
      (
        await listMcpMemoryProposals(
          { spaceId: opts.spaceId, status: opts.status, limit: opts.limit },
          opts.requester,
        )
      ).proposals,
  });
}

export function useMcpMemoryProposalsQuery(
  opts: V05LazyQueryOpts & { spaceId?: string | null; status?: ExternalProposalStatus; limit?: number },
) {
  return useQuery(mcpMemoryProposalsQueryOptions(opts));
}
