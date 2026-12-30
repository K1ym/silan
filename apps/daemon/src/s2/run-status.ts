import {
  BatchCoEditManifestSchema,
  DetachedRunStatusViewSchema,
  S2PersistedTurnTrajectorySchema,
  S2SuspendedFiberStateSchema,
  type ApprovalTimeHorizon,
  type BatchCoEditManifest,
  type DetachedPublicRunStatus,
  type DetachedRunEffectState,
  type DetachedRunStatusView,
  type ObservedBatchEffect,
  type ObservedNoteEffect,
  type Space,
  type TwoLineReceiptPendingSuspension,
} from "../../../../packages/contracts/src/index.ts";
import { assertArtifactsDirIntegrity } from "../../../../packages/ports/src/effects/index.ts";
import { redactOutboundWireUnknown } from "../../../../packages/ports/src/executor/index.ts";
import { formatSseFrame } from "../runtime/tools.ts";
import { computeSpaceMandateFingerprint } from "../services/trust-cells.ts";
import type { DetachedAttemptCostState, DetachedAttemptEffectSummary, DetachedAttemptRecord } from "../stores/attempts.ts";
import type { AuthSecurityDeps, RouteNotesDeps, RouteStorageCoreDeps } from "../types.ts";
import {
  buildPyramidSummary,
  buildTwoLineReceipt,
  type BuildTwoLineReceiptInput,
} from "./resume-delta-context.ts";
import { isS2FiberShredded } from "./saga-backend.ts";
import { buildTraceArtifactId } from "./trajectory-store.ts";
import { collectDetachedRunTouchedNotes } from "./turn-recovery.ts";

export type {
  DetachedPublicRunStatus,
  DetachedRunEffectState,
  DetachedRunStatusView,
  ObservedBatchEffect,
  ObservedNoteEffect,
};

export type RunStatusReadDeps = Pick<RouteStorageCoreDeps, "dataDir" | "kernel" | "store" | "envelopeStore"> &
  Pick<RouteNotesDeps, "noteStore"> &
  Pick<AuthSecurityDeps, "getRedactorForSpace" | "redactor">;

export function mapAttemptToPublicRunStatus(attempt: DetachedAttemptRecord): DetachedPublicRunStatus {
  if (attempt.status === "running") return "running";
  if (attempt.status === "completed") {
    return attempt.suspendedFiberId !== null ? "suspended" : "completed";
  }
  if (attempt.status === "interrupted") return "interrupted";
  if (attempt.status === "failed_dirty") return "failed_dirty";
  if (attempt.status === "failed_clean" || attempt.status === "failed_over") return "failed_clean";
  // `aborted`
  if (attempt.stopReason === "user_stop") return "stopped";
  if (attempt.stopReason === "authority_revoked" || attempt.stopReason === "authority_flipped") return "revoked";
  return "interrupted";
}

const COST_STATE_RANK: Readonly<Record<DetachedAttemptCostState | "none", number>> = {
  none: 0,
  reported: 1,
  estimated: 2,
  unsettled: 3,
};

function mergeMonotonicCostState(
  current: DetachedAttemptCostState | "none",
  candidate: DetachedAttemptCostState | "none" | null | undefined,
): DetachedAttemptCostState | "none" {
  if (!candidate) return current;
  return COST_STATE_RANK[candidate] > COST_STATE_RANK[current] ? candidate : current;
}

type LiveSuspendedFiberProbe =
  | {
      readonly state: "suspended";
      readonly kind: "batch_coedit" | "confirmation" | "mcp_effect";
      readonly summary: string;
      readonly batchId: string | null;
      readonly approvalHorizon?: ApprovalTimeHorizon;
    }
  | { readonly state: "resumed" }
  | { readonly state: "rejected" }
  | { readonly state: "stale"; readonly staleReason: string | null }
  | { readonly state: "missing" };

const REVOKED_STALE_REASON_RE =
  /^(?:GrantRevoked|MandateFingerprintChanged|AuthorityEpoch|GrantSupersededByReentrust|WorkspaceGrantNotFound|workspace_grant_invalid:)/i;
const SETTLED_CLEAN_BATCH_STATUSES = new Set([
  "committed",
  "undone",
  "undo_partial_conflict",
  "rejected",
  "rolled_back",
]);

