/**
 * Shared per-(spaceId, fiberId) S2 decision state & single-flight submitter backed by TanStack Query cache.
 * - All 3 UI entry points (Timeline, Conversation Batch Card, Workbench Batch Card) share one in-flight
 *   request and one settled/error state per `(spaceId, fiberId)` via the active `QueryClient`.
 * - Strictly in-memory within the active QueryClient with bounded GC (inherits QueryClient `gcTime`, no
 *   localStorage/persistence, no raw file diffs/contents retained inside decision entries).
 * - Handles 409 refresh, 410 stale-cache cleanup, unknown-outcome verification, and legacy fallback cleanly.
 */

import { useCallback, useEffect } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { resumeS2FiberWithMeta, type ResumeS2FiberRequestBody } from "../api/s2Api.ts";
import {
  getCachedS2RunStatus,
  isDetachedRunTerminal,
  isIncomingDetachedRunStale,
  isPersonalDetachedRunEnabled,
  registerTrackedDetachedRun,
  subscribeS2RunStatusEvents,
  type S2RunStatusSyncEvent,
} from "../api/s2RunApi.ts";
import type { DetachedRunStatusView } from "../api/silanWebLiveTypes.ts";
import type { JsonRequester } from "../api/workspaceApi.ts";
import type { ListWorkspaceGrantsResponse } from "../api/workspaceGrantsApi.ts";
import type { SpaceSnapshotResponse, WorkspaceBootstrapResponse } from "../api/workspaceTypes.ts";
import { queryKeys } from "../lib/queryKeys.ts";
import {
  classifyS2ResumeError,
  describeS2ResumeReceipt,
  reconcileDetachedContinuationReceipt,
  type S2ResumeErrorInfo,
  type S2ResumeReceipt,
} from "../lib/s2ResumeOutcome.ts";
import type {
  BatchCoEditManifest,
  S2ExecutionTrace,
  S2FiberReadSummary,
  S2FiberResumeOutcome,
  S2WakeRejectedOutcome,
  WorkspaceGrantDecision,
  WorkspaceGrantOutcome,
  WorkspaceGrantRevokeOutcome,
} from "../lib/v05Contracts.ts";
import type { ConversationTurn } from "../types/domain.ts";
import {
  evaluateC2GrantFiber,
  evaluateC3GrantRevokeFiber,
  hasValidBatchGrantProposal,
  isEligibleOnceInlineBatch,
} from "../ui/ai/s2GrantProposal.ts";
import {
  evictStaleS2BatchCache,
  invalidateRelatedQueries,
  patchCachedBatchStatus,
  purgeShreddedS2Cache,
  s2DecisionQueryKey,
  s2FiberQueryKey,
  s2FiberQueryOptions,
  scrubErrorInfo,
  scrubGrantOutcome,
  scrubGrantRevokeOutcome,
  scrubReceipt,
  updateCachedManifest,
} from "./s2DecisionCache.ts";
import { workspaceGrantsQueryKey } from "./useWorkspaceGrants.ts";

export {
  evictStaleS2BatchCache,
  purgeShreddedS2Cache,
  s2DecisionQueryKey,
  s2FiberQueryKey,
  s2FiberQueryOptions,
};

export {
  revokeSpaceWorkspaceGrant,
  useCardGrantRevoke,
  useWorkspaceGrantsQuery,
  workspaceGrantsQueryKey,
  workspaceGrantsQueryOptions,
  type RevokeGrantActionResult,
} from "./useWorkspaceGrants.ts";

export type S2DecisionPhase = "idle" | "submitting" | "settled" | "error";

