/**
 * Strictly On-Demand Lazy React Query v5 Hooks for Silan v0.4 Domains (`<= 260 LOC`):
 * - Every hook requires an explicit `enabled: boolean` flag so cold boot NEVER fires > 3 requests.
 * - Pure `queryOptions` builders are exported alongside React hooks for direct QueryObserver testing.
 */

import { queryOptions, useQuery } from "@tanstack/react-query";
import {
  listCollaborations,
  listIsolatedRuns,
  listPlaybooks,
  listRecipeTemplates,
  listSpacePlans,
} from "../api/executionApi.ts";
import { listSpaceTrustCells, listWorkstreamDrift } from "../api/governanceApi.ts";
import {
  getRelayStatus,
  listConnectorAccounts,
  listExecutionNodes,
  listMcpConnectors,
  searchMcpCatalog,
} from "../api/connectorsNodesApi.ts";
import type { JsonRequester } from "../api/workspaceApi.ts";
import { queryKeys } from "../lib/queryKeys.ts";
import type {
  CapabilityCell,
  CollaborationListItem,
  ConnectorAccount,
  ContractDriftAlert,
  ExecutionNode,
  IsolatedRunMeta,
  McpCatalogEntry,
  McpConnectorConfig,
  NodePublicIdentity,
  PlanRun,
  PlaybookDefinition,
  RelayStatusResponse,
  StarterSpaceRecipeTemplate,
} from "../lib/v04Contracts.ts";

export const V04_DOMAIN_STALE_MS = 30_000;

export interface LazyQueryOpts {
  enabled: boolean;
  requester?: JsonRequester;
}

export function spacePlansQueryOptions(
  spaceId: string | null,
  opts: LazyQueryOpts & { includeArchived?: boolean },
) {
  return queryOptions<PlanRun[]>({
    queryKey: spaceId
      ? queryKeys.spacePlans(spaceId, { includeArchived: Boolean(opts.includeArchived) })
      : (["spacePlans", "__none__"] as const),
    enabled: Boolean(spaceId) && opts.enabled,
    staleTime: V04_DOMAIN_STALE_MS,
    queryFn: async () => (await listSpacePlans(spaceId!, opts.requester)).plans,
  });
}

export function useSpacePlansQuery(
  spaceId: string | null,
  opts: LazyQueryOpts & { includeArchived?: boolean },
) {
  return useQuery(spacePlansQueryOptions(spaceId, opts));
}

export function playbooksQueryOptions(opts: LazyQueryOpts) {
  return queryOptions<PlaybookDefinition[]>({
    queryKey: queryKeys.playbooks,
    enabled: opts.enabled,
    staleTime: V04_DOMAIN_STALE_MS,
    queryFn: async () => (await listPlaybooks(opts.requester)).playbooks,
  });
}

export function usePlaybooksQuery(opts: LazyQueryOpts) {
  return useQuery(playbooksQueryOptions(opts));
}

export function recipeTemplatesQueryOptions(opts: LazyQueryOpts) {
  return queryOptions<StarterSpaceRecipeTemplate[]>({
    queryKey: queryKeys.recipeTemplates,
    enabled: opts.enabled,
    staleTime: V04_DOMAIN_STALE_MS,
    queryFn: async () => (await listRecipeTemplates(opts.requester)).templates,
  });
}

export function useRecipeTemplatesQuery(opts: LazyQueryOpts) {
  return useQuery(recipeTemplatesQueryOptions(opts));
}

export function isolatedRunsQueryOptions(
  opts: LazyQueryOpts & { spaceId?: string | null; includeArchived?: boolean },
) {
  return queryOptions<IsolatedRunMeta[]>({
    queryKey: queryKeys.isolatedRuns(opts.spaceId ?? null, { includeArchived: Boolean(opts.includeArchived) }),
    enabled: opts.enabled,
    staleTime: V04_DOMAIN_STALE_MS,
    queryFn: async () => (await listIsolatedRuns({ spaceId: opts.spaceId }, opts.requester)).runs,
  });
}

export function useIsolatedRunsQuery(
  opts: LazyQueryOpts & { spaceId?: string | null; includeArchived?: boolean },
) {
  return useQuery(isolatedRunsQueryOptions(opts));
}

export function collaborationsQueryOptions(
  spaceId: string | null,
  opts: LazyQueryOpts & { includeArchived?: boolean },
) {
  return queryOptions<CollaborationListItem[]>({
    queryKey: spaceId
      ? queryKeys.collaboration(spaceId, { includeArchived: Boolean(opts.includeArchived) })
      : (["collaboration", "__none__"] as const),
    enabled: Boolean(spaceId) && opts.enabled,
    staleTime: V04_DOMAIN_STALE_MS,
    queryFn: async () => (await listCollaborations(spaceId!, opts.requester)).collaborations,
  });
}

export function useCollaborationsQuery(
  spaceId: string | null,
  opts: LazyQueryOpts & { includeArchived?: boolean },
) {
  return useQuery(collaborationsQueryOptions(spaceId, opts));
}

