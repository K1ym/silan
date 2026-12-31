import type { Bot, CollaborationRunStatus, Space } from "../../../../packages/contracts/src/index.ts";
import type { Right } from "../../../../packages/kernel/src/index.ts";
import { mintSpaceS2Cap, scopeAuthToSpace } from "../s2/saga-backend.ts";
import { createS2ToolBackend } from "../s2/tool-backend.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";
import {
  isBotCompartmentShredded,
  isCompartmentShreddedAnywhere,
  isSpaceCompartmentShredded,
  validateRunBasis,
  type RunBasisSnapshot,
} from "./basis.ts";
import {
  clearProviderCooldowns,
  computePrivacySafeRetryAfterMs,
  getActiveSubtaskLeaseSummary,
  getProviderCooldownState,
  recordProviderRateLimit,
  releaseSubtaskAdmissionLease,
  resolveExactAvailableExecutor,
  resolveSubtaskAdmissionPolicy,
  SUBTASK_ADMISSION_HARD_CEILINGS,
  tryAcquireSubtaskAdmissionLease,
  type SubtaskAdmissionPolicy,
  type SubtaskSaturationReason,
} from "./collaboration-admission.ts";
import {
  ASYNC_SUBTASK_RECIPE_TAG,
  createMinimalDisclosureSubtaskBackend,
  SILAN_SUBTASK_PARTICIPANT_ID,
  type CollaborationBaselineScope,
} from "./collaboration-baseline.ts";
import { onCollaborationTargetAborted, type CollaborationAbortTarget } from "./collaboration-bootstrap.ts";
import {
  authForOwnerActor,
  buildRedactForSpace,
  consumeAsyncSubtaskCompletionReceipt,
  deleteSubtaskQueueArtifact,
  listAsyncSubtaskCompletionReceipts,
  loadAsyncSubtaskCompletionReceipt,
  loadSubtaskQueueArtifact,
  parseOriginBasis,
  recordAsyncSubtaskCompletionReceipt,
  saveSubtaskQueueArtifact,
  SUBTASK_QUEUE_ARTIFACT_PREFIX,
  SUBTASK_RECEIPT_ARTIFACT_PREFIX,
  TERMINAL_SUBTASK_RECEIPT_STATUSES,
  type AsyncSubtaskCompletionReceipt,
  type QueuedSubtaskRecord,
} from "./collaboration-receipts.ts";
import { executeCollaborationStep } from "./collaboration-runner.ts";
import { isSupervisedInteractiveSubtaskAllowed } from "./collaboration-async.ts";
import { trackDetachedRunPromise } from "./detached-runs.ts";
import { scrubSecretPatterns } from "./tools.ts";

export {
  consumeAsyncSubtaskCompletionReceipt,
  deleteSubtaskQueueArtifact,
  listAsyncSubtaskCompletionReceipts,
  loadAsyncSubtaskCompletionReceipt,
  loadSubtaskQueueArtifact,
  recordAsyncSubtaskCompletionReceipt,
  saveSubtaskQueueArtifact,
  SUBTASK_QUEUE_ARTIFACT_PREFIX,
  SUBTASK_RECEIPT_ARTIFACT_PREFIX,
  TERMINAL_SUBTASK_RECEIPT_STATUSES,
  type AsyncSubtaskCompletionReceipt,
  type QueuedSubtaskRecord,
};

export interface QueuedSubtaskStatusMeta {
  readonly queued: boolean;
  readonly queueReason?: SubtaskSaturationReason;
  readonly queuedAtMs?: number;
  readonly notBeforeMs?: number;
  readonly spaceQueuePosition?: number;
  readonly spaceQueueDepth?: number;
}

export interface SubtaskQueueRecoveryReport {
  readonly recoveredRunIds: string[];
  readonly revokedRunIds: string[];
  readonly pausedRunIds: string[];
  readonly expiredRunIds: string[];
}

interface PendingQueueEntry {
  record: QueuedSubtaskRecord;
  /** RAM-only verbatim user words; NEVER persisted in encrypted queue artifacts. */
  ephemeralVerbatimUserWords?: string;
  detachParentStop?: () => void;
}

interface DaemonSubtaskQueueState {
  readonly entries: Map<string, PendingQueueEntry>;
  spaceRoundRobinCursor: number;
  drainTimer: ReturnType<typeof setTimeout> | null;
  draining: boolean;
  drainRequested: boolean;
  closed: boolean;
  detachAbortHook: (() => void) | null;
  detachModelRateLimitHook: (() => void) | null;
  detachShutdownHook: (() => void) | null;
}

const daemonQueueStates = new WeakMap<object, DaemonSubtaskQueueState>();

function getOrCreateQueueState(deps: RouteSafeDaemonDeps): DaemonSubtaskQueueState {
  let state = daemonQueueStates.get(deps.activeCollaborationAborts);
  if (!state) {
    state = {
      entries: new Map(),
      spaceRoundRobinCursor: 0,
      drainTimer: null,
      draining: false,
      drainRequested: false,
      closed: false,
      detachAbortHook: null,
      detachModelRateLimitHook: null,
      detachShutdownHook: null,
    };
    daemonQueueStates.set(deps.activeCollaborationAborts, state);
  }
  ensureQueueHooksAttached(deps, state);
  return state;
}

function ensureQueueHooksAttached(deps: RouteSafeDaemonDeps, state: DaemonSubtaskQueueState): void {
  if (state.closed) return;
  if (!state.detachAbortHook) {
    state.detachAbortHook = onCollaborationTargetAborted(deps.activeCollaborationAborts, (target, reason) => {
      revokeQueuedSubtasksForTarget(deps, target, reason);
    });
  }
  if (!state.detachModelRateLimitHook && deps.modelPort && typeof deps.modelPort.onRateLimit === "function") {
    state.detachModelRateLimitHook = deps.modelPort.onRateLimit((ev) => {
      if (state.closed) return;
      const snap = recordProviderRateLimit(deps, ev.provider, ev.retryAfterMs);
      if (snap.active && state.entries.size > 0) {
        const providerKey = ev.provider.trim().toLowerCase();
        for (const entry of state.entries.values()) {
          if (entry.record.provider.trim().toLowerCase() === providerKey) {
            entry.record = { ...entry.record, notBeforeMs: Math.max(entry.record.notBeforeMs, snap.cooldownUntilMs) };
          }
        }
        scheduleSubtaskQueueDrain(deps);
      }
    });
  }
  if (!state.detachShutdownHook && deps.daemonShutdownSignal) {
    const onShutdown = () => shutdownAsyncSubtaskQueue(deps);
    if (deps.daemonShutdownSignal.aborted) onShutdown();
    else {
      deps.daemonShutdownSignal.addEventListener("abort", onShutdown, { once: true });
      state.detachShutdownHook = () => deps.daemonShutdownSignal?.removeEventListener("abort", onShutdown);
    }
  }
}