export interface S2DecisionSharedState {
  spaceId: string;
  fiberId: string;
  batchId: string | null;
  phase: S2DecisionPhase;
  pendingAction: "approve" | "reject" | null;
  requestedContinueRun: boolean;
  requestedGrantDecision?: boolean;
  requestedGrantDecisionMode?: "entrust" | "revoke" | null;
  legacyFallback: boolean;
  /** Redacted wake rejection metadata only; raw manifests, diffs & MCP payloads are never pinned here. */
  outcome: S2WakeRejectedOutcome | null;
  /** Optional server-reported standing grant creation/failure receipt (never inferred from HTTP 200). */
  grantOutcome?: WorkspaceGrantOutcome | null;
  /** Optional server-reported standing grant revocation receipt for C3 (never inferred from HTTP 200). */
  grantRevokeOutcome?: WorkspaceGrantRevokeOutcome | null;
  /** Detached Phase-2 continuation tracking ids returned by HTTP 202 `continuationDetached: true`. */
  continuationRunId?: string | null;
  continuationAttemptId?: string | null;
  /** Pre-resume attempt snapshot baseline for rejecting stale multi-hop attempts (e.g. `att_2` -> `att_3`). */
  priorAttemptId?: string | null;
  priorAttemptCount?: number | null;
  /** Latest redacted detached run snapshot received via read-only stop/WS/re-entry/focus sync. */
  detachedRunStatus?: DetachedRunStatusView | null;
  /** Non-sensitive execution trace summary for a follow-up pause (`suspended_again`). */
  nextTrace: S2ExecutionTrace | null;
  receipt: S2ResumeReceipt | null;
  error: S2ResumeErrorInfo | null;
  updatedAtMs: number;
}

export interface SubmitS2DecisionInput {
  spaceId: string;
  fiberId: string;
  batchId?: string | null;
  approved: boolean;
  reason?: string;
  note?: string;
  continueRun?: boolean;
  grantDecision?: WorkspaceGrantDecision;
  /** Explicitly true when user clicked `只做这一次` on a C1 card (declining standing grant). */
  explicitOnceOnly?: boolean;
  /** Entry point submitting the decision; blocks timeline/workbench bypass when dedicated inline card owns the fiber. */
  entrySource?: "inline_card" | "workbench" | "timeline";
  /** Optional originating conversationId for detached continuation tracking. */
  conversationId?: string | null;
  /** Optional explicit dev/test override for detached continuation client opt-in (server double-gate still required). */
  detachedRunsClientEnabled?: boolean;
  requester?: JsonRequester;
  customResume?: (
    approved: boolean,
    reason?: string,
    continueRun?: boolean,
    grantDecision?: WorkspaceGrantDecision,
  ) => Promise<S2FiberResumeOutcome | void> | void;
}

export interface SubmitS2DecisionResult {
  deduplicated: boolean;
  state: S2DecisionSharedState | null;
  receipt: S2ResumeReceipt | null;
  error: S2ResumeErrorInfo | null;
}

const inFlightByClient = new WeakMap<QueryClient, Map<string, Promise<SubmitS2DecisionResult>>>();
const detachedRunBridgeClients = new WeakSet<QueryClient>();
const reconcilingInvalidationDepth = new WeakMap<QueryClient, number>();

export function isS2DecisionReconcilingInvalidation(qc: QueryClient): boolean {
  return (reconcilingInvalidationDepth.get(qc) ?? 0) > 0;
}

function reconcileDecisionWithDetachedRun(
  qc: QueryClient,
  queryKey: readonly unknown[],
  state: S2DecisionSharedState,
  run: DetachedRunStatusView,
): void {
  if (state.phase !== "settled" || !state.receipt || state.receipt.continuation.kind !== "running_detached") return;
  if (!state.continuationRunId || state.continuationRunId !== run.runId) return;
  // Ignore stale pre-resume attempt snapshots pointing back at the already-consumed fiber.
  if (run.runStatus === "suspended" && run.suspendedFiberId === state.fiberId) return;
  if (state.detachedRunStatus) {
    if (isIncomingDetachedRunStale(state.detachedRunStatus, run)) return;
  } else if (state.continuationAttemptId && run.attemptId !== state.continuationAttemptId) {
    if (state.priorAttemptId && run.attemptId === state.priorAttemptId) return;
    if (typeof state.priorAttemptCount === "number" && typeof run.attemptCount === "number" && run.attemptCount <= state.priorAttemptCount) return;
    if (state.priorAttemptCount == null && typeof run.attemptCount === "number" && run.attemptCount <= 1) return;
  }

  const nextReceipt = scrubReceipt(reconcileDetachedContinuationReceipt(state.receipt, run));
  const nextState: S2DecisionSharedState = {
    ...state, continuationAttemptId: run.attemptId || state.continuationAttemptId,
    detachedRunStatus: run, receipt: nextReceipt, updatedAtMs: Date.now(),
  };
  qc.setQueryData<S2DecisionSharedState>(queryKey, nextState);
  if (isDetachedRunTerminal(run.runStatus)) {
    reconcilingInvalidationDepth.set(qc, (reconcilingInvalidationDepth.get(qc) ?? 0) + 1);
    try {
      void invalidateRelatedQueries(qc, state.spaceId, state.batchId, nextReceipt.continuation.nextBatchIds, state.fiberId, false);
    } finally {
      const nextDepth = (reconcilingInvalidationDepth.get(qc) ?? 1) - 1;
      if (nextDepth <= 0) reconcilingInvalidationDepth.delete(qc);
      else reconcilingInvalidationDepth.set(qc, nextDepth);
    }
  }
}

