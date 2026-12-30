import {
  S2_HARD_KERNEL_CEILINGS,
  type S2PromptBundle,
  type S2SoftHarnessPolicy,
} from "../../contracts/src/index.ts";
import type { ExecContext } from "../../vm/src/index.ts";
import type { S2ChunkFolder } from "./s2-folding.ts";
import {
  estimateS2HistoryTokens,
  isRuntimeS2CheckpointMessage,
  runL2ConversationCompaction,
  S2CompactionLivelockGuard,
  S2PinnedMediaOverflowError,
  S2_CHECKPOINT_MARKER,
  stripRuntimeS2CheckpointOrigin,
  extractCompactionManifest,
  findSafeCompactionCutIndex,
  estimateS2MessageTokens,
  type S2CompactionManifest,
  type S2CompactionSummarizer,
} from "./s2-compaction.ts";
import {
  computeHysteresisCompactionPlan,
  type HysteresisCompactionDiagnostics,
} from "./s2-hysteresis.ts";
import {
  assertActiveRun,
  isFatalControlError,
  S2ExecutionAbortError,
  type S2HistoryMessage,
  type S2LifecycleEvent,
  type S2ModelStepResult,
} from "./s2-kernel-helpers.ts";

export {
  estimateS2HistoryTokens,
  estimateS2MessageTokens,
  extractCompactionManifest,
  findSafeCompactionCutIndex,
  isRuntimeS2CheckpointMessage,
  runL2ConversationCompaction,
  S2CompactionLivelockGuard,
  S2PinnedMediaOverflowError,
  S2_CHECKPOINT_MARKER,
  stripRuntimeS2CheckpointOrigin,
  type S2CompactionManifest,
};

export type S2FailureDecision =
  | { readonly action: "fatal"; readonly reason: string }
  | { readonly action: "overflow_compact"; readonly reason: string }
  | { readonly action: "retry"; readonly delayMs: number; readonly reason: string };

export type S2OutcomeDecision =
  | { readonly action: "ok" }
  | { readonly action: "w14_truncated_tool_calls" }
  | { readonly action: "overflow_compact"; readonly reason: string };

export interface S2RecoveryAdapter extends S2CompactionSummarizer {
  readonly desiredMaxOutput?: number;
  readonly estimatedBasePromptTokens?: number;
  readonly classifyError?: (err: unknown, attempt: number, policy: S2SoftHarnessPolicy) => S2FailureDecision;
  readonly classifyResult?: (
    result: S2ModelStepResult,
    rawToolCallCount: number,
    policy: S2SoftHarnessPolicy,
  ) => S2OutcomeDecision;
  readonly randomFn?: () => number;
}

export interface S2StepRecoveryCounters {
  modelCalls: number;
  retriesExecuted: number;
  overflowRecoveries: number;
  l2CompactionsTriggered: number;
  compactionDiagnostics?: HysteresisCompactionDiagnostics[];
}

const FATAL_QUOTA_OR_BILLING_RX =
  /\b(?:insufficient_quota|billing(?:_hard_limit)?|credit balance|quota exceeded|usage limit|monthly limit|payment required|invalid_api_key|authentication_error|permission_denied)\b/i;