function effectiveQueueBounds(policy: SubtaskAdmissionPolicy) {
  const maxGlobalPending = Math.min(
    SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxGlobalPending,
    policy.queue.maxGlobalPending ?? SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxGlobalPending,
  );
  const maxPerSpacePending = Math.min(
    SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxPerSpacePending,
    maxGlobalPending,
    policy.queue.maxPerSpacePending ?? SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxPerSpacePending,
  );
  return { maxGlobalPending, maxPerSpacePending };
}

function countPendingForSpace(state: DaemonSubtaskQueueState, spaceId: string): number {
  let count = 0;
  for (const entry of state.entries.values()) {
    if (entry.record.spaceId === spaceId) count += 1;
  }
  return count;
}

/** Returns caller-space-scoped queue status for one runId (ZERO cross-space positions or global counts). */
export function getQueuedSubtaskStatusMeta(
  deps: RouteSafeDaemonDeps,
  space: Space,
  runId: string,
  runStatus: CollaborationRunStatus,
): QueuedSubtaskStatusMeta {
  if (runStatus !== "planned") return { queued: false };
  const state = daemonQueueStates.get(deps.activeCollaborationAborts);
  if (state) {
    let spacePos = 0;
    let spaceDepth = 0;
    let target: QueuedSubtaskRecord | null = null;
    for (const entry of state.entries.values()) {
      if (entry.record.spaceId !== space.id) continue;
      spaceDepth += 1;
      if (entry.record.runId === runId) {
        spacePos = spaceDepth;
        target = entry.record;
      }
    }
    if (target) {
      return {
        queued: true,
        queueReason: target.queueReason,
        queuedAtMs: target.queuedAtMs,
        notBeforeMs: target.notBeforeMs,
        spaceQueuePosition: spacePos,
        spaceQueueDepth: spaceDepth,
      };
    }
  }
  const diskRecord = loadSubtaskQueueArtifact(deps, space.compartmentId, runId);
  if (!diskRecord || diskRecord.spaceId !== space.id) return { queued: false };
  return { queued: true, queueReason: diskRecord.queueReason, queuedAtMs: diskRecord.queuedAtMs, notBeforeMs: diskRecord.notBeforeMs };
}

export function getPendingSubtaskQueueSummary(
  deps: Pick<RouteSafeDaemonDeps, "activeCollaborationAborts">,
  spaceId: string,
): { readonly spacePending: number; readonly globalPending: number } {
  const state = daemonQueueStates.get(deps.activeCollaborationAborts);
  if (!state) return { spacePending: 0, globalPending: 0 };
  return { spacePending: countPendingForSpace(state, spaceId), globalPending: state.entries.size };
}

const AUTHORITY_ABORT_RX =
  /^(?:AuthorityFlipped|MandateFlipped|DeliberationFlipped|GrantRevoked|TrustCell|CompartmentShredded|SpaceTeardown)/;

function attachParentStopForQueuedEntry(deps: RouteSafeDaemonDeps, entry: PendingQueueEntry): () => void {
  const parentEntry = deps.activeS2RunAborts.get(entry.record.parentRunId);
  if (!parentEntry) return () => {};
  const onParentAbort = () => {
    const reason = parentEntry.abortReason;
    const msg = parentEntry.controller.signal.reason instanceof Error
      ? parentEntry.controller.signal.reason.message
      : String(parentEntry.controller.signal.reason ?? "");
    if (reason === "user_stop" || msg.startsWith("StoppedByUser")) {
      cancelQueuedAsyncSubtask({
        deps,
        spaceId: entry.record.spaceId,
        compartmentId: entry.record.compartmentId,
        runId: entry.record.runId,
        actorId: entry.record.actorId,
        reason: "parent_user_stop",
      });
    } else if (reason === "authority_revoked" || AUTHORITY_ABORT_RX.test(msg)) {
      revokeQueuedSubtaskEntry(deps, entry.record.runId, msg || "AuthorityRevoked");
    }
    // Normal disconnect or daemon `shutdown` leaves `planned` work intact for restart recovery.
  };
  if (parentEntry.controller.signal.aborted) onParentAbort();
  else parentEntry.controller.signal.addEventListener("abort", onParentAbort, { once: true });
  return () => parentEntry.controller.signal.removeEventListener("abort", onParentAbort);
}

function attachParentStopForRunningChild(params: {
  deps: RouteSafeDaemonDeps;
  parentRunId: string;
  childRunId: string;
  space: Space;
  actorId: string;
  abortController: AbortController;
}): () => void {
  const parentEntry = params.deps.activeS2RunAborts.get(params.parentRunId);
  if (!parentEntry) return () => {};
  const onParentAbort = () => {
    const reason = parentEntry.abortReason;
    const msg = parentEntry.controller.signal.reason instanceof Error
      ? parentEntry.controller.signal.reason.message
      : String(parentEntry.controller.signal.reason ?? "");
    const shouldCascade =
      reason === "user_stop" || reason === "authority_revoked" || reason === "shutdown" ||
      msg.startsWith("StoppedByUser") || msg.startsWith("DaemonShuttingDown") || AUTHORITY_ABORT_RX.test(msg);
    if (!shouldCascade) return;
    const cancelReason =
      reason === "user_stop" || msg.startsWith("StoppedByUser") ? "SubtaskCancelledByParentStop"
        : reason === "shutdown" || msg.startsWith("DaemonShuttingDown") ? "DaemonShuttingDown" : msg || "AuthorityRevoked";
    if (!params.abortController.signal.aborted) params.abortController.abort(new Error(cancelReason));
    if (cancelReason === "SubtaskCancelledByParentStop") {
      try {
        params.deps.store.collaborations.transitionStatus({
          runId: params.childRunId,
          expectedStatuses: ["planned", "running", "paused_recoverable"],
          nextStatus: "cancelled",
          authorityEpoch: params.deps.kernel.getAuthorityEpoch(),
          eventType: "collaboration.cancelled",
          eventPayload: { cancelledBy: params.actorId, reason: "parent_user_stop" },
        });
        recordAsyncSubtaskCompletionReceipt({ deps: params.deps, space: params.space, runId: params.childRunId, terminalReason: "parent_user_stop" });
      } catch { /* ignore if DB closed during shutdown */ }
    }
  };
  if (parentEntry.controller.signal.aborted) onParentAbort();
  else parentEntry.controller.signal.addEventListener("abort", onParentAbort, { once: true });
  return () => parentEntry.controller.signal.removeEventListener("abort", onParentAbort);
}