/**
 * Pure read-only verification against real `s2_fiber_<id>` storage.
 * Ensures settled/cancelled/revoked/missing pause points are NEVER projected as live `suspended`
 * with an actionable `suspendedFiberId`.
 */
function probeLiveSuspendedFiber(
  deps: RunStatusReadDeps,
  space: Space,
  attempt: DetachedAttemptRecord,
  fiberId: string,
  artifactsDirIntact: boolean,
): LiveSuspendedFiberProbe {
  if (!artifactsDirIntact || isS2FiberShredded(deps.store, space.id, fiberId)) {
    return { state: "missing" };
  }
  try {
    const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(
      space.compartmentId,
      "sessions",
      `s2_fiber_${fiberId}`,
    );
    if (!raw) return { state: "missing" };
    const parsed = S2SuspendedFiberStateSchema.safeParse(raw);
    if (!parsed.success) return { state: "missing" };
    const fiber = parsed.data;
    if (
      fiber.fiberId !== fiberId ||
      fiber.spaceId !== space.id ||
      fiber.compartmentId !== space.compartmentId ||
      fiber.ownership.ownerSpaceId !== space.id ||
      fiber.ownership.ownerBotId !== attempt.botId ||
      (fiber.ownership.runId !== null && fiber.ownership.runId !== attempt.runId)
    ) {
      return { state: "missing" };
    }
    if (fiber.status === "resumed") return { state: "resumed" };
    if (fiber.status === "rejected") return { state: "rejected" };
    if (fiber.status === "stale") {
      return { state: "stale", staleReason: fiber.staleReason ?? null };
    }
    if (fiber.authorityEpoch !== deps.kernel.getAuthorityEpoch()) {
      return { state: "stale", staleReason: "AuthorityEpochChanged" };
    }
    if (fiber.mandateFingerprint !== computeSpaceMandateFingerprint(deps.store, space.id)) {
      return { state: "stale", staleReason: "MandateFingerprintChanged" };
    }
    return {
      state: "suspended",
      kind: fiber.kind,
      summary: fiber.summary,
      batchId: fiber.batchId ?? null,
      ...(fiber.approvalHorizon ? { approvalHorizon: fiber.approvalHorizon } : {}),
    };
  } catch {
    return { state: "missing" };
  }
}

function mergeAttemptTools(
  attempts: readonly DetachedAttemptRecord[],
  settlePendingRunningAsError: boolean,
  clearedFiberId: string | null = null,
): DetachedAttemptEffectSummary["tools"] {
  const out: DetachedAttemptEffectSummary["tools"] = [];
  const byCallId = new Map<string, number>();
  for (const attempt of attempts) {
    for (const tool of attempt.effectSummary?.tools ?? []) {
      const base =
        settlePendingRunningAsError && tool.status === "running" ? { ...tool, status: "error" as const } : tool;
      let normalized = base;
      if (clearedFiberId && base.fiberId === clearedFiberId) {
        const { fiberId: _omitted, ...rest } = base;
        normalized = rest;
      }
      if (normalized.callId) {
        const idx = byCallId.get(normalized.callId);
        if (idx !== undefined) {
          out[idx] = normalized;
          continue;
        }
        byCallId.set(normalized.callId, out.length);
      }
      out.push(normalized);
    }
  }
  return out.slice(-128);
}

/**
 * Pure read-only truth projection for a detached run (`GET /api/spaces/:id/s2/runs/:runId` and `includeRunStatus=1`).
 * Never writes, never consumes suspended wakes, never triggers replay, and reads real artifacts directly.
 * Aggregates all attempts under the same `(spaceId, runId)` chronologically:
 * - Current lifecycle state (`attemptId`/`runStatus`/`stopReason`/`suspendedFiberId`/`endedAtMs`) from the latest attempt.
 * - Dispatched effects, batches, notes, tools, and `Dispatched`/`OutcomeUnknown` Ring-0 states across ALL attempts.
 * - Strictly monotonic `costState` (`unsettled > estimated > reported > none`) across all attempts + `spend_records`.
 */
export interface BuildDetachedRunStatusOptions {
  /** Optional authoritative monotonic `snapshotCursor` (defaults to `deps.store.getLatestCursor()`). */
  readonly snapshotCursor?: number;
}

