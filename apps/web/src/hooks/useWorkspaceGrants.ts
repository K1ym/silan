/**
 * Cohesive standing directory grant query & single-flight in-place revocation hooks.
 * Backed exclusively by `GET /api/spaces/:id/grants` and `POST /api/spaces/:id/grants/:grantId/revoke`.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { queryOptions, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { SilanApiError } from "../api/silanTransport.ts";
import type { JsonRequester } from "../api/workspaceApi.ts";
import {
  listWorkspaceGrants,
  revokeWorkspaceGrant,
  type ListWorkspaceGrantsResponse,
  type RevokeWorkspaceGrantOutcome,
} from "../api/workspaceGrantsApi.ts";
import type { SpaceSnapshotResponse, WorkspaceBootstrapResponse } from "../api/workspaceTypes.ts";
import { redactAllSecrets } from "../lib/promptHelpers.ts";
import { queryKeys } from "../lib/queryKeys.ts";
import { resolveActiveGrantForCard, type ResolvedCardGrantState } from "../ui/ai/s2GrantProposal.ts";

export interface RevokeGrantActionResult {
  deduplicated: boolean;
  ok: boolean;
  outcome: RevokeWorkspaceGrantOutcome | null;
  kind: "revoked" | "already_revoked" | "already_expired" | "shredded" | "not_found" | "forbidden" | "unknown_outcome" | "error";
  toast: string;
  notice: string;
}

const inFlightGrantRevokeByClient = new WeakMap<QueryClient, Map<string, Promise<RevokeGrantActionResult>>>();

function getGrantRevokeMap(qc: QueryClient): Map<string, Promise<RevokeGrantActionResult>> {
  let map = inFlightGrantRevokeByClient.get(qc);
  if (!map) {
    map = new Map();
    inFlightGrantRevokeByClient.set(qc, map);
  }
  return map;
}

function scrub(text: string): string {
  return redactAllSecrets(text).cleaned;
}

function clearShreddedSpaceGrantCache(qc: QueryClient, spaceId: string): void {
  qc.removeQueries({ queryKey: workspaceGrantsQueryKey(spaceId), exact: true });
  qc.removeQueries({ queryKey: ["s2Batch", spaceId] });
  qc.removeQueries({ queryKey: ["s2Fiber", spaceId] });
  qc.removeQueries({ queryKey: queryKeys.s2Batches(spaceId), exact: true });
  qc.removeQueries({ queryKey: ["s2Decision", spaceId] });
}

export function workspaceGrantsQueryKey(spaceId: string) {
  return ["workspaceGrants", spaceId] as const;
}

/** Lazy read-only query for real standing directory grants (`GET /api/spaces/:id/grants`, zero retries on legacy 404/403). */
export function workspaceGrantsQueryOptions(
  spaceId: string | null,
  opts: { enabled: boolean; requester?: JsonRequester },
) {
  return queryOptions<ListWorkspaceGrantsResponse>({
    queryKey: spaceId ? workspaceGrantsQueryKey(spaceId) : (["workspaceGrants", "__none__"] as const),
    enabled: Boolean(spaceId) && opts.enabled,
    retry: false,
    staleTime: 15_000,
    queryFn: () => listWorkspaceGrants(spaceId!, undefined, opts.requester),
  });
}

export function useWorkspaceGrantsQuery(
  spaceId: string | null,
  opts: { enabled: boolean; requester?: JsonRequester },
) {
  return useQuery(workspaceGrantsQueryOptions(spaceId, opts));
}