/** Checks whether the bounded pending queue has room for one more run in `spaceId` (zero cross-space exposure). */
export function checkSubtaskQueueCapacity(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly spaceId: string;
  readonly policy: SubtaskAdmissionPolicy;
  readonly spaceEffectiveLimit: number;
}):
  | { readonly ok: true; readonly spacePending: number }
  | { readonly ok: false; readonly status: 429; readonly code: "SubtaskCapacitySaturated"; readonly error: string; readonly details: Record<string, unknown> } {
  const { deps, spaceId, policy, spaceEffectiveLimit } = params;
  const state = getOrCreateQueueState(deps);
  const { maxGlobalPending, maxPerSpacePending } = effectiveQueueBounds(policy);
  const spacePending = countPendingForSpace(state, spaceId);
  const leaseSummary = getActiveSubtaskLeaseSummary(deps, spaceId);
  if (spacePending >= maxPerSpacePending || state.entries.size >= maxGlobalPending) {
    const retryAfterMs = computePrivacySafeRetryAfterMs(policy, leaseSummary.spaceActive + spacePending, "queue_full");
    return {
      ok: false,
      status: 429,
      code: "SubtaskCapacitySaturated",
      error: `SubtaskCapacitySaturated(queue_full): bounded pending subtask queue is full; retry after ${retryAfterMs}ms (not queued)`,
      details: {
        reason: "queue_full" as SubtaskSaturationReason,
        retryable: true,
        queued: false,
        retryAfterMs,
        spaceActive: leaseSummary.spaceActive,
        spacePending,
        spaceEffectiveLimit,
      },
    };
  }
  return { ok: true, spacePending };
}

/** Enqueues an accepted, confirmed-unexecuted (`status: "planned"`) subtask with encrypted private dispatch state. */
export function enqueuePlannedAsyncSubtask(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space;
  readonly record: QueuedSubtaskRecord;
  readonly ephemeralVerbatimUserWords?: string;
}): QueuedSubtaskStatusMeta {
  const { deps, space, record, ephemeralVerbatimUserWords } = params;
  const state = getOrCreateQueueState(deps);
  if (state.closed) throw new Error("SubtaskQueueClosed");
  saveSubtaskQueueArtifact(deps, record);
  const entry: PendingQueueEntry = {
    record,
    ...(ephemeralVerbatimUserWords !== undefined ? { ephemeralVerbatimUserWords } : {}),
  };
  entry.detachParentStop = attachParentStopForQueuedEntry(deps, entry);
  state.entries.set(record.runId, entry);
  scheduleSubtaskQueueDrain(deps);
  return getQueuedSubtaskStatusMeta(deps, space, record.runId, "planned");
}

function removeQueueEntryInMemory(state: DaemonSubtaskQueueState, runId: string): PendingQueueEntry | null {
  const existing = state.entries.get(runId) ?? null;
  if (!existing) return null;
  existing.detachParentStop?.();
  existing.detachParentStop = undefined;
  existing.ephemeralVerbatimUserWords = undefined;
  state.entries.delete(runId);
  return existing;
}

/** Cancels a queued (`planned`) subtask immediately, deletes its queue artifact, and persists a durable receipt. */
export function cancelQueuedAsyncSubtask(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly spaceId: string;
  readonly compartmentId: string;
  readonly runId: string;
  readonly actorId: string;
  readonly reason?: string;
}): boolean {
  const { deps, spaceId, compartmentId, runId, actorId, reason } = params;
  const state = daemonQueueStates.get(deps.activeCollaborationAborts);
  const removed = state ? removeQueueEntryInMemory(state, runId) !== null : false;
  const deletedArtifact = deleteSubtaskQueueArtifact(deps, compartmentId, runId);
  const liveSpace = deps.store.getSpace(spaceId);
  const redact = liveSpace ? buildRedactForSpace(deps, liveSpace) : scrubSecretPatterns;
  const transitioned = deps.store.collaborations.transitionStatus({
    runId,
    expectedStatuses: ["planned"],
    nextStatus: "cancelled",
    authorityEpoch: deps.kernel.getAuthorityEpoch(),
    eventType: "collaboration.cancelled",
    eventPayload: {
      cancelledBy: actorId,
      queuedBeforeCancel: removed || deletedArtifact,
      ...(reason ? { reason: redact(reason).slice(0, 300) } : {}),
    },
  });
  if (transitioned && liveSpace) {
    recordAsyncSubtaskCompletionReceipt({ deps, space: liveSpace, runId, terminalReason: reason ?? "cancelled_while_queued" });
  }
  return transitioned !== null || removed || deletedArtifact;
}

function revokeQueuedSubtaskEntry(deps: RouteSafeDaemonDeps, runId: string, reason: string): boolean {
  const state = daemonQueueStates.get(deps.activeCollaborationAborts);
  const entry = state ? removeQueueEntryInMemory(state, runId) : null;
  if (!entry) return false;
  deleteSubtaskQueueArtifact(deps, entry.record.compartmentId, runId);
  if (isCompartmentShreddedAnywhere(deps, entry.record.compartmentId)) return true;
  try {
    const transitioned = deps.store.collaborations.transitionStatus({
      runId,
      expectedStatuses: ["planned"],
      nextStatus: "revoked_by_epoch",
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      eventType: "collaboration.revoked",
      eventPayload: { reason, revokedWhileQueued: true },
    });
    const liveSpace = deps.store.getSpace(entry.record.spaceId);
    if (transitioned && liveSpace) {
      recordAsyncSubtaskCompletionReceipt({ deps, space: liveSpace, runId, terminalReason: reason });
    }
    return transitioned !== null;
  } catch {
    return false;
  }
}