const FALLBACK_OVERFLOW_RX =
  /context_length_exceeded|prompt (?:is )?too long|prompt exceeds max length|exceeds (?:the )?(?:model'?s )?(?:maximum )?context (?:window|length)|context window exceeded|model_context_window_exceeded|request_too_large|input is too long/i;

const FALLBACK_TRANSIENT_RX =
  /\b(?:429|500|502|503|504|529)\b|rate[\s_-]?limit|too many requests|overloaded|service unavailable|bad gateway|gateway timeout|econnreset|etimedout|econnrefused|epipe|enotfound|socket hang up|fetch failed|temporarily unavailable|upstream connect/i;

export function clampRetryDelayMs(
  baseComputedDelayMs: number,
  retryAfterMs: number | undefined,
  retryPolicy: S2SoftHarnessPolicy["retry"],
  randomFn: () => number = Math.random,
): number {
  const safeBase = Number.isFinite(baseComputedDelayMs) && baseComputedDelayMs >= 0 ? baseComputedDelayMs : 0;
  const jitter = Math.max(0, Math.min(0.5, retryPolicy.jitterRatio));
  const factor = jitter > 0 ? 1 + (randomFn() * 2 - 1) * jitter : 1;
  const withJitter = Math.max(0, Math.round(safeBase * factor));
  const withRetryAfter =
    retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs >= 0
      ? Math.max(withJitter, Math.round(retryAfterMs))
      : withJitter;
  return Math.min(withRetryAfter, retryPolicy.maxDelayMs, S2_HARD_KERNEL_CEILINGS.absoluteMaxRetryDelayMs);
}

export function isFailClosedNonRetryableError(err: unknown): boolean {
  if (isFatalControlError(err)) return true;
  if (err instanceof S2PinnedMediaOverflowError) return true;
  const msg = err instanceof Error ? err.message : String(err);
  if (
    /^(PreSendSecretBlocked|SecretPasteBlocked|SecretLeakBlocked|CompartmentShredded|ModelNotFound|StaticPrefixCacheViolation|SpendRecordUnavailable|BudgetExceeded|SpendBudgetExceeded|S2PinnedMediaOverflow)/i.test(
      msg,
    )
  ) {
    return true;
  }
  return FATAL_QUOTA_OR_BILLING_RX.test(msg);
}

export function defaultClassifyS2Error(
  err: unknown,
  attempt: number,
  policy: S2SoftHarnessPolicy,
  randomFn: () => number = Math.random,
): S2FailureDecision {
  const msg = err instanceof Error ? err.message : String(err);
  if (isFailClosedNonRetryableError(err)) return { action: "fatal", reason: msg };
  if (FALLBACK_OVERFLOW_RX.test(msg)) return { action: "overflow_compact", reason: msg };
  if (FALLBACK_TRANSIENT_RX.test(msg)) {
    const exp = policy.retry.baseDelayMs * 2 ** Math.max(0, attempt - 1);
    const retryAfterMs =
      err && typeof err === "object" && typeof (err as { retryAfterMs?: unknown }).retryAfterMs === "number"
        ? (err as { retryAfterMs: number }).retryAfterMs
        : undefined;
    return {
      action: "retry",
      delayMs: clampRetryDelayMs(exp, retryAfterMs, policy.retry, randomFn),
      reason: msg,
    };
  }
  return { action: "fatal", reason: msg };
}

export function defaultClassifyS2Outcome(
  result: S2ModelStepResult,
  rawToolCallCount: number,
  contextWindow = 0,
  desiredMaxOutput = 0,
): S2OutcomeDecision {
  if (result.stopReason === "length" && rawToolCallCount > 0) {
    return { action: "w14_truncated_tool_calls" };
  }
  if (
    contextWindow > 0 &&
    result.usage &&
    result.usage.inputTokens + result.usage.cacheReadTokens > contextWindow
  ) {
    return { action: "overflow_compact", reason: "silent_context_overflow" };
  }
  if (
    rawToolCallCount === 0 &&
    result.stopReason === "length" &&
    desiredMaxOutput > 0 &&
    (result.usage?.outputTokens ?? 0) < desiredMaxOutput
  ) {
    return { action: "overflow_compact", reason: "recoverable_length_truncation" };
  }
  return { action: "ok" };
}

/** Interruptible sleep woken immediately by `AbortSignal` or within `<= 50ms` by `validateRunBasis` / `authority_epoch` flips. */
export async function sleepInterruptible(params: {
  delayMs: number;
  signal: AbortSignal;
  validateRunBasis?: () => { ok: true } | { ok: false; reason: string };
  ctx: ExecContext;
}): Promise<void> {
  assertActiveRun({ signal: params.signal, validateRunBasis: params.validateRunBasis, ctx: params.ctx });
  if (params.delayMs <= 0) return;
  const deadline = Date.now() + params.delayMs;
  while (true) {
    assertActiveRun({ signal: params.signal, validateRunBasis: params.validateRunBasis, ctx: params.ctx });
    const remaining = deadline - Date.now();
    if (remaining <= 0) return;
    const slice = params.validateRunBasis ? Math.min(50, remaining) : remaining;
    await new Promise<void>((resolve, reject) => {
      if (params.signal.aborted) {
        reject(new S2ExecutionAbortError("S2Aborted", "S2 retry backoff aborted"));
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(new S2ExecutionAbortError("S2Aborted", "S2 retry backoff aborted"));
      };
      const timer = setTimeout(() => {
        params.signal.removeEventListener("abort", onAbort);
        resolve();
      }, slice);
      params.signal.addEventListener("abort", onAbort, { once: true });
    });
  }
}

/**
 * Executes a single S2 model step with proactive L1/L2 compaction, bounded single-step transient retry
 * (interruptible `<200ms` by `AbortSignal` or `authority_epoch` flip), and bounded passive overflow
 * recovery (strip failed response -> L1+L2 compaction -> continue) while strictly preserving W1.4 priority.
 */
export async function callModelWithStepRecovery(params: {
  stepIndex: number;
  reachedToolLimit: boolean;
  history: S2HistoryMessage[];
  folder: S2ChunkFolder;
  policy: S2SoftHarnessPolicy;
  promptBundle: S2PromptBundle;
  recovery?: S2RecoveryAdapter;
  livelockGuard: S2CompactionLivelockGuard;
  counters: S2StepRecoveryCounters;
  completedSteps: number;
  externalConstraintsTokens?: number;
  signal: AbortSignal;
  validateRunBasis?: () => { ok: true } | { ok: false; reason: string };
  ctx: ExecContext;
  nowMs: () => number;
  onLifecycleEvent?: (ev: S2LifecycleEvent) => void;
  invokeModelStep: () => Promise<S2ModelStepResult>;
}): Promise<
  | { readonly kind: "result"; readonly result: S2ModelStepResult }
  | { readonly kind: "livelock"; readonly repeatedTargets: string[] }
  | { readonly kind: "overflow_exhausted"; readonly reason: string }
> {
  const { policy, recovery, history, folder, promptBundle, livelockGuard, counters } = params;
  const maxRetries = policy.retry.enabled
    ? Math.min(policy.retry.maxRetries, S2_HARD_KERNEL_CEILINGS.absoluteMaxRetries)
    : 0;
  const maxOverflowRecoveries = Math.min(
    policy.compaction.maxOverflowRecoveryPerRun,
    S2_HARD_KERNEL_CEILINGS.absoluteMaxOverflowRecoveryPerRun,
  );
  const ctxWindow = recovery?.contextWindow ?? 0;
  const hardWindow = Math.max(ctxWindow, recovery?.hardContextWindow ?? ctxWindow);
  const basePromptTokens = recovery?.estimatedBasePromptTokens ?? 0;
  const externalConstraintsTokens = params.externalConstraintsTokens ?? 0;
  const getPinnedExtraTokens = (): number =>
    recovery?.isPinnedCurrentTurnMessage && history.some((m) => recovery.isPinnedCurrentTurnMessage!(m))
      ? Math.max(0, Math.floor(recovery.pinnedMessageExtraTokens ?? 0))
      : 0;

  if (policy.compaction.enabled && ctxWindow > 0) {
    const pinnedExtra = getPinnedExtraTokens();
    const workingTargetOpt =
      recovery?.workingContextTargetTokens !== undefined
        ? { workingContextTargetTokens: recovery.workingContextTargetTokens }
        : {};
    const prePlan = computeHysteresisCompactionPlan({
      contextWindow: ctxWindow,
      ...workingTargetOpt,
      basePromptTokens,
      externalConstraintsTokens,
      currentHistoryTokens: estimateS2HistoryTokens(history) + pinnedExtra,
      policy,
    });
    if (prePlan.shouldCompact) {
      folder.maybeFoldAtBoundary({ completedSteps: params.completedSteps, history, forceBoundary: true, nowMs: params.nowMs() });
      const postL1Plan = computeHysteresisCompactionPlan({
        contextWindow: ctxWindow,
        ...workingTargetOpt,
        basePromptTokens,
        externalConstraintsTokens,
        currentHistoryTokens: estimateS2HistoryTokens(history) + getPinnedExtraTokens(),
        policy,
      });
      const needsL2 =
        postL1Plan.mode === "hysteresis" && postL1Plan.hysteresisTargetTotalTokens !== null
          ? postL1Plan.totalTokensBefore > postL1Plan.hysteresisTargetTotalTokens
          : postL1Plan.shouldCompact;
      if (needsL2) {
        const comp = await runL2ConversationCompaction({
          history, folder, policy, promptBundle, recovery, livelockGuard,
          emergencyOverflow: false, completedSteps: params.completedSteps,
          basePromptTokens, externalConstraintsTokens,
          signal: params.signal, nowMs: params.nowMs, onLifecycleEvent: params.onLifecycleEvent,
        });
        if (comp.livelockTripped) return { kind: "livelock", repeatedTargets: comp.repeatedTargets };
        if (comp.compacted) {
          counters.l2CompactionsTriggered += 1;
          if (comp.diagnostics) counters.compactionDiagnostics?.push(comp.diagnostics);
        }
      }
    }
  }

  let attempt = 0;
  while (true) {
    assertActiveRun({ signal: params.signal, validateRunBasis: params.validateRunBasis, ctx: params.ctx });
    let stepOut: S2ModelStepResult;
    try {
      stepOut = await params.invokeModelStep();
      counters.modelCalls += 1;
    } catch (err) {
      const decision = recovery?.classifyError
        ? recovery.classifyError(err, attempt + 1, policy)
        : defaultClassifyS2Error(err, attempt + 1, policy, recovery?.randomFn);

      if (decision.action === "overflow_compact") {
        if (!policy.compaction.enabled || counters.overflowRecoveries >= maxOverflowRecoveries) {
          if (recovery?.isPinnedCurrentTurnMessage && history.some((m) => recovery.isPinnedCurrentTurnMessage!(m))) {
            throw new S2PinnedMediaOverflowError({
              hardContextWindow: hardWindow,
              requiredTokens: basePromptTokens + externalConstraintsTokens + estimateS2HistoryTokens(history) + getPinnedExtraTokens(),
              reason: "Context overflow persisted while preserving current-turn attached image(s) and original prompt",
            });
          }
          throw err;
        }
        const comp = await runL2ConversationCompaction({
          history, folder, policy, promptBundle, recovery, livelockGuard,
          emergencyOverflow: true, completedSteps: params.completedSteps,
          basePromptTokens, externalConstraintsTokens,
          signal: params.signal, nowMs: params.nowMs, onLifecycleEvent: params.onLifecycleEvent,
        });
        if (comp.livelockTripped) return { kind: "livelock", repeatedTargets: comp.repeatedTargets };
        if (!comp.compacted) throw err;
        counters.l2CompactionsTriggered += 1;
        counters.overflowRecoveries += 1;
        if (comp.diagnostics) counters.compactionDiagnostics?.push(comp.diagnostics);
        attempt = 0;
        continue;
      }

      if (decision.action === "retry" && attempt < maxRetries) {
        if (recovery?.hasRemainingBudget && !recovery.hasRemainingBudget()) throw err;
        attempt += 1;
        counters.retriesExecuted += 1;
        const clampedDelay = Math.min(
          Math.max(0, Math.round(decision.delayMs)),
          policy.retry.maxDelayMs,
          S2_HARD_KERNEL_CEILINGS.absoluteMaxRetryDelayMs,
        );
        params.onLifecycleEvent?.({
          type: "s2_status",
          kind: "retry",
          detail: `Transient model error (${decision.reason.slice(0, 160)}); retrying step ${params.stepIndex} in ${clampedDelay}ms`,
          attempt,
          maxAttempts: maxRetries,
        });
        await sleepInterruptible({
          delayMs: clampedDelay,
          signal: params.signal,
          validateRunBasis: params.validateRunBasis,
          ctx: params.ctx,
        });
        if (recovery?.hasRemainingBudget && !recovery.hasRemainingBudget()) throw err;
        continue;
      }
      throw err;
    }

    const rawCallCount = params.reachedToolLimit ? 0 : stepOut.toolCalls.length;
    const outcome = recovery?.classifyResult
      ? recovery.classifyResult(stepOut, rawCallCount, policy)
      : defaultClassifyS2Outcome(stepOut, rawCallCount, ctxWindow, recovery?.desiredMaxOutput ?? 0);

    if (outcome.action === "overflow_compact") {
      // RT-W2-B1: Distinguish pure-text `recoverable_length_truncation` from true `silent_context_overflow`:
      // if compaction is disabled, ineligible (`!comp.compacted`), livelocked, or exhausted, preserve the valid
      // partial/capped text (`stopReason: "length"`) rather than wiping it with `context_overflow`.
      const isLengthTruncation = outcome.reason === "recoverable_length_truncation";
      if (!policy.compaction.enabled || counters.overflowRecoveries >= maxOverflowRecoveries) {
        if (
          !isLengthTruncation &&
          recovery?.isPinnedCurrentTurnMessage &&
          history.some((m) => recovery.isPinnedCurrentTurnMessage!(m))
        ) {
          throw new S2PinnedMediaOverflowError({
            hardContextWindow: hardWindow,
            requiredTokens: basePromptTokens + externalConstraintsTokens + estimateS2HistoryTokens(history) + getPinnedExtraTokens(),
            reason: "Silent context overflow persisted while preserving current-turn attached image(s) and original prompt",
          });
        }
        return isLengthTruncation
          ? { kind: "result", result: stepOut }
          : { kind: "overflow_exhausted", reason: outcome.reason };
      }
      const comp = await runL2ConversationCompaction({
        history, folder, policy, promptBundle, recovery, livelockGuard,
        emergencyOverflow: true, completedSteps: params.completedSteps,
        basePromptTokens, externalConstraintsTokens,
        signal: params.signal, nowMs: params.nowMs, onLifecycleEvent: params.onLifecycleEvent,
      });
      if (comp.livelockTripped) {
        return isLengthTruncation
          ? { kind: "result", result: stepOut }
          : { kind: "livelock", repeatedTargets: comp.repeatedTargets };
      }
      if (!comp.compacted) {
        return isLengthTruncation
          ? { kind: "result", result: stepOut }
          : { kind: "overflow_exhausted", reason: outcome.reason };
      }
      counters.l2CompactionsTriggered += 1;
      counters.overflowRecoveries += 1;
      if (comp.diagnostics) counters.compactionDiagnostics?.push(comp.diagnostics);
      attempt = 0;
      continue;
    }

    return { kind: "result", result: stepOut };
  }
}