export function buildDetachedRunStatus(
  deps: RunStatusReadDeps,
  space: Space,
  attempt: DetachedAttemptRecord,
  opts?: BuildDetachedRunStatusOptions,
): DetachedRunStatusView {
  const rawAttempts = deps.store.attempts.isDetachedStorageEnabled()
    ? deps.store.attempts.listDetachedAttemptsForRun(space.id, attempt.runId)
    : [attempt];
  const scopedAttempts = rawAttempts.filter(
    (a) =>
      a.spaceId === space.id &&
      a.runId === attempt.runId &&
      a.botId === attempt.botId &&
      (a.ownerActorId === null || attempt.ownerActorId === null || a.ownerActorId === attempt.ownerActorId),
  );
  const orderedAttempts = scopedAttempts.length > 0 ? scopedAttempts : [attempt];
  const earliestAttempt = orderedAttempts[0]!;
  const latestAttempt = orderedAttempts[orderedAttempts.length - 1]!;

  let artifactsDirIntact = false;
  try {
    assertArtifactsDirIntegrity(deps.dataDir, space.compartmentId);
    artifactsDirIntact = true;
  } catch {
    artifactsDirIntact = false;
  }

  const baseRunStatus = mapAttemptToPublicRunStatus(latestAttempt);
  let runStatus: DetachedPublicRunStatus = baseRunStatus;
  let effectiveSuspendedFiberId: string | null = latestAttempt.suspendedFiberId;
  let effectiveStopReason: string | null = latestAttempt.stopReason;
  let clearedStaleFiberId: string | null = null;
  let missingPauseEvidence = false;

  const dispatchedSet = new Set<string>();
  const batchIdSet = new Set<string>();
  const unknownEffectSet = new Set<string>();
  const kernelProbeIds = new Set<string>();

  let effectiveConversationId: string | null = null;
  let effectiveTurnId: string | null = null;
  let effectiveClientRequestId: string | null = null;
  let costState: DetachedAttemptCostState | "none" = "none";
  let hasCompletedOrSuspendedAttempt = false;
  let hasDirtyOrInterruptedAttempt = false;

  for (const att of orderedAttempts) {
    if (att.conversationId !== null) effectiveConversationId = att.conversationId;
    if (att.turnId !== null) effectiveTurnId = att.turnId;
    if (effectiveClientRequestId === null && att.clientRequestId !== null) {
      effectiveClientRequestId = att.clientRequestId;
    }
    if (att.status === "completed") hasCompletedOrSuspendedAttempt = true;
    if (att.status === "interrupted" || att.status === "failed_dirty") hasDirtyOrInterruptedAttempt = true;
    costState = mergeMonotonicCostState(costState, att.costState);

    for (const id of att.effectSummary?.batchIds ?? []) if (id) batchIdSet.add(id);
    for (const id of att.effectSummary?.unknownEffectIds ?? []) if (id) unknownEffectSet.add(id);

    for (const ref of att.dispatchedEffectIds) {
      dispatchedSet.add(ref);
      if (ref.startsWith("batch:")) {
        const id = ref.slice(6).trim();
        if (id) batchIdSet.add(id);
      } else if (
        !ref.startsWith("note:") &&
        !ref.startsWith("note_batch:") &&
        !ref.startsWith("fiber:") &&
        !ref.startsWith("worktree_commit:") &&
        !ref.startsWith("mcp:")
      ) {
        kernelProbeIds.add(ref);
      }
    }
  }

  const batches: ObservedBatchEffect[] = [];
  const loadedBatchesById = new Map<string, BatchCoEditManifest>();
  const settledBatchNoteIds = new Set<string>();
  const cleanBatchFileEffectIds = new Set<string>();
  if (artifactsDirIntact) {
    for (const batchId of batchIdSet) {
      try {
        const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(
          space.compartmentId,
          "sessions",
          `batch_${batchId}`,
        );
        if (!raw) continue;
        const parsed = BatchCoEditManifestSchema.safeParse(raw);
        if (!parsed.success || parsed.data.spaceId !== space.id) continue;
        const m = parsed.data;
        loadedBatchesById.set(m.batchId, m);
        for (const id of m.ambiguousEffectIds) unknownEffectSet.add(id);
        for (const f of m.files) {
          kernelProbeIds.add(f.preassignedEffectId);
          if (f.commitState === "outcome_unknown") unknownEffectSet.add(f.preassignedEffectId);
          if (
            (m.status === "staged" || m.status === "rejected" || m.status === "rolled_back") &&
            f.commitState !== "confirmed" &&
            f.commitState !== "outcome_unknown"
          ) {
            cleanBatchFileEffectIds.add(f.preassignedEffectId);
          }
        }
        if (m.status !== "committing" && m.status !== "rolling_back") {
          for (const n of m.notes) settledBatchNoteIds.add(n.noteId);
        }
        batches.push({
          batchId: m.batchId,
          status: m.status,
          summary: m.summary,
          fiberId: m.fiberId,
          filesCount: m.files.length,
          notesCount: m.notes.length,
          undoable: m.status === "committed",
          conflictPaths: [...m.conflictPaths],
          ambiguousEffectIds: [...m.ambiguousEffectIds],
        });
      } catch {
        continue;
      }
    }
  }

  for (const effId of kernelProbeIds) {
    try {
      const eff = deps.kernel.getEffect(effId);
      if (eff?.state === "OutcomeUnknown" || eff?.state === "Dispatched") {
        unknownEffectSet.add(effId);
      }
    } catch {
      continue;
    }
  }

  const hasAmbiguousBatch = batches.some((b) => b.status === "ambiguous" || b.ambiguousEffectIds.length > 0);
  const hasCompensationIncompleteBatch = batches.some((b) => b.status === "compensation_incomplete");
  const hasUnverifiedEffects = unknownEffectSet.size > 0 || hasAmbiguousBatch;
  let livePendingSuspension: TwoLineReceiptPendingSuspension | null = null;
  let settledFiberState: LiveSuspendedFiberProbe["state"] | null = null;
  let preLaunchResumeReplayForbidden = false;
  if (latestAttempt.status !== "running" && effectiveSuspendedFiberId !== null) {
    const liveFiber = probeLiveSuspendedFiber(deps, space, latestAttempt, effectiveSuspendedFiberId, artifactsDirIntact);
    if (liveFiber.state === "suspended") {
      livePendingSuspension = {
        fiberId: effectiveSuspendedFiberId,
        kind: liveFiber.kind,
        summary: liveFiber.summary,
        batchId: liveFiber.batchId,
        ...(liveFiber.approvalHorizon ? { approvalHorizon: liveFiber.approvalHorizon } : {}),
      };
    } else {
      settledFiberState = liveFiber.state;
      clearedStaleFiberId = effectiveSuspendedFiberId;
      effectiveSuspendedFiberId = null;
      if (baseRunStatus === "suspended") {
        if (hasUnverifiedEffects || hasCompensationIncompleteBatch) {
          runStatus = "failed_dirty";
        } else if (liveFiber.state === "resumed" || liveFiber.state === "rejected") {
          const clearedBatch = batches.find((b) => b.fiberId === clearedStaleFiberId);
          const preLaunchFail =
            liveFiber.state === "resumed" && clearedBatch?.status !== "rolled_back"
              ? deps.store.getLatestEventForEntity?.(space.id, "s2.fiber_resumed", clearedStaleFiberId)
              : null;
          const evPayload =
            preLaunchFail && preLaunchFail.payload && typeof preLaunchFail.payload === "object"
              ? (preLaunchFail.payload as Record<string, unknown>)
              : null;
          const evRunStatus = typeof evPayload?.runStatus === "string" ? evPayload.runStatus : null;
          const isPreLaunchTerminalFailure =
            evPayload?.continuationCompleted === false &&
            evPayload?.attemptId === undefined &&
            (evPayload?.runId === undefined || evPayload.runId === latestAttempt.runId) &&
            (evRunStatus === "failed_clean" ||
              evRunStatus === "failed_dirty" ||
              evRunStatus === "revoked" ||
              evRunStatus === "stopped" ||
              evRunStatus === "interrupted");
          if (isPreLaunchTerminalFailure) {
            runStatus = evRunStatus;
            if (typeof evPayload?.stopReason === "string" && evPayload.stopReason.trim().length > 0) {
              effectiveStopReason = evPayload.stopReason.trim();
            }
            if (evPayload?.replayForbidden === true) preLaunchResumeReplayForbidden = true;
          } else {
            runStatus = "completed";
          }
        } else if (liveFiber.state === "stale") {
          if (REVOKED_STALE_REASON_RE.test(liveFiber.staleReason ?? "")) {
            runStatus = "revoked";
            effectiveStopReason = effectiveStopReason ?? "authority_revoked";
          } else {
            // Restricted / expired / unknown stale reason: distinct from explicit rejected or revoked.
            runStatus = "interrupted";
          }
        } else {
          // Live `s2_fiber_` missing/unverifiable: accept completion ONLY with credible independent settled evidence.
          const hasSettledBatchEvidence = batches.some(
            (b) => b.fiberId === clearedStaleFiberId && SETTLED_CLEAN_BATCH_STATUSES.has(b.status),
          );
          if (hasSettledBatchEvidence) {
            runStatus = "completed";
          } else {
            missingPauseEvidence = true;
            runStatus = "interrupted";
          }
        }
      }
    }
  }

  const touchedNotes = collectDetachedRunTouchedNotes({
    deps,
    space,
    attempts: orderedAttempts,
    actorId: latestAttempt.ownerActorId,
    turnId: effectiveTurnId,
  });

  // Reuse verified `touchedNotes` (turn-recovery truth) so staged/rejected/rolled-back/partial-failed batch notes
  // NEVER appear as observed committed note effects.
  const notes: ObservedNoteEffect[] = [];
  const observedNoteIds = new Set<string>();
  for (const tn of touchedNotes) {
    try {
      const note = deps.noteStore.getNote(tn.noteId, { spaceId: space.id });
      if (!note || note.spaceId !== space.id || note.compartmentId !== space.compartmentId || note.wikiStatus === "archived") {
        continue;
      }
      observedNoteIds.add(note.id);
      notes.push({
        noteId: note.id,
        title: note.title,
        revision: note.revision,
        updatedAtMs: note.updatedAtMs,
      });
    } catch {
      continue;
    }
  }

  const spend = deps.store.queryRunSpendTotals(space.id, latestAttempt.runId, effectiveTurnId);
  if (spend.hasUnavailableOrigin) {
    costState = mergeMonotonicCostState(costState, "unsettled");
  }
  if (spend.hasEstimatedOrigin) {
    costState = mergeMonotonicCostState(costState, "estimated");
  }
  if (spend.recordCount > 0 && !spend.hasUnavailableOrigin && !spend.hasEstimatedOrigin) {
    costState = mergeMonotonicCostState(costState, "reported");
  } else if (spend.recordCount > 0 && spend.reportedCount > 0) {
    costState = mergeMonotonicCostState(costState, "reported");
  }

  const committedTurn =
    effectiveTurnId && (runStatus === "completed" || runStatus === "suspended" || hasCompletedOrSuspendedAttempt)
      ? deps.store.getChatTurnById(space.id, effectiveTurnId)
      : null;

  const dispatchedEffectIds = [...dispatchedSet];
  const unknownEffectIds = [...unknownEffectSet];
  const replayForbidden =
    preLaunchResumeReplayForbidden ||
    missingPauseEvidence ||
    runStatus === "interrupted" ||
    runStatus === "failed_dirty" ||
    hasDirtyOrInterruptedAttempt ||
    dispatchedEffectIds.length > 0 ||
    unknownEffectIds.length > 0 ||
    hasAmbiguousBatch ||
    hasCompensationIncompleteBatch;

  const hasCommittedEffect =
    batches.some((b) => b.status === "committed" || b.status === "undone" || b.status === "undo_partial_conflict") ||
    touchedNotes.length > 0 ||
    notes.length > 0;
  const hasStagedEffect = batches.some((b) => b.status === "staged") || livePendingSuspension !== null;
  const hasRolledBackBatch = batches.some((b) => b.status === "rolled_back");
  const hasUnsettledDispatchedEffect = dispatchedEffectIds.some((ref) => {
    if (ref.startsWith("fiber:")) return false;
    if (ref.startsWith("batch:")) {
      const m = loadedBatchesById.get(ref.slice(6).trim());
      return !m || m.status === "committing" || m.status === "rolling_back";
    }
    if (ref.startsWith("note_batch:")) {
      const ids = ref.slice(11).split(",").map((s) => s.trim()).filter(Boolean);
      return ids.length === 0 || ids.some((id) => !settledBatchNoteIds.has(id));
    }
    if (ref.startsWith("note:")) return !observedNoteIds.has(ref.slice(5).trim());
    if (cleanBatchFileEffectIds.has(ref)) {
      try { return deps.kernel.getEffect(ref)?.state === "Confirmed"; } catch { return true; }
    }
    return true;
  });

  const effectState: DetachedRunEffectState =
    unknownEffectIds.length > 0 || hasAmbiguousBatch
      ? "outcome_unknown"
      : hasCompensationIncompleteBatch
        ? "compensation_incomplete"
        : hasCommittedEffect
          ? "confirmed"
          : hasStagedEffect
            ? "staged"
            : hasRolledBackBatch && !hasUnsettledDispatchedEffect
              ? "rolled_back"
              : hasUnsettledDispatchedEffect
                ? "dispatched"
                : "none";

  const normalizedStopReason =
    typeof effectiveStopReason === "string" && effectiveStopReason.trim().length > 0
      ? effectiveStopReason.trim().slice(0, 64)
      : null;

  const settledFiberBatch =
    clearedStaleFiberId !== null ? (batches.find((b) => b.fiberId === clearedStaleFiberId) ?? null) : null;
  let continuationCompletedAfterClearedFiber = false;
  if (clearedStaleFiberId !== null && artifactsDirIntact && effectiveTurnId) {
    try {
      const rawTraj = deps.envelopeStore.loadCompartmentArtifact<unknown>(
        space.compartmentId,
        "sessions",
        buildTraceArtifactId(effectiveTurnId),
      );
      const parsedTraj = rawTraj ? S2PersistedTurnTrajectorySchema.safeParse(rawTraj) : null;
      if (parsedTraj?.success && parsedTraj.data.runId === latestAttempt.runId) {
        continuationCompletedAfterClearedFiber = parsedTraj.data.trace.suspendedFiberId !== clearedStaleFiberId;
      }
    } catch { /* ignore */ }
  }

  let inferredResumeStatus: BuildTwoLineReceiptInput["resumeStatus"];
  let inferredContinuationRequested: boolean | undefined;
  let inferredContinuationCompleted: boolean | undefined;
  if (livePendingSuspension === null && runStatus === "completed") {
    if (settledFiberState === "rejected" || settledFiberBatch?.status === "rejected") {
      inferredResumeStatus = "rejected";
      inferredContinuationCompleted = continuationCompletedAfterClearedFiber;
    } else if (settledFiberBatch?.status === "rolled_back" && !continuationCompletedAfterClearedFiber) {
      inferredResumeStatus = "rolled_back";
    } else if (settledFiberBatch?.status === "committed" && !continuationCompletedAfterClearedFiber) {
      inferredResumeStatus = "committed";
      inferredContinuationRequested = false;
    }
  }

  const twoLineReceipt = buildTwoLineReceipt({
    runStatus,
    ...(inferredResumeStatus !== undefined ? { resumeStatus: inferredResumeStatus } : {}),
    ...(inferredContinuationRequested !== undefined ? { continuationRequested: inferredContinuationRequested } : {}),
    ...(inferredContinuationCompleted !== undefined ? { continuationCompleted: inferredContinuationCompleted } : {}),
    stopReason: normalizedStopReason,
    effectState,
    replayForbidden,
    unknownEffectIds,
    batches,
    touchedNotes,
    notes,
    pendingSuspension: livePendingSuspension,
  });

  const useReceiptHeadline =
    runStatus !== "completed" ||
    effectState === "outcome_unknown" ||
    effectState === "compensation_incomplete" ||
    effectState === "rolled_back" ||
    (clearedStaleFiberId !== null && !continuationCompletedAfterClearedFiber);

  const pyramidSummary = buildPyramidSummary({
    ...(useReceiptHeadline ? { headline: twoLineReceipt.actionLine } : {}),
    replyText: committedTurn ? committedTurn.assistantReply : null,
    runStatus,
    twoLineReceipt,
    touchedNotes,
    notes,
    batches,
    suspendedFiberId: effectiveSuspendedFiberId,
    pendingSuspension: livePendingSuspension,
  });

  const snapshotCursor =
    opts?.snapshotCursor ?? (typeof deps.store.getLatestCursor === "function" ? deps.store.getLatestCursor() : undefined);

  const rawView: DetachedRunStatusView = {
    runId: latestAttempt.runId,
    attemptId: latestAttempt.attemptId,
    attemptCount: orderedAttempts.length,
    spaceId: space.id,
    conversationId: effectiveConversationId,
    turnId: effectiveTurnId,
    clientRequestId: effectiveClientRequestId,
    attemptStatus: latestAttempt.status,
    runStatus,
    stopReason: normalizedStopReason,
    suspendedFiberId: effectiveSuspendedFiberId,
    replayForbidden,
    startedAtMs: earliestAttempt.startedAtMs,
    endedAtMs: latestAttempt.endedAtMs,
    knownCostUsd: spend.knownCostUsd,
    costState,
    effectState,
    dispatchedEffectIds,
    unknownEffectIds,
    batches,
    notes,
    touchedNotes,
    tools: mergeAttemptTools(orderedAttempts, runStatus !== "running", clearedStaleFiberId),
    hasCommittedTurn: committedTurn !== null,
    replyText: committedTurn ? committedTurn.assistantReply : null,
    turn: committedTurn
      ? {
          id: committedTurn.id,
          conversationId: committedTurn.conversationId,
          assistantReply: committedTurn.assistantReply,
          mode: committedTurn.mode ?? null,
          createdAtMs: committedTurn.createdAtMs,
        }
      : null,
    ...(snapshotCursor !== undefined ? { snapshotCursor } : {}),
    twoLineReceipt,
    pyramidSummary,
  };
  const redacted = redactOutboundWireUnknown(rawView, deps.getRedactorForSpace(space.id), deps.redactor);
  return DetachedRunStatusViewSchema.parse(redacted);
}