/** Immediately revokes any queued (`planned`) subtasks matching a Space or Bot authority/lifecycle revocation. */
export function revokeQueuedSubtasksForTarget(
  deps: RouteSafeDaemonDeps,
  target: CollaborationAbortTarget,
  reason: string,
): number {
  const state = daemonQueueStates.get(deps.activeCollaborationAborts);
  if (!state || state.entries.size === 0) return 0;
  const matchingIds: string[] = [];
  for (const entry of state.entries.values()) {
    const matchSpace = target.spaceId === undefined || entry.record.spaceId === target.spaceId;
    const matchBot = target.botId === undefined || entry.record.botId === target.botId;
    if (matchSpace && matchBot) matchingIds.push(entry.record.runId);
  }
  let revoked = 0;
  for (const runId of matchingIds) {
    if (revokeQueuedSubtaskEntry(deps, runId, reason)) revoked += 1;
  }
  return revoked;
}

export interface DispatchRunningSubtaskParams {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space;
  readonly bot: Bot | null;
  readonly fullRunBasis: RunBasisSnapshot;
  readonly record: QueuedSubtaskRecord;
  readonly ephemeralVerbatimUserWords?: string;
}

/**
 * Shared execution runner for BOTH immediately-admitted and queue-drained/recovered async subtasks.
 * Caller MUST already hold the admission lease AND have transitioned the run CAS to `running`.
 */