function handleDetachedRunSyncEvent(qc: QueryClient, ev: S2RunStatusSyncEvent): void {
  if (ev.type === "space_shredded") {
    purgeShreddedS2Cache(qc, ev.spaceId, { detail: `space '${ev.spaceId}' was crypto-shredded` });
    return;
  }
  for (const q of qc.getQueryCache().findAll({ queryKey: ["s2Decision", ev.spaceId] })) {
    const state = q.state.data as S2DecisionSharedState | null | undefined;
    if (!state || state.continuationRunId !== ev.runId) continue;
    reconcileDecisionWithDetachedRun(qc, q.queryKey, state, ev.run);
  }
}

/** Lazily attaches ONE read-only `subscribeS2RunStatusEvents` bridge per `QueryClient` (zero polling). */
export function ensureS2DecisionDetachedRunBridge(qc: QueryClient): void {
  if (detachedRunBridgeClients.has(qc)) return;
  detachedRunBridgeClients.add(qc);
  subscribeS2RunStatusEvents(qc, (ev) => handleDetachedRunSyncEvent(qc, ev));
}

function getInFlightMap(qc: QueryClient): Map<string, Promise<SubmitS2DecisionResult>> {
  let map = inFlightByClient.get(qc);
  if (!map) {
    map = new Map();
    inFlightByClient.set(qc, map);
  }
  return map;
}

function ensureDecisionQueryDefaults(qc: QueryClient): void {
  const existing = qc.getQueryDefaults(["s2Decision"]);
  if (existing.staleTime !== Infinity) {
    qc.setQueryDefaults(["s2Decision"], { staleTime: Infinity });
  }
}

export function isS2DecisionDisabled(state: S2DecisionSharedState | null | undefined): boolean {
  if (!state) return false;
  if (state.phase === "submitting") return true;
  if (state.phase === "settled") return state.receipt?.action.kind !== "still_staged";
  if (state.phase === "error") return Boolean(state.error?.shouldDisableDecision);
  return false;
}

export function getS2DecisionState(
  qc: QueryClient,
  spaceId: string | null | undefined,
  fiberId: string | null | undefined,
): S2DecisionSharedState | null {
  if (!spaceId || !fiberId) return null;
  return qc.getQueryData<S2DecisionSharedState | null>(s2DecisionQueryKey(spaceId, fiberId)) ?? null;
}

const MAX_S2_FOLLOW_UP_DEPTH = 8;

function isSettledReplyReceived(state: S2DecisionSharedState | null | undefined): state is S2DecisionSharedState & {
  receipt: S2ResumeReceipt & { continuation: { kind: "reply_received"; replyText: string } };
} {
  return Boolean(
    state &&
      state.phase === "settled" &&
      state.requestedContinueRun &&
      state.receipt?.continuation.kind === "reply_received" &&
      typeof state.receipt.continuation.replyText === "string" &&
      state.receipt.continuation.replyText.trim().length > 0,
  );
}

/**
 * Resolves the authoritative full continuation reply (never the receipt excerpt) for a turn's
 * `(spaceId, initialFiberId)` chain when explicit continuation has settled with `reply_received`.
 */
export function resolveS2DecisionFinalReply(
  qc: QueryClient,
  spaceId: string | null | undefined,
  initialFiberId: string | null | undefined,
): string | null {
  const cleanSpace = spaceId?.trim();
  let cursor = initialFiberId?.trim() || null;
  if (!cleanSpace || !cursor) return null;
  const seen = new Set<string>();
  for (let depth = 0; depth <= MAX_S2_FOLLOW_UP_DEPTH && cursor; depth += 1) {
    if (seen.has(cursor)) return null;
    seen.add(cursor);
    const state = getS2DecisionState(qc, cleanSpace, cursor);
    if (!state || state.phase !== "settled" || !state.requestedContinueRun || !state.receipt) return null;
    if (isSettledReplyReceived(state)) return state.receipt.continuation.replyText;
    if (state.receipt.continuation.kind === "suspended_again") {
      cursor = state.receipt.continuation.nextSuspendedFiberId?.trim() || null;
      continue;
    }
    return null;
  }
  return null;
}

