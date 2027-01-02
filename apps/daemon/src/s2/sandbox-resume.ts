import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { S2ToolRegistry } from "../../../../packages/cognition/src/index.ts";
import {
  S2SandboxComputeArgsSchema,
  S2_HARD_KERNEL_CEILINGS,
  type BotCapPreset,
  type DetachedPublicRunStatus,
  type S2ExecutionTrace,
  type S2ResumeSnapshot,
  type S2SandboxComputeArgs,
  type S2SuspendedFiberState,
  type S2TouchedNoteRef,
  type Space,
  type WorkspaceGrantRef,
} from "../../../../packages/contracts/src/index.ts";
import type { Right } from "../../../../packages/kernel/src/index.ts";
import type { CompartmentEnvelopeStore } from "../../../../packages/ports/src/effects/index.ts";
import {
  redactOutboundWireText,
  type ExecutorPort,
  type ExecutorStepRequest,
} from "../../../../packages/ports/src/executor/index.ts";
import {
  resolveSandboxPythonCommand,
  runSandboxedScriptAsync,
  type BwrapRoBindMount,
} from "../../../../packages/sandbox/src/index.ts";
import {
  scrubSecretPatterns,
  type OutboundLeakFirewall,
  type OutputRedactor,
  type PreSendSecretScanner,
} from "../../../../packages/secrets/src/index.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import {
  DetachedEffectSummaryCollector,
  publishDetachedRunSettlement,
  publishDetachedRunStarted,
  resolveDetachedStopReason,
  trackDetachedRunPromise,
} from "../runtime/detached-runs.ts";
import type { buildTurnRedactor } from "../runtime/tools.ts";
import type { DetachedAttemptStatus, DetachedAttemptStopReason } from "../stores/attempts.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";
import { mapDetachedTerminalRunStatus } from "./receipt-builder.ts";
import type { openDeferredResumeSnapshot, resolveResumeSpaceRulesUpdate } from "./resume-delta-context.ts";
import {
  type buildLiveResumeContinuationContext,
  classifyResumePhase2Error,
  cleanupSettledResumeSnapshotFallback,
  retainDeliveredCorrectionsOnPhase2Failure,
  syncResumeDeliveredSidecar,
  TrackedResumeSteerQueue,
} from "./resume-live-context.ts";
import type { RunS2FiberResumeOutcome, RunS2FiberResumeParams } from "./resume-runner.ts";
import { createS2FolderPort } from "./saga-backend.ts";
import { buildExplicitDirectoryGrantGuidelines, type RuntimeS2RunConfig } from "./space-instructions.ts";
import { createS2ToolBackend, mintSpaceS2Cap } from "./tool-backend.ts";
import { loadS2ResumeSnapshot } from "./trajectory-store.ts";

export const S2SandboxResumeProposalSchema = z
  .object({
    version: z.literal(1),
    fiberId: z.string().min(1).max(128),
    spaceId: z.string().min(1).max(128),
    compartmentId: z.string().min(1).max(128),
    callId: z.string().min(1).max(128),
    args: z.record(z.string(), z.unknown()),
    createdAtMs: z.number().int().nonnegative(),
  })
  .strict();

export type S2SandboxResumeProposal = z.infer<typeof S2SandboxResumeProposalSchema>;

function getSandboxProposalArtifactId(fiberId: string): string {
  return `s2_sandbox_proposal_${fiberId}`;
}

export function saveSandboxResumeProposal(
  envelopeStore: CompartmentEnvelopeStore,
  proposal: S2SandboxResumeProposal,
): void {
  const valid = S2SandboxResumeProposalSchema.parse(proposal);
  envelopeStore.saveCompartmentArtifact(
    valid.compartmentId,
    "sessions",
    getSandboxProposalArtifactId(valid.fiberId),
    valid,
    valid.createdAtMs,
  );
}