export function dispatchRunningAsyncSubtask(params: DispatchRunningSubtaskParams): void {
  const { deps, space, bot, fullRunBasis, record, ephemeralVerbatimUserWords } = params;
  const state = getOrCreateQueueState(deps);
  const { policy } = resolveSubtaskAdmissionPolicy(deps.dataDir);
  const spaceAuth = scopeAuthToSpace(authForOwnerActor(record.actorId, space.id), space);
  const childActor = bot ? `bot:${bot.id}` : SILAN_SUBTASK_PARTICIPANT_ID;
  const childReadAuth: DaemonAuthContext = { ok: true, principal: childActor, isHuman: false, spaceId: space.id };
  const baselineScope: CollaborationBaselineScope = {
    allowWorkspaceRead: record.allowWorkspaceRead,
    ...(record.targetRefs ? { targetRefs: record.targetRefs } : {}),
  };
  const canRequeueOnRateLimit =
    record.allowQueue &&
    policy.queue.enabled &&
    record.rateLimitRequeueCount <
      Math.min(policy.providerBackpressure.maxRateLimitRequeues, SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxRateLimitRequeues);

  const abortController = new AbortController();
  deps.activeCollaborationAborts.set(record.runId, {
    spaceId: space.id,
    botIds: bot ? [bot.id] : [],
    controller: abortController,
  });
  const detachParentStop = attachParentStopForRunningChild({
    deps,
    parentRunId: record.parentRunId,
    childRunId: record.runId,
    space,
    actorId: record.actorId,
    abortController,
  });

  const redactProgress = buildRedactForSpace(deps, space);
  let lastProgressEmitMs = 0;

  const childPromise = Promise.resolve()
    .then(async () => {
      if (abortController.signal.aborted) return null;
      const minimalDisclosureBackend = createMinimalDisclosureSubtaskBackend({
        baseBackend: createS2ToolBackend({
          deps,
          auth: childReadAuth,
          space,
          bot,
          actorId: childActor,
          actorScope: childActor,
          runId: record.runId,
          validateRunBasis: () => {
            const c = validateRunBasis(deps, fullRunBasis);
            return c.ok ? { ok: true } : { ok: false, reason: c.reason };
          },
        }),
        deps,
        space,
        allowWorkspaceRead: record.allowWorkspaceRead,
        targetRefs: record.targetRefs,
      });
      const readOnlyCap = mintSpaceS2Cap({
        deps,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        subject: childActor,
        allowedRights: ["ReadPlain"] as Right[],
        allowFileWrite: false,
      });
      return executeCollaborationStep({
        deps,
        auth: spaceAuth,
        runId: record.runId,
        body: { position: "propose", promptOverride: `${record.briefText}${record.scopeHint}`, synthesize: false },
        delegationDepth: record.parentDelegationDepth,
        exactExecutorOnly: true,
        markFailedOnError: true,
        abortController,
        ...(ephemeralVerbatimUserWords !== undefined ? { userWordsOverride: ephemeralVerbatimUserWords } : {}),
        onEvent: (ev) => {
          if (state.closed || abortController.signal.aborted || isCompartmentShreddedAnywhere(deps, space.compartmentId)) {
            return;
          }
          if (ev.type === "tool_update" || ev.type === "delta" || ev.type === "thinking") {
            const nowEv = deps.nowMs();
            if (nowEv - lastProgressEmitMs < 250) return;
            lastProgressEmitMs = nowEv;
          }
          try {
            const stepIndex = "stepIndex" in ev && typeof ev.stepIndex === "number" ? ev.stepIndex : undefined;
            const toolName = "toolName" in ev && typeof ev.toolName === "string" ? ev.toolName : undefined;
            const toolStatus = "status" in ev && typeof ev.status === "string" ? ev.status : undefined;
            const phase =
              ev.type === "s2_status"
                ? ev.kind
                : ev.type === "status"
                  ? ev.state
                  : undefined;
            deps.store.emitEvent({
              type: "collaboration.step_progress",
              spaceId: space.id,
              entityId: record.runId,
              authorityEpoch: deps.kernel.getAuthorityEpoch(),
              payload: {
                runId: record.runId,
                parentRunId: record.parentRunId,
                executor: record.harness,
                eventKind: ev.type,
                ...(stepIndex !== undefined ? { stepIndex } : {}),
                ...(toolName ? { toolName: redactProgress(toolName).slice(0, 128) } : {}),
                ...(toolStatus ? { toolStatus } : {}),
                ...(phase ? { phase } : {}),
              },
            });
          } catch {
            // progress broadcast failure must never crash subtask execution
          }
        },
        subtaskExecutionOverride: {
          allowWorkspaceRead: record.allowWorkspaceRead,
          allowedReadTools: record.allowedReadTools,
          allowedMcpReadTools: record.allowedMcpReadTools,
          s2Backend: minimalDisclosureBackend,
          s2Cap: readOnlyCap,
          autoCaptureToolTranscripts: true,
          baselineScope,
          deferFailOnRateLimit: canRequeueOnRateLimit,
          ...(canRequeueOnRateLimit || record.rateLimitRequeueCount > 0 ? { maxInlineRetries: 0 } : {}),
          ...(record.userWordsOmissionNotice ? { userWordsOmissionNotice: record.userWordsOmissionNotice } : {}),
        },
      });
    })
    .catch(() => null)
    .finally(() => {
      detachParentStop();
      if (deps.activeCollaborationAborts.get(record.runId)?.controller === abortController) {
        deps.activeCollaborationAborts.delete(record.runId);
      }
      releaseSubtaskAdmissionLease(deps, record.runId);
    })
    .then((outcome) => {
      if (state.closed) return;
      const body = outcome && !outcome.ok ? (outcome.body as Record<string, unknown>) : null;
      const rateLimited = body?.rateLimited === true;
      const retryAfterMs = typeof body?.retryAfterMs === "number" ? body.retryAfterMs : null;
      const cooldownUntilMs =
        typeof body?.cooldownUntilMs === "number"
          ? body.cooldownUntilMs
          : deps.nowMs() + (retryAfterMs ?? policy.providerBackpressure.defaultCooldownMs);

      if (
        body?.deferRequeueEligible === true &&
        !abortController.signal.aborted &&
        canRequeueOnRateLimit &&
        !isCompartmentShreddedAnywhere(deps, space.compartmentId)
      ) {
        const liveSpace = deps.store.getSpace(space.id);
        const cap = checkSubtaskQueueCapacity({ deps, spaceId: space.id, policy, spaceEffectiveLimit: 1 });
        if (liveSpace && cap.ok) {
          const requeuedRun = deps.store.collaborations.transitionStatus({
            runId: record.runId,
            expectedStatuses: ["running"],
            nextStatus: "planned",
            authorityEpoch: deps.kernel.getAuthorityEpoch(),
            eventType: "collaboration.queued",
            eventPayload: {
              queueReason: "provider_rate_limited",
              notBeforeMs: Math.max(deps.nowMs(), cooldownUntilMs),
              rateLimitRequeueCount: record.rateLimitRequeueCount + 1,
              executor: record.harness,
              parentRunId: record.parentRunId,
            },
          });
          if (requeuedRun) {
            enqueuePlannedAsyncSubtask({
              deps,
              space: liveSpace,
              record: {
                ...record,
                notBeforeMs: Math.max(deps.nowMs(), cooldownUntilMs),
                queueReason: "provider_rate_limited",
                rateLimitRequeueCount: record.rateLimitRequeueCount + 1,
              },
              ephemeralVerbatimUserWords,
            });
            return;
          }
        }
        deps.store.collaborations.transitionStatus({
          runId: record.runId,
          expectedStatuses: ["running"],
          nextStatus: "failed",
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          eventType: "collaboration.failed",
          eventPayload: { reason: "provider_rate_limited", rateLimited: true, ...(retryAfterMs !== null ? { retryAfterMs } : {}) },
        });
      }

      const liveSpace = deps.store.getSpace(space.id) ?? space;
      const terminalReason =
        outcome && !outcome.ok
          ? (typeof body?.reason === "string" ? body.reason : typeof body?.error === "string" ? body.error : rateLimited ? "provider_rate_limited" : null)
          : null;
      if (!isCompartmentShreddedAnywhere(deps, space.compartmentId)) {
        try {
          const settledBundle = deps.store.collaborations.getRun(record.runId);
          if (settledBundle) {
            if (settledBundle.run.status === "running") {
              deps.store.collaborations.transitionStatus({
                runId: record.runId,
                expectedStatuses: ["running"],
                nextStatus: "failed",
                authorityEpoch: deps.kernel.getAuthorityEpoch(),
                eventType: "collaboration.failed",
                eventPayload: { reason: terminalReason ?? "subtask_execution_failed" },
              });
            } else if (
              settledBundle.run.status === "failed" &&
              deps.store.getLatestEventForEntity(space.id, "collaboration.failed", record.runId) === null
            ) {
              deps.store.emitEvent({
                type: "collaboration.failed",
                spaceId: space.id,
                entityId: record.runId,
                authorityEpoch: deps.kernel.getAuthorityEpoch(),
                payload: {
                  runId: record.runId,
                  status: "failed",
                  reason: terminalReason ?? "subtask_execution_failed",
                },
              });
            } else if (
              settledBundle.run.status === "converged" &&
              deps.store.getLatestEventForEntity(space.id, "collaboration.completed", record.runId) === null
            ) {
              deps.store.emitEvent({
                type: "collaboration.completed",
                spaceId: space.id,
                entityId: record.runId,
                authorityEpoch: deps.kernel.getAuthorityEpoch(),
                payload: {
                  runId: record.runId,
                  status: "converged",
                  rounds: settledBundle.rounds.length,
                  spentUsd: settledBundle.run.spentUsd,
                },
              });
            }
          }
        } catch {
          // best-effort terminal event reconciliation
        }
      }
      recordAsyncSubtaskCompletionReceipt({ deps, space: liveSpace, runId: record.runId, terminalReason, rateLimited, retryAfterMs });
      scheduleSubtaskQueueDrain(deps, 0);
    });

  trackDetachedRunPromise(deps.activeS2RunAborts, childPromise);
}