/**
 * Updates only the originating paused agent turn whose `(turnSpaceId, suspendedFiberId)` chain
 * has settled with a real continuation reply. Never modifies other turns, spaces, or non-answer content.
 */
export function reconcileTurnsWithS2Decisions(
  qc: QueryClient,
  turns: readonly ConversationTurn[],
): ConversationTurn[] {
  let next: ConversationTurn[] | null = null;
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    if (turn.role !== "agent" || turn.content.kind !== "answer") continue;
    const initialFiberId = turn.suspendedFiberId ?? turn.reentryGrantFiberId ?? turn.s2Trace?.suspendedFiberId ?? null;
    const finalReply = resolveS2DecisionFinalReply(qc, turn.turnSpaceId, initialFiberId);
    if (!finalReply || finalReply === turn.content.text) continue;
    if (!next) next = turns.slice();
    next[i] = { ...turn, content: { kind: "answer", text: finalReply } };
  }
  return next ?? (turns as ConversationTurn[]);
}

export function subscribeS2DecisionFinalReplies(
  qc: QueryClient,
  onFinalReply: (spaceId: string, fiberId: string) => void,
): () => void {
  return qc.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" && event.type !== "added") return;
    const key = event.query.queryKey;
    if (!Array.isArray(key) || key.length !== 3 || key[0] !== "s2Decision") return;
    const spaceId = typeof key[1] === "string" ? key[1] : "";
    const fiberId = typeof key[2] === "string" ? key[2] : "";
    if (!spaceId || spaceId === "__none__" || !fiberId) return;
    const state = event.query.state.data as S2DecisionSharedState | null | undefined;
    if (!isSettledReplyReceived(state)) return;
    onFinalReply(spaceId, fiberId);
  });
}

