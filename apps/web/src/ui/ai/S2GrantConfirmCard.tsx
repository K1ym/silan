import { memo, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button, cn } from "@silan/ui/core";
import type { SpendSummaryResponse } from "@/api/silanTypes";
import type { ListWorkspaceGrantsResponse } from "@/api/workspaceGrantsApi";
import type { SpaceSnapshotResponse, WorkspaceBootstrapResponse } from "@/api/workspaceTypes";
import {
  getS2DecisionState,
  purgeShreddedS2Cache,
  s2FiberQueryOptions,
  useCardGrantRevoke,
  useS2Decision,
  workspaceGrantsQueryKey,
} from "@/hooks/useS2Decision";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { queryKeys } from "@/lib/queryKeys";
import { classifyS2BatchQueryError } from "@/lib/s2ResumeOutcome";
import type { S2ExecutionTrace, S2FiberReadSummary } from "@/lib/v05Contracts";
import {
  GRANT_HARD_BOUNDARY_COPY,
  describeGrantOutcomeCopy,
  describeGrantRevokeOutcomeCopy,
  evaluateC2GrantFiber,
  evaluateC3GrantRevokeFiber,
  formatExecutorAndBudgetCopy,
  formatGrantTermDetail,
  formatGrantTermShort,
  isOwnerSessionAndPersonalSpaceValid,
  normalizeFolderPath,
} from "@/ui/ai/s2GrantProposal";
import { Check, CheckCircle, ShieldCheck, Warning, X } from "@/ui/icons";

export interface S2GrantConfirmCardProps {
  spaceId: string;
  fiberId: string;
  trace?: S2ExecutionTrace | null;
  fiber?: S2FiberReadSummary | null;
  reentryOnly?: boolean;
  nowMs?: number;
  onNotify?: (msg: string) => void;
}

/**
 * Compact in-conversation card for C2 pure standing directory entrustment (`c2_entrust`)
 * and C3 natural-language directory authority revocation (`c3_revoke`), both `kind: "confirmation"`, `batchId: null`.
 * - Never fabricates a file batch or activates ordinary `request_confirmation` fibers lacking valid proposals.
 * - Coordinates cleanly with existing in-place revocation via shared `workspaceGrants` cache.
 * - Silently returns `null` on legacy daemons (404/405/501), non-personal/archived spaces, Bot turns, or 410 shred.
 */