/** 7-gate pre-execution re-verification right before dispatching a queued (`planned`) subtask. */
async function tryDispatchQueuedEntry(
  deps: RouteSafeDaemonDeps,
  state: DaemonSubtaskQueueState,
  entry: PendingQueueEntry,
  policy: SubtaskAdmissionPolicy,
): Promise<"dispatched" | "deferred" | "dropped"> {
  const { record } = entry;
  const now = deps.nowMs();
  if (!state.entries.has(record.runId)) return "dropped";

  if (isCompartmentShreddedAnywhere(deps, record.compartmentId)) {
    removeQueueEntryInMemory(state, record.runId);
    deleteSubtaskQueueArtifact(deps, record.compartmentId, record.runId);
    return "dropped";
  }
  const space = deps.store.getSpace(record.spaceId);
  if (
    !space || isSpaceCompartmentShredded(deps, space) || space.spaceKind !== "personal" ||
    space.status !== "active" || space.lifecycleState !== "active" || space.archivedAtMs !== null
  ) {
    revokeQueuedSubtaskEntry(deps, record.runId, !space ? "SpaceNotFound" : "SpaceArchivedOrUnavailable");
    return "dropped";
  }

  const bundle = deps.store.collaborations.getRun(record.runId);
  if (!bundle || bundle.run.status !== "planned" || bundle.rounds.length > 0) {
    removeQueueEntryInMemory(state, record.runId);
    deleteSubtaskQueueArtifact(deps, record.compartmentId, record.runId);
    return "dropped";
  }

  const fullRunBasis = parseOriginBasis(bundle.runBasisJson);
  if (!fullRunBasis) {
    revokeQueuedSubtaskEntry(deps, record.runId, "CorruptRunBasis");
    return "dropped";
  }
  const basisCheck = validateRunBasis(deps, fullRunBasis);
  if (!basisCheck.ok) {
    if (basisCheck.compartmentShredded) {
      removeQueueEntryInMemory(state, record.runId);
      deleteSubtaskQueueArtifact(deps, record.compartmentId, record.runId);
    } else {
      revokeQueuedSubtaskEntry(deps, record.runId, basisCheck.reason);
    }
    return "dropped";
  }

  let resolvedBot: Bot | null = null;
  if (record.botId) {
    const bot = deps.store.bots.getBot(record.botId);
    const mount = bot ? (deps.store.bots.listSpaceBots(space.id).find((sb) => sb.botId === bot.id) ?? null) : null;
    if (!bot || isBotCompartmentShredded(deps, bot) || bot.lifecycleState !== "active" || !mount || mount.status !== "active") {
      revokeQueuedSubtaskEntry(deps, record.runId, "BotRevokedOrInactiveWhileQueued");
      return "dropped";
    }
    resolvedBot = bot;
  }

  if (now - record.queuedAtMs > policy.queue.maxPendingAgeMs) {
    removeQueueEntryInMemory(state, record.runId);
    deleteSubtaskQueueArtifact(deps, record.compartmentId, record.runId);
    deps.store.collaborations.transitionStatus({
      runId: record.runId,
      expectedStatuses: ["planned"],
      nextStatus: "failed",
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      eventType: "collaboration.failed",
      eventPayload: { reason: "queue_wait_expired" },
    });
    recordAsyncSubtaskCompletionReceipt({ deps, space, runId: record.runId, terminalReason: "queue_wait_expired" });
    return "dropped";
  }

  const cooldown = getProviderCooldownState(deps, record.provider);
  const effectiveNotBefore = Math.max(record.notBeforeMs, cooldown.active ? cooldown.cooldownUntilMs : 0);
  if (effectiveNotBefore > now) {
    if (effectiveNotBefore !== record.notBeforeMs) {
      entry.record = { ...record, notBeforeMs: effectiveNotBefore, queueReason: "provider_rate_limited" };
    }
    return "deferred";
  }

  const execRes = await resolveExactAvailableExecutor(deps, record.harness);
  if (state.closed || !state.entries.has(record.runId)) return "dropped";
  if (!execRes.ok) {
    removeQueueEntryInMemory(state, record.runId);
    deleteSubtaskQueueArtifact(deps, record.compartmentId, record.runId);
    deps.store.collaborations.transitionStatus({
      runId: record.runId,
      expectedStatuses: ["planned"],
      nextStatus: "failed",
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      eventType: "collaboration.failed",
      eventPayload: { reason: `executor_unavailable_at_dispatch:${execRes.code}` },
    });
    recordAsyncSubtaskCompletionReceipt({ deps, space, runId: record.runId, terminalReason: execRes.error });
    return "dropped";
  }

  const postProbeBasis = validateRunBasis(deps, fullRunBasis);
  if (!postProbeBasis.ok) {
    revokeQueuedSubtaskEntry(deps, record.runId, postProbeBasis.reason);
    return "dropped";
  }

  const admission = tryAcquireSubtaskAdmissionLease({
    deps,
    spaceId: space.id,
    runId: record.runId,
    parentRunId: record.parentRunId,
    taskId: record.taskId ?? `s2:${record.parentRunId}`,
    isExternalExecutor: record.isExternalExecutor,
    effectiveCapMaxCostUsd: record.effectiveCapMaxCostUsd,
    provider: record.provider,
  });
  if (!admission.ok) {
    if (admission.status === 402) {
      removeQueueEntryInMemory(state, record.runId);
      deleteSubtaskQueueArtifact(deps, record.compartmentId, record.runId);
      const reason = typeof admission.details.reason === "string" ? admission.details.reason : "budget_exhausted";
      deps.store.collaborations.transitionStatus({
        runId: record.runId,
        expectedStatuses: ["planned"],
        nextStatus: "budget_exhausted",
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        eventType: "collaboration.stalled",
        eventPayload: { reason },
      });
      recordAsyncSubtaskCompletionReceipt({ deps, space, runId: record.runId, terminalReason: reason });
      return "dropped";
    }
    if (admission.details.reason === "provider_rate_limited" && typeof admission.details.cooldownUntilMs === "number") {
      entry.record = { ...entry.record, notBeforeMs: Math.max(entry.record.notBeforeMs, admission.details.cooldownUntilMs), queueReason: "provider_rate_limited" };
    }
    return "deferred";
  }

  let handedOff = false;
  try {
    const runningRun = deps.store.collaborations.transitionStatus({
      runId: record.runId,
      expectedStatuses: ["planned"],
      nextStatus: "running",
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      eventType: "collaboration.running",
      eventPayload: {
        executor: record.harness,
        parentRunId: record.parentRunId,
        drainedFromQueue: true,
      },
    });
    if (!runningRun) {
      removeQueueEntryInMemory(state, record.runId);
      deleteSubtaskQueueArtifact(deps, record.compartmentId, record.runId);
      return "dropped";
    }
    const popped = removeQueueEntryInMemory(state, record.runId);
    deleteSubtaskQueueArtifact(deps, record.compartmentId, record.runId);
    dispatchRunningAsyncSubtask({
      deps,
      space,
      bot: resolvedBot,
      fullRunBasis,
      record: popped?.record ?? entry.record,
      ephemeralVerbatimUserWords: popped?.ephemeralVerbatimUserWords,
    });
    handedOff = true;
    return "dispatched";
  } finally {
    if (!handedOff) releaseSubtaskAdmissionLease(deps, record.runId);
  }
}