export async function submitS2Decision(
  qc: QueryClient,
  input: SubmitS2DecisionInput,
): Promise<SubmitS2DecisionResult> {
  const { spaceId, fiberId, approved, reason, note, requester, customResume } = input;
  const effectiveContinueRun = input.continueRun === true;
  // Fail-closed: never send grantDecision when rejecting/canceling.
  const effectiveGrantDecision = approved ? input.grantDecision : undefined;
  const requestedGrantDecision = effectiveGrantDecision !== undefined;
  const requestedGrantDecisionMode = effectiveGrantDecision?.mode ?? null;
  const key = s2DecisionQueryKey(spaceId, fiberId);
  const flightKey = `${spaceId}\0${fiberId}`;
  const inFlight = getInFlightMap(qc);
  ensureDecisionQueryDefaults(qc);

  const bootstrap = qc.getQueryData<WorkspaceBootstrapResponse>(queryKeys.workspaceBootstrap) ?? null;
  const spaceSnapshot = qc.getQueryData<SpaceSnapshotResponse>(queryKeys.spaceSnapshot(spaceId)) ?? null;
  const cachedBatch = input.batchId
    ? (qc.getQueryData<BatchCoEditManifest>(queryKeys.s2Batch(spaceId, input.batchId)) ?? null)
    : null;
  const fiberKey = s2FiberQueryKey(spaceId, fiberId);
  let fiberQueryState = qc.getQueryState(fiberKey);
  let cachedFiber = qc.getQueryData<S2FiberReadSummary>(fiberKey) ?? null;
  const c3RevokeEval = cachedFiber
    ? evaluateC3GrantRevokeFiber({ conversationInline: true, spaceId, fiberId, fiber: cachedFiber, bootstrap, spaceSnapshot })
    : null;

  // Defense-in-depth (Review C3 #3): block timeline/workbench bypass AND block any approved resume on a C3 revoke fiber lacking matching mode:"revoke" grantDecision.
  if (c3RevokeEval !== null) {
    if (input.entrySource === "timeline" || input.entrySource === "workbench") {
      const msg = "该确认项为目录撤权确认，请在当前对话内的确认卡中处理。";
      const blockedError: S2ResumeErrorInfo = {
        kind: "error", httpStatus: null, code: "DedicatedCardRequired", detail: msg,
        toast: msg, notice: msg, wakeRejected: null,
        shouldRefresh: false, shouldDisableDecision: false, shouldClearStaleDisplay: false,
      };
      return { deduplicated: false, state: qc.getQueryData<S2DecisionSharedState | null>(key) ?? null, receipt: null, error: blockedError };
    }
    if (
      approved &&
      (effectiveGrantDecision?.mode !== "revoke" ||
        effectiveGrantDecision.proposalDigestSha256 !== c3RevokeEval.proposal.proposalDigestSha256)
    ) {
      const msg = "确认收回目录权限必须携带匹配的撤权确认凭证，已阻止旁路提交。";
      const blockedError: S2ResumeErrorInfo = {
        kind: "error", httpStatus: null, code: "MissingRevokeGrantDecision", detail: msg,
        toast: msg, notice: msg, wakeRejected: null,
        shouldRefresh: false, shouldDisableDecision: false, shouldClearStaleDisplay: false,
      };
      return { deduplicated: false, state: qc.getQueryData<S2DecisionSharedState | null>(key) ?? null, receipt: null, error: blockedError };
    }
  }

  if (input.entrySource === "timeline" || input.entrySource === "workbench") {
    const batchHasGrantProposal = hasValidBatchGrantProposal({ spaceId, manifest: cachedBatch, bootstrap, spaceSnapshot });
    const batchIsInlineOnce =
      input.entrySource === "timeline" &&
      cachedBatch?.status === "staged" &&
      isEligibleOnceInlineBatch({ conversationInline: true, spaceId, manifest: cachedBatch, bootstrap, spaceSnapshot });
    const fiberIsC2Grant =
      input.entrySource === "timeline" &&
      Boolean(cachedFiber) &&
      evaluateC2GrantFiber({ conversationInline: true, spaceId, fiberId, fiber: cachedFiber, bootstrap, spaceSnapshot }) !== null;
    if (batchHasGrantProposal || batchIsInlineOnce || fiberIsC2Grant) {
      const msg = batchHasGrantProposal || fiberIsC2Grant
        ? "该确认项包含目录持续托付提案，请在当前对话内的确认卡中处理。"
        : "请使用当前对话内的确认卡处理该暂停项。";
      const blockedError: S2ResumeErrorInfo = {
        kind: "error", httpStatus: null, code: "DedicatedCardRequired", detail: msg,
        toast: msg, notice: msg, wakeRejected: null,
        shouldRefresh: false, shouldDisableDecision: false, shouldClearStaleDisplay: false,
      };
      return { deduplicated: false, state: qc.getQueryData<S2DecisionSharedState | null>(key) ?? null, receipt: null, error: blockedError };
    }
  }

  const existingFlight = inFlight.get(flightKey);
  if (existingFlight) {
    const shared = await existingFlight;
    return { ...shared, deduplicated: true };
  }

  const current = qc.getQueryData<S2DecisionSharedState | null>(key) ?? null;
  if (isS2DecisionDisabled(current)) {
    return {
      deduplicated: true,
      state: current,
      receipt: current?.receipt ?? null,
      error: current?.error ?? null,
    };
  }

  const commitTerminalError = (errorInfo: S2ResumeErrorInfo): SubmitS2DecisionResult => {
    const errState: S2DecisionSharedState = {
      spaceId, fiberId, batchId: input.batchId ?? current?.batchId ?? null, phase: "error", pendingAction: null,
      requestedContinueRun: effectiveContinueRun, requestedGrantDecision, requestedGrantDecisionMode, legacyFallback: false,
      outcome: errorInfo.wakeRejected, grantOutcome: null, grantRevokeOutcome: null, nextTrace: null, receipt: null,
      error: errorInfo, updatedAtMs: Date.now(),
    };
    qc.setQueryData<S2DecisionSharedState>(key, errState);
    return { deduplicated: false, state: errState, receipt: null, error: errorInfo };
  };

  // Fail-closed: never submit against an actively revalidating or already settled/stale s2Fiber.
  if (fiberQueryState?.fetchStatus === "fetching") {
    const msg = "正在核对最新确认状态，请稍后再试。";
    return {
      deduplicated: false, state: current, receipt: null,
      error: {
        kind: "error", httpStatus: null, code: "FiberRevalidating", detail: msg,
        toast: msg.replace(/。$/, ""), notice: msg, wakeRejected: null,
        shouldRefresh: false, shouldDisableDecision: false, shouldClearStaleDisplay: false,
      },
    };
  }
  if (cachedFiber && fiberQueryState?.isInvalidated === true && !customResume) {
    try {
      cachedFiber = await qc.fetchQuery(s2FiberQueryOptions(spaceId, fiberId, { enabled: true, requester }));
      fiberQueryState = qc.getQueryState(fiberKey);
    } catch (err) {
      const errorInfo = classifyS2ResumeError(err);
      if (errorInfo.kind === "shredded") {
        purgeShreddedS2Cache(qc, spaceId, { fiberId, batchId: input.batchId ?? current?.batchId ?? null, detail: errorInfo.detail });
      }
      if (errorInfo.shouldDisableDecision) return commitTerminalError(errorInfo);
    }
  }
  if (cachedFiber && typeof cachedFiber.status === "string" && cachedFiber.status !== "suspended") {
    const isStale = cachedFiber.status === "stale";
    const msg = isStale ? "该确认点已过期或失效，无法继续操作，请刷新核对。" : "该确认点已在其他位置处理，无需重复提交。";
    return commitTerminalError({
      kind: isStale ? "wake_rejected" : "already_settled", httpStatus: null,
      code: isStale ? "FiberStale" : "FiberAlreadySettled", detail: `fiber status is ${cachedFiber.status}`,
      toast: msg.replace(/。$/, ""), notice: msg, wakeRejected: null,
      shouldRefresh: true, shouldDisableDecision: true, shouldClearStaleDisplay: false,
    });
  }

  const submittingState: S2DecisionSharedState = {
    spaceId,
    fiberId,
    batchId: input.batchId ?? current?.batchId ?? null,
    phase: "submitting",
    pendingAction: approved ? "approve" : "reject",
    requestedContinueRun: effectiveContinueRun,
    requestedGrantDecision,
    requestedGrantDecisionMode,
    legacyFallback: false,
    outcome: null,
    grantOutcome: null,
    grantRevokeOutcome: null,
    nextTrace: null,
    receipt: null,
    error: null,
    updatedAtMs: Date.now(),
  };
  qc.setQueryData<S2DecisionSharedState>(key, submittingState);

  const runPromise = (async (): Promise<SubmitS2DecisionResult> => {
    try {
      let outcome: S2FiberResumeOutcome | void;
      let requestedContinueRun = effectiveContinueRun;
      let legacyFallback = false;

      if (customResume) {
        outcome = await customResume(approved, reason, effectiveContinueRun, effectiveGrantDecision);
      } else {
        const isBotOwned = Boolean(
          cachedBatch?.botId || cachedBatch?.ownership.ownerBotId || cachedFiber?.ownership?.ownerBotId,
        );
        const isC3Revoke = requestedGrantDecisionMode === "revoke" || c3RevokeEval !== null;
        const shouldDetachContinuation =
          approved &&
          effectiveContinueRun &&
          !isC3Revoke &&
          !isBotOwned &&
          isPersonalDetachedRunEnabled({
            queryClient: qc,
            bootstrap,
            spaceId,
            space: spaceSnapshot?.space ?? null,
            clientEnabled: input.detachedRunsClientEnabled,
          });
        const body: ResumeS2FiberRequestBody = {
          approved,
          ...(reason ? { reason } : {}),
          ...(effectiveContinueRun ? { continueRun: true } : {}),
          ...(shouldDetachContinuation ? { detachOnDisconnect: true } : {}),
          ...(effectiveGrantDecision ? { grantDecision: effectiveGrantDecision } : {}),
        };
        const res = await resumeS2FiberWithMeta(spaceId, fiberId, body, requester);
        outcome = res.outcome;
        requestedContinueRun = res.requestedContinueRun;
        legacyFallback = res.legacyFallback;
      }

      if (!outcome) {
        qc.setQueryData<S2DecisionSharedState | null>(key, null);
        await invalidateRelatedQueries(qc, spaceId, submittingState.batchId, [], fiberId);
        return { deduplicated: false, state: null, receipt: null, error: null };
      }

      const rawReceipt = describeS2ResumeReceipt(outcome, {
        approved,
        note: note ?? "",
        requestedContinueRun,
        requestedGrantDecision: requestedGrantDecision ? true : input.explicitOnceOnly === true ? false : undefined,
        requestedGrantDecisionMode: requestedGrantDecisionMode ?? undefined,
        legacyFallback,
      });
      const receipt = scrubReceipt(rawReceipt);
      const resolvedBatchId = receipt.action.batchId ?? submittingState.batchId;
      const grantOutcome = "grantOutcome" in outcome ? scrubGrantOutcome(outcome.grantOutcome) : null;
      const grantRevokeOutcome = "grantRevokeOutcome" in outcome ? scrubGrantRevokeOutcome(outcome.grantRevokeOutcome) : null;
      const nextTrace =
        receipt.continuation.kind === "suspended_again" && "s2Trace" in outcome && outcome.s2Trace
          ? outcome.s2Trace
          : null;
      const continuationRunId =
        receipt.continuation.kind === "running_detached" ? (receipt.continuation.detachedRunId ?? null) : null;
      const continuationAttemptId =
        receipt.continuation.kind === "running_detached" ? (receipt.continuation.detachedAttemptId ?? null) : null;
      const cachedBeforeSettle = continuationRunId ? getCachedS2RunStatus(qc, spaceId, continuationRunId) : null;
      const priorAttemptId =
        cachedBeforeSettle && (!continuationAttemptId || cachedBeforeSettle.attemptId !== continuationAttemptId)
          ? cachedBeforeSettle.attemptId
          : null;
      const priorAttemptCount =
        priorAttemptId && typeof cachedBeforeSettle?.attemptCount === "number" ? cachedBeforeSettle.attemptCount : null;
      const settledState: S2DecisionSharedState = {
        spaceId,
        fiberId,
        batchId: resolvedBatchId,
        phase: "settled",
        pendingAction: null,
        requestedContinueRun,
        requestedGrantDecision,
        requestedGrantDecisionMode,
        legacyFallback,
        outcome: receipt.action.wakeRejected,
        grantOutcome,
        grantRevokeOutcome,
        continuationRunId,
        continuationAttemptId,
        priorAttemptId,
        priorAttemptCount,
        detachedRunStatus: null,
        nextTrace,
        receipt,
        error: null,
        updatedAtMs: Date.now(),
      };
      qc.setQueryData<S2DecisionSharedState>(key, settledState);

      if (continuationRunId) {
        ensureS2DecisionDetachedRunBridge(qc);
        registerTrackedDetachedRun(qc, {
          spaceId,
          runId: continuationRunId,
          conversationId: cachedFiber?.conversationId ?? input.conversationId ?? null,
          attemptId: continuationAttemptId,
        });
        const cachedRun = getCachedS2RunStatus(qc, spaceId, continuationRunId);
        if (cachedRun && (!continuationAttemptId || cachedRun.attemptId === continuationAttemptId)) {
          reconcileDecisionWithDetachedRun(qc, key, settledState, cachedRun);
        }
      }

      if (grantRevokeOutcome && (grantRevokeOutcome.status === "revoked" || grantRevokeOutcome.status === "already_revoked")) {
        const revokedAt = Date.now();
        qc.setQueryData<ListWorkspaceGrantsResponse | undefined>(workspaceGrantsQueryKey(spaceId), (prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            grants: prev.grants.map((g) =>
              g.id === grantRevokeOutcome.grantId
                ? {
                    ...g,
                    status: "revoked" as const,
                    grantVersion: grantRevokeOutcome.grantVersion,
                    revokedAtMs: g.revokedAtMs ?? revokedAt,
                    revokedReason: g.revokedReason ?? "user_revoked",
                    updatedAtMs: Math.max(g.updatedAtMs, revokedAt),
                  }
                : g,
            ),
          };
        });
      }

      if (receipt.action.kind !== "outcome_unknown") {
        if ("manifest" in outcome && outcome.manifest) {
          updateCachedManifest(qc, spaceId, outcome.manifest);
        } else if (resolvedBatchId && receipt.action.nextBatchStatus) {
          patchCachedBatchStatus(qc, spaceId, resolvedBatchId, receipt.action.nextBatchStatus);
        }
      }
      await invalidateRelatedQueries(
        qc,
        spaceId,
        resolvedBatchId,
        receipt.continuation.nextBatchIds,
        fiberId,
        requestedGrantDecision || grantOutcome !== null || grantRevokeOutcome !== null,
      );
      if (grantRevokeOutcome && grantRevokeOutcome.status === "revoked") {
        await Promise.all([
          qc.invalidateQueries({ queryKey: ["s2Batch", spaceId] }),
          qc.invalidateQueries({ queryKey: ["s2Fiber", spaceId] }),
        ]);
      }
      return { deduplicated: false, state: settledState, receipt, error: null };
    } catch (err) {
      const baseErrorInfo = scrubErrorInfo(classifyS2ResumeError(err));
      const isLegacyGrantReject =
        requestedGrantDecision &&
        baseErrorInfo.kind === "error" &&
        baseErrorInfo.httpStatus === 400 &&
        /(?:grantDecision|revoke|unrecognized|unknown[_ ]?key|additional[_ ]?propert|invalid_literal|invalid_union)/i.test(baseErrorInfo.detail);
      const errorInfo: S2ResumeErrorInfo = isLegacyGrantReject
        ? requestedGrantDecisionMode === "revoke"
          ? {
              ...baseErrorInfo,
              toast: "当前服务版本不支持通过对话确认卡收回目录权限，未执行撤权",
              notice: "当前服务版本不支持通过对话确认卡收回目录权限，原权限状态未变更，系统不会自动重发。",
            }
          : {
              ...baseErrorInfo,
              toast: "当前服务版本不支持开启持续目录托付，未执行操作",
              notice: submittingState.batchId
                ? "当前服务版本不支持开启持续目录托付，未执行改动。你可以选择「只做这一次」或「取消」。"
                : "当前服务版本不支持开启持续目录托付，未变更任何权限。",
            }
        : baseErrorInfo;
      const wakeReceipt = errorInfo.wakeRejected
        ? scrubReceipt(
            describeS2ResumeReceipt(errorInfo.wakeRejected, {
              approved,
              note: note ?? "",
              requestedContinueRun: effectiveContinueRun,
              legacyFallback: false,
            }),
          )
        : null;
      const errorState: S2DecisionSharedState = {
        spaceId,
        fiberId,
        batchId: submittingState.batchId,
        phase: "error",
        pendingAction: null,
        requestedContinueRun: effectiveContinueRun,
        requestedGrantDecision,
        requestedGrantDecisionMode,
        legacyFallback: false,
        outcome: errorInfo.wakeRejected,
        grantOutcome: null,
        grantRevokeOutcome: null,
        nextTrace: null,
        receipt: wakeReceipt,
        error: errorInfo,
        updatedAtMs: Date.now(),
      };
      qc.setQueryData<S2DecisionSharedState>(key, errorState);

      if (errorInfo.shouldClearStaleDisplay) {
        purgeShreddedS2Cache(qc, spaceId, { fiberId, batchId: submittingState.batchId, detail: errorInfo.detail });
      } else if (errorInfo.shouldRefresh) {
        await invalidateRelatedQueries(qc, spaceId, submittingState.batchId, [], fiberId);
      }
      return { deduplicated: false, state: errorState, receipt: wakeReceipt, error: errorInfo };
    } finally {
      inFlight.delete(flightKey);
    }
  })();

  inFlight.set(flightKey, runPromise);
  return runPromise;
}

