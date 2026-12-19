/**
 * React Query v5 Data Plumbing Hooks (`apps/web/src/hooks/useWorkspaceQueries.ts`):
 * - Cold load uses `GET /api/workspace/bootstrap?includeArchived=true&includeFiles=false`
 *   and seeds child caches so cold home load executes `<= 3` HTTP requests.
 * - Hover prefetch via `usePrefetchSpaceSnapshot` warms `['spaceSnapshot', spaceId]`.
 * - `memories`, `privacyAudit`, and `onboardingProbe` stay strictly route-lazy.
 */

import { useCallback } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { silanClient } from "@/api/silanClient";
import type {
  DaemonCommitment,
  DaemonEffectSummary,
  DaemonMemoryConflict,
  DaemonMemoryEntry,
  DaemonSecretMetadata,
  PrivacyAuditResponse,
  ProviderProbeOverview,
  RuntimeModelSettingsResponse,
  SpaceSnapshotResponse,
  SpendSummaryResponse,
  WorkspaceBootstrapResponse,
  WorkspaceThreadSummary,
} from "@/api/silanClient";
import { queryKeys } from "@/lib/queryKeys";

const SNAPSHOT_STALE_MS = 30_000;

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
  queryClient.setQueryData<DaemonEffectSummary[]>(queryKeys.effects, data.approvals.items);
  queryClient.setQueryData<DaemonCommitment[]>(queryKeys.commitments, data.commitments.items);
  queryClient.setQueryData<SpendSummaryResponse>(queryKeys.spend, data.spend);
  queryClient.setQueryData<RuntimeModelSettingsResponse | null>(queryKeys.modelSettings, data.modelSettings);
  queryClient.setQueryData<DaemonSecretMetadata[]>(queryKeys.secrets, data.vaultSummary.activeSecrets);
  queryClient.setQueryData<WorkspaceThreadSummary[]>(queryKeys.threads, data.recentThreads);
}

export function useWorkspaceBootstrap(opts?: {
  activeSpaceId?: string | null;
  includeArchived?: boolean;
  includeFiles?: boolean;
  enabled?: boolean;
  onStaleSpaceCleared?: (staleSpaceId: string) => void;
}) {
  const queryClient = useQueryClient();
  const requestedSpaceId = opts?.activeSpaceId ?? null;
  const includeArchived = opts?.includeArchived ?? true;
  const includeFiles = opts?.includeFiles ?? false;
  const onStaleSpaceCleared = opts?.onStaleSpaceCleared;

  return useQuery<WorkspaceBootstrapResponse>({
    queryKey: queryKeys.workspaceBootstrap,
    enabled: opts?.enabled ?? true,
    staleTime: SNAPSHOT_STALE_MS,
    queryFn: async () => {
      const res = await silanClient.getWorkspaceBootstrap({
        includeArchived,
        activeSpaceId: requestedSpaceId,
        includeFiles,
      });
      if (res.clearedStaleSpaceId && requestedSpaceId) {
        onStaleSpaceCleared?.(requestedSpaceId);
      }
      if (res.data.cursor !== silanClient.getCursor()) {
        silanClient.setCursor(res.data.cursor);
      }
      seedBootstrapChildCaches(queryClient, res.data);
      return res.data;
    },
  });
}

export function useSpaceSnapshot(
  spaceId: string | null,
  opts?: { includeFiles?: boolean; includeArchived?: boolean; enabled?: boolean },
) {
  const includeFiles = opts?.includeFiles ?? false;
  const includeArchived = opts?.includeArchived ?? false;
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
        queryFn: () => silanClient.getSpaceSnapshot(spaceId, { includeFiles: opts?.includeFiles ?? true }),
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

export function useMemoriesQuery(opts?: { enabled?: boolean; limit?: number }) {
  const limit = opts?.limit ?? 200;
  return useQuery<MemoriesBundle>({
    queryKey: queryKeys.memories,
    enabled: opts?.enabled ?? false,
    staleTime: SNAPSHOT_STALE_MS,
    queryFn: async () => {
      const [memPage, conflictsRes] = await Promise.all([
        silanClient.listMemories({
          callerMode: "silan_brain",
          allowCrossSpace: true,
          includeArchived: true,
          limit,
        }),
        silanClient.listMemoryConflicts().catch(() => ({ conflicts: [] as DaemonMemoryConflict[] })),
      ]);
      return { entries: memPage.entries, conflicts: conflictsRes.conflicts };
    },
  });
}

export function usePrivacyAuditQuery(opts?: { enabled?: boolean; limit?: number }) {
  const limit = opts?.limit ?? 40;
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
    staleTime: Infinity,
    queryFn: async () => (await silanClient.listEffects({ limit: 50 })).effects,
  });
}

export function useCommitmentsQuery(enabled: boolean) {
  return useQuery<DaemonCommitment[]>({
    queryKey: queryKeys.commitments,
    enabled,
    staleTime: Infinity,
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

export function useSecretsQuery(enabled: boolean) {
  return useQuery<DaemonSecretMetadata[]>({
    queryKey: queryKeys.secrets,
    enabled,
    staleTime: Infinity,
    queryFn: async () => {
      const res = await silanClient.getWorkspaceBootstrap({ includeArchived: true, includeFiles: false });
      return res.data.vaultSummary.activeSecrets;
    },
  });
}

export function useThreadsQuery(enabled: boolean) {
  return useQuery<WorkspaceThreadSummary[]>({
    queryKey: queryKeys.threads,
    enabled,
    staleTime: Infinity,
    queryFn: async () => {
      const res = await silanClient.getWorkspaceBootstrap({ includeArchived: true, includeFiles: false });
      return res.data.recentThreads;
    },
  });
}