/**
 * Deduplicated `stream: true` response per A3-2a-1 contract:
 * - Emits `meta` with `{ deduplicated: true, ... }`.
 * - Emits `done` ONLY when real committed state is `completed` or `suspended` (NEVER fabricates `done` for running/stopped/failed/interrupted!).
 */
export function buildDeduplicatedDetachedSseResponse(
  view: DetachedRunStatusView,
  streamCursor: number,
): Response {
  const enc = new TextEncoder();
  const metaPayload = {
    deduplicated: true,
    detached: true,
    runId: view.runId,
    turnId: view.turnId,
    attemptId: view.attemptId,
    conversationId: view.conversationId,
    spaceId: view.spaceId,
    status: view.runStatus,
    runStatus: view.runStatus,
    snapshotCursor: streamCursor,
    streamCursor,
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(enc.encode(formatSseFrame("meta", metaPayload)));
      if ((view.runStatus === "completed" || view.runStatus === "suspended") && view.turn) {
        controller.enqueue(
          enc.encode(
            formatSseFrame("done", {
              ...metaPayload,
              mode: view.turn.mode ?? "model",
              replyText: view.turn.assistantReply,
              batchIds: view.batches.map((b) => b.batchId),
              suspendedFiberId: view.suspendedFiberId,
              knownCostUsd: view.knownCostUsd,
              costState: view.costState,
            }),
          ),
        );
      } else if (view.runStatus === "running") {
        controller.enqueue(
          enc.encode(
            formatSseFrame("s2_status", {
              kind: "deduplicated_running",
              detail: "该请求已在后台运行中，请通过 runId 或事件游标继续观察进度。",
              runId: view.runId,
            }),
          ),
        );
      } else {
        controller.enqueue(
          enc.encode(
            formatSseFrame("error", {
              error: `RunSettledNonCompleted: ${view.runStatus}`,
              runId: view.runId,
              runStatus: view.runStatus,
              stopReason: view.stopReason,
              replayForbidden: view.replayForbidden,
              knownCostUsd: view.knownCostUsd,
              costState: view.costState,
            }),
          ),
        );
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
  });
}