export function useS2Decision(spaceId: string | null | undefined, fiberId: string | null | undefined) {
  const queryClient = useQueryClient();
  const hasTarget = Boolean(spaceId && fiberId);
  const queryKey = hasTarget
    ? s2DecisionQueryKey(spaceId!, fiberId!)
    : (["s2Decision", "__none__"] as const);

  useEffect(() => {
    if (hasTarget) ensureS2DecisionDetachedRunBridge(queryClient);
  }, [queryClient, hasTarget]);

  const { data: state = null } = useQuery<S2DecisionSharedState | null>({
    queryKey,
    queryFn: () => queryClient.getQueryData<S2DecisionSharedState | null>(queryKey) ?? null,
    enabled: false,
    staleTime: Infinity,
  });

  const submit = useCallback(
    (opts: Omit<SubmitS2DecisionInput, "spaceId" | "fiberId">): Promise<SubmitS2DecisionResult> => {
      if (!spaceId || !fiberId) {
        return Promise.resolve({ deduplicated: false, state: null, receipt: null, error: null });
      }
      return submitS2Decision(queryClient, { ...opts, spaceId, fiberId });
    },
    [queryClient, spaceId, fiberId],
  );

  return {
    state: hasTarget ? state : null,
    isSubmitting: hasTarget && state?.phase === "submitting",
    pendingAction: hasTarget && state?.phase === "submitting" ? state.pendingAction : null,
    isDisabled: hasTarget && isS2DecisionDisabled(state),
    submit,
  };
}