export function trustCellsQueryOptions(spaceId: string | null, opts: LazyQueryOpts) {
  return queryOptions<CapabilityCell[]>({
    queryKey: spaceId ? queryKeys.trustCells(spaceId) : (["trustCells", "__none__"] as const),
    enabled: Boolean(spaceId) && opts.enabled,
    staleTime: V04_DOMAIN_STALE_MS,
    queryFn: async () => (await listSpaceTrustCells(spaceId!, opts.requester)).cells,
  });
}

export function useTrustCellsQuery(spaceId: string | null, opts: LazyQueryOpts) {
  return useQuery(trustCellsQueryOptions(spaceId, opts));
}

export function workstreamDriftQueryOptions(
  spaceId: string | null,
  opts: LazyQueryOpts & { workstreamId?: string | null },
) {
  return queryOptions<ContractDriftAlert[]>({
    queryKey: spaceId
      ? queryKeys.workstreamDrift(spaceId, opts.workstreamId)
      : (["workstreamDrift", "__none__"] as const),
    enabled: Boolean(spaceId) && opts.enabled,
    staleTime: V04_DOMAIN_STALE_MS,
    queryFn: async () =>
      (await listWorkstreamDrift(spaceId!, { workstreamId: opts.workstreamId }, opts.requester)).alerts,
  });
}

export function useWorkstreamDriftQuery(
  spaceId: string | null,
  opts: LazyQueryOpts & { workstreamId?: string | null },
) {
  return useQuery(workstreamDriftQueryOptions(spaceId, opts));
}

export function connectorsQueryOptions(opts: LazyQueryOpts & { spaceId?: string | null }) {
  return queryOptions<ConnectorAccount[]>({
    queryKey: queryKeys.connectorAccounts(opts.spaceId),
    enabled: opts.enabled,
    staleTime: V04_DOMAIN_STALE_MS,
    queryFn: async () => (await listConnectorAccounts({ spaceId: opts.spaceId }, opts.requester)).accounts,
  });
}

export function useConnectorsQuery(opts: LazyQueryOpts & { spaceId?: string | null }) {
  return useQuery(connectorsQueryOptions(opts));
}

export function mcpCatalogQueryOptions(
  opts: LazyQueryOpts & { q?: string; category?: string; registryUrl?: string },
) {
  return queryOptions<McpCatalogEntry[]>({
    queryKey: queryKeys.mcpCatalog(opts.q ?? "", opts.category ?? "", opts.registryUrl ?? null),
    enabled: opts.enabled,
    staleTime: V04_DOMAIN_STALE_MS,
    queryFn: async () =>
      (await searchMcpCatalog({ q: opts.q, category: opts.category, registryUrl: opts.registryUrl }, opts.requester))
        .entries,
  });
}

export function useMcpCatalogQuery(
  opts: LazyQueryOpts & { q?: string; category?: string; registryUrl?: string },
) {
  return useQuery(mcpCatalogQueryOptions(opts));
}

export function mcpConnectorsQueryOptions(
  opts: LazyQueryOpts & { spaceId?: string | null; includeArchived?: boolean },
) {
  return queryOptions<McpConnectorConfig[]>({
    queryKey: queryKeys.mcpConnectors(opts.spaceId ?? null, { includeArchived: Boolean(opts.includeArchived) }),
    enabled: opts.enabled,
    staleTime: V04_DOMAIN_STALE_MS,
    queryFn: async () =>
      (await listMcpConnectors({ spaceId: opts.spaceId, includeArchived: opts.includeArchived }, opts.requester))
        .connectors,
  });
}

export function useMcpConnectorsQuery(
  opts: LazyQueryOpts & { spaceId?: string | null; includeArchived?: boolean },
) {
  return useQuery(mcpConnectorsQueryOptions(opts));
}

export function nodesQueryOptions(
  opts: LazyQueryOpts & { spaceId?: string | null; includeRevoked?: boolean },
) {
  return queryOptions<{ nodes: ExecutionNode[]; primaryIdentity?: NodePublicIdentity }>({
    queryKey: queryKeys.nodes(opts.spaceId ?? null, { includeRevoked: Boolean(opts.includeRevoked) }),
    enabled: opts.enabled,
    staleTime: V04_DOMAIN_STALE_MS,
    queryFn: () =>
      listExecutionNodes({ spaceId: opts.spaceId, includeRevoked: opts.includeRevoked }, opts.requester),
  });
}

export function useNodesQuery(
  opts: LazyQueryOpts & { spaceId?: string | null; includeRevoked?: boolean },
) {
  return useQuery(nodesQueryOptions(opts));
}

export function relayStatusQueryOptions(opts: LazyQueryOpts) {
  return queryOptions<RelayStatusResponse>({
    queryKey: queryKeys.relayStatus,
    enabled: opts.enabled,
    staleTime: V04_DOMAIN_STALE_MS,
    queryFn: () => getRelayStatus(opts.requester),
  });
}

export function useRelayStatusQuery(opts: LazyQueryOpts) {
  return useQuery(relayStatusQueryOptions(opts));
}