export function loadSandboxResumeProposal(
  envelopeStore: CompartmentEnvelopeStore,
  compartmentId: string,
  fiberId: string,
): S2SandboxResumeProposal | null {
  try {
    const raw = envelopeStore.loadCompartmentArtifact<unknown>(
      compartmentId,
      "sessions",
      getSandboxProposalArtifactId(fiberId),
    );
    if (!raw) return null;
    const parsed = S2SandboxResumeProposalSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function deleteSandboxResumeProposal(
  envelopeStore: CompartmentEnvelopeStore,
  compartmentId: string,
  fiberId: string,
): void {
  try {
    const filePath = path.join(
      envelopeStore.artifactsRoot,
      compartmentId,
      "sessions",
      `${getSandboxProposalArtifactId(fiberId)}.enc.json`,
    );
    fs.rmSync(filePath, { force: true });
  } catch {
    // best-effort cleanup
  }
}

function extractSandboxArgsFromResumeSnapshot(params: {
  deps: RouteSafeDaemonDeps;
  space: Space;
  fiber: S2SuspendedFiberState;
}): Record<string, unknown> | null {
  const snap = loadS2ResumeSnapshot({
    dataDir: params.deps.dataDir,
    kernel: params.deps.kernel,
    compartmentId: params.space.compartmentId,
    fiberId: params.fiber.fiberId,
  });
  if (!snap) return null;
  for (let i = snap.history.length - 1; i >= 0; i -= 1) {
    const msg = snap.history[i];
    if (!msg || msg.role !== "assistant" || !Array.isArray(msg.toolCalls)) continue;
    for (const tc of msg.toolCalls) {
      if (tc.name !== "sandbox_compute") continue;
      if (params.fiber.pendingToolCallId && tc.id !== params.fiber.pendingToolCallId) continue;
      if (tc.arguments && typeof tc.arguments === "object" && !Array.isArray(tc.arguments)) {
        return tc.arguments as Record<string, unknown>;
      }
    }
  }
  return null;
}

/**
 * Executes (or cleanly rejects) a `windows-restricted` `sandbox_compute` 2PC confirmation fiber during
 * Resume Phase 1, returning a strict `S2ResumeResponseSchema`-compliant outcome whose `.result` payload
 * feeds directly into Phase 2 S2 continuation.
 */
export async function settleSandboxComputeInResumePhase1(params: {
  deps: RouteSafeDaemonDeps;
  space: Space;
  fiber: S2SuspendedFiberState;
  approved: boolean;
  safeReason?: string;
  baseOutcome: Record<string, unknown>;
  activeRedactor?: OutputRedactor;
  signal?: AbortSignal;
}): Promise<{ outcome: Record<string, unknown>; haltContinuationReason: string | null }> {
  const { deps, space, fiber, approved, safeReason, baseOutcome, activeRedactor, signal } = params;
  if (fiber.kind !== "confirmation" || fiber.toolName !== "sandbox_compute") {
    return { outcome: baseOutcome, haltContinuationReason: null };
  }

  const scrub = (s: string): string =>
    scrubSecretPatterns(redactOutboundWireText(s, activeRedactor, deps.redactor));

  if (!approved) {
    deleteSandboxResumeProposal(deps.envelopeStore, space.compartmentId, fiber.fiberId);
    return {
      outcome: {
        ...baseOutcome,
        status: "rejected",
        kind: "confirmation",
        toolName: "sandbox_compute",
        approvalStatus: "rejected",
        actionStatus: "not_executed",
        actionDispatched: false,
        actionExecuted: false,
        result: {
          ok: false,
          rejectedByHuman: true,
          isolationMode: "windows-restricted",
          reason: safeReason ?? "rejected_by_human",
        },
      },
      haltContinuationReason: null,
    };
  }

  const storedProposal = loadSandboxResumeProposal(deps.envelopeStore, space.compartmentId, fiber.fiberId);
  const rawArgs = storedProposal?.args ?? extractSandboxArgsFromResumeSnapshot({ deps, space, fiber });
  deleteSandboxResumeProposal(deps.envelopeStore, space.compartmentId, fiber.fiberId);
  if (!rawArgs) {
    return {
      outcome: {
        ...baseOutcome,
        kind: "confirmation",
        toolName: "sandbox_compute",
        approvalStatus: "approved",
      },
      haltContinuationReason: null,
    };
  }

  const rawCopy = { ...rawArgs };
  const rawInputPaths = Array.isArray(rawCopy.inputPaths)
    ? rawCopy.inputPaths.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
    : undefined;
  delete rawCopy.inputPaths;

  const parsedArgsRes = S2SandboxComputeArgsSchema.safeParse(rawCopy);
  if (!parsedArgsRes.success) {
    const issue = parsedArgsRes.error.issues[0];
    const errMsg = scrub(`InvalidSandboxComputeArgs: ${issue?.path.join(".") || "args"} ${issue?.message ?? "invalid"}`);
    return {
      outcome: {
        ...baseOutcome,
        status: "action_failed",
        kind: "confirmation",
        toolName: "sandbox_compute",
        approvalStatus: "approved",
        actionStatus: "failed",
        actionDispatched: false,
        actionExecuted: false,
        actionError: errMsg.slice(0, 1000),
        result: {
          ok: false,
          verdict: "reject",
          isolationMode: "windows-restricted",
          exitCode: null,
          stdout: "",
          stderr: "",
          durationMs: 0,
          rejectReason: errMsg,
        },
      },
      haltContinuationReason: null,
    };
  }

  const args: S2SandboxComputeArgs = parsedArgsRes.data;
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "silan-s2-sbx-res-")));
  if (process.platform !== "win32") fs.chmodSync(tmpDir, 0o700);
  const policyTools = deps.s2AssetRegistry?.getSnapshot().policy.tools;
  const mountReadOnly = args.mountWorkspaceReadOnly ?? policyTools?.sandboxMountReadOnlyDefault ?? true;
  const timeoutMs = Math.min(
    args.timeoutMs ?? policyTools?.sandboxDefaultTimeoutMs ?? 8_000,
    S2_HARD_KERNEL_CEILINGS.absoluteMaxSandboxTimeoutMs,
  );
  let roBindMounts: BwrapRoBindMount[] | undefined;
  if ((mountReadOnly || (rawInputPaths && rawInputPaths.length > 0)) && space.mountedFolders.length > 0) {
    deps.kernel.getActiveKekBuffer(space.compartmentId);
    const mounts = createS2FolderPort(deps, space).getMountedFolders();
    roBindMounts = mounts.map((hostPath, idx) => ({
      hostPath,
      sandboxPath: `/workspace/mounts/${idx}`,
    }));
  }

  const startMs = performance.now();
  try {
    const isPy = args.language === "python";
    const scriptFile = path.join(tmpDir, isPy ? "compute.py" : "compute.mjs");
    fs.writeFileSync(scriptFile, args.code, { encoding: "utf8", mode: 0o600 });
    const pyResolved = isPy ? resolveSandboxPythonCommand("win32") : null;
    const argv = pyResolved
      ? [pyResolved.command, ...pyResolved.prefixArgs, scriptFile]
      : [fs.realpathSync(process.execPath), scriptFile];
    const sbx = await runSandboxedScriptAsync({
      workspaceDir: tmpDir,
      commandArgv: argv,
      stdinText: args.stdin,
      timeoutMs,
      signal,
      requireHardIsolation: true,
      allowWindowsRestricted: true,
      platformOverride: "win32",
      silanDataDir: deps.dataDir,
      roBindMounts,
    });
    const durationMs = Math.max(0, Math.round(performance.now() - startMs));
    if (signal?.aborted || sbx.rejectReason === "SandboxAborted") {
      throw new Error("S2Aborted: SandboxAborted");
    }
    const safeStdout = scrub(sbx.stdout);
    const safeStderr = scrub(sbx.stderr);
    const safeRejectReason = sbx.rejectReason ? scrub(sbx.rejectReason) : undefined;
    const sbxOk = sbx.verdict === "accept" && (sbx.exitCode ?? 1) === 0;
    const timedOut = sbx.rejectReason === "SandboxTimeout";
    const settledPayload = {
      ok: sbxOk,
      verdict: sbx.verdict,
      isolationMode: sbx.isolationMode,
      exitCode: sbx.exitCode,
      stdout: safeStdout,
      stderr: safeStderr,
      durationMs,
      mountedDirs: roBindMounts?.map((m) => m.sandboxPath) ?? [],
      ...(safeRejectReason ? { rejectReason: safeRejectReason } : {}),
    };
    return {
      outcome: {
        ...baseOutcome,
        status: sbx.verdict === "accept" ? "confirmed" : "action_failed",
        kind: "confirmation",
        toolName: "sandbox_compute",
        approvalStatus: "approved",
        actionStatus: timedOut ? "timed_out" : sbx.verdict === "accept" ? "executed" : "failed",
        actionDispatched: true,
        actionExecuted: sbx.verdict === "accept",
        replayForbidden: true,
        ...(safeRejectReason ? { actionError: safeRejectReason.slice(0, 1000) } : {}),
        result: settledPayload,
      },
      haltContinuationReason: null,
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // best-effort temp cleanup
    }
  }
}