/** Single-flight in-place revocation via `POST /api/spaces/:id/grants/:grantId/revoke` (never auto-replays unknown results). */
export async function revokeSpaceWorkspaceGrant(
  qc: QueryClient,
  input: { spaceId: string; grantId: string; reason?: string; requester?: JsonRequester },
): Promise<RevokeGrantActionResult> {
  const { spaceId, grantId, reason, requester } = input;
  const flightKey = `${spaceId}\0${grantId}`;
  const inFlight = getGrantRevokeMap(qc);
  const existing = inFlight.get(flightKey);
  if (existing) {
    const shared = await existing;
    return { ...shared, deduplicated: true };
  }

  const run = (async (): Promise<RevokeGrantActionResult> => {
    try {
      const outcome = await revokeWorkspaceGrant(spaceId, grantId, reason ? { reason } : {}, requester);
      qc.setQueryData<ListWorkspaceGrantsResponse | undefined>(workspaceGrantsQueryKey(spaceId), (prev) => {
        if (!prev) return prev;
        const found = prev.grants.some((g) => g.id === outcome.grant.id);
        return {
          ...prev,
          grants: found
            ? prev.grants.map((g) => (g.id === outcome.grant.id ? outcome.grant : g))
            : [...prev.grants, outcome.grant],
        };
      });
      await Promise.all([
        qc.invalidateQueries({ queryKey: workspaceGrantsQueryKey(spaceId) }),
        qc.invalidateQueries({ queryKey: queryKeys.trustCells(spaceId) }),
        qc.invalidateQueries({ queryKey: queryKeys.s2Batches(spaceId) }),
        qc.invalidateQueries({ queryKey: ["s2Batch", spaceId] }),
        qc.invalidateQueries({ queryKey: ["s2Fiber", spaceId] }),
        qc.invalidateQueries({ queryKey: queryKeys.spaceSnapshot(spaceId) }),
      ]);
      if (outcome.alreadyRevoked) {
        return {
          deduplicated: false, ok: true, outcome, kind: "already_revoked",
          toast: "该目录持续托付此前已收回",
          notice: "该目录持续托付此前已收回，后续改动均须重新请你确认（已保存改动保留）。",
        };
      }
      if (outcome.alreadyExpired) {
        return {
          deduplicated: false, ok: true, outcome, kind: "already_expired",
          toast: "该目录持续托付已到期失效",
          notice: "该目录持续托付已到期失效，后续改动均须重新请你确认。",
        };
      }
      const extraParts: string[] = [];
      if (outcome.abortedRunCount > 0) extraParts.push(`已中止 ${outcome.abortedRunCount} 个在跑任务`);
      if (outcome.staledFiberIds.length > 0) extraParts.push(`已关闭 ${outcome.staledFiberIds.length} 个关联待确认项`);
      const extra = extraParts.length > 0 ? `；${extraParts.join("，")}` : "";
      return {
        deduplicated: false, ok: true, outcome, kind: "revoked",
        toast: "已收回该目录后续持续托付",
        notice: `已收回该目录后续持续托付${extra}；已保存的本地改动保留，未触发撤回。`,
      };
    } catch (err) {
      if (err instanceof SilanApiError) {
        const detail = scrub(err.message || err.code || `HTTP ${err.status}`);
        const probe = `${err.code} ${err.message} ${typeof err.details?.error === "string" ? err.details.error : ""}`;
        if (err.status === 410 || /CompartmentShredded/i.test(probe)) {
          clearShreddedSpaceGrantCache(qc, spaceId);
          return {
            deduplicated: false, ok: false, outcome: null, kind: "shredded",
            toast: "相关数据已彻底遗忘，权限已同步失效",
            notice: "相关数据已彻底遗忘，已停止操作并清理失效授权状态。",
          };
        }
        if (err.status === 404) {
          await qc.invalidateQueries({ queryKey: workspaceGrantsQueryKey(spaceId) });
          return {
            deduplicated: false, ok: false, outcome: null, kind: "not_found",
            toast: "未找到该持续托付，可能已失效或被清理",
            notice: "未找到该持续托付记录，已刷新最新授权状态。",
          };
        }
        if (err.status === 401 || err.status === 403) {
          return {
            deduplicated: false, ok: false, outcome: null, kind: "forbidden",
            toast: "当前身份无权收回该目录持续托付",
            notice: `当前身份无权收回该目录持续托付（${detail}），原权限状态未变更。`,
          };
        }
        if (err.status === 408 || err.status >= 500 || err.code === "InvalidResponseEnvelope") {
          await qc.invalidateQueries({ queryKey: workspaceGrantsQueryKey(spaceId) });
          return {
            deduplicated: false, ok: false, outcome: null, kind: "unknown_outcome",
            toast: "撤权结果未知，请刷新核对当前授权状态",
            notice: `连接中断或响应异常，本次撤权结果未知（${detail}）。系统不会自动重放，请先核对当前授权状态。`,
          };
        }
        return {
          deduplicated: false, ok: false, outcome: null, kind: "error",
          toast: `收回权限失败：${detail}`,
          notice: `收回目录持续托付失败（${detail}），请核对当前状态。`,
        };
      }
      await qc.invalidateQueries({ queryKey: workspaceGrantsQueryKey(spaceId) });
      const msg = scrub(err instanceof Error && err.message.trim() ? err.message.trim() : "网络连接异常");
      return {
        deduplicated: false, ok: false, outcome: null, kind: "unknown_outcome",
        toast: "撤权结果未知，请刷新核对当前授权状态",
        notice: `连接中断，本次撤权结果未知（${msg}）。系统不会自动重放，请核对当前授权状态。`,
      };
    } finally {
      inFlight.delete(flightKey);
    }
  })();

  inFlight.set(flightKey, run);
  return run;
}

