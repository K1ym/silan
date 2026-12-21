/**
 * React Query v5 Data Plumbing Hooks (`apps/web/src/hooks/useWorkspaceQueries.ts`):
 * - Cold load uses `GET /api/workspace/bootstrap?includeArchived=true&includeFiles=false`
 *   and seeds safe non-partial child caches so cold home load executes `<= 3` HTTP requests.
 * - Hover prefetch via `usePrefetchSpaceSnapshot` warms `['spaceSnapshot', spaceId]`.
 * - `commitments`, `effects`, `memories`, `privacyAudit`, and `onboardingProbe` stay route-lazy.
 */

import { useCallback } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { silanClient } from "@/api/silanClient";
import type {
  DaemonCommitment,
  DaemonEffectSummary,
  DaemonMemoryConflict,
  DaemonMemoryEntry,
  PrivacyAuditResponse,
  ProviderProbeOverview,
  RuntimeModelSettingsResponse,
  SpaceSnapshotResponse,
  SpendSummaryResponse,
  WorkspaceBootstrapResponse,
} from "@/api/silanClient";
import { queryKeys } from "@/lib/queryKeys";

export const SNAPSHOT_STALE_MS = 30_000;

export type BootstrapClientLike = Pick<
  typeof silanClient,
  "getWorkspaceBootstrap" | "getCursor" | "setCursor"
>;

export type FetchWorkspaceBootstrapParams = {
  queryClient: Pick<QueryClient, "setQueryData">;
  client?: BootstrapClientLike;
  activeSpaceId?: string | null;
  includeArchived?: boolean;
  includeFiles?: boolean;
  onStaleSpaceCleared?: (staleSpaceId: string) => void;
  onFetchStart?: () => number;
  onFetchSuccess?: (fetchStartEpoch: number, data: WorkspaceBootstrapResponse) => void;
};

/**
 * Seeds only complete (non-partial) child slices from bootstrap so cold Home stays <= 3 HTTP requests
 * without clobbering full `commitments` or `effects` caches with partial subsets (FE1-B3).
 */
export function seedBootstrapChildCaches(
  queryClient: Pick<QueryClient, "setQueryData">,
  data: WorkspaceBootstrapResponse,
): void {
  if (data.activeSpaceSnapshot) {
    queryClient.setQueryData(
      queryKeys.spaceSnapshot(data.activeSpaceSnapshot.space.id),
      data.activeSpaceSnapshot,
    );
  }
  queryClient.setQueryData<SpendSummaryResponse>(queryKeys.spend, data.spend);
  queryClient.setQueryData<RuntimeModelSettingsResponse | null>(queryKeys.modelSettings, data.modelSettings);
}

export async function fetchWorkspaceBootstrapData(
  params: FetchWorkspaceBootstrapParams,
): Promise<WorkspaceBootstrapResponse> {
  const client = params.client ?? silanClient;
  const requestedSpaceId = params.activeSpaceId ?? null;
  const fetchStartEpoch = params.onFetchStart?.() ?? 0;
  const res = await client.getWorkspaceBootstrap({
    includeArchived: params.includeArchived ?? true,
    activeSpaceId: requestedSpaceId,
    includeFiles: params.includeFiles ?? false,
  });
  if (res.clearedStaleSpaceId && requestedSpaceId) {
    params.onStaleSpaceCleared?.(requestedSpaceId);
  }
  if (res.data.cursor !== client.getCursor()) {
    client.setCursor(res.data.cursor);
  }
  seedBootstrapChildCaches(params.queryClient, res.data);
  params.onFetchSuccess?.(fetchStartEpoch, res.data);
  return res.data;
}

/**
 * Imperative bootstrap fetch used by `refreshFromDaemon()` (FE1-B1):
 * runs `queryClient.fetchQuery` directly so post-login sync always executes even while
 * `useWorkspaceBootstrap`'s observer is still disabled (`authLocked = true` pre-rerender).
 */
export async function refreshWorkspaceBootstrap(
  params: FetchWorkspaceBootstrapParams & {
    queryClient: Pick<QueryClient, "setQueryData" | "cancelQueries" | "fetchQuery">;
  },
): Promise<WorkspaceBootstrapResponse> {
  await params.queryClient.cancelQueries({ queryKey: queryKeys.workspaceBootstrap });
  return params.queryClient.fetchQuery<WorkspaceBootstrapResponse>({
    queryKey: queryKeys.workspaceBootstrap,
    queryFn: () => fetchWorkspaceBootstrapData(params),
    staleTime: 0,
  });
}

