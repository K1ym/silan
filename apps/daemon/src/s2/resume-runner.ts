import { createBuiltinS2ToolRegistry, normalizeStaleReason, resumeSuspendedBatchCoEdit } from "../../../../packages/cognition/src/index.ts";
import { DEFAULT_BOT_CAP_PRESET, S2_HARD_KERNEL_CEILINGS, attenuateBotCapPreset, hasExplicitTurnSpendCap, type Bot, type BotCapPreset, type DetachedPublicRunStatus, type S2ExecutionTrace, type S2ResumeSnapshot, type S2SuspendedFiberState, type S2TouchedNoteRef, type Space, type SpaceBot, type WorkspaceGrantDecision, type WorkspaceGrantRef } from "../../../../packages/contracts/src/index.ts";
import type { Right } from "../../../../packages/kernel/src/index.ts";
import { redactOutboundWireText, redactOutboundWireUnknown, type ExecutorEvent, type ExecutorStepRequest } from "../../../../packages/ports/src/executor/index.ts";
import type { ModelStreamEvent } from "../../../../packages/ports/src/model/index.ts";
import type { OutputRedactor } from "../../../../packages/secrets/src/index.ts";
import { deriveActorId, isUnrestrictedHuman } from "../routes/helpers.ts";
import { computeSpaceMandateFingerprint } from "../services/trust-cells.ts";
import { isBotCompartmentShredded, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { createLinkedTurnAbort } from "../runtime/bot-turn.ts";
import {
  DetachedEffectSummaryCollector,
  publishDetachedRunSettlement,
  publishDetachedRunStarted,
  resolveDetachedStopReason,
  trackDetachedRunPromise,
} from "../runtime/detached-runs.ts";
import type { DetachedAttemptStatus, DetachedAttemptStopReason } from "../stores/attempts.ts";
import { buildTurnRedactor, getCallerSpaceScanner, resolveProviderApiKey } from "../runtime/tools.ts";
import { buildSpaceAsyncSubtaskS2Tools } from "./delegation-plugin.ts";
import { discoverSpaceMcpS2Tools, executeMcpEffectFiberResume } from "./mcp-plugin.ts";
import { registerSpaceNodeToolsOnResumeRegistry, settleNodeProposalInResumePhase1 } from "./node-tools-plugin.ts";
import { mapDetachedTerminalRunStatus, mapS2ResumeError } from "./receipt-builder.ts";
import {
  appendResumeDeltaContextToHistory, buildResume409Response, collectResumeManualEditDelta,
  openDeferredResumeSnapshot, prepareApprovalNoteForContinuation, resolveResumeSpaceRulesUpdate,
  scrubResumeContinuationReply, scrubResumeTextWithFirewall, triggerResumePostTurnDistill, validateInPlaceGrantPreResume,
} from "./resume-delta-context.ts";
import {
  buildHonestResumeResponseEnrichment, buildLiveResumeContinuationContext, classifyResumePhase2Error,
  cleanupSettledResumeSnapshotFallback, createResumeBasisValidator, doesPhase1HaveCommittedOrDispatchedEffects,
  emitResumeContinuationFailedEvent, executePendingGrantRevokeProposal, persistResumeDeliveredChatTurnPrompt,
  readPriorTurnDeliveredInterventionState, resolveResumeDeliveredUserTurn, retainDeliveredCorrectionsOnPhase2Failure,
  syncResumeDeliveredSidecar, SyncResumeDispatchedObserver, TrackedResumeSteerQueue,
} from "./resume-live-context.ts";
import { buildExplicitDirectoryGrantGuidelines, buildRuntimeS2RunConfig } from "./space-instructions.ts";
import { createS2BatchSagaBackend, createS2ToolBackend, mintSpaceS2Cap } from "./tool-backend.ts";
import { deleteS2ResumeSnapshot, isPersistedOriginExcluded, loadAndVerifyS2ResumePrivateMeta, reconstructResumedHistory, scrubAndRepairPersistedHistory } from "./trajectory-store.ts";
import { collectShreddedExclusions, persistS2TurnOutcome } from "./turn-persistence.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";

export interface RunS2FiberResumeParams {
  deps: RouteSafeDaemonDeps; auth: DaemonAuthContext; space: Space; fiberId: string; approved: boolean;
  reason?: string; continueRun?: boolean; grantDecision?: WorkspaceGrantDecision; signal?: AbortSignal;
  detachOnDisconnect?: boolean;
  stream?: boolean;
  onPhase1Settled?: (payload: Record<string, unknown>) => void;
  onDetachedReady?: (ctx: {
    runId: string;
    attemptId: string;
    turnId: string;
    conversationId: string;
    detachObserver: () => void;
    completion: Promise<RunS2FiberResumeOutcome>;
  }) => void;
  onExecutorEvent?: (ev: ExecutorEvent) => void; onModelStreamEvent?: (ev: ModelStreamEvent) => void;
}
export interface RunS2FiberResumeOutcome { readonly httpStatus: 200 | 202 | 400 | 403 | 404 | 409 | 410 | 422; readonly body: Record<string, unknown>; }

function safeDeleteSnapshot(dataDir: string, compartmentId: string, fiberId: string): void {
  try { deleteS2ResumeSnapshot({ dataDir, compartmentId, fiberId }); } catch { /* best-effort */ }
}

function loadSuspendedFiberChecked(
  backend: ReturnType<typeof createS2BatchSagaBackend>,
  spaceId: string,
  fiberId: string,
  authRed?: OutputRedactor,
  outRed?: OutputRedactor,
  snapshotCursor?: number,
): { ok: true; fiber: S2SuspendedFiberState } | { ok: false; resp: RunS2FiberResumeOutcome } {
  const fiber = backend.loadSuspendedFiber(fiberId);
  if (!fiber || fiber.spaceId !== spaceId) {
    return { ok: false, resp: backend.isFiberShredded?.(fiberId) ? { httpStatus: 410, body: { error: `CompartmentShredded: originating compartment for fiber '${fiberId}' was crypto-shredded` } } : { httpStatus: 404, body: { error: `SuspendedFiberNotFound: '${fiberId}'` } } };
  }
  if (fiber.status === "stale") {
    const rawReason = normalizeStaleReason(fiber.staleReason) ?? "FiberStale";
    return { ok: false, resp: buildResume409Response({ code: "wake_rejected", fiberId, wakeState: "NeedsReauthorization", reason: redactOutboundWireText(rawReason, authRed, outRed), snapshotCursor }) };
  }
  if (fiber.status !== "suspended") {
    return { ok: false, resp: buildResume409Response({ code: "already_settled", fiberId, error: `FiberAlreadySettled: '${fiberId}' is '${fiber.status}'`, currentStatus: fiber.status, snapshotCursor }) };
  }
  return { ok: true, fiber };
}

export async function executeS2FiberResume(params: RunS2FiberResumeParams): Promise<RunS2FiberResumeOutcome> {
  const { deps, auth, space, fiberId, approved, reason, continueRun, grantDecision, signal } = params;
  const actorId = deriveActorId(auth);
  const now = deps.nowMs ?? (() => Date.now());
  // RT4-W3-B1 / RT5-W3-B1 + A3-1 S3: Keep space-scoped auth/redactor/leakFirewall on execution backends;
  // derive only a read-only boolean `ownerGrantEligible` from original `auth` (never expose raw unrestricted `auth`).
  const activeRedactor = deps.getRedactorForSpace(space.id);
  const spaceScopedAuth: DaemonAuthContext = { ...auth, spaceId: space.id };
  const spaceLeakFirewall = deps.getLeakFirewallForSpace(space.id);
  const ownerGrantEligible =
    deps.authorizationMode === "explicit_default_b" &&
    isUnrestrictedHuman(auth) &&
    actorId !== "human:unknown" &&
    actorId !== "human:anonymous" &&
    space.spaceKind === "personal" &&
    space.status === "active" &&
    space.lifecycleState === "active" &&
    space.archivedAtMs === null;
  const safeReason = reason !== undefined ? redactOutboundWireText(reason, activeRedactor, deps.redactor) : undefined;
  const peekBackend = createS2BatchSagaBackend({ deps, auth: spaceScopedAuth, ownerGrantEligible, space, actorId, runId: null, redactor: activeRedactor, leakFirewall: spaceLeakFirewall });
  const cap = mintSpaceS2Cap({ deps, spaceId: space.id, compartmentId: space.compartmentId, subject: actorId, allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true });

  let resumeOutcome: Record<string, unknown>;
  let haltContinuationReason: string | null = null;
  let createdGrantRef: WorkspaceGrantRef | null = null;
  let createdMountRoot: string | null = null;
  let isRevokeFiber = false;
  let revokeOutcomeStatus: string | null = null;
  let loadedFiberForDelta: S2SuspendedFiberState;
  const phase1CommittedNoteIds = new Set<string>();
  try {
    const peekCheck = loadSuspendedFiberChecked(peekBackend, space.id, fiberId, activeRedactor, deps.redactor, deps.store.getLatestCursor());
    if (!peekCheck.ok) {
      if (peekCheck.resp.body.status === "wake_rejected" || peekCheck.resp.body.status === "already_settled") {
        safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId);
      }
      return peekCheck.resp;
    }
    loadedFiberForDelta = peekCheck.fiber;
    isRevokeFiber = peekCheck.fiber.grantRevokeProposal != null;
    const peekManifest = peekCheck.fiber.batchId ? peekBackend.loadBatchManifest(peekCheck.fiber.batchId) : undefined;
    const hasGrantLifecycleProposal =
      peekCheck.fiber.grantProposal != null ||
      peekManifest?.grantProposal != null ||
      peekCheck.fiber.grantRevokeProposal != null;
    if (hasGrantLifecycleProposal && deps.authorizationMode !== "explicit_default_b") {
      return await peekBackend.withSpaceBatchMutex(async () => {
        const lockedCheck = loadSuspendedFiberChecked(peekBackend, space.id, fiberId, activeRedactor, deps.redactor, deps.store.getLatestCursor());
        if (!lockedCheck.ok) {
          if (lockedCheck.resp.body.status === "wake_rejected") safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId);
          return lockedCheck.resp;
        }
        const ts = now();
        lockedCheck.fiber.status = "stale";
        lockedCheck.fiber.staleReason = "AuthorizationModeChanged";
        lockedCheck.fiber.updatedAtMs = ts;
        peekBackend.saveSuspendedFiber(lockedCheck.fiber);
        const lockedManifest = lockedCheck.fiber.batchId ? peekBackend.loadBatchManifest(lockedCheck.fiber.batchId) : undefined;
        if (lockedManifest && lockedManifest.status === "staged") {
          lockedManifest.status = "rejected";
          lockedManifest.updatedAtMs = ts;
          peekBackend.saveBatchManifest(lockedManifest);
        }
        safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId);
        return buildResume409Response({
          code: "wake_rejected",
          fiberId,
          wakeState: "NeedsReauthorization",
          reason: "AuthorizationModeChanged",
          snapshotCursor: deps.store.getLatestCursor(),
        });
      });
    }
    const grantPreCheck = validateInPlaceGrantPreResume({
      fiber: peekCheck.fiber,
      manifest: peekManifest,
      space,
      actorId,
      approved,
      grantDecision,
      authorizationMode: deps.authorizationMode,
      ownerGrantEligible,
      nowMs: now(),
    });
    if (!grantPreCheck.ok) return grantPreCheck;

    if (peekCheck.fiber.kind === "batch_coedit" || peekCheck.fiber.kind === "confirmation") {
      const promoteScopeCandidate =
        grantPreCheck.resolved.action === "entrust" &&
        grantPreCheck.resolved.sourceKind === "scope_candidate" &&
        peekCheck.fiber.grantProposal == null;
      const scopeCandidateOnce =
        grantPreCheck.resolved.action === "once_only" &&
        peekCheck.fiber.grantProposal == null &&
        peekManifest?.grantProposal == null;
      const outcome = await resumeSuspendedBatchCoEdit({
        fiberId, approved, reason: safeReason,
        grantDecision: promoteScopeCandidate || scopeCandidateOnce ? undefined : grantDecision,
        backend: peekBackend, kernel: deps.kernel, trustCellStore: deps.trustCellStore, cap, signal,
      });
      if (outcome.status === "wake_rejected") {
        safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId);
        return buildResume409Response({
          code: "wake_rejected", fiberId,
          wakeState: outcome.wakeState,
          reason: outcome.reason ? redactOutboundWireText(outcome.reason, activeRedactor, deps.redactor) : undefined,
          snapshotCursor: deps.store.getLatestCursor(),
        });
      }
      let publicOutcome: Record<string, unknown>;
      if ("pendingRevokeProposal" in outcome && outcome.pendingRevokeProposal) {
        const { pendingRevokeProposal, ...rest } = outcome;
        const grantRevokeOutcome = await executePendingGrantRevokeProposal({
          deps, space, proposal: pendingRevokeProposal, safeReason, activeRedactor,
        });
        revokeOutcomeStatus = grantRevokeOutcome.status;
        publicOutcome = { ...rest, grantRevokeOutcome };
      } else {
        if ("grantRevokeOutcome" in outcome && outcome.grantRevokeOutcome) {
          revokeOutcomeStatus = outcome.grantRevokeOutcome.status;
        }
        publicOutcome = outcome as unknown as Record<string, unknown>;
      }
      if (
        promoteScopeCandidate &&
        grantPreCheck.resolved.action === "entrust" &&
        (outcome.status === "committed" || outcome.status === "confirmed") &&
        peekBackend.createWorkspaceGrantFromProposal
      ) {
        const promoted = peekBackend.createWorkspaceGrantFromProposal({
          proposal: grantPreCheck.resolved.effectiveProposal,
          sourceFiberId: fiberId,
          sourceBatchId: peekCheck.fiber.batchId ?? null,
        });
        publicOutcome = { ...publicOutcome, grantOutcome: promoted };
        if (promoted.status === "created") {
          createdGrantRef = { grantId: promoted.grantId, grantVersion: promoted.grantVersion };
          createdMountRoot = grantPreCheck.resolved.effectiveProposal.canonicalMountRoot;
        }
      }
      const safeOutcome = redactOutboundWireUnknown(publicOutcome, activeRedactor, deps.redactor) as Record<string, unknown>;
      if ("grantOutcome" in outcome && outcome.grantOutcome?.status === "created") {
        createdGrantRef = { grantId: outcome.grantOutcome.grantId, grantVersion: outcome.grantOutcome.grantVersion };
        createdMountRoot =
          peekCheck.fiber.grantProposal?.canonicalMountRoot ??
          ("manifest" in outcome ? (outcome.manifest.grantProposal?.canonicalMountRoot ?? null) : null);
      }
      if ("manifest" in outcome) {
        if (outcome.status === "committed") {
          for (const n of outcome.manifest.notes) phase1CommittedNoteIds.add(n.noteId);
        }
        const hasAmbiguous =
          outcome.manifest.ambiguousEffectIds.length > 0 ||
          outcome.manifest.files.some((f) => {
            if (f.commitState === "outcome_unknown") return true;
            const st = deps.kernel.getEffect(f.preassignedEffectId)?.state;
            return st === "OutcomeUnknown" || st === "Dispatched";
          });
        if (outcome.status === "compensation_incomplete" || hasAmbiguous) {
          haltContinuationReason = hasAmbiguous
            ? "OutcomeUnknown: batch effect outcome is unknown; continuation halted without replay"
            : "CompensationIncomplete: batch rollback was incomplete; continuation halted without replay";
        }
      }
      const nodePhase1 = await settleNodeProposalInResumePhase1({ deps, auth, space, fiberId, approved, baseOutcome: safeOutcome, activeRedactor });
      if (nodePhase1.haltContinuationReason) haltContinuationReason = nodePhase1.haltContinuationReason;
      resumeOutcome = nodePhase1.outcome;
    } else {
      if (grantDecision !== undefined) {
        return {
          httpStatus: 400,
          body: {
            error:
              grantDecision.mode === "revoke"
                ? "GrantRevokeProposalMissing: MCP effect fibers do not support directory grant revocation"
                : "GrantProposalMissing: MCP effect fibers do not support directory workspace grants",
          },
        };
      }
      if (!isUnrestrictedHuman(auth)) return { httpStatus: 403, body: { error: "SovereignGateDenied: resuming an MCP effect fiber requires unrestricted human authority" } };
      const mcpRes = await executeMcpEffectFiberResume({
        deps, space, fiberId, approved, safeReason, cap, peekBackend, activeRedactor, now,
        loadChecked: () => loadSuspendedFiberChecked(peekBackend, space.id, fiberId, activeRedactor, deps.redactor, deps.store.getLatestCursor()),
        mapError: (err) => mapS2ResumeError(err, activeRedactor, deps.redactor),
      });
      if (!mcpRes.ok) return mcpRes.resp;
      resumeOutcome = mcpRes.outcome;
      if (mcpRes.haltReason) haltContinuationReason = mcpRes.haltReason;
    }
  } catch (err) {
    try {
      const currentFiber = peekBackend.loadSuspendedFiber(fiberId);
      const currentBatch = currentFiber?.batchId ? peekBackend.loadBatchManifest(currentFiber.batchId) : undefined;
      const hasAmbiguousEffect = Boolean(
        (currentBatch?.ambiguousEffectIds.length ?? 0) > 0 ||
        currentBatch?.files.some((f) => {
          if (f.commitState === "outcome_unknown") return true;
          const st = deps.kernel.getEffect(f.preassignedEffectId)?.state;
          return st === "OutcomeUnknown" || st === "Dispatched";
        }),
      );
      if (!currentFiber || currentFiber.status !== "suspended" || hasAmbiguousEffect) {
        safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId);
      }
    } catch { /* best-effort cleanup when fiber or compartment is unreadable */ }
    return mapS2ResumeError(err, activeRedactor, deps.redactor);
  }

  const detachRequested = params.detachOnDisconnect === true;
  const phase1HasEffects = doesPhase1HaveCommittedOrDispatchedEffects(resumeOutcome);
  const callerScanner = getCallerSpaceScanner(deps, spaceScopedAuth, space);
  const enrichBody = (extra: {
    continuationRequested: boolean;
    continuationCompleted?: boolean;
    continuationError?: string | null;
    approvalNoteApplied?: boolean;
    s2Trace?: S2ExecutionTrace;
    batchIds?: readonly string[];
    extraVerifiedTouchedNotes?: readonly S2TouchedNoteRef[];
    extraUnknownEffectIds?: readonly string[];
    suspendedFiberId?: string | null;
    runStatusOverride?: Exclude<DetachedPublicRunStatus, "running">;
    replayForbidden?: boolean;
  }) =>
    buildHonestResumeResponseEnrichment({
      deps, space, resumeOutcome, approvalNoteApplied: extra.approvalNoteApplied ?? false,
      continuationRequested: extra.continuationRequested, continuationCompleted: extra.continuationCompleted,
      continuationError: extra.continuationError, s2Trace: extra.s2Trace, batchIds: extra.batchIds,
      extraVerifiedTouchedNotes: extra.extraVerifiedTouchedNotes, extraUnknownEffectIds: extra.extraUnknownEffectIds,
      suspendedFiberId: extra.suspendedFiberId, redactor: activeRedactor,
      runStatusOverride: extra.runStatusOverride, replayForbidden: extra.replayForbidden,
    });
  if (continueRun !== true) {
    safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId);
    return {
      httpStatus: 200,
      body: {
        ...resumeOutcome,
        ...(resumeOutcome.proposalKind !== undefined ? { continuationCompleted: false } : {}),
        ...enrichBody({ continuationRequested: false }),
      },
    };
  }
  const failContinuation = (
    err: string,
    opts?: {
      readonly runStatus?: Exclude<DetachedPublicRunStatus, "running">;
      readonly replayForbidden?: boolean;
      readonly batchIds?: readonly string[];
      readonly extraVerifiedTouchedNotes?: readonly S2TouchedNoteRef[];
      readonly extraUnknownEffectIds?: readonly string[];
    },
  ): RunS2FiberResumeOutcome => {
    const safeErr = redactOutboundWireText(err, activeRedactor, deps.redactor);
    const replayForbidden = opts?.replayForbidden === true || resumeOutcome.replayForbidden === true;
    return {
      httpStatus: 200,
      body: {
        ...resumeOutcome,
        ...(replayForbidden ? { replayForbidden: true } : {}),
        continuationCompleted: false,
        ...(detachRequested ? { continuationDetached: false } : {}),
        continuationError: safeErr,
        ...enrichBody({
          continuationRequested: true, continuationCompleted: false, continuationError: safeErr,
          batchIds: opts?.batchIds, extraVerifiedTouchedNotes: opts?.extraVerifiedTouchedNotes,
          extraUnknownEffectIds: opts?.extraUnknownEffectIds, runStatusOverride: opts?.runStatus, replayForbidden,
        }),
      },
    };
  };
  if (haltContinuationReason) {
    safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId);
    emitResumeContinuationFailedEvent({
      deps, space, fiberId, approved, runId: loadedFiberForDelta.ownership.runId,
      runStatus: "failed_dirty", replayForbidden: true,
    });
    const halted = failContinuation(haltContinuationReason, { runStatus: "failed_dirty", replayForbidden: true });
    params.onPhase1Settled?.(halted.body);
    return halted;
  }
  if (detachRequested && (!approved || resumeOutcome.status === "rejected" || resumeOutcome.status === "rolled_back")) {
    safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId);
    const contErr = resumeOutcome.status === "rolled_back" ? "BatchRolledBack: continuation halted" : undefined;
    const stoppedBody: Record<string, unknown> = {
      ...resumeOutcome, continuationCompleted: false, continuationDetached: false,
      ...(contErr ? { continuationError: contErr } : {}),
      ...enrichBody({ continuationRequested: true, continuationCompleted: false, continuationError: contErr }),
    };
    params.onPhase1Settled?.(stoppedBody);
    return { httpStatus: 200, body: stoppedBody };
  }

  let turnRedactor: ReturnType<typeof buildTurnRedactor> | null = null;
  let linkedAbort: ReturnType<typeof createLinkedTurnAbort> | null = null;
  let steerQueue: TrackedResumeSteerQueue | null = null;
  let registeredRunKey: string | null = null;
  let detachedHandedOff = false;
  let snapshotHandle: ReturnType<typeof openDeferredResumeSnapshot> = null;
  let syncObserver: SyncResumeDispatchedObserver | null = null;
  let activeSnapshot: S2ResumeSnapshot | null = null;
  let activeBot: Bot | null = null;
  let activeBasisValidator: (() => { ok: true } | { ok: false; reason: string }) | null = null;
  const failPreLaunchPhase2 = (
    err: string,
    runStatus: Exclude<DetachedPublicRunStatus, "running">,
    reasonTag: string,
    stopReason?: DetachedAttemptStopReason | null,
  ): RunS2FiberResumeOutcome => {
    snapshotHandle?.commitCleanup({ kind: "terminal", reason: reasonTag });
    if (activeSnapshot) syncResumeDeliveredSidecar({ deps, space, turnId: activeSnapshot.turnId, isChainedSuspension: false, nowMs: now() });
    emitResumeContinuationFailedEvent({
      deps, space, fiberId, approved, runId: activeSnapshot?.runId ?? loadedFiberForDelta.ownership.runId,
      turnId: activeSnapshot?.turnId ?? loadedFiberForDelta.turnId,
      bot: activeBot, runStatus, stopReason, replayForbidden: phase1HasEffects,
    });
    const res = failContinuation(err, { runStatus, replayForbidden: phase1HasEffects });
    params.onPhase1Settled?.(res.body);
    return res;
  };
  try {
    snapshotHandle = openDeferredResumeSnapshot({ dataDir: deps.dataDir, kernel: deps.kernel, compartmentId: space.compartmentId, fiberId });
    if (!snapshotHandle) return failPreLaunchPhase2("ResumeSnapshotNotFound", "failed_clean", "resume_snapshot_not_found");
    const snapshot = snapshotHandle.snapshot;
    activeSnapshot = snapshot;
    if (!peekBackend.validateRunBasis().ok || snapshot.spaceId !== space.id || snapshot.authorityEpoch !== deps.kernel.getAuthorityEpoch() || snapshot.mandateFingerprint !== computeSpaceMandateFingerprint(deps.store, space.id)) {
      return failPreLaunchPhase2("StaleResumeBasis", "revoked", "stale_resume_basis", "authority_revoked");
    }

    // Incremental review boundary #3: C3 revoke continuations (keyed strictly by `fiber.grantRevokeProposal`)
    // are hard-downgraded to strictly read-only zero-tool final replies (no writes, no tools, no steerQueue).
    const isRevokeContinuation = isRevokeFiber;
    if (detachRequested && (isRevokeContinuation || snapshot.botId !== null || snapshot.actorId !== actorId)) {
      return failPreLaunchPhase2("UnsupportedDetachedOption: detached resume requires personal main-agent owner run", "failed_clean", "unsupported_detached_option");
    }
    let bot: Bot | null = null;
    let botMount: SpaceBot | null = null;
    let liveCap: BotCapPreset;
    if (isRevokeContinuation) {
      liveCap = { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite: false, allowExternalEgress: false, allowedRights: ["ReadPlain"] };
    } else if (snapshot.botId) {
      const foundBot = deps.store.bots.getBot(snapshot.botId);
      const mount = deps.store.bots.listSpaceBots(space.id).find((sb) => sb.botId === snapshot.botId && sb.status === "active");
      if (!foundBot || isBotCompartmentShredded(deps, foundBot) || (snapshot.botCompartmentId && foundBot.compartmentId !== snapshot.botCompartmentId) || foundBot.lifecycleState === "archived" || !mount) {
        return failPreLaunchPhase2("OriginatingActorUnavailable", "failed_clean", "originating_actor_unavailable");
      }
      bot = foundBot;
      activeBot = foundBot;
      botMount = mount;
      liveCap = attenuateBotCapPreset(foundBot.capPreset, mount.capCeiling);
    } else {
      liveCap = { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite: true, allowExternalEgress: auth.isHuman === true, allowedRights: ["ReadPlain", "Propose", "Commit"] };
    }

    const liveSpace = deps.store.getSpace(space.id) ?? space;
    const resumeMeta = loadAndVerifyS2ResumePrivateMeta({ dataDir: deps.dataDir, kernel: deps.kernel, snapshot, expectedSpaceId: liveSpace.id, expectedCompartmentId: liveSpace.compartmentId, expectedActorId: actorId, expectedBotId: bot?.id ?? null, expectedBotCompartmentId: bot?.compartmentId ?? null });
    const s2RunConfig = buildRuntimeS2RunConfig({ registry: deps.s2AssetRegistry, dataDir: deps.dataDir, space: liveSpace, botId: snapshot.botId, seamsStore: deps.seamsStore, turnProfile: resumeMeta?.turnProfile ?? null, turnTargetRef: resumeMeta?.memoryTargetRef ?? null, provider: snapshot.provider, modelId: snapshot.modelId, redactor: activeRedactor, scanner: callerScanner });
    const remainingSteps = isRevokeContinuation
      ? 0
      : Math.max(0, Math.min(S2_HARD_KERNEL_CEILINGS.absoluteMaxToolSteps, s2RunConfig.policy.loop.maxToolSteps) - snapshot.priorStepsExecuted);
    const liveCapLimit = hasExplicitTurnSpendCap(liveCap.maxSpendUsdPerTurn) ? liveCap.maxSpendUsdPerTurn : null;
    const snapCapLimit = hasExplicitTurnSpendCap(snapshot.maxSpendUsdPerTurn) ? snapshot.maxSpendUsdPerTurn : null;
    const effectiveSpendCeiling =
      snapCapLimit !== null && liveCapLimit !== null ? Math.min(snapCapLimit, liveCapLimit) : (snapCapLimit ?? liveCapLimit);
    let remainingCostUsd = 0;
    if (effectiveSpendCeiling !== null) {
      remainingCostUsd = Math.max(0, effectiveSpendCeiling - snapshot.priorCostUsd);
      if (remainingCostUsd <= 0) {
        return failPreLaunchPhase2("BudgetExceededError: remaining turn budget exhausted", "failed_clean", "budget_exceeded");
      }
    }

    const { excludedBotIds, excludedCompartmentIds } = collectShreddedExclusions(deps);
    const safeInitialVault = snapshot.vaultSnapshot.filter((e) => !isPersistedOriginExcluded(e, excludedBotIds, excludedCompartmentIds));
    const repairedHistory = scrubAndRepairPersistedHistory(snapshot.history, excludedBotIds, excludedCompartmentIds);
    const safeSnapshot: S2ResumeSnapshot = { ...snapshot, history: repairedHistory.messages, turnHistoryStartIndex: repairedHistory.turnHistoryStartIndex, vaultSnapshot: safeInitialVault };

    const continuationOwnerGrantEligible =
      !isRevokeContinuation && ownerGrantEligible && bot === null &&
      snapshot.actorId === actorId && snapshot.actorScope === "silan:brain";
    let onBeforeMutationRef: ((effectRef: string) => void) | null = null;
    const registry = createBuiltinS2ToolRegistry({ enableExplicitDirectoryGrants: continuationOwnerGrantEligible });
    let liveAuthorizedNames: string[];
    let liveMountedNames: string[];
    let toolsRemoved: string[];
    if (isRevokeContinuation) {
      liveAuthorizedNames = [];
      liveMountedNames = [];
      toolsRemoved = [...snapshot.mountedToolNames];
    } else {
      const mcp = await discoverSpaceMcpS2Tools({
        deps, space: liveSpace, bot, auth, runId: snapshot.runId, conversationId: snapshot.conversationId, turnId: snapshot.turnId,
        capCeiling: bot || !auth.isHuman ? liveCap : undefined, policy: s2RunConfig.policy, redactor: activeRedactor, outboundRedactor: deps.redactor,
        onBeforeMutatingEffect: (ref) => onBeforeMutationRef?.(ref),
      });
      registry.registerMany(mcp.executableTools);
      const subtaskTools = buildSpaceAsyncSubtaskS2Tools({
        deps, auth, space: liveSpace, bot, runId: snapshot.runId, turnId: snapshot.turnId, conversationId: snapshot.conversationId,
        capCeiling: liveCap, provider: snapshot.provider, modelId: snapshot.modelId, ...(snapshot.taskId ? { taskId: snapshot.taskId } : {}),
        onBeforeMutatingEffect: (ref) => onBeforeMutationRef?.(ref),
      });
      if (subtaskTools.tools.length > 0) registry.registerMany(subtaskTools.tools);
      registerSpaceNodeToolsOnResumeRegistry({ registry, deps, auth, space: liveSpace, bot, runId: snapshot.runId, conversationId: snapshot.conversationId, turnId: snapshot.turnId, capCeiling: liveCap, redactor: activeRedactor, onBeforeMutatingEffect: (ref) => onBeforeMutationRef?.(ref) });
      const liveCapSet = new Set(registry.filterForCapabilities({ spaceId: liveSpace.id, allowFileWrite: liveCap.allowFileWrite, allowedRights: liveCap.allowedRights as Right[], allowedToolNames: bot?.toolWhitelist?.length ? bot.toolWhitelist : undefined, includeActivateTools: true }).map((d) => d.name));
      liveAuthorizedNames = snapshot.authorizedToolNames.filter((n) => liveCapSet.has(n));
      const liveAuthorizedSet = new Set(liveAuthorizedNames);
      liveMountedNames = snapshot.mountedToolNames.filter((n) => liveCapSet.has(n) && (n === "activate_tools" || liveAuthorizedSet.has(n)));
      const liveMountedSet = new Set(liveMountedNames);
      toolsRemoved = snapshot.mountedToolNames.filter((n) => !liveMountedSet.has(n));
    }

    const apiKey = await resolveProviderApiKey(deps, snapshot.provider, liveSpace.id, auth);
    turnRedactor = buildTurnRedactor(activeRedactor, apiKey);
    const scrubOutbound = (t: string) => scrubResumeTextWithFirewall({
      text: t, authorizedRedactor: turnRedactor!.executorRedactor, outboundRedactor: deps.redactor, scanner: callerScanner, firewall: spaceLeakFirewall,
    });
    const phase2ApprovalNote = prepareApprovalNoteForContinuation({
      approved, continueRun: true, reason: safeReason, redact: scrubOutbound, nowMs: now(),
    });
    const settledPayload = approved ? (resumeOutcome.nodeOutcome ?? resumeOutcome) : { ok: false, rejectedByHuman: true, reason: safeReason ?? "rejected_by_human" };
    const settledContent = scrubOutbound(JSON.stringify(settledPayload));
    const toolResultIsError = !approved || resumeOutcome.status === "rolled_back" || resumeOutcome.status === "action_failed" || revokeOutcomeStatus === "failed";
    const baseResumedHistory = reconstructResumedHistory(safeSnapshot, registry, settledContent, toolResultIsError, toolsRemoved, now());
    if (!baseResumedHistory) {
      return failPreLaunchPhase2("ResumeHistoryInconsistent: originating assistant toolCall unavailable", "failed_clean", "resume_history_inconsistent");
    }
    const rulesUpdate = resolveResumeSpaceRulesUpdate({
      snapshot: safeSnapshot, s2RunConfig, isRevokeContinuation, scrub: scrubOutbound, nowMs: now(),
    });
    const manualEditDelta = collectResumeManualEditDelta({
      deps, space: liveSpace, fiber: loadedFiberForDelta, snapshot: safeSnapshot, approved,
      resumeStatus: typeof resumeOutcome.status === "string" ? resumeOutcome.status : undefined,
      phase1CommittedNoteIds, redact: scrubOutbound, nowMs: now(),
    });
    const liveCtx = buildLiveResumeContinuationContext({
      deps, auth, space: liveSpace, bot, spaceBot: botMount, snapshot: safeSnapshot,
      baseResumedHistory: rulesUpdate.cleanHistorySystemSections(baseResumedHistory),
      approvalNote: phase2ApprovalNote, manualFileChanges: manualEditDelta.situationFileChanges,
      policy: s2RunConfig.policy, maxExternalConstraintsTokens: s2RunConfig.policy.compaction.externalConstraintsMaxTokens,
      activeRedactor: turnRedactor.executorRedactor, scanner: callerScanner, firewall: spaceLeakFirewall, nowMs: now(),
    });
    if (!liveCtx.ok) {
      return failPreLaunchPhase2(`StaleResumeBasis: ${liveCtx.reason}`, "revoked", liveCtx.reason, "authority_revoked");
    }
    const deltaCtx = appendResumeDeltaContextToHistory({
      history: liveCtx.history, staticSystemPrefix: snapshot.staticSystemPrefix,
      rulesUpdateMessage: rulesUpdate.trailingMessage, approvalNote: phase2ApprovalNote, manualEditDelta, nowMs: now(),
    });
    const resumedHistory = deltaCtx.history;
    const approvalNoteApplied = deltaCtx.approvalNoteApplied;
    const s2Executor = deps.executorRegistry.getExact("s2");
    if (!s2Executor) {
      return failPreLaunchPhase2("S2ExecutorUnavailable", "failed_clean", "s2_executor_unavailable");
    }
    const validateResumeBasis = createResumeBasisValidator({
      deps, space: liveSpace, bot, snapshot, createdGrantRef, createdMountRoot, now,
    });
    activeBasisValidator = validateResumeBasis;
    const commitResumedStepOutcome = (
      stepRes: Awaited<ReturnType<typeof s2Executor.executeStep>>,
      stepBot: Bot | null,
      stepRedactor: OutputRedactor,
      stepQueue: TrackedResumeSteerQueue | null,
    ): string => {
      const safeReply = scrubResumeContinuationReply({
        deps, auth, space: liveSpace, scanner: callerScanner,
        replyText: redactOutboundWireText(stepRes.text, stepRedactor, deps.redactor),
      });
      const priorDelivered = readPriorTurnDeliveredInterventionState({ deps, space: liveSpace, snapshot, actorId });
      const resolvedDelivered = resolveResumeDeliveredUserTurn({
        deps, auth, space: liveSpace, snapshot, actorId, priorState: priorDelivered,
        stepDeliveredMessages: stepRes.s2DeliveredQueuedMessages ?? stepQueue?.getDeliveredMessages(),
        stepTrace: stepRes.s2Trace, authorizedRedactor: stepRedactor, scanner: callerScanner,
      });
      persistS2TurnOutcome({
        deps, space: liveSpace, bot: stepBot, compartmentId: liveSpace.compartmentId, conversationId: snapshot.conversationId, turnId: snapshot.turnId,
        runId: snapshot.runId, actorId: snapshot.actorId, actorScope: snapshot.actorScope, provider: snapshot.provider, modelId: snapshot.modelId,
        turnWeight: snapshot.turnWeight, thinkingEffort: snapshot.thinkingEffort, maxTokens: snapshot.maxTokens,
        maxSpendUsdPerTurn: effectiveSpendCeiling, taskId: snapshot.taskId ?? null, staticSystemPrefix: snapshot.staticSystemPrefix,
        dynamicContext: liveCtx.liveDynamicContext, ...(liveCtx.attachmentDynamicSegment ? { attachmentDynamicSegment: liveCtx.attachmentDynamicSegment } : {}), ...(liveCtx.requestedContextWindowOverride !== undefined ? { s2ContextWindowOverride: liveCtx.requestedContextWindowOverride } : {}), memoryCtx: liveCtx.memoryCtx, userPrompt: resolvedDelivered.composedUserPrompt, s2RunConfig: rulesUpdate.effectiveS2RunConfig,
        priorStepsOffset: snapshot.priorStepsExecuted, priorCostOffset: snapshot.priorCostUsd,
        stepResult: stepRes, redactor: stepRedactor, validateRunBasis: validateResumeBasis,
      });
      if (validateResumeBasis().ok) {
        persistResumeDeliveredChatTurnPrompt({ deps, space, turnId: snapshot.turnId, resolved: resolvedDelivered });
        if (!stepRes.suspendedFiberId && auth.isHuman === true && stepBot === null && deps.seamsStore) {
          try {
            deps.seamsStore.recordTurnTelemetry({
              spaceId: liveSpace.id,
              compartmentId: liveSpace.compartmentId,
              appliedRevisions: rulesUpdate.effectiveS2RunConfig.appliedSeamsRevisions ?? [],
              excludedDegradedTargetIds: rulesUpdate.effectiveS2RunConfig.excludedDegradedSeamsTargetIds ?? [],
              inputTokens: stepRes.usage?.inputTokens ?? 0,
              outputTokens: stepRes.usage?.outputTokens ?? 0,
            });
          } catch { /* non-fatal SEAMS utility telemetry */ }
        }
      }
      syncResumeDeliveredSidecar({
        deps, space, turnId: snapshot.turnId, conversationId: snapshot.conversationId,
        runId: snapshot.runId, actorId, basePromptBeforeResume: priorDelivered.baseUserPrompt,
        resolved: resolvedDelivered, isChainedSuspension: Boolean(stepRes.suspendedFiberId), nowMs: now(),
      });
      if (!stepRes.suspendedFiberId && safeReply.trim().length > 0 && validateResumeBasis().ok) {
        try { deps.store.updateChatTurnReply(space.id, snapshot.turnId, safeReply); } catch { /* best-effort */ }
        triggerResumePostTurnDistill({
          deps, auth, space, snapshot, assistantReply: safeReply, isBot: Boolean(stepBot),
          baseUserPrompt: priorDelivered.baseUserPrompt,
          deliveredQueuedMessages: resolvedDelivered.deliveredForDistill,
          hadAnyMidTurnIntervention: resolvedDelivered.hadAnyMidTurnIntervention,
          ...(liveCtx.memoryCtx?.targetRef ? { trustedTargetRefs: [liveCtx.memoryCtx.targetRef] } : {}),
          ...(liveCtx.memoryCtx?.timeZone ? { timeZone: liveCtx.memoryCtx.timeZone } : {}),
        });
      }
      return safeReply;
    };

    if (detachRequested && deps.enableDetachedRuns === true && deps.store.attempts.isDetachedStorageEnabled()) {
      const detachedAttempt = deps.store.attempts.createFailoverAttempt({
        runId: snapshot.runId, turnId: snapshot.turnId, conversationId: snapshot.conversationId,
        spaceId: space.id, ownerActorId: actorId, botId: null, sourceCompartmentIds: [space.compartmentId],
      });
      const attemptId = detachedAttempt.attemptId;
      const runAbort = new AbortController();
      const detachedSteerQueue = new TrackedResumeSteerQueue({
        steeringMode: s2RunConfig.policy.loop.steeringMode,
        followUpMode: s2RunConfig.policy.loop.followUpMode,
        nowMs: deps.nowMs,
      });
      const detachedRedactor = turnRedactor;
      const effectCollector = new DetachedEffectSummaryCollector();
      let observerDetached = false;
      let streamStarted = false;
      let stepDispatched = false;
      let anyUsageObserved = false;
      let unsettledDispatchPending = false;
      let readySettled = false;
      let resolveReady!: () => void;
      const readyPromise = new Promise<void>((res) => {
        resolveReady = () => {
          if (readySettled) return;
          readySettled = true;
          res();
        };
      });
      let earlySettledOutcome: RunS2FiberResumeOutcome | null = null;

      deps.store.attempts.bindSignalAttempt(runAbort.signal, attemptId);
      deps.store.attempts.recordRunRuntimeMeta(
        { spaceId: space.id, runId: snapshot.runId, botId: null, ownerActorId: actorId },
        { clearAbortReason: true },
      );
      publishDetachedRunStarted(deps, {
        spaceId: space.id, runId: snapshot.runId, attemptId, conversationId: snapshot.conversationId, turnId: snapshot.turnId, resumedFromFiberId: fiberId,
      });
      deps.activeS2RunAborts.set(snapshot.runId, {
        spaceId: space.id, botId: null, ownerActorId: actorId, controller: runAbort, steerQueue: detachedSteerQueue,
        ...(createdGrantRef ? { activeGrantIds: new Set([createdGrantRef.grantId]) } : {}),
        ...(createdMountRoot ? { activeMountRoots: new Set([createdMountRoot]) } : {}),
      });

      const recordDispatched = (effectRef: string) => {
        try { deps.store.attempts.recordDispatchedEffect(attemptId, effectRef); } catch { /* ignore */ }
        effectCollector.observeDispatchedEffect(effectRef);
      };
      onBeforeMutationRef = recordDispatched;
      const markProviderDispatch = () => {
        stepDispatched = true;
        unsettledDispatchPending = true;
        try { deps.store.attempts.markAttemptCostDispatchStarted(attemptId); } catch { /* ignore */ }
      };

      const detachedStepReq: ExecutorStepRequest = {
        runId: snapshot.runId, turnId: snapshot.turnId, ...(snapshot.taskId ? { taskId: snapshot.taskId } : {}), spaceId: liveSpace.id, compartmentId: liveSpace.compartmentId, botId: null,
        provider: snapshot.provider, modelId: snapshot.modelId, staticSystemPrefix: snapshot.staticSystemPrefix,
        staticSystemSections: rulesUpdate.staticSystemSections,
        dynamicContext: liveCtx.liveDynamicContext,
        ...(liveCtx.externalActiveConstraintsBlock ? { externalActiveConstraintsBlock: liveCtx.externalActiveConstraintsBlock } : {}),
        prompt: "", turnKind: "space_runtime", conversationId: snapshot.conversationId, thinkingEffort: snapshot.thinkingEffort,
        explicitWeight: snapshot.turnWeight, allowedTools: liveMountedNames, authorizedTools: liveAuthorizedNames, initialMountedTools: liveMountedNames,
        capCeiling: liveCap, mountedFolders: liveSpace.mountedFolders, maxTokens: snapshot.maxTokens, ...(liveCtx.effectiveS2ContextWindowOverride !== undefined ? { s2ContextWindowOverride: liveCtx.effectiveS2ContextWindowOverride } : {}), maxToolSteps: remainingSteps,
        maxCostUsd: remainingCostUsd, apiKey, redactor: detachedRedactor.executorRedactor, outboundRedactor: deps.redactor,
        scanner: callerScanner, s2ToolRegistry: registry, s2InitialHistory: resumedHistory, s2InitialVaultEntries: safeInitialVault,
        s2SteerQueue: detachedSteerQueue,
        ...(continuationOwnerGrantEligible ? { s2ExtraGuidelines: buildExplicitDirectoryGrantGuidelines() } : {}),
        s2Backend: createS2ToolBackend({
          deps, auth: spaceScopedAuth, ownerGrantEligible: continuationOwnerGrantEligible, space: liveSpace, bot: null,
          actorId: snapshot.actorId, actorScope: snapshot.actorScope, runId: snapshot.runId,
          memoryCtx: liveCtx.memoryCtx, redactor: detachedRedactor.executorRedactor,
          leakFirewall: spaceLeakFirewall, validateRunBasis: validateResumeBasis,
          onBeforeMutatingEffect: recordDispatched,
        }),
        s2Kernel: deps.kernel,
        s2Cap: mintSpaceS2Cap({ deps, spaceId: liveSpace.id, compartmentId: liveSpace.compartmentId, subject: snapshot.actorScope, allowedRights: liveCap.allowedRights as Right[], allowFileWrite: liveCap.allowFileWrite }),
        s2Policy: s2RunConfig.policy, s2PromptBundle: s2RunConfig.promptBundle, s2PromptBundleHash: s2RunConfig.promptBundleHash, s2PolicyHash: s2RunConfig.policyHash,
        s2WorkspaceSummary: rulesUpdate.workspaceSummary, s2SpaceInstructions: rulesUpdate.spaceInstructions, validateRunBasis: validateResumeBasis,
        onDispatchedEffect: recordDispatched,
        onBeforeProviderDispatch: markProviderDispatch,
        onUsageObserved: (usage) => {
          anyUsageObserved = true;
          unsettledDispatchPending = usage.usageOrigin === "unavailable";
          try { deps.store.attempts.recordAttemptStepCostSettled(attemptId, usage.usageOrigin); } catch { /* ignore */ }
        },
        onEvent: (ev) => {
          effectCollector.observeExecutorEvent(ev);
          if (!observerDetached) params.onExecutorEvent?.(ev);
        },
        onModelStreamEvent: (ev) => {
          if (!observerDetached) params.onModelStreamEvent?.(ev);
        },
        onStreamReady: () => {
          streamStarted = true;
          resolveReady();
        },
        signal: runAbort.signal,
      };

      const emitDetachedResumeTerminalEvent = (info: {
        continuationCompleted: boolean;
        runStatus: "completed" | "suspended" | "stopped" | "revoked" | "interrupted" | "failed_clean" | "failed_dirty";
        stopReason?: DetachedAttemptStopReason | null;
        suspendedFiberId?: string | null;
        replayForbidden?: boolean;
      }): void => {
        try {
          const liveSpace = deps.store.getSpace(space.id);
          if (!liveSpace || isSpaceCompartmentShredded(deps, liveSpace)) return;
          deps.store.emitEvent({
            type: "s2.fiber_resumed",
            spaceId: space.id,
            entityId: fiberId,
            authorityEpoch: deps.kernel.getAuthorityEpoch(),
            payload: {
              spaceId: space.id,
              fiberId,
              runId: snapshot.runId,
              attemptId,
              approved,
              continuationCompleted: info.continuationCompleted,
              runStatus: info.runStatus,
              ...(info.suspendedFiberId !== undefined ? { suspendedFiberId: info.suspendedFiberId } : {}),
              ...(info.stopReason ? { stopReason: info.stopReason } : {}),
              ...(info.replayForbidden ? { replayForbidden: true } : {}),
            },
          });
        } catch {
          // Best-effort non-sensitive wakeup; never trigger replay or alter already-settled attempt/effects
        }
      };

      const detachedSnapHandle = snapshotHandle;
      const completionPromise: Promise<RunS2FiberResumeOutcome> = (async () => {
        try {
          const stepRes = await s2Executor.executeStep(detachedStepReq);
          if (runAbort.signal.aborted) {
            const stopReason = resolveDetachedStopReason(deps.activeS2RunAborts.get(snapshot.runId), runAbort.signal);
            if (stepDispatched && (!anyUsageObserved || unsettledDispatchPending)) deps.store.attempts.latchAttemptCostUnsettled(attemptId);
            const replayForbidden = deps.store.attempts.hasDispatchedEffects(attemptId) || phase1HasEffects;
            const runStatus = mapDetachedTerminalRunStatus("aborted", stopReason);
            const settledAborted = deps.store.attempts.settleDetachedAttempt(attemptId, { status: "aborted", stopReason, effectSummary: effectCollector.snapshot({ settleRunningAsError: true }) });
            detachedSnapHandle.commitCleanup({ kind: "terminal", reason: "aborted" });
            retainDeliveredCorrectionsOnPhase2Failure({
              deps, auth, space, snapshot, actorId, trackedQueue: detachedSteerQueue,
              basisValid: validateResumeBasis().ok, authorizedRedactor: detachedRedactor.executorRedactor, scanner: callerScanner, nowMs: now(),
            });
            if (settledAborted) publishDetachedRunSettlement(deps, { space, attemptId });
            emitDetachedResumeTerminalEvent({ continuationCompleted: false, runStatus, stopReason, replayForbidden });
            return failContinuation("S2Aborted: run aborted before commit", { runStatus, replayForbidden });
          }
          const finalBasis = validateResumeBasis();
          if (!finalBasis.ok) {
            const isRevoked = /^workspace_grant_invalid:|authority_epoch_advanced|mandate_changed/i.test(finalBasis.reason);
            if (stepDispatched && (!anyUsageObserved || unsettledDispatchPending)) deps.store.attempts.latchAttemptCostUnsettled(attemptId);
            const isDirty = deps.store.attempts.hasDispatchedEffects(attemptId);
            const replayForbidden = isDirty || phase1HasEffects;
            const terminalStatus: DetachedAttemptStatus = isRevoked ? "aborted" : isDirty ? "failed_dirty" : "failed_clean";
            const stopReason: DetachedAttemptStopReason | null = isRevoked ? "authority_revoked" : null;
            const runStatus = mapDetachedTerminalRunStatus(terminalStatus, stopReason);
            const settledBasis = deps.store.attempts.settleDetachedAttempt(attemptId, { status: terminalStatus, stopReason, effectSummary: effectCollector.snapshot({ settleRunningAsError: true }) });
            detachedSnapHandle.commitCleanup({ kind: "terminal", reason: isRevoked ? "revoked" : "stale_resume_basis" });
            syncResumeDeliveredSidecar({ deps, space, turnId: snapshot.turnId, isChainedSuspension: false, nowMs: now() });
            if (settledBasis) publishDetachedRunSettlement(deps, { space, attemptId });
            emitDetachedResumeTerminalEvent({ continuationCompleted: false, runStatus, stopReason, replayForbidden });
            return failContinuation(`StaleResumeBasis: ${finalBasis.reason}`, { runStatus, replayForbidden });
          }
          const safeReply = commitResumedStepOutcome(stepRes, null, detachedRedactor.executorRedactor, detachedSteerQueue);
          detachedSnapHandle.commitCleanup(
            stepRes.suspendedFiberId
              ? { kind: "new_suspension", newSuspendedFiberId: stepRes.suspendedFiberId }
              : { kind: "terminal", reason: "continuation_completed" },
          );
          effectCollector.recordFinalMeta({ batchIds: stepRes.batchIds, suspendedFiberId: stepRes.suspendedFiberId ?? null });
          const settledDone = deps.store.attempts.settleDetachedAttempt(attemptId, {
            status: "completed", suspendedFiberId: stepRes.suspendedFiberId ?? null, effectSummary: effectCollector.snapshot(),
          });
          if (settledDone) publishDetachedRunSettlement(deps, { space, attemptId });
          emitDetachedResumeTerminalEvent({
            continuationCompleted: true,
            runStatus: mapDetachedTerminalRunStatus("completed", null, stepRes.suspendedFiberId ?? null),
            suspendedFiberId: stepRes.suspendedFiberId ?? null,
          });
          return {
            httpStatus: 200 as const,
            body: {
              ...resumeOutcome,
              continuationCompleted: true, continuationDetached: true,
              continuationRunId: snapshot.runId, continuationAttemptId: attemptId,
              replyText: safeReply, toolsRemoved, s2Trace: stepRes.s2Trace,
              batchIds: stepRes.batchIds ?? [], suspendedFiberId: stepRes.suspendedFiberId ?? null,
              ...enrichBody({
                continuationRequested: true, continuationCompleted: true, approvalNoteApplied,
                s2Trace: stepRes.s2Trace, batchIds: stepRes.batchIds ?? [], suspendedFiberId: stepRes.suspendedFiberId ?? null,
              }),
            },
          };
        } catch (err) {
          const classified = classifyResumePhase2Error({ err, signal: runAbort.signal, activeRun: deps.activeS2RunAborts.get(snapshot.runId) });
          let settledTerminalStatus: DetachedAttemptStatus = classified.attemptStatus;
          let settledStopReason: DetachedAttemptStopReason | null = classified.stopReason;
          let settledReplayForbidden = classified.isOutcomeUnknown || phase1HasEffects;
          try {
            if (stepDispatched && (!anyUsageObserved || unsettledDispatchPending)) deps.store.attempts.latchAttemptCostUnsettled(attemptId);
            const isDirty = classified.isOutcomeUnknown || deps.store.attempts.hasDispatchedEffects(attemptId);
            settledReplayForbidden = isDirty || phase1HasEffects;
            settledTerminalStatus = !classified.isOutcomeUnknown && classified.isAbortErr ? "aborted" : isDirty ? "failed_dirty" : "failed_clean";
            settledStopReason = settledTerminalStatus === "aborted" ? classified.stopReason : null;
            const settledErr = deps.store.attempts.settleDetachedAttempt(attemptId, {
              status: settledTerminalStatus, stopReason: settledStopReason,
              effectSummary: effectCollector.snapshot({ settleRunningAsError: true }),
            });
            detachedSnapHandle.commitCleanup({ kind: "terminal", reason: settledTerminalStatus });
            retainDeliveredCorrectionsOnPhase2Failure({
              deps, auth, space, snapshot, actorId, trackedQueue: detachedSteerQueue,
              basisValid: validateResumeBasis().ok, authorizedRedactor: detachedRedactor.executorRedactor, scanner: callerScanner, nowMs: now(),
            });
            if (settledErr) publishDetachedRunSettlement(deps, { space, attemptId });
          } catch { /* Safe exit if DB already closed after bounded shutdown drain timeout */ }
          const runStatus = mapDetachedTerminalRunStatus(settledTerminalStatus, settledStopReason);
          emitDetachedResumeTerminalEvent({ continuationCompleted: false, runStatus, stopReason: settledStopReason, replayForbidden: settledReplayForbidden });
          const failRes = failContinuation(classified.errMsg, { runStatus, replayForbidden: settledReplayForbidden });
          if (!streamStarted) earlySettledOutcome = failRes;
          return failRes;
        } finally {
          cleanupSettledResumeSnapshotFallback({
            dataDir: deps.dataDir, compartmentId: space.compartmentId, fiberId,
            snapshotHandle: detachedSnapHandle, loadFiber: (id) => peekBackend.loadSuspendedFiber(id),
          });
          detachedSteerQueue.close();
          if (deps.activeS2RunAborts.get(snapshot.runId)?.controller === runAbort) deps.activeS2RunAborts.delete(snapshot.runId);
          detachedRedactor.clear();
          resolveReady();
        }
      })();
      trackDetachedRunPromise(deps.activeS2RunAborts, completionPromise);
      detachedHandedOff = true;

      await readyPromise;
      if (!streamStarted && earlySettledOutcome && !params.stream) {
        return earlySettledOutcome;
      }
      const settledPayload: Record<string, unknown> = {
        ...resumeOutcome, continuationDetached: true, continuationRunId: snapshot.runId, continuationAttemptId: attemptId,
        continuationStatus: "running", runId: snapshot.runId, attemptId, turnId: snapshot.turnId, conversationId: snapshot.conversationId,
        streamCursor: deps.store.getLatestCursor(), approvalNoteApplied, snapshotCursor: deps.store.getLatestCursor(),
      };
      params.onDetachedReady?.({
        runId: snapshot.runId, attemptId, turnId: snapshot.turnId, conversationId: snapshot.conversationId,
        detachObserver: () => { observerDetached = true; }, completion: completionPromise,
      });
      params.onPhase1Settled?.(settledPayload);
      return { httpStatus: 202, body: settledPayload };
    }

    linkedAbort = createLinkedTurnAbort(signal);
    steerQueue = isRevokeContinuation
      ? null
      : new TrackedResumeSteerQueue({ steeringMode: s2RunConfig.policy.loop.steeringMode, followUpMode: s2RunConfig.policy.loop.followUpMode, nowMs: deps.nowMs });
    registeredRunKey = snapshot.runId;
    deps.activeS2RunAborts.set(registeredRunKey, {
      spaceId: space.id,
      botId: bot?.id ?? null,
      ownerActorId: actorId,
      controller: linkedAbort.controller,
      ...(steerQueue ? { steerQueue } : {}),
      ...(createdGrantRef ? { activeGrantIds: new Set([createdGrantRef.grantId]) } : {}),
      ...(createdMountRoot ? { activeMountRoots: new Set([createdMountRoot]) } : {}),
    });

    syncObserver = new SyncResumeDispatchedObserver(deps, space, snapshot.runId);
    const recordSyncDispatched = (effectRef: string) => syncObserver!.observeDispatchedEffect(effectRef);
    onBeforeMutationRef = recordSyncDispatched;
    const stepReq: ExecutorStepRequest = {
      runId: snapshot.runId, turnId: snapshot.turnId, ...(snapshot.taskId ? { taskId: snapshot.taskId } : {}), spaceId: liveSpace.id, compartmentId: liveSpace.compartmentId, botId: bot?.id ?? null, botCompartmentId: bot?.compartmentId,
      provider: snapshot.provider, modelId: snapshot.modelId, staticSystemPrefix: snapshot.staticSystemPrefix,
      staticSystemSections: rulesUpdate.staticSystemSections,
      dynamicContext: liveCtx.liveDynamicContext,
      ...(liveCtx.externalActiveConstraintsBlock ? { externalActiveConstraintsBlock: liveCtx.externalActiveConstraintsBlock } : {}),
      prompt: "", turnKind: "space_runtime", conversationId: snapshot.conversationId, thinkingEffort: snapshot.thinkingEffort,
      explicitWeight: snapshot.turnWeight, allowedTools: liveMountedNames, authorizedTools: liveAuthorizedNames, initialMountedTools: liveMountedNames,
      capCeiling: liveCap, mountedFolders: liveSpace.mountedFolders, maxTokens: snapshot.maxTokens, ...(liveCtx.effectiveS2ContextWindowOverride !== undefined ? { s2ContextWindowOverride: liveCtx.effectiveS2ContextWindowOverride } : {}), maxToolSteps: remainingSteps,
      maxCostUsd: remainingCostUsd, apiKey, redactor: turnRedactor.executorRedactor, outboundRedactor: deps.redactor,
      scanner: callerScanner, s2ToolRegistry: registry, s2InitialHistory: resumedHistory, s2InitialVaultEntries: safeInitialVault,
      ...(steerQueue ? { s2SteerQueue: steerQueue } : {}),
      ...(continuationOwnerGrantEligible ? { s2ExtraGuidelines: buildExplicitDirectoryGrantGuidelines() } : {}),
      s2Backend: createS2ToolBackend({
        deps, auth: spaceScopedAuth, ownerGrantEligible: continuationOwnerGrantEligible, space: liveSpace, bot, actorId: snapshot.actorId, actorScope: snapshot.actorScope, runId: snapshot.runId, memoryCtx: liveCtx.memoryCtx, redactor: turnRedactor.executorRedactor, leakFirewall: spaceLeakFirewall, validateRunBasis: validateResumeBasis,
        onBeforeMutatingEffect: recordSyncDispatched,
        onNotePatchCommitted: (committed) => syncObserver!.observeNotePatchCommitted(committed),
        onNotePatchFailed: (noteId) => syncObserver!.observeNotePatchFailed(noteId),
      }),
      s2Kernel: deps.kernel,
      s2Cap: mintSpaceS2Cap({ deps, spaceId: liveSpace.id, compartmentId: liveSpace.compartmentId, subject: bot ? `bot:${bot.id}` : snapshot.actorScope, allowedRights: liveCap.allowedRights as Right[], allowFileWrite: liveCap.allowFileWrite }),
      s2Policy: s2RunConfig.policy, s2PromptBundle: s2RunConfig.promptBundle, s2PromptBundleHash: s2RunConfig.promptBundleHash, s2PolicyHash: s2RunConfig.policyHash,
      s2WorkspaceSummary: rulesUpdate.workspaceSummary, s2SpaceInstructions: rulesUpdate.spaceInstructions, validateRunBasis: validateResumeBasis,
      onDispatchedEffect: recordSyncDispatched,
      onEvent: params.onExecutorEvent, onModelStreamEvent: params.onModelStreamEvent, signal: linkedAbort.controller.signal,
    };
    const stepRes = await s2Executor.executeStep(stepReq);
    const finalizeSyncFailure = (
      errMsg: string,
      opts: { readonly runStatus: Exclude<DetachedPublicRunStatus, "running">; readonly stopReason?: DetachedAttemptStopReason | null; readonly reasonTag: string; readonly includeRunStatusInReceipt?: boolean; readonly basisValid: boolean },
    ): RunS2FiberResumeOutcome => {
      const real = syncObserver!.inspectRealOutcomes();
      const effectiveRunStatus = real.hasUnverifiedDispatchedEffect && opts.runStatus === "failed_clean" ? "failed_dirty" : opts.runStatus;
      const replayForbidden = phase1HasEffects || syncObserver!.hasDispatchedEffects() || effectiveRunStatus === "failed_dirty";
      snapshotHandle!.commitCleanup({ kind: "terminal", reason: opts.reasonTag });
      retainDeliveredCorrectionsOnPhase2Failure({
        deps, auth, space, snapshot, actorId, trackedQueue: steerQueue,
        basisValid: opts.basisValid, authorizedRedactor: turnRedactor?.executorRedactor, scanner: callerScanner, nowMs: now(),
      });
      const directNotePatches = real.verifiedNotes.filter((n) => n.source === "note_patch_blocks");
      emitResumeContinuationFailedEvent({
        deps, space, fiberId, approved, runId: snapshot.runId, turnId: snapshot.turnId, bot,
        runStatus: effectiveRunStatus, stopReason: opts.stopReason, replayForbidden,
        verifiedNoteIds: directNotePatches.map((n) => n.noteId),
        verifiedNoteRevisions: Object.fromEntries(
          directNotePatches.filter((n) => typeof n.revision === "number").map((n) => [n.noteId, n.revision!]),
        ),
        verifiedBatchIds: real.verifiedBatchIds,
      });
      return failContinuation(errMsg, {
        ...(opts.includeRunStatusInReceipt || effectiveRunStatus === "failed_dirty" ? { runStatus: effectiveRunStatus } : {}),
        replayForbidden, batchIds: real.verifiedBatchIds,
        extraVerifiedTouchedNotes: real.verifiedNotes, extraUnknownEffectIds: real.unknownEffectIds,
      });
    };
    if (linkedAbort.controller.signal.aborted) {
      const stopReason = resolveDetachedStopReason(deps.activeS2RunAborts.get(snapshot.runId), linkedAbort.controller.signal);
      return finalizeSyncFailure("S2Aborted: run aborted before commit", {
        runStatus: mapDetachedTerminalRunStatus("aborted", stopReason), stopReason, reasonTag: "aborted",
        includeRunStatusInReceipt: true, basisValid: validateResumeBasis().ok,
      });
    }
    const finalBasis = validateResumeBasis();
    if (!finalBasis.ok) {
      const isRevoked = /^workspace_grant_invalid:|authority_epoch_advanced|mandate_changed/i.test(finalBasis.reason);
      return finalizeSyncFailure(`StaleResumeBasis: ${finalBasis.reason}`, {
        runStatus: isRevoked ? "revoked" : "failed_clean", stopReason: isRevoked ? "authority_revoked" : null,
        reasonTag: isRevoked ? "revoked" : "stale_resume_basis", includeRunStatusInReceipt: isRevoked, basisValid: false,
      });
    }
    const safeReply = commitResumedStepOutcome(stepRes, bot, turnRedactor.executorRedactor, steerQueue);
    snapshotHandle.commitCleanup(
      stepRes.suspendedFiberId
        ? { kind: "new_suspension", newSuspendedFiberId: stepRes.suspendedFiberId }
        : { kind: "terminal", reason: "continuation_completed" },
    );
    deps.store.emitEvent({ type: "s2.fiber_resumed", spaceId: space.id, entityId: fiberId, authorityEpoch: deps.kernel.getAuthorityEpoch(), payload: { spaceId: space.id, fiberId, approved, continuationCompleted: true, ...(bot ? { botId: bot.id, botCompartmentId: bot.compartmentId } : {}) } });
    return {
      httpStatus: 200,
      body: {
        ...resumeOutcome,
        continuationCompleted: true, replyText: safeReply, toolsRemoved,
        s2Trace: stepRes.s2Trace, batchIds: stepRes.batchIds ?? [], suspendedFiberId: stepRes.suspendedFiberId ?? null,
        ...enrichBody({
          continuationRequested: true, continuationCompleted: true, approvalNoteApplied,
          s2Trace: stepRes.s2Trace, batchIds: stepRes.batchIds ?? [], suspendedFiberId: stepRes.suspendedFiberId ?? null,
        }),
      },
    };
  } catch (err) {
    const classified = classifyResumePhase2Error({
      err, signal: linkedAbort?.controller.signal,
      activeRun: registeredRunKey ? deps.activeS2RunAborts.get(registeredRunKey) : undefined,
    });
    const real = syncObserver
      ? syncObserver.inspectRealOutcomes()
      : { verifiedNotes: [], verifiedBatchIds: [], unknownEffectIds: [], hasUnverifiedDispatchedEffect: false };
    const effectiveRunStatus = real.hasUnverifiedDispatchedEffect && classified.runStatus === "failed_clean" ? "failed_dirty" : classified.runStatus;
    const replayForbidden = phase1HasEffects || Boolean(syncObserver?.hasDispatchedEffects()) || effectiveRunStatus === "failed_dirty";
    snapshotHandle?.commitCleanup({ kind: "terminal", reason: effectiveRunStatus });
    if (activeSnapshot) {
      retainDeliveredCorrectionsOnPhase2Failure({
        deps, auth, space, snapshot: activeSnapshot, actorId, trackedQueue: steerQueue,
        basisValid: Boolean(activeBasisValidator?.().ok), authorizedRedactor: turnRedactor?.executorRedactor, scanner: callerScanner, nowMs: now(),
      });
    }
    const directNotePatches = real.verifiedNotes.filter((n) => n.source === "note_patch_blocks");
    emitResumeContinuationFailedEvent({
      deps, space, fiberId, approved, runId: activeSnapshot?.runId ?? loadedFiberForDelta.ownership.runId,
      turnId: activeSnapshot?.turnId ?? loadedFiberForDelta.turnId, bot: activeBot,
      runStatus: effectiveRunStatus, stopReason: classified.stopReason, replayForbidden,
      verifiedNoteIds: directNotePatches.map((n) => n.noteId),
      verifiedNoteRevisions: Object.fromEntries(
        directNotePatches.filter((n) => typeof n.revision === "number").map((n) => [n.noteId, n.revision!]),
      ),
      verifiedBatchIds: real.verifiedBatchIds,
    });
    return failContinuation(classified.errMsg, {
      ...(effectiveRunStatus === "failed_dirty" || classified.isAbortErr ? { runStatus: effectiveRunStatus } : {}),
      replayForbidden, batchIds: real.verifiedBatchIds,
      extraVerifiedTouchedNotes: real.verifiedNotes, extraUnknownEffectIds: real.unknownEffectIds,
    });
  } finally {
    if (!detachedHandedOff) {
      cleanupSettledResumeSnapshotFallback({
        dataDir: deps.dataDir, compartmentId: space.compartmentId, fiberId,
        snapshotHandle, loadFiber: (id) => peekBackend.loadSuspendedFiber(id),
      });
      steerQueue?.close();
      if (registeredRunKey) deps.activeS2RunAborts.delete(registeredRunKey);
      linkedAbort?.cleanup();
      turnRedactor?.clear();
    }
  }
}