export async function runDetachedS2ResumeContinuation(params: {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  spaceScopedAuth: DaemonAuthContext;
  space: Space;
  liveSpace: Space;
  personalContextSpace?: Space | null;
  fiberId: string;
  approved: boolean;
  actorId: string;
  snapshot: S2ResumeSnapshot;
  snapshotHandle: NonNullable<ReturnType<typeof openDeferredResumeSnapshot>>;
  s2RunConfig: RuntimeS2RunConfig;
  rulesUpdate: ReturnType<typeof resolveResumeSpaceRulesUpdate>;
  liveCtx: Extract<ReturnType<typeof buildLiveResumeContinuationContext>, { ok: true }>;
  resumedHistory: ExecutorStepRequest["s2InitialHistory"];
  safeInitialVault: S2ResumeSnapshot["vaultSnapshot"];
  liveMountedNames: string[];
  liveAuthorizedNames: string[];
  toolsRemoved: string[];
  liveCap: BotCapPreset;
  remainingSteps: number;
  remainingCostUsd: number;
  apiKey?: string;
  turnRedactor: ReturnType<typeof buildTurnRedactor>;
  callerScanner: PreSendSecretScanner;
  spaceLeakFirewall: OutboundLeakFirewall;
  registry: S2ToolRegistry;
  continuationOwnerGrantEligible: boolean;
  createdGrantRef: WorkspaceGrantRef | null;
  createdMountRoot: string | null;
  validateResumeBasis: () => { ok: true } | { ok: false; reason: string };
  s2Executor: ExecutorPort;
  resumeOutcome: Record<string, unknown>;
  phase1HasEffects: boolean;
  approvalNoteApplied: boolean;
  setOnBeforeMutationRef: (fn: (effectRef: string) => void) => void;
  loadSuspendedFiber: (id: string) => S2SuspendedFiberState | undefined;
  commitResumedStepOutcome: (
    stepRes: Awaited<ReturnType<ExecutorPort["executeStep"]>>,
    stepBot: null,
    stepRedactor: OutputRedactor,
    stepQueue: TrackedResumeSteerQueue | null,
  ) => string;
  failContinuation: (
    err: string,
    opts?: {
      readonly runStatus?: Exclude<DetachedPublicRunStatus, "running">;
      readonly replayForbidden?: boolean;
      readonly batchIds?: readonly string[];
      readonly extraVerifiedTouchedNotes?: readonly S2TouchedNoteRef[];
      readonly extraUnknownEffectIds?: readonly string[];
    },
  ) => RunS2FiberResumeOutcome;
  enrichBody: (extra: {
    continuationRequested: boolean;
    continuationCompleted?: boolean;
    continuationError?: string | null;
    approvalNoteApplied?: boolean;
    s2Trace?: S2ExecutionTrace;
    batchIds?: readonly string[];
    suspendedFiberId?: string | null;
  }) => Record<string, unknown>;
  resumeParams: Pick<
    RunS2FiberResumeParams,
    "stream" | "onPhase1Settled" | "onDetachedReady" | "onExecutorEvent" | "onModelStreamEvent"
  >;
  now: () => number;
}): Promise<RunS2FiberResumeOutcome> {
  const {
    deps, auth, spaceScopedAuth, space, liveSpace, personalContextSpace, fiberId, approved, actorId, snapshot, snapshotHandle,
    s2RunConfig, rulesUpdate, liveCtx, resumedHistory, safeInitialVault, liveMountedNames, liveAuthorizedNames,
    toolsRemoved, liveCap, remainingSteps, remainingCostUsd, apiKey, turnRedactor: detachedRedactor,
    callerScanner, spaceLeakFirewall, registry, continuationOwnerGrantEligible, createdGrantRef, createdMountRoot,
    validateResumeBasis, s2Executor, resumeOutcome, phase1HasEffects, approvalNoteApplied,
    setOnBeforeMutationRef, loadSuspendedFiber, commitResumedStepOutcome, failContinuation, enrichBody,
    resumeParams, now,
  } = params;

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
  setOnBeforeMutationRef(recordDispatched);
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
    capCeiling: liveCap, mountedFolders: (personalContextSpace ?? liveSpace).mountedFolders, maxTokens: snapshot.maxTokens, ...(liveCtx.effectiveS2ContextWindowOverride !== undefined ? { s2ContextWindowOverride: liveCtx.effectiveS2ContextWindowOverride } : {}), maxToolSteps: remainingSteps,
    maxCostUsd: remainingCostUsd, apiKey, redactor: detachedRedactor.executorRedactor, outboundRedactor: deps.redactor,
    scanner: callerScanner, s2ToolRegistry: registry, s2InitialHistory: resumedHistory, s2InitialVaultEntries: safeInitialVault,
    s2SteerQueue: detachedSteerQueue,
    ...(continuationOwnerGrantEligible ? { s2ExtraGuidelines: buildExplicitDirectoryGrantGuidelines() } : {}),
    s2Backend: createS2ToolBackend({
      deps, auth: spaceScopedAuth, ownerGrantEligible: continuationOwnerGrantEligible, space: liveSpace, ...(personalContextSpace ? { contextSpace: personalContextSpace, personalContextSpace, requiredContextSpaceId: personalContextSpace.id } : {}), bot: null,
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
      if (!observerDetached) resumeParams.onExecutorEvent?.(ev);
    },
    onModelStreamEvent: (ev) => {
      if (!observerDetached) resumeParams.onModelStreamEvent?.(ev);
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
      const curSpace = deps.store.getSpace(space.id);
      if (!curSpace || isSpaceCompartmentShredded(deps, curSpace)) return;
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
      // Best-effort non-sensitive wakeup
    }
  };

  const completionPromise: Promise<RunS2FiberResumeOutcome> = (async () => {
    try {
      const stepRes = await s2Executor.executeStep(detachedStepReq);
      if (runAbort.signal.aborted) {
        const stopReason = resolveDetachedStopReason(deps.activeS2RunAborts.get(snapshot.runId), runAbort.signal);
        if (stepDispatched && (!anyUsageObserved || unsettledDispatchPending)) deps.store.attempts.latchAttemptCostUnsettled(attemptId);
        const replayForbidden = deps.store.attempts.hasDispatchedEffects(attemptId) || phase1HasEffects;
        const runStatus = mapDetachedTerminalRunStatus("aborted", stopReason);
        const settledAborted = deps.store.attempts.settleDetachedAttempt(attemptId, { status: "aborted", stopReason, effectSummary: effectCollector.snapshot({ settleRunningAsError: true }) });
        snapshotHandle.commitCleanup({ kind: "terminal", reason: "aborted" });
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
        snapshotHandle.commitCleanup({ kind: "terminal", reason: isRevoked ? "revoked" : "stale_resume_basis" });
        syncResumeDeliveredSidecar({ deps, space, turnId: snapshot.turnId, isChainedSuspension: false, nowMs: now() });
        if (settledBasis) publishDetachedRunSettlement(deps, { space, attemptId });
        emitDetachedResumeTerminalEvent({ continuationCompleted: false, runStatus, stopReason, replayForbidden });
        return failContinuation(`StaleResumeBasis: ${finalBasis.reason}`, { runStatus, replayForbidden });
      }
      const safeReply = commitResumedStepOutcome(stepRes, null, detachedRedactor.executorRedactor, detachedSteerQueue);
      snapshotHandle.commitCleanup(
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
        snapshotHandle.commitCleanup({ kind: "terminal", reason: settledTerminalStatus });
        retainDeliveredCorrectionsOnPhase2Failure({
          deps, auth, space, snapshot, actorId, trackedQueue: detachedSteerQueue,
          basisValid: validateResumeBasis().ok, authorizedRedactor: detachedRedactor.executorRedactor, scanner: callerScanner, nowMs: now(),
        });
        if (settledErr) publishDetachedRunSettlement(deps, { space, attemptId });
      } catch { /* Safe exit if DB already closed */ }
      const runStatus = mapDetachedTerminalRunStatus(settledTerminalStatus, settledStopReason);
      emitDetachedResumeTerminalEvent({ continuationCompleted: false, runStatus, stopReason: settledStopReason, replayForbidden: settledReplayForbidden });
      const failRes = failContinuation(classified.errMsg, { runStatus, replayForbidden: settledReplayForbidden });
      if (!streamStarted) earlySettledOutcome = failRes;
      return failRes;
    } finally {
      cleanupSettledResumeSnapshotFallback({
        dataDir: deps.dataDir, compartmentId: space.compartmentId, fiberId,
        snapshotHandle, loadFiber: loadSuspendedFiber,
      });
      detachedSteerQueue.close();
      if (deps.activeS2RunAborts.get(snapshot.runId)?.controller === runAbort) deps.activeS2RunAborts.delete(snapshot.runId);
      detachedRedactor.clear();
      resolveReady();
    }
  })();
  trackDetachedRunPromise(deps.activeS2RunAborts, completionPromise);

  await readyPromise;
  if (!streamStarted && earlySettledOutcome && !resumeParams.stream) {
    return earlySettledOutcome;
  }
  const settledPayload: Record<string, unknown> = {
    ...resumeOutcome, continuationDetached: true, continuationRunId: snapshot.runId, continuationAttemptId: attemptId,
    continuationStatus: "running", runId: snapshot.runId, attemptId, turnId: snapshot.turnId, conversationId: snapshot.conversationId,
    streamCursor: deps.store.getLatestCursor(), approvalNoteApplied, snapshotCursor: deps.store.getLatestCursor(),
  };
  resumeParams.onDetachedReady?.({
    runId: snapshot.runId, attemptId, turnId: snapshot.turnId, conversationId: snapshot.conversationId,
    detachObserver: () => { observerDetached = true; }, completion: completionPromise,
  });
  resumeParams.onPhase1Settled?.(settledPayload);
  return { httpStatus: 202, body: settledPayload };
}