export async function refetchLoadedSpaceSnapshots(params: {
  queryClient: Pick<QueryClient, "fetchQuery">;
  client?: Pick<typeof silanClient, "getSpaceSnapshot">;
  spaceIds: Iterable<string>;
  validSpaceIds?: ReadonlySet<string> | null;
  skipSpaceId?: string | null;
  onSnapshot?: (snap: SpaceSnapshotResponse) => void;
}): Promise<SpaceSnapshotResponse[]> {
  const client = params.client ?? silanClient;
  const targets: string[] = [];
  const seen = new Set<string>();
  for (const sid of params.spaceIds) {
    if (!sid || seen.has(sid) || sid === params.skipSpaceId) continue;
    if (params.validSpaceIds && !params.validSpaceIds.has(sid)) continue;
    seen.add(sid);
    targets.push(sid);
  }
  if (targets.length === 0) return [];
  const results = await Promise.allSettled(
    targets.map((sid) =>
      params.queryClient
        .fetchQuery<SpaceSnapshotResponse>({
          queryKey: queryKeys.spaceSnapshot(sid),
          queryFn: () => client.getSpaceSnapshot(sid, { includeFiles: false, includeArchived: true }),
          staleTime: 0,
        })
        .then((snap) => {
          params.onSnapshot?.(snap);
          return snap;
        }),
    ),
  );
  return results
    .filter((r): r is PromiseFulfilledResult<SpaceSnapshotResponse> => r.status === "fulfilled")
    .map((r) => r.value);
}

export function useWorkspaceBootstrap(opts?: {
  activeSpaceId?: string | null;
  includeArchived?: boolean;
  includeFiles?: boolean;
  enabled?: boolean;
  onStaleSpaceCleared?: (staleSpaceId: string) => void;
  onFetchStart?: () => number;
  onFetchSuccess?: (fetchStartEpoch: number, data: WorkspaceBootstrapResponse) => void;
}) {
  const queryClient = useQueryClient();
  const requestedSpaceId = opts?.activeSpaceId ?? null;
  const includeArchived = opts?.includeArchived ?? true;
  const includeFiles = opts?.includeFiles ?? false;
  const onStaleSpaceCleared = opts?.onStaleSpaceCleared;
  const onFetchStart = opts?.onFetchStart;
  const onFetchSuccess = opts?.onFetchSuccess;

  return useQuery<WorkspaceBootstrapResponse>({
    queryKey: queryKeys.workspaceBootstrap,
    enabled: opts?.enabled ?? true,
    staleTime: SNAPSHOT_STALE_MS,
    queryFn: () =>
      fetchWorkspaceBootstrapData({
        queryClient,
        activeSpaceId: requestedSpaceId,
        includeArchived,
        includeFiles,
        onStaleSpaceCleared,
        onFetchStart,
        onFetchSuccess,
      }),
  });
}

export function useSpaceSnapshot(
  spaceId: string | null,
  opts?: { includeFiles?: boolean; includeArchived?: boolean; enabled?: boolean },
) {
  const includeFiles = opts?.includeFiles ?? false;
  const includeArchived = opts?.includeArchived ?? true;
  return useQuery<SpaceSnapshotResponse>({
    queryKey: spaceId ? queryKeys.spaceSnapshot(spaceId) : ["spaceSnapshot", "__none__"],
    enabled: Boolean(spaceId) && (opts?.enabled ?? true),
    staleTime: SNAPSHOT_STALE_MS,
    queryFn: () => silanClient.getSpaceSnapshot(spaceId!, { includeFiles, includeArchived }),
  });
}

export function usePrefetchSpaceSnapshot() {
  const queryClient = useQueryClient();
  return useCallback(
    (spaceId: string, opts?: { includeFiles?: boolean }) => {
      if (!spaceId) return;
      void queryClient.prefetchQuery({
        queryKey: queryKeys.spaceSnapshot(spaceId),
        queryFn: () =>
          silanClient.getSpaceSnapshot(spaceId, {
            includeFiles: opts?.includeFiles ?? true,
            includeArchived: true,
          }),
        staleTime: SNAPSHOT_STALE_MS,
      });
    },
    [queryClient],
  );
}

