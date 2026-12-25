import crypto from "node:crypto";
import {
  buildCollaborationPromptContext,
  evaluateEvidenceIncrementGate,
} from "../../../../packages/cognition/src/index.ts";
import {
  CollaborationDisagreementSchema,
  CollaborationSummarySchema,
  mapCollaborationDisplayStatus,
  type CollaborationDisagreement,
  type CollaborationParticipant,
  type CollaborationPosition,
  type CollaborationRound,
  type CollaborationRun,
  type CollaborationStepBody,
  type CollaborationSummary,
  type ExecutorEvent,
} from "../../../../packages/contracts/src/index.ts";
import { sanitizeExternalExecutorStepRequest, type ExecutorStepRequest, type ObservedUsageTelemetry } from "../../../../packages/ports/src/executor/index.ts";
import { zeroBuffer, type OutputRedactor, type RuntimeCredentialLease } from "../../../../packages/secrets/src/index.ts";
import { captureCollaborationBaseline, loadCollaborationRunBaseline, prepareCollaborationMcpBridge, settleCollaborationStepAttemptSpend } from "./collaboration-baseline.ts";
import { verifyRoundEvidenceCandidates } from "./collaboration-evidence.ts";
import {
  assertDelegationDepthAllowed,
  boundDelegationReturnPayload,
  buildDelegatedPromptWithUserWords,
  computeNextDelegationDepth,
  DelegationDepthExceededError,
  resolveDelegationModelPreset,
  type BoundDelegationReturnResult,
  type DelegationModelPresetConfig,
} from "./delegation-guard.ts";
import { EXTERNAL_CLI_HARNESSES, resolveCustomGatewayForProvider, resolveProviderEgressOrigins } from "./executor-failover-runner.ts";
import { buildStaleRunBasisPayload, captureRunBasis, validateRunBasis, type RunBasisSnapshot } from "./basis.ts";
import { acquireProviderCredentialLease, getCallerSpaceScanner, scrubSecretPatterns } from "./tools.ts";
import { inspectExecutorOutputPayload, resolveSensitiveWriteFirewall } from "../security/sensitive-write-guard.ts";
import type { CollaborationRunBundle } from "../stores/collaborations.ts";
import type { CognitionRuntimeDeps, DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";

export function computeRoundIdempotencyKey(
  runId: string,
  roundIndex: number,
  botId: string,
  authorityEpoch: number,
): string {
  return crypto.createHash("sha256").update(`${runId}:${roundIndex}:${botId}:${authorityEpoch}`, "utf8").digest("hex");
}

export function abortCollaborationsForSpace(
  deps: Pick<CognitionRuntimeDeps, "activeCollaborationAborts">,
  spaceId: string,
  reason: string,
): number {
  let count = 0;
  for (const entry of deps.activeCollaborationAborts.values()) {
    if (entry.spaceId === spaceId && !entry.controller.signal.aborted) {
      entry.controller.abort(new Error(reason));
      count += 1;
    }
  }
  return count;
}

export function abortCollaborationsForBot(
  deps: Pick<CognitionRuntimeDeps, "activeCollaborationAborts">,
  botId: string,
  reason: string,
): number {
  let count = 0;
  for (const entry of deps.activeCollaborationAborts.values()) {
    if (entry.botIds.includes(botId) && !entry.controller.signal.aborted) {
      entry.controller.abort(new Error(reason));
      count += 1;
    }
  }
  return count;
}

export function buildCollaborationSummary(bundle: CollaborationRunBundle): CollaborationSummary {
  const acceptedRounds = bundle.rounds.filter((r) => r.evidenceAccepted);
  const verifiedDiffs: string[] = [];
  for (const r of acceptedRounds) {
    for (const ev of r.evidenceBundle) {
      if (ev.kind === "file_diff" || ev.kind === "note_diff") {
        verifiedDiffs.push(`${ev.kind}:${ev.sourceRef}`);
      }
    }
  }
  const status = bundle.run.status;
  let nextHumanDecision: string | null = null;
  if (status === "paused_recoverable") nextHumanDecision = "协作已暂停，等待确认后恢复执行。";
  else if (status === "stalled_no_new_evidence") nextHumanDecision = "连续两轮缺少新的外部证据，等待人工裁决。";
  else if (status === "budget_exhausted") nextHumanDecision = "协作预算已用尽，等待确认是否调整预算。";
  else if (status === "revoked_by_epoch") nextHumanDecision = "空间准则或决议已变更，原协作已中止。";

  return CollaborationSummarySchema.parse({
    runId: bundle.run.id,
    spaceId: bundle.run.spaceId,
    goal: bundle.run.goal,
    recipeTag: bundle.run.recipeTag,
    status,
    displayStatus: mapCollaborationDisplayStatus(status),
    currentRound: bundle.run.currentRound,
    maxRounds: bundle.run.maxRounds,
    spentUsd: bundle.run.spentUsd,
    maxCostUsd: bundle.run.maxCostUsd,
    allowHomogeneousOverride: bundle.run.allowHomogeneousOverride,
    acceptedEvidenceCount: bundle.seenDigests.size,
    verifiedDiffs: [...new Set(verifiedDiffs)].slice(0, 64),
    consensusSummary: bundle.run.consensusSummary,
    openDisagreements: bundle.run.disagreements,
    nextHumanDecision,
  });
}

export function captureCollaborationRunBasis(
  deps: RouteSafeDaemonDeps,
  spaceId: string,
  participants: ReadonlyArray<{ botId: string; botCompartmentId: string }>,
): RunBasisSnapshot {
  const space = deps.store.getSpace(spaceId);
  if (!space) throw new Error("SpaceNotFound");
  const base = captureRunBasis(deps, space);
  return {
    ...base,
    participantBots: participants.map((p) => ({ botId: p.botId, botCompartmentId: p.botCompartmentId })),
    disclosedCompartmentIds: participants.map((p) => p.botCompartmentId),
  };
}

export function checkResumeBudgetAndRounds(
  deps: RouteSafeDaemonDeps,
  run: CollaborationRun,
): { ok: true; availableUsd: number } | { ok: false; reason: string } {
  if (run.currentRound >= run.maxRounds) {
    return { ok: false, reason: "MaxRoundsReached" };
  }
  const runRemaining = Number((run.maxCostUsd - run.spentUsd).toFixed(6));
  if (runRemaining <= 0) {
    return { ok: false, reason: "RunBudgetExhausted" };
  }
  const spendSummary = deps.store.getSpendSummary({ excludeIsolatedRuns: true });
  if (spendSummary.remainingDailyUsd <= 0) {
    return { ok: false, reason: "DailySpendBudgetExhausted" };
  }
  const rSnap = deps.kernel.getResourceSnapshot();
  const ring0MoneyRemaining =
    rSnap.limits.money - rSnap.spent.money - rSnap.liveReserved.money - rSnap.unsettledExposure.money;
  if (ring0MoneyRemaining <= 0) {
    return { ok: false, reason: "KernelMoneyBudgetExhausted" };
  }
  return {
    ok: true,
    availableUsd: Math.min(runRemaining, spendSummary.remainingDailyUsd, ring0MoneyRemaining),
  };
}

function chooseParticipantAndPosition(
  bundle: CollaborationRunBundle,
  body: CollaborationStepBody,
): { participant: CollaborationParticipant; position: CollaborationPosition } | null {
  const nextIdx = bundle.run.currentRound;
  let participant: CollaborationParticipant | undefined;
  if (body.botId) {
    participant = bundle.participants.find((p) => p.botId === body.botId);
    if (!participant) return null;
  } else {
    participant = bundle.participants[nextIdx % bundle.participants.length];
  }
  if (!participant) return null;

  const acceptedCount = bundle.rounds.filter((r) => r.evidenceAccepted).length;
  let position: CollaborationPosition = body.position ?? "propose";
  if (body.synthesize && acceptedCount >= 1) {
    position = "synthesize";
  } else if (!body.position) {
    if (nextIdx === 0) position = "propose";
    else if (nextIdx === bundle.run.maxRounds - 1 && acceptedCount >= 1) position = "synthesize";
    else if (nextIdx % 2 === 1) position = "verify";
    else position = "refine";
  }
  return { participant, position };
}

function parseDisagreements(payload?: Record<string, unknown>): CollaborationDisagreement[] {
  const raw = payload?.disagreements;
  if (!Array.isArray(raw)) return [];
  const out: CollaborationDisagreement[] = [];
  for (const item of raw.slice(0, 16)) {
    const parsed = CollaborationDisagreementSchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

export type StepCollaborationOutcome =
  | {
      ok: true;
      run: CollaborationRun;
      round: CollaborationRound;
      summary: CollaborationSummary;
      delegationReturn?: BoundDelegationReturnResult;
    }
  | { ok: false; status: 400 | 402 | 404 | 409 | 410 | 500; body: Record<string, unknown> };

function sliceUtf16Head(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  let end = Math.max(0, maxLen);
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return text.slice(0, end);
}

function sliceUtf16Tail(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  let start = Math.max(0, text.length - maxLen);
  if (start < text.length) {
    const code = text.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff) start += 1;
  }
  return text.slice(start);
}

function clampSummaryWithTracePointer(bounded: BoundDelegationReturnResult, maxChars = 4000): string {
  if (bounded.content.length <= maxChars) return bounded.content;
  const marker = `[Full Raw Trace Pointer: ${bounded.traceRef}]`;
  const markerIdx = bounded.content.indexOf(marker);
  const pointer = `\n${marker}\n`;
  const avail = Math.max(200, maxChars - pointer.length);
  const headChars = Math.floor(avail / 2);
  const tailChars = avail - headChars;
  if (markerIdx !== -1) {
    const existingHead = bounded.content.slice(0, markerIdx).trimEnd();
    const existingTail = bounded.content.slice(markerIdx + marker.length).trimStart();
    return `${sliceUtf16Head(existingHead, headChars)}${pointer}${sliceUtf16Tail(existingTail, tailChars)}`;
  }
  return `${sliceUtf16Head(bounded.content, headChars)}${pointer}${sliceUtf16Tail(bounded.content, tailChars)}`;
}

/**
 * Executes ONE deterministic, externally-grounded collaboration round under:
 *  - Hard delegation depth cap (max depth = 1, depth >= 2 rejected at code boundary)
 *  - Verbatim `user_words` tail attachment & >4k-token bounded return with explicit `traceRef`
 *  - Per-runId single-flight lock (`409 CollaborationStepInFlight`)
 *  - Captured RunBasisSnapshot validation before dispatch AND inside `BEGIN IMMEDIATE` before commit
 *  - Attenuated capCeiling & Ring-0 budget clamping
 *  - Evidence-reference-only prompt manifest (anti-context-poisoning)
 *  - Server-verified external evidence & zero-LLM Evidence-Increment Gate
 */
export async function executeCollaborationStep(params: {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  runId: string;
  body: CollaborationStepBody;
  delegationDepth?: number;
  delegationModelPreset?: DelegationModelPresetConfig;
  taskFanoutCount?: number;
  conversationId?: string;
  onEvent?: (ev: ExecutorEvent) => void;
}): Promise<StepCollaborationOutcome> {
  const { deps, auth, runId, body, onEvent } = params;
  let nextDelegationDepth: number;
  try {
    nextDelegationDepth = assertDelegationDepthAllowed(computeNextDelegationDepth(params.delegationDepth ?? 0));
  } catch (err) {
    if (err instanceof DelegationDepthExceededError) {
      return {
        ok: false,
        status: 400,
        body: {
          error: err.message,
          code: err.code,
          attemptedDepth: err.attemptedDepth,
          maxDepth: err.maxDepth,
        },
      };
    }
    throw err;
  }
  if (deps.activeCollaborationLocks.has(runId)) {
    return { ok: false, status: 409, body: { error: "CollaborationStepInFlight" } };
  }

  const bundle = deps.store.collaborations.getRun(runId);
  if (!bundle) return { ok: false, status: 404, body: { error: "CollaborationRunNotFound" } };

  let runBasis: RunBasisSnapshot;
  try {
    runBasis = JSON.parse(bundle.runBasisJson) as RunBasisSnapshot;
  } catch {
    return { ok: false, status: 410, body: { error: "CompartmentShredded" } };
  }

  const preCheck = validateRunBasis(deps, runBasis);
  if (!preCheck.ok) {
    if (preCheck.compartmentShredded) {
      return { ok: false, status: 410, body: { error: "CompartmentShredded", reason: preCheck.reason } };
    }
    deps.store.collaborations.transitionStatus({
      runId,
      expectedStatuses: ["planned", "running", "paused_recoverable"],
      nextStatus: "revoked_by_epoch",
      authorityEpoch: preCheck.currentAuthorityEpoch,
      eventType: "collaboration.revoked",
      eventPayload: { reason: preCheck.reason },
    });
    return { ok: false, status: 409, body: buildStaleRunBasisPayload(runBasis, preCheck) };
  }

  if (bundle.run.status === "paused_recoverable") {
    return { ok: false, status: 409, body: { error: "CollaborationPausedRecoverable: call /resume first" } };
  }
  if (bundle.run.status !== "planned" && bundle.run.status !== "running") {
    return { ok: false, status: 409, body: { error: `CollaborationNotRunnable: status=${bundle.run.status}` } };
  }

  const budgetCheck = checkResumeBudgetAndRounds(deps, bundle.run);
  if (!budgetCheck.ok) {
    const nextStatus = budgetCheck.reason === "MaxRoundsReached" ? "converged" : "budget_exhausted";
    deps.store.collaborations.transitionStatus({
      runId,
      expectedStatuses: ["planned", "running"],
      nextStatus,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      eventType: nextStatus === "converged" ? "collaboration.completed" : undefined,
    });
    return {
      ok: false,
      status: budgetCheck.reason === "MaxRoundsReached" ? 409 : 402,
      body: { error: budgetCheck.reason, status: nextStatus },
    };
  }

  const space = deps.store.getSpace(bundle.run.spaceId);
  if (!space) return { ok: false, status: 404, body: { error: "SpaceNotFound" } };

  const chosen = chooseParticipantAndPosition(bundle, body);
  if (!chosen) {
    return { ok: false, status: 400, body: { error: `ParticipantNotInRun: '${body.botId ?? ""}'` } };
  }
  const { participant, position } = chosen;
  const bot = deps.store.bots.getBot(participant.botId);
  if (!bot) return { ok: false, status: 410, body: { error: "CompartmentShredded" } };

  const expectedCurrentRound = bundle.run.currentRound;
  const nextRoundIndex = expectedCurrentRound + 1;
  const epochAtDispatch = deps.kernel.getAuthorityEpoch();
  const idempotencyKey = computeRoundIdempotencyKey(runId, nextRoundIndex, participant.botId, epochAtDispatch);

  const clampedCostUsd = Math.min(participant.capCeiling.maxSpendUsdPerTurn, budgetCheck.availableUsd);
  const adapter = deps.executorRegistry.resolve(participant.harness);
  if (!adapter) {
    return { ok: false, status: 400, body: { error: `ExecutorAdapterUnavailable: ${participant.harness}` } };
  }

  deps.activeCollaborationLocks.add(runId);
  const abortController = new AbortController();
  deps.activeCollaborationAborts.set(runId, {
    spaceId: space.id,
    botIds: bundle.participants.map((p) => p.botId),
    controller: abortController,
  });

  const presetDecision = resolveDelegationModelPreset({
    enabled: params.delegationModelPreset?.enabled ?? false,
    taskFanoutCount: params.taskFanoutCount ?? bundle.participants.length,
    role: position === "synthesize" ? "coordinator" : "worker",
    strongModel: params.delegationModelPreset?.strongModel ?? { provider: participant.provider, modelId: participant.modelId },
    fastModel: params.delegationModelPreset?.fastModel ?? { provider: participant.provider, modelId: participant.modelId },
  });
  const effectiveProvider = presetDecision.applied ? presetDecision.selectedModel.provider : participant.provider;
  const effectiveModelId = presetDecision.applied ? presetDecision.selectedModel.modelId : participant.modelId;
  const effectiveParticipant: CollaborationParticipant = {
    ...participant,
    provider: effectiveProvider,
    modelId: effectiveModelId,
  };

  let stepRedactor: OutputRedactor | null = null;
  let leasedCred: { lease: RuntimeCredentialLease; secretName: string } | null = null;
  let collabBridge: Awaited<ReturnType<typeof prepareCollaborationMcpBridge>> = null;
  let attemptId: string | null = null;
  let latestObservedUsage: ObservedUsageTelemetry | null = null;

  const settleAttemptSpend = (finalUsage?: ObservedUsageTelemetry) =>
    settleCollaborationStepAttemptSpend({
      deps,
      adapter,
      attemptId,
      runId,
      spaceId: space.id,
      participant: effectiveParticipant,
      fallbackSpentUsd: bundle.run.spentUsd,
      fallbackStatus: bundle.run.status,
      usage: finalUsage ?? latestObservedUsage,
    });

  try {
    if (bundle.run.status === "planned") {
      deps.store.collaborations.transitionStatus({
        runId,
        expectedStatuses: ["planned"],
        nextStatus: "running",
        authorityEpoch: epochAtDispatch,
      });
    }

    stepRedactor = (space.spaceKind === "shared" ? deps.getRedactorForSpace(space.id) : deps.getRedactorForAuth(auth)).clone();
    const stepScanner = getCallerSpaceScanner(deps, auth, space);
    const stepLeakFirewall = deps.getLeakFirewallForAuth(auth);
    leasedCred = await acquireProviderCredentialLease({
      deps,
      provider: effectiveProvider,
      spaceId: space.id,
      auth,
      purpose: "collaboration_step",
      signal: abortController.signal,
    });
    if (leasedCred) {
      const secretCopy = Buffer.from(leasedCred.lease.getBuffer(leasedCred.secretName));
      try {
        stepRedactor.register("provider_api_key", secretCopy.toString("utf8"));
      } finally {
        zeroBuffer(secretCopy);
      }
    }
    const activeRedactor = stepRedactor;
    const redact = (s: string) => scrubSecretPatterns(activeRedactor.redactText(s));
    const acceptedRounds = bundle.rounds.filter((r) => r.evidenceAccepted);
    const roleMap = new Map(bundle.participants.map((p) => [p.botId, p.roleLabel]));
    const { dynamicContext } = buildCollaborationPromptContext({
      goal: bundle.run.goal,
      recipeTag: bundle.run.recipeTag,
      nextRoundIndex,
      maxRounds: bundle.run.maxRounds,
      roleLabel: participant.roleLabel,
      acceptedRounds: acceptedRounds.map((r) => ({
        roundIndex: r.roundIndex,
        roleLabel: roleMap.get(r.botId) ?? r.botId,
        position: r.position,
        claims: r.claims,
        evidenceBundle: r.evidenceBundle,
      })),
      openDisagreements: bundle.run.disagreements,
      redactText: redact,
    });

    const staticSystemPrefix = [
      `You are collaborating in role '${participant.roleLabel}' (${bot.name}).`,
      bot.personaPrompt,
      `Position for this round: ${position}.`,
      "Ground every claim in verifiable external evidence (file_diff, note_diff, file_excerpt, browser_capture, tool_output, falsifiable_counterexample). Return JSON: { summary, claims[], evidence[], consensusSummary?, disagreements? }.",
    ].join("\n");

    const coordinatorBrief =
      body.promptOverride ??
      `Round ${nextRoundIndex}/${bundle.run.maxRounds} (${position}) for goal: ${bundle.run.goal}`;
    const activeWorkBlock =
      params.conversationId && deps.activeWorkStore
        ? deps.activeWorkStore.formatActiveWorkTailBlock(space.id, params.conversationId) || undefined
        : undefined;
    const prompt = buildDelegatedPromptWithUserWords({
      coordinatorBrief,
      userWords: bundle.run.goal,
      activeWorkBlock,
    });

    const stepBaseline = captureCollaborationBaseline(deps, space, runId);
    const runBaseline = loadCollaborationRunBaseline(deps, space, runId);
    const attemptSeq = deps.store.collaborations.allocateAttemptSeq(runId);
    attemptId = `${runId}_r${nextRoundIndex}_a${attemptSeq}`;
    collabBridge = await prepareCollaborationMcpBridge({
      deps, auth, space, bot, participant, runId, redactor: activeRedactor, signal: abortController.signal,
      validateRunBasis: () => { const c = validateRunBasis(deps, runBasis); return c.ok ? { ok: true } : { ok: false, reason: c.reason }; },
    });
    const egress = resolveProviderEgressOrigins(deps, effectiveProvider);
    const customGateway = resolveCustomGatewayForProvider(deps, effectiveProvider);

    const rawStepReq: ExecutorStepRequest = {
      runId, spaceId: space.id, compartmentId: space.compartmentId,
      botId: participant.botId, botCompartmentId: participant.botCompartmentId,
      delegationDepth: nextDelegationDepth,
      ...(activeWorkBlock ? { activeWorkContextBlock: activeWorkBlock } : {}),
      provider: effectiveProvider, modelId: effectiveModelId,
      staticSystemPrefix, dynamicContext, prompt,
      resumeSessionId:
        adapter.capabilities.supportsResume && epochAtDispatch === bundle.run.authorityEpochStart
          ? (participant.adapterSessionId ?? undefined)
          : undefined,
      allowedTools: bot.toolWhitelist, capCeiling: participant.capCeiling,
      mountedFolders: space.mountedFolders, maxCostUsd: clampedCostUsd,
      redactor: activeRedactor, outboundRedactor: deps.redactor,
      scanner: stepScanner, leakFirewall: stepLeakFirewall,
      isolationLauncher: deps.executorIsolationLauncher,
      allowedEgressOrigins: egress.allowedOrigins, allowLocalGatewayOrigins: egress.localGatewayOrigins,
      ...(customGateway ? { customGateway } : {}),
      ...(collabBridge ? { mcpBridge: collabBridge.mcpBridge } : {}),
      ...(leasedCred ? { credentialLease: leasedCred.lease } : {}),
      onUsageObserved: (u) => { latestObservedUsage = u; },
      onEvent, signal: abortController.signal,
    };
    const stepResult = await adapter.executeStep(
      EXTERNAL_CLI_HARNESSES.has(adapter.capabilities.harness) || adapter.capabilities.requiresExternalBinary
        ? sanitizeExternalExecutorStepRequest(rawStepReq, stepScanner, activeRedactor)
        : rawStepReq,
    );

    // Settle attempt spend deterministically BEFORE basis/CAS checks and response construction (`C1-H6`).
    const actualCostUsd = Number(Math.max(0, stepResult.usage.costUsd).toFixed(6));
    const settlement = settleAttemptSpend({
      inputTokens: stepResult.usage.inputTokens,
      outputTokens: stepResult.usage.outputTokens,
      cacheReadTokens: stepResult.usage.cacheReadTokens,
      cacheWriteTokens: stepResult.usage.cacheWriteTokens,
      costUsd: actualCostUsd,
      usageOrigin: stepResult.usageOrigin ?? "reported",
    });

    const postBasisCheck = validateRunBasis(deps, runBasis);
    if (abortController.signal.aborted || !postBasisCheck.ok) {
      if (!postBasisCheck.ok && postBasisCheck.compartmentShredded) {
        return { ok: false, status: 410, body: { error: "CompartmentShredded", reason: postBasisCheck.reason } };
      }
      deps.store.collaborations.transitionStatus({
        runId,
        expectedStatuses: ["planned", "running", "paused_recoverable"],
        nextStatus: "revoked_by_epoch",
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        eventType: "collaboration.revoked",
        eventPayload: { reason: !postBasisCheck.ok ? postBasisCheck.reason : "aborted_mid_step" },
      });
      return {
        ok: false,
        status: 409,
        body: !postBasisCheck.ok
          ? buildStaleRunBasisPayload(runBasis, postBasisCheck)
          : { error: "StaleRunBasis", stale: true, reason: "aborted_mid_step" },
      };
    }

    const { verified, unverifiableCount } = verifyRoundEvidenceCandidates({
      deps,
      space,
      capCeiling: participant.capCeiling,
      participantBotIds: bundle.participants.map((p) => p.botId),
      structuredPayload: stepResult.structuredPayload,
      evidenceHints: body.evidenceHints,
      toolTranscripts: stepResult.toolTranscripts,
      redact,
      stepBaseline,
      runBaseline,
    });

    const gate = evaluateEvidenceIncrementGate({
      position,
      items: verified,
      seenDigests: bundle.seenDigests,
      priorAcceptedRounds: acceptedRounds.length,
      consecutiveRejections: bundle.run.consecutiveRejections,
      unverifiableCount,
    });

    const payload = stepResult.structuredPayload;
    const rawSummaryCandidate = redact(
      typeof payload?.summary === "string" && payload.summary.trim()
        ? payload.summary
        : stepResult.text || `Round ${nextRoundIndex} (${position})`,
    );
    const outFw = resolveSensitiveWriteFirewall(deps, auth, space);
    const outGuard = inspectExecutorOutputPayload({ firewall: outFw, scanner: stepScanner, texts: [rawSummaryCandidate] });
    const safeSummaryBase = outGuard.action !== "allow" ? outGuard.scrubbedText : rawSummaryCandidate;
    const delegationReturn = boundDelegationReturnPayload({
      content: safeSummaryBase,
      traceRef: `collaboration:${runId}:round:${nextRoundIndex}`,
    });
    const summaryText = clampSummaryWithTracePointer(delegationReturn, 4000);
    const claims = Array.isArray(payload?.claims)
      ? payload.claims.filter((c): c is string => typeof c === "string" && c.trim().length > 0).map((c) => redact(c).slice(0, 1000)).slice(0, 32)
      : [];
    const disagreements = parseDisagreements(payload);
    const consensusSummary =
      typeof payload?.consensusSummary === "string" && payload.consensusSummary.trim()
        ? redact(payload.consensusSummary).slice(0, 4000)
        : position === "synthesize" && gate.evidenceAccepted
          ? summaryText
          : undefined;

    let nextStatus: CollaborationRun["status"] = "running";
    if (settlement.updatedSpentUsd >= bundle.run.maxCostUsd) nextStatus = "budget_exhausted";
    else if (gate.suggestedStatus) nextStatus = gate.suggestedStatus;
    else if (nextRoundIndex >= bundle.run.maxRounds) {
      nextStatus = acceptedRounds.length + (gate.evidenceAccepted ? 1 : 0) > 0 ? "converged" : "stalled_no_new_evidence";
    }

    const commitRes = deps.store.collaborations.commitRoundCas({
      runId,
      expectedCurrentRound,
      roundIndex: nextRoundIndex,
      idempotencyKey,
      botId: participant.botId,
      botCompartmentId: participant.botCompartmentId,
      speaker: {
        kind: "bot",
        botId: bot.id,
        botName: bot.name,
        botHandle: bot.handle,
        provider: effectiveProvider,
        model: effectiveModelId,
        harness: participant.harness,
      },
      harness: participant.harness,
      provider: effectiveProvider,
      modelId: effectiveModelId,
      adapterSessionId: stepResult.sessionId,
      position,
      summary: summaryText,
      claims,
      evidenceBundle: verified,
      newDigests: gate.newDigests,
      evidenceDigestSha256: gate.bundleDigest,
      evidenceAccepted: gate.evidenceAccepted,
      rejectionReason: gate.rejectionReason,
      costUsd: actualCostUsd,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      nextConsecutiveRejections: gate.nextConsecutiveRejections,
      nextStatus,
      consensusSummary,
      disagreements: disagreements.length > 0 ? disagreements : undefined,
      preCommitValidate: () => {
        const check = validateRunBasis(deps, runBasis);
        if (!check.ok) return { ok: false, reason: check.reason, compartmentShredded: check.compartmentShredded };
        return { ok: true };
      },
    });

    if (!commitRes.ok) {
      if (commitRes.compartmentShredded) {
        return { ok: false, status: 410, body: { error: "CompartmentShredded", reason: commitRes.reason } };
      }
      if (commitRes.code === "StaleRunBasis") {
        deps.store.collaborations.transitionStatus({
          runId,
          expectedStatuses: ["planned", "running", "paused_recoverable"],
          nextStatus: "revoked_by_epoch",
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          eventType: "collaboration.revoked",
          eventPayload: { reason: commitRes.reason },
        });
      }
      return { ok: false, status: 409, body: { error: commitRes.code, reason: commitRes.reason } };
    }

    const refreshed = deps.store.collaborations.getRun(runId)!;
    return {
      ok: true,
      run: refreshed.run,
      round: commitRes.round,
      summary: buildCollaborationSummary(refreshed),
      delegationReturn,
    };
  } catch (err) {
    const settlement = settleAttemptSpend();
    const check = validateRunBasis(deps, runBasis);
    if (!check.ok) {
      if (check.compartmentShredded) {
        return { ok: false, status: 410, body: { error: "CompartmentShredded", reason: check.reason } };
      }
      deps.store.collaborations.transitionStatus({
        runId,
        expectedStatuses: ["planned", "running", "paused_recoverable"],
        nextStatus: "revoked_by_epoch",
        authorityEpoch: check.currentAuthorityEpoch,
        eventType: "collaboration.revoked",
        eventPayload: { reason: check.reason },
      });
      return { ok: false, status: 409, body: buildStaleRunBasisPayload(runBasis, check) };
    }
    if (settlement.updatedSpentUsd >= bundle.run.maxCostUsd) {
      deps.store.collaborations.transitionStatus({
        runId,
        expectedStatuses: ["planned", "running"],
        nextStatus: "budget_exhausted",
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
      });
    }
    const rawMsg = err instanceof Error ? err.message : "CollaborationStepFailed";
    if (rawMsg.includes("PreSendSecretBlocked")) {
      return { ok: false, status: 400, body: { error: scrubSecretPatterns(rawMsg) } };
    }
    const isBoundaryLeak =
      err?.constructor?.name === "NoteBoundaryError" ||
      /NoteBoundary|BoundaryViolation/i.test(rawMsg);
    const safeMsg = isBoundaryLeak
      ? "CollaborationStepFailed"
      : scrubSecretPatterns(stepRedactor ? stepRedactor.redactText(rawMsg) : rawMsg);
    return { ok: false, status: 500, body: { error: safeMsg } };
  } finally {
    await collabBridge?.cleanup().catch(() => {});
    leasedCred?.lease.dispose();
    stepRedactor?.clear();
    deps.activeCollaborationLocks.delete(runId);
    deps.activeCollaborationAborts.delete(runId);
  }
}