function canDrainQueueEntry(deps: RouteSafeDaemonDeps, record: QueuedSubtaskRecord): boolean {
  return (
    deps.enableDetachedRuns === true ||
    isSupervisedInteractiveSubtaskAllowed(deps, {
      spaceId: record.spaceId,
      parentRunId: record.parentRunId,
    })
  );
}

function hasDrainableEntries(deps: RouteSafeDaemonDeps, state: DaemonSubtaskQueueState): boolean {
  if (state.closed || state.entries.size === 0) return false;
  if (deps.enableDetachedRuns === true) return true;
  for (const entry of state.entries.values()) {
    if (canDrainQueueEntry(deps, entry.record)) return true;
  }
  return false;
}

async function runDrainPass(deps: RouteSafeDaemonDeps, state: DaemonSubtaskQueueState): Promise<void> {
  if (!hasDrainableEntries(deps, state)) return;
  if (state.draining) {
    state.drainRequested = true;
    return;
  }
  state.draining = true;
  try {
    do {
      state.drainRequested = false;
      if (!hasDrainableEntries(deps, state)) break;
      const { policy } = resolveSubtaskAdmissionPolicy(deps.dataDir);
      let dispatchedCount = 0;

      while (
        dispatchedCount < policy.queue.maxDrainPerTick &&
        hasDrainableEntries(deps, state)
      ) {
        const bySpace = new Map<string, PendingQueueEntry[]>();
        for (const entry of state.entries.values()) {
          if (!canDrainQueueEntry(deps, entry.record)) continue;
          const list = bySpace.get(entry.record.spaceId);
          if (list) list.push(entry);
          else bySpace.set(entry.record.spaceId, [entry]);
        }
        const spaceIds = [...bySpace.keys()];
        if (spaceIds.length === 0) break;
        const startIdx = state.spaceRoundRobinCursor % spaceIds.length;
        let madeProgressInRound = false;

        for (
          let offset = 0;
          offset < spaceIds.length && dispatchedCount < policy.queue.maxDrainPerTick && hasDrainableEntries(deps, state);
          offset += 1
        ) {
          const spId = spaceIds[(startIdx + offset) % spaceIds.length]!;
          for (const candidate of bySpace.get(spId) ?? []) {
            if (!canDrainQueueEntry(deps, candidate.record)) continue;
            const outcome = await tryDispatchQueuedEntry(deps, state, candidate, policy);
            if (outcome === "dispatched") {
              dispatchedCount += 1;
              state.spaceRoundRobinCursor = (startIdx + offset + 1) % Math.max(1, spaceIds.length);
              madeProgressInRound = true;
              break;
            }
            if (outcome === "dropped") {
              madeProgressInRound = true;
              break;
            }
          }
        }
        if (!madeProgressInRound) break;
      }
    } while (state.drainRequested && hasDrainableEntries(deps, state));
  } finally {
    state.draining = false;
    if (hasDrainableEntries(deps, state)) {
      scheduleSubtaskQueueDrain(deps);
    }
  }
}

export function scheduleSubtaskQueueDrain(deps: RouteSafeDaemonDeps, explicitDelayMs?: number): void {
  const state = daemonQueueStates.get(deps.activeCollaborationAborts);
  if (!state || !hasDrainableEntries(deps, state)) return;
  const { policy } = resolveSubtaskAdmissionPolicy(deps.dataDir);
  const now = deps.nowMs();
  let delayMs = explicitDelayMs;
  if (delayMs === undefined) {
    let hasReadyNow = false;
    let earliestFutureMs = Infinity;
    for (const entry of state.entries.values()) {
      const cooldown = getProviderCooldownState(deps, entry.record.provider);
      const dueAt = Math.max(entry.record.notBeforeMs, cooldown.active ? cooldown.cooldownUntilMs : 0);
      if (dueAt <= now) {
        hasReadyNow = true;
        break;
      }
      earliestFutureMs = Math.min(earliestFutureMs, dueAt - now);
    }
    delayMs = hasReadyNow
      ? policy.queue.drainPollMs
      : Number.isFinite(earliestFutureMs)
        ? Math.max(20, Math.min(5_000, Math.ceil(earliestFutureMs) + 10))
        : policy.queue.drainPollMs;
  }
  if (state.drainTimer) {
    clearTimeout(state.drainTimer);
    state.drainTimer = null;
  }
  state.drainTimer = setTimeout(() => {
    state.drainTimer = null;
    void runDrainPass(deps, state);
  }, Math.max(0, Math.floor(delayMs)));
  state.drainTimer.unref?.();
}

/**
 * Attaches model 429 & authority hooks and recovers accepted, confirmed-unexecuted (`status === "planned"`)
 * queued subtasks on startup ONLY when `enableDetachedRuns === true`. Outcome-unknown (`running`) runs were
 * already moved to `paused_recoverable` by `reconcileRunningOnStartup` and are NEVER auto-replayed.
 */