/** Shared hook verifying live `/grants` state and wiring single-flight in-place revocation for C1/C2/grant-hit cards. */
export function useCardGrantRevoke(params: {
  spaceId: string;
  targetGrantId?: string | null;
  sourceFiberId?: string | null;
  sourceBatchId?: string | null;
  proposalDigestSha256?: string | null;
  canonicalMountRoot?: string | null;
  enabled: boolean;
  bootstrap?: WorkspaceBootstrapResponse | null;
  spaceSnapshot?: SpaceSnapshotResponse | null;
  nowMs?: number;
  onNotify?: (msg: string) => void;
}): {
  grantState: ResolvedCardGrantState;
  revokeBusy: boolean;
  revokeResult: RevokeGrantActionResult | null;
  grantsShredded: boolean;
  handleRevokeGrant: (grantId: string) => Promise<void>;
} {
  const {
    spaceId, targetGrantId = null, sourceFiberId = null, sourceBatchId = null, proposalDigestSha256 = null,
    canonicalMountRoot = null, enabled, bootstrap = null, spaceSnapshot = null, nowMs, onNotify,
  } = params;
  const queryClient = useQueryClient();
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeResult, setRevokeResult] = useState<RevokeGrantActionResult | null>(null);

  const hasGrantTarget = Boolean(spaceId && (targetGrantId?.trim() || sourceFiberId?.trim() || sourceBatchId?.trim()));
  const grantsQuery = useWorkspaceGrantsQuery(spaceId || null, { enabled: enabled && hasGrantTarget });

  const grantsShredded = useMemo(() => {
    const err = grantsQuery.error;
    if (!(err instanceof SilanApiError)) return false;
    const probe = `${err.code} ${err.message} ${typeof err.details?.error === "string" ? err.details.error : ""}`;
    return err.status === 410 || /CompartmentShredded/i.test(probe);
  }, [grantsQuery.error]);

  useEffect(() => {
    setRevokeResult(null);
  }, [spaceId, targetGrantId, sourceFiberId, sourceBatchId]);

  useEffect(() => {
    if (grantsShredded && spaceId) {
      clearShreddedSpaceGrantCache(queryClient, spaceId);
    }
  }, [grantsShredded, queryClient, spaceId]);

  const grantState = useMemo<ResolvedCardGrantState>(
    () =>
      resolveActiveGrantForCard({
        spaceId,
        targetGrantId,
        sourceFiberId,
        sourceBatchId,
        proposalDigestSha256,
        canonicalMountRoot,
        grantsResponse: grantsQuery.data ?? null,
        grantsLoading: grantsQuery.isLoading,
        grantsError: grantsQuery.isError ? grantsQuery.error : null,
        bootstrap,
        spaceSnapshot,
        nowMs,
      }),
    [
      spaceId, targetGrantId, sourceFiberId, sourceBatchId, proposalDigestSha256, canonicalMountRoot,
      grantsQuery.data, grantsQuery.isLoading, grantsQuery.isError, grantsQuery.error,
      bootstrap, spaceSnapshot, nowMs,
    ],
  );

  const handleRevokeGrant = useCallback(
    async (grantId: string) => {
      if (!spaceId || !grantId || revokeBusy) return;
      setRevokeBusy(true);
      try {
        const res = await revokeSpaceWorkspaceGrant(queryClient, {
          spaceId,
          grantId,
          reason: "用户主动收回目录持续托付",
        });
        if (res.deduplicated) return;
        setRevokeResult(res);
        onNotify?.(res.toast);
      } finally {
        setRevokeBusy(false);
      }
    },
    [queryClient, spaceId, revokeBusy, onNotify],
  );

  return { grantState, revokeBusy, revokeResult, grantsShredded, handleRevokeGrant };
}