export const S2GrantConfirmCard = memo(function S2GrantConfirmCard({
  spaceId,
  fiberId,
  trace = null,
  fiber: injectedFiber = null,
  reentryOnly = false,
  nowMs,
  onNotify,
}: S2GrantConfirmCardProps) {
  const queryClient = useQueryClient();
  const [localExpiredMsg, setLocalExpiredMsg] = useState<string | null>(null);
  const decision = useS2Decision(spaceId, fiberId);
  const decisionState = decision.state;

  const bootstrapQuery = useQuery<WorkspaceBootstrapResponse | null>({
    queryKey: queryKeys.workspaceBootstrap,
    queryFn: () => queryClient.getQueryData<WorkspaceBootstrapResponse>(queryKeys.workspaceBootstrap) ?? null,
    enabled: false,
    staleTime: Infinity,
  });
  const spaceSnapshotQuery = useQuery<SpaceSnapshotResponse | null>({
    queryKey: spaceId ? queryKeys.spaceSnapshot(spaceId) : (["spaceSnapshot", "__none__"] as const),
    queryFn: () => (spaceId ? (queryClient.getQueryData<SpaceSnapshotResponse>(queryKeys.spaceSnapshot(spaceId)) ?? null) : null),
    enabled: false,
    staleTime: Infinity,
  });
  const spendQuery = useQuery<SpendSummaryResponse | null>({
    queryKey: queryKeys.spend,
    queryFn: () => queryClient.getQueryData<SpendSummaryResponse>(queryKeys.spend) ?? null,
    enabled: false,
    staleTime: Infinity,
  });
  const cachedGrantsQuery = useQuery<ListWorkspaceGrantsResponse | null>({
    queryKey: spaceId ? workspaceGrantsQueryKey(spaceId) : (["workspaceGrants", "__none__"] as const),
    queryFn: () => (spaceId ? (queryClient.getQueryData<ListWorkspaceGrantsResponse>(workspaceGrantsQueryKey(spaceId)) ?? null) : null),
    enabled: false,
    staleTime: Infinity,
  });

  const preShredded = Boolean(getS2DecisionState(queryClient, spaceId, fiberId)?.error?.shouldClearStaleDisplay);
  const suspendedToolName = useMemo(() => {
    const calls = trace?.toolCalls;
    if (!calls?.length) return null;
    const hit = calls.find((c) => c.fiberId === fiberId) ?? [...calls].reverse().find((c) => c.status === "suspended");
    return hit?.toolName ?? null;
  }, [trace, fiberId]);

  const preEligible =
    Boolean(spaceId && fiberId) &&
    !preShredded &&
    (suspendedToolName === null || suspendedToolName === "request_confirmation") &&
    isOwnerSessionAndPersonalSpaceValid({
      spaceId,
      bootstrap: bootstrapQuery.data,
      spaceSnapshot: spaceSnapshotQuery.data,
    });

  const fiberQuery = useQuery(
    s2FiberQueryOptions(spaceId, fiberId, {
      enabled: !injectedFiber && preEligible,
    }),
  );

  const fiberQueryErr = useMemo(
    () => (!injectedFiber && fiberQuery.isError ? classifyS2BatchQueryError(fiberQuery.error) : null),
    [injectedFiber, fiberQuery.isError, fiberQuery.error],
  );

  useEffect(() => {
    setLocalExpiredMsg(null);
  }, [spaceId, fiberId]);

  useEffect(() => {
    if (fiberQueryErr?.kind === "shredded" && spaceId) {
      purgeShreddedS2Cache(queryClient, spaceId, { fiberId, detail: fiberQueryErr.detail });
    }
  }, [fiberQueryErr, queryClient, spaceId, fiberId]);

  const fiberShredded = Boolean(decisionState?.error?.shouldClearStaleDisplay) || fiberQueryErr?.kind === "shredded";
  const fiber = injectedFiber ?? (fiberQueryErr ? null : (fiberQuery.data ?? null));

  const c2Evaluated = useMemo(
    () =>
      fiberShredded
        ? null
        : evaluateC2GrantFiber({
            conversationInline: true,
            spaceId,
            fiberId,
            fiber,
            bootstrap: bootstrapQuery.data,
            spaceSnapshot: spaceSnapshotQuery.data,
            nowMs: nowMs ?? Date.now(),
          }),
    [fiberShredded, spaceId, fiberId, fiber, bootstrapQuery.data, spaceSnapshotQuery.data, nowMs],
  );

  const c3Evaluated = useMemo(
    () =>
      fiberShredded || c2Evaluated
        ? null
        : evaluateC3GrantRevokeFiber({
            conversationInline: true,
            spaceId,
            fiberId,
            fiber,
            bootstrap: bootstrapQuery.data,
            spaceSnapshot: spaceSnapshotQuery.data,
            nowMs: nowMs ?? Date.now(),
          }),
    [fiberShredded, c2Evaluated, spaceId, fiberId, fiber, bootstrapQuery.data, spaceSnapshotQuery.data, nowMs],
  );

  const receipt = decisionState?.receipt ?? null;
  const errorInfo = decisionState?.error ?? null;
  const grantOutcome = decisionState?.grantOutcome ?? null;
  const grantRevokeOutcome = decisionState?.grantRevokeOutcome ?? null;
  const requestedGrantDecision = Boolean(decisionState?.requestedGrantDecision);
  const requestedRevokeDecision = decisionState?.requestedGrantDecisionMode === "revoke";

  const effectiveStatus: "suspended" | "confirmed" | "rejected" | "stale" =
    receipt?.action.kind === "confirmed"
      ? "confirmed"
      : receipt?.action.kind === "rejected"
        ? "rejected"
        : receipt?.action.kind === "wake_rejected" || errorInfo?.kind === "wake_rejected"
          ? "stale"
          : fiber?.status === "resumed"
            ? "confirmed"
            : (fiber?.status ?? "suspended");

  const targetGrantId = grantOutcome?.status === "created" ? grantOutcome.grantId : null;
  const { grantState, revokeBusy, revokeResult, grantsShredded, handleRevokeGrant } = useCardGrantRevoke({
    spaceId,
    targetGrantId,
    sourceFiberId: c2Evaluated && effectiveStatus === "confirmed" && grantOutcome?.status !== "failed" ? fiberId : null,
    canonicalMountRoot: c2Evaluated?.proposal.canonicalMountRoot ?? null,
    enabled: Boolean(c2Evaluated && effectiveStatus === "confirmed" && grantOutcome?.status !== "failed" && !fiberShredded),
    bootstrap: bootstrapQuery.data,
    spaceSnapshot: spaceSnapshotQuery.data,
    nowMs,
    onNotify,
  });

  if (grantsShredded || !fiber || (!c2Evaluated && !c3Evaluated)) return null;
  if (reentryOnly && !decisionState && fiber.status !== "suspended") return null;

  const wakeWarningCopy =
    errorInfo && (errorInfo.kind === "wake_rejected" || errorInfo.kind === "already_settled" || errorInfo.kind === "not_found")
      ? redactAllSecrets(errorInfo.notice).cleaned
      : receipt?.action.kind === "wake_rejected"
        ? `${redactAllSecrets(receipt.combinedText).cleaned}。`
        : fiber.status === "stale"
          ? fiber.staleReason
            ? /GrantSupersededByReentrust/i.test(fiber.staleReason)
              ? "原目录持续托付已被新的授权覆盖，本次旧撤权确认卡已失效（未撤销当前新托付），如需收回请重新在对话中说明。"
              : /GrantRevoked/i.test(fiber.staleReason)
                ? "该目录持续托付已撤销，原确认点已失效。"
                : `该确认点已失效（${redactAllSecrets(fiber.staleReason).cleaned}），请重新在对话中说明。`
            : c3Evaluated
              ? "该撤权确认点已失效，请重新在对话中说明。"
              : "该持续托付确认点已失效，请重新在对话中说明。"
          : null;

  const transportErrorCopy =
    errorInfo && (errorInfo.kind === "conflict" || errorInfo.kind === "unknown_outcome" || errorInfo.kind === "error")
      ? redactAllSecrets(errorInfo.notice).cleaned
      : null;

  const continuation = receipt?.continuation ?? null;
  const isDetachedRunning = continuation?.kind === "running_detached";
  const continuationIsError = Boolean(
    continuation &&
      (continuation.kind === "failed" ||
        continuation.kind === "legacy_unsupported" ||
        continuation.kind === "legacy_unknown" ||
        continuation.kind === "no_reply"),
  );
  const continuationCopy =
    effectiveStatus === "confirmed" && !wakeWarningCopy && continuation && continuation.kind !== "not_applicable" && continuation.label
      ? redactAllSecrets(continuation.label).cleaned
      : null;

  // --- Path C3: Natural-language standing directory revocation confirmation card ---
  if (c3Evaluated) {
    const { proposal: revokeProposal, proposalStatus } = c3Evaluated;
    const isExpired = proposalStatus === "expired";
    const safeScope = redactAllSecrets(revokeProposal.canonicalMountRoot).cleaned;
    const safeSummary = redactAllSecrets(fiber.summary || "收回目录持续托付权限").cleaned;

    // Cross-check against live cached `/grants` so in-place revoke & re-entrust never conflict with a pending C3 card.
    const liveGrants =
      cachedGrantsQuery.data?.spaceId === spaceId && cachedGrantsQuery.data.authorizationMode === "explicit_default_b"
        ? cachedGrantsQuery.data.grants
        : null;
    const normScope = normalizeFolderPath(revokeProposal.canonicalMountRoot);
    const matchedLive = liveGrants?.find((g) => g.id === revokeProposal.grantId) ?? null;
    const supersededActive =
      effectiveStatus === "suspended" &&
      Boolean(
        liveGrants?.some(
          (g) =>
            g.id !== revokeProposal.grantId &&
            g.status === "active" &&
            normalizeFolderPath(g.canonicalMountRoot) === normScope,
        ),
      );
    const alreadyRevokedInCache =
      effectiveStatus === "suspended" &&
      !supersededActive &&
      matchedLive?.status === "revoked";

    const cacheConflictCopy = supersededActive
      ? "原目录持续托付已被新的授权覆盖，此旧撤权确认卡已失效（不会误撤当前新托付），如需收回请重新在对话中说明。"
      : alreadyRevokedInCache
        ? "该目录持续托付已在其他位置收回，后续改动将重新请你确认（已保存的本地文件保留）。"
        : null;

    const effectiveWakeWarning = wakeWarningCopy ?? cacheConflictCopy;
    const revokeOutcomeBanner =
      effectiveStatus === "confirmed"
        ? describeGrantRevokeOutcomeCopy({ requestedRevokeDecision, grantRevokeOutcome })
        : null;
    const revokeFailed = revokeOutcomeBanner?.tone === "red";
    const revokeUnconfirmed = revokeOutcomeBanner?.tone === "amber";
    const hasAnyError = Boolean(transportErrorCopy || revokeFailed || continuationIsError);
    const canDecide =
      effectiveStatus === "suspended" &&
      !isExpired &&
      !decision.isSubmitting &&
      !decision.isDisabled &&
      !effectiveWakeWarning;

    const handleConfirmRevoke = async () => {
      if (!canDecide) return;
      const res = await decision.submit({
        approved: true,
        continueRun: true,
        grantDecision: { mode: "revoke", proposalDigestSha256: revokeProposal.proposalDigestSha256 },
        entrySource: "inline_card",
      });
      if (res.deduplicated) return;
      if (res.error) onNotify?.(res.error.toast);
      else if (res.receipt) onNotify?.(res.receipt.toast);
    };

    const handleCancelRevoke = async () => {
      if (effectiveStatus !== "suspended" || decision.isSubmitting || decision.isDisabled || Boolean(effectiveWakeWarning)) return;
      const res = await decision.submit({
        approved: false,
        reason: "用户取消收回目录持续托付",
        continueRun: false,
        entrySource: "inline_card",
      });
      if (res.deduplicated) return;
      if (res.error) onNotify?.(res.error.toast);
      else if (res.receipt) onNotify?.(res.receipt.toast);
    };

    if (effectiveStatus === "rejected" && !transportErrorCopy && !effectiveWakeWarning) {
      return (
        <section
          aria-label="收回目录持续托付确认卡"
          data-a3-grant-card="rejected"
          data-a3-card-mode="c3_revoke"
          className="silan-once-card silan-once-card-settled"
        >
          <div className="flex flex-wrap items-center gap-2 text-meta text-ink-2">
            <Badge tone="neutral" pill>已取消</Badge>
            <span className="font-medium text-ink">{safeSummary}</span>
          </div>
          <p className="text-micro leading-relaxed text-ink-3">已取消收回目录持续托付，当前目录授权保持不变，未改动任何文件。</p>
        </section>
      );
    }

    const badgeTone =
      decision.isSubmitting
        ? "accent"
        : effectiveStatus === "suspended"
          ? supersededActive
            ? "amber"
            : alreadyRevokedInCache
              ? "neutral"
              : "amber"
          : effectiveStatus === "confirmed"
            ? revokeFailed
              ? "red"
              : revokeUnconfirmed || continuationIsError
                ? "amber"
                : grantRevokeOutcome?.status === "revoked"
                  ? "green"
                  : "neutral"
            : "amber";

    const badgeLabel =
      decision.pendingAction === "approve"
        ? "收回中…"
        : decision.pendingAction === "reject"
          ? "取消中…"
          : effectiveStatus === "suspended"
            ? supersededActive
              ? "已失效"
              : alreadyRevokedInCache
                ? "此前已收回"
                : isExpired
                  ? "原托付已到期"
                  : "待确认 · 收回权限"
            : effectiveStatus === "confirmed"
              ? revokeFailed
                ? "撤权未生效"
                : revokeUnconfirmed
                  ? "待核对撤权"
                  : grantRevokeOutcome?.status === "revoked"
                    ? "已收回目录权限"
                    : grantRevokeOutcome?.status === "already_revoked"
                      ? "此前已收回"
                      : "已处理"
              : "已失效";

    return (
      <section
        aria-label="收回目录持续托付确认卡"
        data-a3-grant-card={effectiveStatus}
        data-a3-card-mode="c3_revoke"
        className={cn(
          "silan-once-card",
          canDecide ? "silan-once-card-pending" : hasAnyError ? "silan-once-card-danger" : null,
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 text-ui font-medium text-ink">
            {hasAnyError ? (
              <Warning size={14} className="shrink-0 text-red" />
            ) : grantRevokeOutcome?.status === "revoked" ? (
              <CheckCircle size={14} className="shrink-0 text-green" />
            ) : (
              <ShieldCheck size={14} className={cn("shrink-0", canDecide ? "text-amber" : "text-ink-3")} />
            )}
            <span className="truncate">{safeSummary}</span>
          </div>
          <Badge tone={badgeTone} pill>{badgeLabel}</Badge>
        </div>

        <div className="silan-once-facts">
          <div className="silan-once-fact-row text-meta">
            <span className="text-micro text-ink-3">具体影响</span>
            <span className="text-micro leading-relaxed text-ink-2">
              停用该目录后续自动修改权限，之后改动前会重新请你确认（不动已写稿件，不删除也不自动撤回本地文件）
            </span>
          </div>

          <div className="silan-once-fact-row text-meta">
            <span className="text-micro text-ink-3">作用范围</span>
            <div className="min-w-0 text-ink">
              <span className="silan-once-path font-mono text-micro text-ink">{safeScope}</span>
              <span className="mt-0.5 block text-micro text-ink-3">仅收回此目录持续托付（不影响同空间其他目录）</span>
            </div>
          </div>

          <div className="silan-once-fact-row text-meta">
            <span className="text-micro text-ink-3">原有效期</span>
            <span className="text-micro leading-relaxed text-ink-2">{formatGrantTermShort(revokeProposal.term)}</span>
          </div>

          <div className="silan-once-fact-row text-meta">
            <span className="text-micro text-ink-3">独立边界</span>
            <span className="text-micro leading-relaxed text-ink-2">撤权不等同于「撤回改动」，也不触发「彻底遗忘」</span>
          </div>
        </div>

        {effectiveStatus === "suspended" && isExpired && !effectiveWakeWarning && (
          <div className="flex items-start gap-1.5 rounded-row border border-line-amber bg-amber-tint px-2.5 py-2 text-meta text-ink">
            <Warning size={13.5} className="mt-0.5 shrink-0 text-amber" />
            <span>该目录持续托付已到期失效，无需再次收回，后续改动均会重新请你确认。</span>
          </div>
        )}

        {effectiveWakeWarning && (
          <div className="flex items-start gap-1.5 rounded-row border border-line-amber bg-amber-tint px-2.5 py-2 text-meta text-ink">
            <Warning size={13.5} className="mt-0.5 shrink-0 text-amber" />
            <span>{effectiveWakeWarning}</span>
          </div>
        )}

        {revokeOutcomeBanner && (
          <div
            role={revokeOutcomeBanner.tone === "red" ? "alert" : undefined}
            className={cn(
              "flex items-start gap-1.5 rounded-row border px-2.5 py-2 text-meta",
              revokeOutcomeBanner.tone === "red"
                ? "border-line-danger bg-red-tint text-red"
                : revokeOutcomeBanner.tone === "amber"
                  ? "border-line-amber bg-amber-tint text-ink"
                  : revokeOutcomeBanner.tone === "green"
                    ? "border-line-soft bg-green-tint text-green"
                    : "border-line-soft bg-canvas text-ink-2",
            )}
          >
            {revokeOutcomeBanner.tone === "green" ? (
              <CheckCircle size={13.5} className="mt-0.5 shrink-0" />
            ) : revokeOutcomeBanner.tone === "neutral" ? (
              <ShieldCheck size={13.5} className="mt-0.5 shrink-0 text-ink-3" />
            ) : (
              <Warning size={13.5} className={cn("mt-0.5 shrink-0", revokeOutcomeBanner.tone === "amber" && "text-amber")} />
            )}
            <span>{revokeOutcomeBanner.text}</span>
          </div>
        )}

        {continuationCopy && (
          <div
            role={continuationIsError ? "alert" : undefined}
            className={cn(
              "flex items-start gap-1.5 rounded-row border px-2.5 py-1.5 text-micro leading-relaxed",
              continuationIsError
                ? "border-line-danger bg-red-tint text-red"
                : continuation?.kind === "suspended_again"
                  ? "border-line-amber bg-amber-tint text-ink"
                  : "border-line-soft bg-canvas text-ink-2",
            )}
          >
            {continuationIsError && <Warning size={13.5} className="mt-0.5 shrink-0" />}
            <span>{continuationCopy}</span>
          </div>
        )}

        {transportErrorCopy && (
          <div role="alert" className="flex items-start gap-1.5 rounded-row border border-line-danger bg-red-tint px-2.5 py-2 text-meta text-red">
            <Warning size={13.5} className="mt-0.5 shrink-0" />
            <span>{transportErrorCopy}</span>
          </div>
        )}

        {effectiveStatus === "suspended" && !effectiveWakeWarning && !decision.isDisabled && (
          <div className="flex flex-wrap items-center gap-2">
            {!isExpired && (
              <Button size="xs" variant="primary" data-action="revoke-confirm" disabled={decision.isSubmitting} onClick={() => void handleConfirmRevoke()}>
                <Check size={12} />
                <span>{decision.pendingAction === "approve" ? "收回中…" : "确认收回权限"}</span>
              </Button>
            )}
            <Button size="xs" variant="ghost" data-action="revoke-reject" disabled={decision.isSubmitting} onClick={() => void handleCancelRevoke()}>
              <X size={12} />
              <span>{decision.pendingAction === "reject" ? "取消中…" : "取消"}</span>
            </Button>
          </div>
        )}
      </section>
    );
  }

  // --- Path C2: Pure standing directory entrustment confirmation card ---
  const { proposal, proposalStatus } = c2Evaluated!;
  const isExpired = proposalStatus === "expired" || Boolean(localExpiredMsg);
  const activeLiveGrant = grantState.kind === "active" ? grantState.grant : null;
  const isGrantRevoked = grantState.kind === "revoked";
  const isGrantExpired = grantState.kind === "expired";
  const isGrantGone = grantState.kind === "gone";

  const rawGrantNotice =
    effectiveStatus === "confirmed"
      ? describeGrantOutcomeCopy({ kind: "c2", requestedGrantDecision, grantOutcome })
      : null;
  const grantFailed = rawGrantNotice?.tone === "red";
  const grantUnconfirmed = rawGrantNotice?.tone === "amber";

  const liveGrantBanner: { tone: "green" | "amber" | "red" | "neutral"; text: string } | null = (() => {
    if (effectiveStatus !== "confirmed") return null;
    if (rawGrantNotice && (rawGrantNotice.tone === "red" || rawGrantNotice.tone === "amber")) {
      return rawGrantNotice;
    }
    if (isGrantRevoked) {
      return {
        tone: "neutral",
        text: revokeResult?.ok
          ? revokeResult.notice
          : "该目录持续托付已收回，后续改动将重新请你确认（已保存的本地改动保留）。",
      };
    }
    if (isGrantExpired) {
      return {
        tone: "neutral",
        text: "该目录持续托付已到期失效，后续改动将重新请你确认。",
      };
    }
    if (isGrantGone) {
      return {
        tone: "neutral",
        text: "该目录持续托付当前已不在生效列表，后续改动将重新请你确认。",
      };
    }
    if (activeLiveGrant) {
      return {
        tone: "green",
        text: `已开启该目录持续托付（${formatGrantTermShort(activeLiveGrant.term)}），后续范围内常规修改将直接推进。`,
      };
    }
    if (grantOutcome?.status === "created") {
      const suffix = grantState.kind === "loading" ? "正在核对实时授权状态…" : "";
      return {
        tone: "green",
        text: `已开启该目录持续托付（${formatGrantTermShort(grantOutcome.term)}），后续范围内常规修改将直接推进。${suffix}`,
      };
    }
    return null;
  })();

  const canDecide =
    effectiveStatus === "suspended" &&
    !decision.isSubmitting &&
    !decision.isDisabled &&
    !wakeWarningCopy;

  const safeScope = redactAllSecrets(activeLiveGrant?.canonicalMountRoot ?? proposal.canonicalMountRoot).cleaned;
  const safeSummary = redactAllSecrets(fiber.summary || "开启目录持续托付").cleaned;
  const executorBudgetCopy = formatExecutorAndBudgetCopy(spendQuery.data ?? bootstrapQuery.data?.spend ?? null);
  const hasAnyError = Boolean(transportErrorCopy || grantFailed || continuationIsError || (revokeResult && !revokeResult.ok));

  const handleConfirm = async () => {
    if (!canDecide || isExpired) return;
    if (proposal.term.kind === "finite" && proposal.term.expiresAtMs <= (nowMs ?? Date.now())) {
      setLocalExpiredMsg("该持续托付提案已过期，未生效；如需授权请重新在对话中说明。");
      return;
    }
    const res = await decision.submit({
      approved: true,
      continueRun: true,
      grantDecision: { mode: "entrust", proposalDigestSha256: proposal.proposalDigestSha256 },
      entrySource: "inline_card",
    });
    if (res.deduplicated) return;
    if (res.error) onNotify?.(res.error.toast);
    else if (res.receipt) onNotify?.(res.receipt.toast);
  };

  const handleCancel = async () => {
    if (!canDecide) return;
    const res = await decision.submit({
      approved: false,
      reason: "用户取消持续目录托付",
      continueRun: false,
      entrySource: "inline_card",
    });
    if (res.deduplicated) return;
    if (res.error) onNotify?.(res.error.toast);
    else if (res.receipt) onNotify?.(res.receipt.toast);
  };

  if (effectiveStatus === "rejected" && !transportErrorCopy && !wakeWarningCopy) {
    return (
      <section aria-label="目录持续托付确认卡" data-a3-grant-card="rejected" className="silan-once-card silan-once-card-settled">
        <div className="flex flex-wrap items-center gap-2 text-meta text-ink-2">
          <Badge tone="neutral" pill>已取消</Badge>
          <span className="font-medium text-ink">{safeSummary}</span>
        </div>
        <p className="text-micro leading-relaxed text-ink-3">已取消目录持续托付，原目录保持仅可读，未变更任何权限。</p>
      </section>
    );
  }

  const badgeTone =
    decision.isSubmitting
      ? "accent"
      : effectiveStatus === "suspended"
        ? "amber"
        : effectiveStatus === "confirmed"
          ? grantFailed
            ? "red"
            : grantUnconfirmed || continuationIsError
              ? "amber"
              : isDetachedRunning
                ? "accent"
                : isGrantRevoked || isGrantExpired || isGrantGone
                  ? "neutral"
                  : activeLiveGrant || grantOutcome?.status === "created"
                    ? "green"
                    : "neutral"
          : "amber";

  const badgeLabel =
    decision.pendingAction === "approve"
      ? "开启中…"
      : decision.pendingAction === "reject"
        ? "取消中…"
        : effectiveStatus === "suspended"
          ? isExpired
            ? "提案已过期"
            : "待确认 · 持续范围"
          : effectiveStatus === "confirmed"
            ? grantFailed
              ? "托付未生效"
              : grantUnconfirmed
                ? "待核对托付"
                : isDetachedRunning
                  ? "已托付 · 后台继续中"
                  : isGrantRevoked
                    ? "持续托付已收回"
                    : isGrantExpired
                      ? "持续托付已到期"
                      : isGrantGone
                        ? "持续托付未生效"
                        : activeLiveGrant || grantOutcome?.status === "created"
                          ? "已开启持续托付"
                          : "已处理"
            : "已失效";

  return (
    <section
      aria-label="目录持续托付确认卡"
      data-a3-grant-card={effectiveStatus}
      data-a3-card-mode="c2_entrust"
      className={cn(
        "silan-once-card",
        effectiveStatus === "suspended" && !isExpired ? "silan-once-card-pending" : hasAnyError ? "silan-once-card-danger" : null,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-ui font-medium text-ink">
          {hasAnyError ? (
            <Warning size={14} className="shrink-0 text-red" />
          ) : effectiveStatus === "confirmed" && !isGrantRevoked && !isGrantExpired && !isGrantGone && (activeLiveGrant || grantOutcome?.status === "created") ? (
            <CheckCircle size={14} className="shrink-0 text-green" />
          ) : (
            <ShieldCheck size={14} className={cn("shrink-0", effectiveStatus === "suspended" ? "text-amber" : "text-ink-3")} />
          )}
          <span className="truncate">{safeSummary}</span>
        </div>
        <Badge tone={badgeTone} pill>{badgeLabel}</Badge>
      </div>

      <div className="silan-once-facts">
        <div className="silan-once-fact-row text-meta">
          <span className="text-micro text-ink-3">具体范围</span>
          <span className="text-micro leading-relaxed text-ink-2">
            读取、修改与整理该目录内本地文件（范围内默认直接推进，本地改动均可查可撤回；本次不执行文件写入）
          </span>
        </div>

        <div className="silan-once-fact-row text-meta">
          <span className="text-micro text-ink-3">谁来执行</span>
          <span className="text-micro leading-relaxed text-ink-2">{executorBudgetCopy}</span>
        </div>

        <div className="silan-once-fact-row text-meta">
          <span className="text-micro text-ink-3">作用范围</span>
          <div className="min-w-0 text-ink">
            <span className="silan-once-path font-mono text-micro text-ink">{safeScope}</span>
            <span className="mt-0.5 block text-micro text-ink-3">仅限此目录（不含其他目录、笔记或空间）</span>
          </div>
        </div>

        <div className="silan-once-fact-row text-meta">
          <span className="text-micro text-ink-3">适用多久</span>
          <span className="text-micro leading-relaxed text-ink-2">
            {isGrantRevoked
              ? "已收回（后续改动将重新请你确认）"
              : isGrantExpired
                ? "已到期失效（后续改动将重新请你确认）"
                : formatGrantTermDetail(activeLiveGrant?.term ?? proposal.term)}
          </span>
        </div>

        <div className="silan-once-fact-row text-meta">
          <span className="text-micro text-ink-3">始终确认</span>
          <span className="text-micro leading-relaxed text-ink-2">{GRANT_HARD_BOUNDARY_COPY}</span>
        </div>
      </div>

      {effectiveStatus === "suspended" && isExpired && (
        <div className="flex items-start gap-1.5 rounded-row border border-line-amber bg-amber-tint px-2.5 py-2 text-meta text-ink">
          <Warning size={13.5} className="mt-0.5 shrink-0 text-amber" />
          <span>{localExpiredMsg ?? "该持续托付提案已过期，未生效；如需授权请重新在对话中说明。"}</span>
        </div>
      )}

      {wakeWarningCopy && (
        <div className="flex items-start gap-1.5 rounded-row border border-line-amber bg-amber-tint px-2.5 py-2 text-meta text-ink">
          <Warning size={13.5} className="mt-0.5 shrink-0 text-amber" />
          <span>{wakeWarningCopy}</span>
        </div>
      )}

      {liveGrantBanner && (
        <div
          role={liveGrantBanner.tone === "red" ? "alert" : undefined}
          className={cn(
            "flex items-start gap-1.5 rounded-row border px-2.5 py-2 text-meta",
            liveGrantBanner.tone === "red"
              ? "border-line-danger bg-red-tint text-red"
              : liveGrantBanner.tone === "amber"
                ? "border-line-amber bg-amber-tint text-ink"
                : liveGrantBanner.tone === "green"
                  ? "border-line-soft bg-green-tint text-green"
                  : "border-line-soft bg-canvas text-ink-2",
          )}
        >
          {liveGrantBanner.tone === "green" ? (
            <CheckCircle size={13.5} className="mt-0.5 shrink-0" />
          ) : liveGrantBanner.tone === "neutral" ? (
            <ShieldCheck size={13.5} className="mt-0.5 shrink-0 text-ink-3" />
          ) : (
            <Warning size={13.5} className={cn("mt-0.5 shrink-0", liveGrantBanner.tone === "amber" && "text-amber")} />
          )}
          <span>{liveGrantBanner.text}</span>
        </div>
      )}

      {revokeResult && !revokeResult.ok && (
        <div role="alert" className="flex items-start gap-1.5 rounded-row border border-line-danger bg-red-tint px-2.5 py-2 text-meta text-red">
          <Warning size={13.5} className="mt-0.5 shrink-0" />
          <span>{revokeResult.notice}</span>
        </div>
      )}

      {continuationCopy && (
        <div
          role={continuationIsError ? "alert" : undefined}
          className={cn(
            "flex items-start gap-1.5 rounded-row border px-2.5 py-1.5 text-micro leading-relaxed",
            continuationIsError
              ? "border-line-danger bg-red-tint text-red"
              : continuation?.kind === "suspended_again"
                ? "border-line-amber bg-amber-tint text-ink"
                : isDetachedRunning
                  ? "border-line bg-inset text-ink"
                  : "border-line-soft bg-canvas text-ink-2",
          )}
        >
          {continuationIsError && <Warning size={13.5} className="mt-0.5 shrink-0" />}
          <span>{continuationCopy}</span>
        </div>
      )}

      {transportErrorCopy && (
        <div role="alert" className="flex items-start gap-1.5 rounded-row border border-line-danger bg-red-tint px-2.5 py-2 text-meta text-red">
          <Warning size={13.5} className="mt-0.5 shrink-0" />
          <span>{transportErrorCopy}</span>
        </div>
      )}

      {effectiveStatus === "confirmed" && activeLiveGrant && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2">
          <span className="text-micro text-ink-4">收回权限后后续改动须重新确认，已保存的本地改动保留</span>
          <Button
            size="xs"
            variant="secondary"
            data-action="revoke-grant"
            disabled={revokeBusy}
            onClick={() => void handleRevokeGrant(activeLiveGrant.id)}
          >
            <X size={12} />
            <span>{revokeBusy ? "收回中…" : "收回目录权限"}</span>
          </Button>
        </div>
      )}

      {canDecide && (
        <div className="flex flex-wrap items-center gap-2">
          {!isExpired && (
            <Button size="xs" variant="primary" data-action="entrust-confirm" disabled={decision.isSubmitting} onClick={() => void handleConfirm()}>
              <Check size={12} />
              <span>{decision.pendingAction === "approve" ? "开启中…" : "确认并开启"}</span>
            </Button>
          )}
          <Button size="xs" variant="ghost" data-action="entrust-reject" disabled={decision.isSubmitting} onClick={() => void handleCancel()}>
            <X size={12} />
            <span>{decision.pendingAction === "reject" ? "取消中…" : "取消"}</span>
          </Button>
        </div>
      )}
    </section>
  );
});