export function initializeAndRecoverAsyncSubtaskQueue(deps: RouteSafeDaemonDeps): SubtaskQueueRecoveryReport {
  const state = getOrCreateQueueState(deps);
  const report: SubtaskQueueRecoveryReport = { recoveredRunIds: [], revokedRunIds: [], pausedRunIds: [], expiredRunIds: [] };
  if (deps.enableDetachedRuns !== true || state.closed) return report;

  const { policy } = resolveSubtaskAdmissionPolicy(deps.dataDir);
  const now = deps.nowMs();
  const recoverable: Array<{ space: Space; record: QueuedSubtaskRecord }> = [];

  for (const space of deps.store.listSpaces()) {
    if (isSpaceCompartmentShredded(deps, space)) continue;
    for (const bundle of deps.store.collaborations.listRunsBySpace(space.id)) {
      if (bundle.run.recipeTag !== ASYNC_SUBTASK_RECIPE_TAG || bundle.run.status !== "planned") continue;
      const runId = bundle.run.id;
      const basis = parseOriginBasis(bundle.runBasisJson);
      const diskRecord = loadSubtaskQueueArtifact(deps, space.compartmentId, runId);

      if (!diskRecord || diskRecord.spaceId !== space.id || bundle.rounds.length > 0 || bundle.run.spentUsd > 0 || diskRecord.verbatimUserWordsRequired) {
        deleteSubtaskQueueArtifact(deps, space.compartmentId, runId);
        deps.store.collaborations.transitionStatus({
          runId, expectedStatuses: ["planned"], nextStatus: "paused_recoverable",
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          eventType: "collaboration.paused_recoverable",
          eventPayload: { reason: "queue_spec_unavailable_on_restart" },
        });
        report.pausedRunIds.push(runId);
        continue;
      }

      const spaceUsable = space.spaceKind === "personal" && space.status === "active" && space.lifecycleState === "active" && space.archivedAtMs === null;
      const basisCheck = basis ? validateRunBasis(deps, basis) : { ok: false as const, reason: "CorruptRunBasis", compartmentShredded: false };
      let botUsable = true;
      if (diskRecord.botId) {
        const bot = deps.store.bots.getBot(diskRecord.botId);
        const mount = bot ? (deps.store.bots.listSpaceBots(space.id).find((sb) => sb.botId === bot.id) ?? null) : null;
        if (!bot || isBotCompartmentShredded(deps, bot) || bot.lifecycleState !== "active" || !mount || mount.status !== "active") botUsable = false;
      }
      if (!spaceUsable || !basisCheck.ok || !botUsable) {
        deleteSubtaskQueueArtifact(deps, space.compartmentId, runId);
        if (!(!basisCheck.ok && basisCheck.compartmentShredded)) {
          const reason = !spaceUsable ? "SpaceArchivedOnRestart" : !botUsable ? "BotInactiveOnRestart" : (!basisCheck.ok ? basisCheck.reason : "RevokedOnRestart");
          deps.store.collaborations.transitionStatus({
            runId, expectedStatuses: ["planned"], nextStatus: "revoked_by_epoch",
            authorityEpoch: deps.kernel.getAuthorityEpoch(),
            eventType: "collaboration.revoked",
            eventPayload: { reason, recoveredOnStartup: true },
          });
          recordAsyncSubtaskCompletionReceipt({ deps, space, runId, terminalReason: reason });
          report.revokedRunIds.push(runId);
        }
        continue;
      }

      if (now - diskRecord.queuedAtMs > policy.queue.maxPendingAgeMs) {
        deleteSubtaskQueueArtifact(deps, space.compartmentId, runId);
        deps.store.collaborations.transitionStatus({
          runId, expectedStatuses: ["planned"], nextStatus: "failed",
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          eventType: "collaboration.stalled",
          eventPayload: { reason: "queue_wait_expired_on_restart" },
        });
        recordAsyncSubtaskCompletionReceipt({ deps, space, runId, terminalReason: "queue_wait_expired_on_restart" });
        report.expiredRunIds.push(runId);
        continue;
      }

      recoverable.push({ space, record: diskRecord });
    }
  }

  recoverable.sort((a, b) => a.record.queuedAtMs - b.record.queuedAtMs || a.record.runId.localeCompare(b.record.runId));
  const { maxGlobalPending, maxPerSpacePending } = effectiveQueueBounds(policy);
  for (const item of recoverable) {
    if (state.entries.size >= maxGlobalPending || countPendingForSpace(state, item.space.id) >= maxPerSpacePending) {
      deleteSubtaskQueueArtifact(deps, item.space.compartmentId, item.record.runId);
      deps.store.collaborations.transitionStatus({
        runId: item.record.runId, expectedStatuses: ["planned"], nextStatus: "paused_recoverable",
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        eventType: "collaboration.paused_recoverable",
        eventPayload: { reason: "queue_capacity_exceeded_on_restart" },
      });
      report.pausedRunIds.push(item.record.runId);
      continue;
    }
    state.entries.set(item.record.runId, { record: item.record });
    report.recoveredRunIds.push(item.record.runId);
  }
  if (report.recoveredRunIds.length > 0) scheduleSubtaskQueueDrain(deps, 10);
  return report;
}

/** Pauses pending drain timer when `enableDetachedRuns` is hot-disabled (without permanently closing queue state). */
export function pauseAsyncSubtaskQueueDrain(deps: Pick<RouteSafeDaemonDeps, "activeCollaborationAborts">): void {
  const state = daemonQueueStates.get(deps.activeCollaborationAborts);
  if (!state) return;
  state.drainRequested = false;
  if (state.drainTimer) {
    clearTimeout(state.drainTimer);
    state.drainTimer = null;
  }
}

/** Stops timers & clears RAM entries on shutdown while preserving persisted `planned` queue records for restart recovery. */
export function shutdownAsyncSubtaskQueue(deps: Pick<RouteSafeDaemonDeps, "activeCollaborationAborts">): void {
  const state = daemonQueueStates.get(deps.activeCollaborationAborts);
  if (state) {
    state.closed = true;
    if (state.drainTimer) { clearTimeout(state.drainTimer); state.drainTimer = null; }
    state.detachAbortHook?.(); state.detachAbortHook = null;
    state.detachModelRateLimitHook?.(); state.detachModelRateLimitHook = null;
    state.detachShutdownHook?.(); state.detachShutdownHook = null;
    for (const entry of state.entries.values()) {
      entry.detachParentStop?.();
      entry.detachParentStop = undefined;
      entry.ephemeralVerbatimUserWords = undefined;
    }
    state.entries.clear();
  }
  clearProviderCooldowns(deps);
}