export type MemoriesBundle = {
  entries: DaemonMemoryEntry[];
  conflicts: DaemonMemoryConflict[];
};

export const MAX_PAGINATED_MEMORIES = 2000;

export async function fetchAllPaginatedMemories(
  client: Pick<typeof silanClient, "listMemories"> = silanClient,
  pageSize = 200,
  maxTotal = MAX_PAGINATED_MEMORIES,
): Promise<DaemonMemoryEntry[]> {
  const limit = Math.min(200, Math.max(1, Math.floor(pageSize)));
  const all: DaemonMemoryEntry[] = [];
  const seen = new Set<string>();
  let offset = 0;

  while (all.length < maxTotal) {
    const page = await client.listMemories({
      callerMode: "silan_brain",
      allowCrossSpace: true,
      includeArchived: true,
      limit,
      offset,
    });
    const batch = Array.isArray(page.entries) ? page.entries : [];
    for (const entry of batch) {
      if (!seen.has(entry.id) && all.length < maxTotal) {
        seen.add(entry.id);
        all.push(entry);
      }
    }
    offset += batch.length;
    const hasMore =
      typeof page.hasMore === "boolean"
        ? page.hasMore
        : typeof page.total === "number"
          ? offset < page.total
          : batch.length === limit;
    if (!hasMore || batch.length === 0) break;
  }

  return all;
}

export function useMemoriesQuery(opts?: { enabled?: boolean; limit?: number }) {
  const limit = opts?.limit ?? 200;
  return useQuery<MemoriesBundle>({
    queryKey: queryKeys.memories,
    enabled: opts?.enabled ?? false,
    staleTime: SNAPSHOT_STALE_MS,
    queryFn: async () => {
      const [entries, conflictsRes] = await Promise.all([
        fetchAllPaginatedMemories(silanClient, limit, MAX_PAGINATED_MEMORIES),
        silanClient.listMemoryConflicts().catch(() => ({ conflicts: [] as DaemonMemoryConflict[] })),
      ]);
      return { entries, conflicts: conflictsRes.conflicts };
    },
  });
}

export function usePrivacyAuditQuery(opts?: { enabled?: boolean; limit?: number }) {
  const limit = opts?.limit ?? 500;
  return useQuery<PrivacyAuditResponse>({
    queryKey: queryKeys.privacyAudit,
    enabled: opts?.enabled ?? false,
    staleTime: SNAPSHOT_STALE_MS,
    queryFn: () => silanClient.getPrivacyAudit(limit),
  });
}

export function useOnboardingProbeQuery(opts?: { enabled?: boolean }) {
  return useQuery<ProviderProbeOverview>({
    queryKey: queryKeys.onboardingProbe,
    enabled: opts?.enabled ?? false,
    staleTime: SNAPSHOT_STALE_MS,
    queryFn: () => silanClient.probeProviders(),
  });
}

export function useEffectsQuery(enabled: boolean) {
  return useQuery<DaemonEffectSummary[]>({
    queryKey: queryKeys.effects,
    enabled,
    staleTime: SNAPSHOT_STALE_MS,
    queryFn: async () => (await silanClient.listEffects({ limit: 50 })).effects,
  });
}

export function useCommitmentsQuery(enabled: boolean) {
  return useQuery<DaemonCommitment[]>({
    queryKey: queryKeys.commitments,
    enabled,
    staleTime: SNAPSHOT_STALE_MS,
    queryFn: async () => (await silanClient.listCommitments()).commitments,
  });
}

export function useSpendQuery(enabled: boolean) {
  return useQuery<SpendSummaryResponse>({
    queryKey: queryKeys.spend,
    enabled,
    staleTime: Infinity,
    queryFn: () => silanClient.getSpendSummary(),
  });
}

export function useModelSettingsQuery(enabled: boolean) {
  return useQuery<RuntimeModelSettingsResponse | null>({
    queryKey: queryKeys.modelSettings,
    enabled,
    staleTime: Infinity,
    queryFn: () => silanClient.getModelSettings(),
  });
}
