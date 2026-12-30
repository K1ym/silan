import crypto from "node:crypto";
import {
  buildHandoffBundleV1,
  buildSituationFrame,
  renderHandoffPromptContext,
  type S2ToolBackend,
} from "../../../../packages/cognition/src/index.ts";
import type {
  Bot,
  BotCapPreset,
  ExecutorAttemptStatus,
  FailoverCandidate,
  HandoffBundleV1,
  Space,
  SpendRecord,
  TurnWeight,
} from "../../../../packages/contracts/src/index.ts";
import type { CapToken, Right } from "../../../../packages/kernel/src/index.ts";
import {
  createEphemeralWorktree,
  createIsolatedTempDir,
  evaluateSafeCheckpointFailover,
  isNativeWorktreeWriteAuthorized,
  resolveAllowedFallbackProviders,
  sanitizeExternalExecutorStepRequest,
  startEphemeralMcpBridge,
  type ExecutorStepRequest,
  type ExecutorStepResult,
  type FailoverRebudgetDiagnostics,
} from "../../../../packages/ports/src/executor/index.ts";
import { buildNativeSessionHistoryWatermark } from "../../../../packages/ports/src/executor/s2-adapter-helpers.ts";
import {
  resolveContextWindow,
  resolveRunModelProfile,
  type ModelPort,
  type ModelStreamEvent,
  type ModelTurnResult,
  type OpenAiCompatibleConfig,
  type ToolSelectionResult,
} from "../../../../packages/ports/src/model/index.ts";
import { resolveTurnContextBudgets } from "../s2/turn-context-budget.ts";
import { buildRuntimeS2RunConfig, type RuntimeS2RunConfig } from "../s2/space-instructions.ts";
import { rebudgetFailoverStepRequest } from "./failover-rebudget.ts";
import { OutputRedactor, type PreSendSecretScanner } from "../../../../packages/secrets/src/index.ts";
import { resolveProviderApiKey } from "./tools.ts";
import {
  isBotCompartmentShredded,
  isCompartmentShreddedAnywhere,
  validateRunBasis,
  type RunBasisSnapshot,
} from "./basis.ts";
import { deriveActorId } from "../routes/helpers.ts";
import { inspectExecutorOutputPayload, resolveSensitiveWriteFirewall } from "../security/sensitive-write-guard.ts";
import {
  buildBrainSessionSlotKey,
  normalizeBrainExecutorHarness,
  type BrainExecutorHarness,
  type BrainExecutorSessionKey,
  type BrainExecutorSessionSlot,
} from "../stores/brain-executor-sessions.ts";
import type { ActiveWorkTouchedTarget } from "../s2/active-work-store.ts";
import type {
  DetachedAttemptEffectSummary,
  DetachedAttemptStopReason,
  ObservedAttemptAbortReason,
} from "../stores/attempts.ts";
import { publishDetachedRunSettlement } from "./detached-runs.ts";
import type { ActiveS2RunAbort, DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";

function mapAbortReasonToStopReason(reason: ObservedAttemptAbortReason | null): DetachedAttemptStopReason | null {
  if (reason === "user_stop") return "user_stop";
  if (reason === "authority_revoked") return "authority_revoked";
  if (reason === "shutdown") return "daemon_shutdown";
  if (reason === "signal_aborted") return "signal_aborted";
  return null;
}

function resolveObservedAbortReason(
  activeRun: ActiveS2RunAbort | undefined,
  signal: AbortSignal | undefined,
  err: unknown,
): ObservedAttemptAbortReason | null {
  if (activeRun?.abortReason) return activeRun.abortReason;
  const reason = signal?.reason;
  const reasonMsg = reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "";
  if (signal?.aborted) {
    if (/^DaemonShuttingDown\b/.test(reasonMsg)) return "shutdown";
    if (/\bGrantRevoked\b|workspace_grant_invalid:/i.test(reasonMsg)) return "authority_revoked";
    return "signal_aborted";
  }
  const errMsg = err instanceof Error ? err.message : String(err ?? "");
  if (/\bGrantRevoked\b|workspace_grant_invalid:/i.test(errMsg)) return "authority_revoked";
  const isAbortErr =
    (err instanceof Error &&
      (err.name === "AbortError" ||
        /^(?:S2Aborted|ExecutorAborted|StoppedByUser|DaemonShuttingDown|GrantRevoked)\b/.test(err.message))) ||
    /\bS2 execution aborted\b/i.test(errMsg);
  if (!isAbortErr) return null;
  if (/^DaemonShuttingDown\b/.test(errMsg)) return "shutdown";
  return "signal_aborted";
}

function redactFallbackError(err: unknown, fallbackKeyRedactor: OutputRedactor | null): unknown {
  if (!fallbackKeyRedactor) return err;
  if (err instanceof Error) {
    const safeMsg = fallbackKeyRedactor.redactText(err.message);
    if (safeMsg !== err.message) {
      const redactedErr = new Error(safeMsg);
      redactedErr.name = err.name;
      return redactedErr;
    }
    return err;
  }
  return new Error(fallbackKeyRedactor.redactText(String(err ?? "")));
}

export const EXTERNAL_CLI_HARNESSES = new Set(["codex", "claude", "claude_cli", "pi", "acp", "antigravity"]);

function resolveBrainSlotHarness(harness: string): BrainExecutorHarness | null {
  if (!EXTERNAL_CLI_HARNESSES.has(harness)) return null;
  try {
    return normalizeBrainExecutorHarness(harness);
  } catch {
    return null;
  }
}

export type UnifiedExecutionBasis =
  | { kind: "space"; basis: RunBasisSnapshot }
  | {
      kind: "bot_direct";
      botId: string;
      botCompartmentId: string;
      capturedEpoch: number;
      assembledCompartmentIds: readonly string[];
    };

/** Unified Space + Bot Home execution basis validator (`Plan §4.1`). */
export function validateExecutionBasis(
  deps: RouteSafeDaemonDeps,
  target: UnifiedExecutionBasis,
): { ok: true } | { ok: false; status: 409 | 410; reason: string; compartmentShredded: boolean } {
  if (target.kind === "space") {
    const check = validateRunBasis(deps, target.basis);
    return check.ok
      ? { ok: true }
      : { ok: false, status: check.compartmentShredded ? 410 : 409, reason: check.reason, compartmentShredded: check.compartmentShredded };
  }
  const currentBot = deps.store.bots.getBot(target.botId);
  if (!currentBot || isBotCompartmentShredded(deps, currentBot)) {
    return { ok: false, status: 410, reason: "compartment_shredded", compartmentShredded: true };
  }
  for (const cmpId of target.assembledCompartmentIds) {
    if (isCompartmentShreddedAnywhere(deps, cmpId)) {
      return { ok: false, status: 410, reason: "compartment_shredded", compartmentShredded: true };
    }
  }
  if (currentBot.lifecycleState === "archived") {
    return { ok: false, status: 409, reason: "bot_archived", compartmentShredded: false };
  }
  if (deps.kernel.getAuthorityEpoch() !== target.capturedEpoch) {
    return { ok: false, status: 409, reason: "authority_epoch_advanced", compartmentShredded: false };
  }
  return { ok: true };
}

const DEFAULT_PROVIDER_ORIGINS: Readonly<Record<string, ReadonlyArray<{ hostname: string; port: number }>>> = {
  openai: [{ hostname: "api.openai.com", port: 443 }],
  anthropic: [{ hostname: "api.anthropic.com", port: 443 }],
  google: [{ hostname: "generativelanguage.googleapis.com", port: 443 }],
  openrouter: [{ hostname: "openrouter.ai", port: 443 }],
  deepseek: [{ hostname: "api.deepseek.com", port: 443 }],
  xai: [{ hostname: "api.x.ai", port: 443 }],
  mistral: [{ hostname: "api.mistral.ai", port: 443 }],
};

export function resolveProviderEgressOrigins(
  deps: RouteSafeDaemonDeps,
  provider: string,
): { allowedOrigins: Array<{ hostname: string; port: number }>; localGatewayOrigins: string[] } {
  const allowedOrigins: Array<{ hostname: string; port: number }> = [...(DEFAULT_PROVIDER_ORIGINS[provider.toLowerCase()] ?? [])];
  const localGatewayOrigins: string[] = [];
  try {
    const settings = deps.getRuntimeModelSettings();
    const daemonPort = deps.getDaemonPort();
    for (const gw of settings.customGateways) {
      if (!gw.enabled || gw.providerId.toLowerCase() !== provider.toLowerCase()) continue;
      const u = new URL(gw.baseUrl);
      const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
      const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
      const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
      if (isLoopback && port === daemonPort) continue;
      if (!allowedOrigins.some((o) => o.hostname === host && o.port === port)) {
        allowedOrigins.push({ hostname: host, port });
      }
      if (isLoopback && !localGatewayOrigins.includes(u.origin)) {
        localGatewayOrigins.push(u.origin);
      }
    }
  } catch {
    // ignore malformed gateway settings
  }
  return { allowedOrigins, localGatewayOrigins };
}

export function resolveCustomGatewayForProvider(
  deps: RouteSafeDaemonDeps,
  provider: string,
): OpenAiCompatibleConfig | undefined {
  try {
    const settings = deps.getRuntimeModelSettings();
    const gw = settings.customGateways.find(
      (g) => g.enabled && g.providerId.toLowerCase() === provider.toLowerCase(),
    );
    if (!gw) return undefined;
    return {
      providerId: gw.providerId,
      name: gw.label,
      baseUrl: gw.baseUrl,
      apiFormat: gw.apiFormat,
      models: gw.models,
      isolateAuth: true,
      allowKeyless: gw.secretName === null,
    };
  } catch {
    return undefined;
  }
}

export function synthesizeModelTurnResultFromExecutor(params: {
  res: ExecutorStepResult;
  spaceId: string | null;
  taskId?: string;
  turnWeight: TurnWeight;
  toolSelection: ToolSelectionResult;
  nowMs: number;
  modelPort?: Pick<ModelPort, "resolveModelProfile">;
  s2ContextWindowOverride?: number;
  s2Policy?: ExecutorStepRequest["s2Policy"];
}): ModelTurnResult {
  const { res } = params;
  const totalTokens =
    res.usage.inputTokens + res.usage.outputTokens + (res.usage.cacheReadTokens ?? 0) + (res.usage.cacheWriteTokens ?? 0);
  const inputTotal = res.usage.inputTokens + (res.usage.cacheReadTokens ?? 0);
  const cachedRatio = inputTotal > 0 ? (res.usage.cacheReadTokens ?? 0) / inputTotal : 0;
  const resolvedCandidateContext = params.modelPort
    ? resolveRunModelProfile(params.modelPort.resolveModelProfile(res.provider, res.modelId), {
        requestCap: params.s2ContextWindowOverride, softRatio: params.s2Policy?.compaction.softCompactionRatio,
      })
    : resolveContextWindow({ provider: res.provider, modelId: res.modelId });
  const pricingStatus = resolvedCandidateContext.pricing?.status ?? "unknown";
  const spendRecord: SpendRecord = {
    id: `spd_exec_${crypto.randomBytes(8).toString("hex")}`,
    spaceId: params.spaceId,
    taskId: params.taskId,
    ...(res.usageOrigin ? { usageOrigin: res.usageOrigin } : {}),
    pricingStatus,
    provider: res.provider,
    model: res.modelId,
    inputTokens: res.usage.inputTokens,
    outputTokens: res.usage.outputTokens,
    cacheReadTokens: res.usage.cacheReadTokens ?? 0,
    cacheWriteTokens: res.usage.cacheWriteTokens ?? 0,
    costUsd: res.usage.costUsd,
    cachedRatio,
    turnWeight: params.turnWeight,
    recordedAtMs: params.nowMs,
  };
  const costKnown =
    res.usageOrigin !== "unavailable" && (pricingStatus === "known" || res.usage.costUsd > 0);
  return {
    provider: res.provider,
    modelId: res.modelId,
    text: res.text,
    thinking: "",
    toolCalls: [],
    stopReason: "stop",
    turnWeight: params.turnWeight,
    mountedToolNames: params.toolSelection.tools.map((t) => t.name),
    estimatedToolSchemaTokens: params.toolSelection.estimatedTokens,
    contextWindow: resolvedCandidateContext,
    usage: {
      inputTokens: res.usage.inputTokens,
      outputTokens: res.usage.outputTokens,
      cacheReadTokens: res.usage.cacheReadTokens ?? 0,
      cacheWriteTokens: res.usage.cacheWriteTokens ?? 0,
      totalTokens,
      cachedRatio,
      costUsd: res.usage.costUsd,
      ...(res.usageOrigin ? { usageOrigin: res.usageOrigin } : {}),
      pricingStatus,
      costKnown,
    },
    spendRecord,
    latencyMs: res.usage.durationMs ?? 0,
  };
}

export interface SafeFailoverRunParams {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  space: Space | null;
  bot: Bot | null;
  compartmentId: string;
  sourceCompartmentIds: readonly string[];
  primary: FailoverCandidate;
  fallbackCandidates?: readonly FailoverCandidate[];
  baseStepReq: ExecutorStepRequest;
  s2Backend?: S2ToolBackend;
  s2Cap?: CapToken;
  effectiveCap: BotCapPreset;
  turnWeight: TurnWeight;
  toolSelection: ToolSelectionResult;
  turnProfile?: string | null;
  turnTargetRef?: string | null;
  currentS2RunConfig?: RuntimeS2RunConfig;
  rebuildCandidateTurnTools?: (
    candidateConfig: RuntimeS2RunConfig,
    candidateHarness: string,
  ) => {
    turnTools: ExecutorStepRequest["turnTools"];
    toolSelection: ToolSelectionResult;
    allowedTools: string[];
    authorizedTools: string[];
    initialMountedTools: string[];
  };
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
  validateRunBasis: () => { ok: true } | { ok: false; reason: string };
  setMutationHook?: (hook: ((effectRef: string) => void) | null) => void;
  onModelStreamEvent?: (ev: ModelStreamEvent) => void;
  onStreamReady?: () => void;
  /** Optional A3-2a-1 accepted attempt ID reused on primary attempt `idx === 0` (zero duplicate row). */
  initialAttemptId?: string;
  /** When `true`, leaves `completed` settlement to the caller's detached commit chain (`B4`). */
  deferCompletedSettlement?: boolean;
  turnId?: string;
  onBeforeDispatchedEffect?: (effectId: string) => void;
  onBeforeProviderDispatch?: () => void;
  getEffectSummary?: () => DetachedAttemptEffectSummary;
}

export interface SafeFailoverRunResult {
  stepResult: ExecutorStepResult;
  modelTurnResult: ModelTurnResult;
  executedHarness: string;
  handoffIds: string[];
  attemptId: string;
  failoverRebudget?: FailoverRebudgetDiagnostics;
  effectiveS2RunConfig?: RuntimeS2RunConfig;
}

/**
 * Runs primary executor attempt with full Wave E2 OS confinement (Unix-socket MCP bridge +
 * `ExecutorIsolationLauncher` + optional human-consented disposable worktree diff-to-Saga)
 * and deterministic safe-checkpoint failover (`Plan §4.1–§4.3`).
 */
export async function executeStepWithSafeFailover(params: SafeFailoverRunParams): Promise<SafeFailoverRunResult> {
  const { deps, auth, space, bot, compartmentId, effectiveCap } = params;
  const candidates: FailoverCandidate[] = [params.primary, ...(params.fallbackCandidates ?? [])];
  const allowedProviders = resolveAllowedFallbackProviders({
    spaceId: space?.id ?? null,
    botId: bot?.id ?? null,
    currentProvider: params.primary.provider,
    spaceCapabilities: space?.capabilities,
    attenuatedBotCap: effectiveCap,
  });

  const runPromptBundle = params.baseStepReq.s2PromptBundle ?? deps.s2AssetRegistry?.getSnapshot().prompts;
  let currentDynamicContext = params.baseStepReq.dynamicContext;
  const handoffIds: string[] = [];

  for (let idx = 0; idx < candidates.length; idx++) {
    const cand = candidates[idx]!;
    if (idx > 0 && params.baseStepReq.signal?.aborted) {
      throw new Error("ExecutorAborted: run aborted before failover attempt");
    }
    const basisCheck = params.validateRunBasis();
    if (!basisCheck.ok) {
      throw new Error(`StaleRunBasis: ${basisCheck.reason}`);
    }
    const isExternal = EXTERNAL_CLI_HARNESSES.has(cand.harness);
    if (isExternal && deps.disableExternalHarnesses) {
      throw new Error(`ExternalHarnessDisabled: harness '${cand.harness}' is disabled`);
    }
    const lookupHarness = cand.harness === "claude_cli" ? "claude" : cand.harness;
    const adapter = deps.executorRegistry.getExact(lookupHarness) ?? deps.executorRegistry.resolve(lookupHarness);
    if (!adapter) {
      throw new Error(`ExecutorNotRegistered: '${cand.harness}'`);
    }

    const sameProviderAsPrimary = cand.provider.toLowerCase() === params.primary.provider.toLowerCase();
    const attemptApiKey = sameProviderAsPrimary
      ? params.baseStepReq.apiKey
      : await resolveProviderApiKey(deps, cand.provider, space?.id ?? null, auth);
    let fallbackKeyRedactor: OutputRedactor | null = null;
    if (!sameProviderAsPrimary && attemptApiKey && attemptApiKey.length >= 4) {
      fallbackKeyRedactor = new OutputRedactor();
      fallbackKeyRedactor.register("fallback_provider_api_key", attemptApiKey);
    }
    const attemptRedactor = (() => {
      if (!fallbackKeyRedactor) return params.redactor;
      const merged = params.redactor ? params.redactor.clone() : new OutputRedactor();
      if (attemptApiKey) merged.register("fallback_provider_api_key", attemptApiKey);
      return merged;
    })();

    const reuseAcceptedAttempt = Boolean(
      idx === 0 && params.initialAttemptId && deps.store.attempts.hasDetachedSchema(),
    );
    const attempt = reuseAcceptedAttempt
      ? deps.store.attempts.prepareAcceptedAttemptForExecution({
          attemptId: params.initialAttemptId!,
          runId: params.baseStepReq.runId,
          spaceId: space?.id ?? null,
          botId: bot?.id ?? null,
          extraSourceCompartmentIds: params.sourceCompartmentIds,
        })
      : deps.store.attempts.createAttempt({
          runId: params.baseStepReq.runId,
          spaceId: space?.id ?? null,
          botId: bot?.id ?? null,
          sourceCompartmentIds: params.sourceCompartmentIds,
        });
    deps.store.attempts.bindSignalAttempt(params.baseStepReq.signal, attempt.attemptId);
    const runOwnerActorId =
      deps.activeS2RunAborts.get(params.baseStepReq.runId)?.ownerActorId ?? deriveActorId(auth);
    deps.store.attempts.recordRunRuntimeMeta({
      spaceId: space?.id ?? null,
      runId: params.baseStepReq.runId,
      botId: bot?.id ?? null,
      ownerActorId: runOwnerActorId,
    });
    const dispatchedEffectIds: string[] = [...attempt.dispatchedEffectIds];
    const recordDispatched = (effectId: string) => {
      if (!dispatchedEffectIds.includes(effectId)) dispatchedEffectIds.push(effectId);
      deps.store.attempts.recordDispatchedEffect(attempt.attemptId, effectId);
      params.onBeforeDispatchedEffect?.(effectId);
    };
    let stepDispatched = false;
    let anyUsageObserved = false;
    let unsettledDispatchPending = false;
    const markProviderDispatch = () => {
      stepDispatched = true;
      unsettledDispatchPending = true;
      if (reuseAcceptedAttempt) {
        try { deps.store.attempts.markAttemptCostDispatchStarted(attempt.attemptId); } catch { /* ignore */ }
      }
      params.onBeforeProviderDispatch?.();
    };

    let sockDir: { dir: string; cleanup: () => void } | null = null;
    let bridgeHandle: Awaited<ReturnType<typeof startEphemeralMcpBridge>> | null = null;
    let worktreeHandle: ReturnType<typeof createEphemeralWorktree> | null = null;
    const brainHarness = resolveBrainSlotHarness(cand.harness);
    const isBrainSlotHarness =
      brainHarness !== null &&
      space !== null &&
      Boolean(deps.brainExecutorSessions) &&
      typeof params.baseStepReq.conversationId === "string" &&
      params.baseStepReq.conversationId.length > 0;
    const brainActorScope = bot ? `bot:${bot.id}` : auth.isHuman ? "silan:brain" : `agent:${auth.principal?.trim() || "unknown"}`;
    const brainSessionKey: BrainExecutorSessionKey | null = isBrainSlotHarness
      ? {
          spaceId: space!.id,
          conversationId: params.baseStepReq.conversationId!,
          harness: brainHarness!,
          actorScope: brainActorScope,
        }
      : null;
    const brainSessionCompartmentId = bot ? bot.compartmentId : (space?.compartmentId ?? compartmentId);
    let brainSlotKey: string | undefined;
    let existingBrainSlot: BrainExecutorSessionSlot | null = null;

    try {
      if (params.baseStepReq.signal?.aborted) {
        throw new Error("ExecutorAborted: run aborted before execution");
      }
      if (brainSessionKey && deps.brainExecutorSessions) {
        brainSlotKey = buildBrainSessionSlotKey(brainSessionKey);
        existingBrainSlot = deps.brainExecutorSessions.getSessionSlot(brainSessionKey);
        if (existingBrainSlot) {
          try {
            deps.brainExecutorSessions.markSlotStatus({
              ...brainSessionKey,
              status: "running",
              runId: params.baseStepReq.runId,
            });
          } catch { /* tolerate concurrent slot state */ }
        }
      }
      params.setMutationHook?.(recordDispatched);
      const failoverModelChanged =
        idx > 0 &&
        (cand.provider.trim().toLowerCase() !== params.primary.provider.trim().toLowerCase() ||
          cand.modelId.trim().toLowerCase() !== params.primary.modelId.trim().toLowerCase());
      const failoverHarnessChanged = idx > 0 && cand.harness !== params.primary.harness;
      const candidateS2Config =
        failoverModelChanged && space && deps.seamsStore
          ? buildRuntimeS2RunConfig({
              registry: deps.s2AssetRegistry,
              dataDir: deps.dataDir,
              space,
              botId: bot?.id ?? null,
              seamsStore: deps.seamsStore,
              turnProfile: params.turnProfile,
              turnTargetRef: params.turnTargetRef ?? null,
              provider: cand.provider,
              modelId: cand.modelId,
              redactor: attemptRedactor,
              scanner: params.scanner,
            })
          : null;
      const configForTools = candidateS2Config ?? (failoverHarnessChanged ? params.currentS2RunConfig ?? null : null);
      const rebuiltCandidateTools =
        idx > 0 && configForTools && params.rebuildCandidateTurnTools
          ? params.rebuildCandidateTurnTools(configForTools, cand.harness)
          : null;
      const effectiveToolSelection = rebuiltCandidateTools?.toolSelection ?? params.toolSelection;
      const effectivePromptBundle = candidateS2Config ? candidateS2Config.promptBundle : runPromptBundle;
      const effectivePolicy = candidateS2Config ? candidateS2Config.policy : params.baseStepReq.s2Policy;

      if (isExternal && params.s2Backend && params.s2Cap) {
        const activeAuthorizedTools = rebuiltCandidateTools
          ? rebuiltCandidateTools.authorizedTools
          : params.baseStepReq.authorizedTools;
        const activeAllowedTools = rebuiltCandidateTools
          ? rebuiltCandidateTools.allowedTools
          : params.baseStepReq.allowedTools;
        sockDir = createIsolatedTempDir("silan-step-mcp-");
        bridgeHandle = await startEphemeralMcpBridge({
          socketDir: sockDir.dir,
          spaceId: space?.id ?? null,
          backend: params.s2Backend,
          cap: params.s2Cap,
          allowedRights: effectiveCap.allowedRights as Right[],
          allowFileWrite: effectiveCap.allowFileWrite && space !== null,
          allowedToolNames:
            activeAuthorizedTools !== undefined
              ? activeAuthorizedTools
              : activeAllowedTools.length > 0
                ? activeAllowedTools
                : undefined,
          promptBundle: effectivePromptBundle,
          kernel: deps.kernel,
          validateRunBasis: params.validateRunBasis,
          redactor: attemptRedactor,
          outboundRedactor: deps.redactor,
          signal: params.baseStepReq.signal,
          onDispatchedEffect: recordDispatched,
        });
      }
      const wtConfig = space?.capabilities?.worktreeIsolation;
      if (
        isExternal &&
        space &&
        space.mountedFolders.length > 0 &&
        wtConfig &&
        isNativeWorktreeWriteAuthorized(wtConfig, effectiveCap)
      ) {
        worktreeHandle = createEphemeralWorktree({
          mountedFolder: space.mountedFolders[0]!,
          config: wtConfig,
          capCeiling: effectiveCap,
        });
      }

      const egress = isExternal ? resolveProviderEgressOrigins(deps, cand.provider) : null;
      const customGateway = isExternal ? resolveCustomGatewayForProvider(deps, cand.provider) : undefined;
      const resolvedActiveWorkBlock =
        params.baseStepReq.activeWorkContextBlock ??
        (space && deps.activeWorkStore && params.baseStepReq.conversationId
          ? deps.activeWorkStore.formatActiveWorkTailBlock(space.id, params.baseStepReq.conversationId) || undefined
          : undefined);
      const effectiveDynamicContext =
        !isExternal &&
        resolvedActiveWorkBlock &&
        !currentDynamicContext.includes(resolvedActiveWorkBlock)
          ? [currentDynamicContext, resolvedActiveWorkBlock].filter(Boolean).join("\n\n")
          : currentDynamicContext;
      const candidateBudgets = resolveTurnContextBudgets({
        modelPort: deps.modelPort,
        provider: cand.provider,
        modelId: cand.modelId,
        requestedContextWindowTokens: params.baseStepReq.s2ContextWindowOverride,
        policy: effectivePolicy,
      });
      const candidateStepBase: ExecutorStepRequest =
        idx > 0 && (candidateS2Config || rebuiltCandidateTools)
          ? {
              ...params.baseStepReq,
              ...(candidateS2Config
                ? {
                    staticSystemPrefix: candidateS2Config.promptBundle.systemPreamble || params.baseStepReq.staticSystemPrefix,
                    s2PromptBundle: candidateS2Config.promptBundle,
                    s2PromptBundleHash: candidateS2Config.promptBundleHash,
                    s2Policy: candidateS2Config.policy,
                    s2PolicyHash: candidateS2Config.policyHash,
                    s2SpaceInstructions: candidateS2Config.spaceInstructions,
                    s2WorkspaceSummary: candidateS2Config.workspaceSummary,
                  }
                : {}),
              ...(rebuiltCandidateTools
                ? {
                    turnTools: rebuiltCandidateTools.turnTools,
                    allowedTools: rebuiltCandidateTools.allowedTools,
                    authorizedTools: rebuiltCandidateTools.authorizedTools,
                    initialMountedTools: rebuiltCandidateTools.initialMountedTools,
                  }
                : {}),
            }
          : params.baseStepReq;
      const failoverRebudgeted =
        idx > 0
          ? rebudgetFailoverStepRequest({
              modelPort: deps.modelPort,
              primary: params.primary,
              candidate: cand,
              baseStepReq: candidateStepBase,
              effectiveDynamicContext,
              toolSelection: effectiveToolSelection,
              candidateBudgets,
            })
          : null;
      const stepReq: ExecutorStepRequest = {
        ...candidateStepBase,
        s2ContextWindowOverride: candidateBudgets.requestCapApplied ? candidateBudgets.hardContextWindow : undefined,
        ...(failoverRebudgeted
          ? {
              history: failoverRebudgeted.history,
              s2FailoverRebudgetDiagnostics: failoverRebudgeted.diagnostics,
            }
          : {}),
        ...(resolvedActiveWorkBlock ? { activeWorkContextBlock: resolvedActiveWorkBlock } : {}),
        provider: cand.provider,
        modelId: cand.modelId,
        dynamicContext: failoverRebudgeted ? failoverRebudgeted.dynamicContext : effectiveDynamicContext,
        apiKey: attemptApiKey,
        redactor: attemptRedactor,
        ...(brainSlotKey
          ? {
              nativeSessionCompartmentId: brainSessionCompartmentId,
              nativeSessionSlotKey: brainSlotKey,
              resumeSessionId: params.baseStepReq.resumeSessionId ?? existingBrainSlot?.nativeSessionId,
            }
          : {}),
        onDispatchedEffect: recordDispatched,
        ...(params.turnId ? { turnId: params.turnId } : {}),
        ...(reuseAcceptedAttempt || params.onBeforeProviderDispatch
          ? { onBeforeProviderDispatch: markProviderDispatch }
          : {}),
        onUsageObserved: (usage) => {
          anyUsageObserved = true;
          unsettledDispatchPending = usage.usageOrigin === "unavailable";
          params.baseStepReq.onUsageObserved?.(usage);
          if (reuseAcceptedAttempt) {
            try { deps.store.attempts.recordAttemptStepCostSettled(attempt.attemptId, usage.usageOrigin); } catch { /* ignore */ }
          }
        },
        ...(isExternal
          ? {
              isolationLauncher: deps.executorIsolationLauncher,
              mcpBridge: bridgeHandle ? { socketPath: bridgeHandle.socketPath, token: bridgeHandle.token } : undefined,
              worktreeDir: worktreeHandle?.worktreeDir,
              allowedEgressOrigins: egress?.allowedOrigins,
              allowLocalGatewayOrigins: egress?.localGatewayOrigins,
              ...(customGateway ? { customGateway } : {}),
              isolatedExecution: true,
              onDispatchedEffect: recordDispatched,
              onEvent: (ev) => {
                params.baseStepReq.onEvent?.(ev);
                if (ev.type === "delta") params.onModelStreamEvent?.({ type: "text_delta", delta: ev.text });
                else if (ev.type === "thinking") params.onModelStreamEvent?.({ type: "thinking_delta", delta: ev.text });
              },
            }
          : {}),
        onModelStreamEvent: params.onModelStreamEvent,
        onStreamReady: params.onStreamReady,
      };

      if (isExternal) params.onStreamReady?.();
      const dispatchedStepReq = isExternal
        ? sanitizeExternalExecutorStepRequest(stepReq, params.scanner, attemptRedactor)
        : stepReq;
      const stepRes = await adapter.executeStep(dispatchedStepReq);
      if (bridgeHandle) {
        const obs = bridgeHandle.getObservedEffects();
        if (obs.batchIds.length > 0) {
          stepRes.batchIds = [...new Set([...(stepRes.batchIds ?? []), ...obs.batchIds])];
        }
        if (!stepRes.suspendedFiberId && obs.suspendedFiberIds.length > 0) {
          stepRes.suspendedFiberId = obs.suspendedFiberIds[obs.suspendedFiberIds.length - 1];
        }
      }
      if (fallbackKeyRedactor) {
        stepRes.text = fallbackKeyRedactor.redactText(stepRes.text);
        if (stepRes.modelTurnResult) {
          stepRes.modelTurnResult = {
            ...stepRes.modelTurnResult,
            text: fallbackKeyRedactor.redactText(stepRes.modelTurnResult.text),
            thinking: fallbackKeyRedactor.redactText(stepRes.modelTurnResult.thinking),
          };
        }
      }
      if (brainSessionKey && brainSlotKey && deps.brainExecutorSessions && params.validateRunBasis().ok) {
        const resolvedNativeId =
          (typeof stepRes.sessionId === "string" && stepRes.sessionId.trim().length > 0 ? stepRes.sessionId.trim() : null) ??
          existingBrainSlot?.nativeSessionId ??
          `sess_${params.baseStepReq.runId}`;
        const historyWatermark = buildNativeSessionHistoryWatermark({
          history: params.baseStepReq.history,
          prompt: params.baseStepReq.prompt,
          assistantReply: stepRes.text,
          nowMs: deps.nowMs(),
        });
        try {
          deps.brainExecutorSessions.upsertSessionSlot({
            ...brainSessionKey,
            compartmentId: brainSessionCompartmentId,
            nativeSessionId: resolvedNativeId,
            slotKey: brainSlotKey,
            runId: params.baseStepReq.runId,
            status: "settled",
            historyWatermark,
          });
        } catch { /* best-effort session slot persistence */ }
      }
      if (stepRes.text) {
        const outFw = resolveSensitiveWriteFirewall(deps, auth, space);
        const outGuard = inspectExecutorOutputPayload({ firewall: outFw, scanner: params.scanner, texts: [stepRes.text] });
        if (outGuard.action !== "allow") {
          stepRes.text = outGuard.scrubbedText;
          if (stepRes.modelTurnResult) {
            stepRes.modelTurnResult = { ...stepRes.modelTurnResult, text: outGuard.scrubbedText };
          }
          try {
            deps.store.emitEvent({
              type: "secret.scan_blocked",
              spaceId: space?.id ?? null,
              authorityEpoch: deps.kernel.getAuthorityEpoch(),
              payload: {
                source: "executor_output",
                harness: cand.harness,
                findingCount: outGuard.findings.length,
                kinds: outGuard.findings.map((f) => f.kind),
              },
            });
          } catch { /* best-effort audit */ }
        }
      }

      if (worktreeHandle && params.s2Backend && params.s2Cap && space) {
        if (params.baseStepReq.signal?.aborted) {
          throw new Error("ExecutorAborted: run aborted before worktree commit");
        }
        const fw = deps.getLeakFirewallForSpace(space.id);
        const collected = worktreeHandle.collectFilePatches({ leakFirewall: fw });
        if (collected.patches.length > 0) {
          recordDispatched(`worktree_commit:${attempt.attemptId}`);
          const batchRes = await params.s2Backend.filesPatchBatch(
            { summary: `Confined CLI worktree changes (${cand.harness})`, files: collected.patches, notes: [] },
            { signal: params.baseStepReq.signal, stepIndex: 1, callId: `wt_${attempt.attemptId}`, cap: params.s2Cap },
          );
          recordDispatched(batchRes.batchId);
          stepRes.batchIds = [...(stepRes.batchIds ?? []), batchRes.batchId];
          if (batchRes.fiberId) stepRes.suspendedFiberId = batchRes.fiberId;
        }
      }

      if (
        space &&
        deps.activeWorkStore &&
        params.baseStepReq.conversationId &&
        (brainHarness === "claude_cli" || brainHarness === "acp" || brainHarness === "antigravity") &&
        params.validateRunBasis().ok
      ) {
        try {
          const awFw = resolveSensitiveWriteFirewall(deps, auth, space);
          const goalCand = attemptRedactor ? attemptRedactor.redactText(params.baseStepReq.prompt) : params.baseStepReq.prompt;
          const goalCheck = inspectExecutorOutputPayload({ firewall: awFw, scanner: params.scanner, texts: [goalCand] });
          const safeGoal = (goalCheck.action !== "allow" ? goalCheck.scrubbedText : goalCand).slice(0, 1000);
          const addTouchedTargets: ActiveWorkTouchedTarget[] = (stepRes.batchIds ?? []).map((bid) => ({
            kind: "artifact",
            ref: `batch:${bid}`,
          }));
          deps.activeWorkStore.mergeActiveWorkDelta({
            spaceId: space.id,
            conversationId: params.baseStepReq.conversationId,
            compartmentId: space.compartmentId,
            ...(safeGoal.trim().length > 0 ? { currentGoal: safeGoal } : {}),
            ...(addTouchedTargets.length > 0 ? { addTouchedTargets } : {}),
            lastExecutor: brainHarness,
          });
        } catch { /* best-effort active-work persistence */ }
      }

      if (!params.deferCompletedSettlement) {
        const settledCompleted = deps.store.attempts.settleAttempt(attempt.attemptId, "completed");
        if (settledCompleted) {
          deps.store.attempts.recordRunRuntimeMeta(
            {
              spaceId: space?.id ?? null,
              runId: params.baseStepReq.runId,
              botId: bot?.id ?? null,
              ownerActorId: deps.activeS2RunAborts.get(params.baseStepReq.runId)?.ownerActorId ?? runOwnerActorId,
            },
            { clearAbortReason: true },
          );
        }
      }
      const modelTurnResult =
        stepRes.modelTurnResult ??
        synthesizeModelTurnResultFromExecutor({
          res: stepRes,
          spaceId: space?.id ?? null,
          taskId: params.baseStepReq.taskId,
          turnWeight: params.turnWeight,
          toolSelection: effectiveToolSelection,
          nowMs: deps.nowMs(),
          modelPort: deps.modelPort,
          s2ContextWindowOverride: stepReq.s2ContextWindowOverride,
          s2Policy: effectivePolicy,
        });

      if (!adapter.recordsSpendDirectly && stepRes.usage.costUsd > 0) {
        try {
          deps.store.recordSpend(modelTurnResult.spendRecord, deps.kernel.getAuthorityEpoch(), { enforceBudget: false });
        } catch { /* best effort spend telemetry */ }
      }

      if (isExternal && !stepRes.modelTurnResult) {
        params.onModelStreamEvent?.({ type: "done", result: modelTurnResult });
      }
      return {
        stepResult: stepRes,
        modelTurnResult,
        executedHarness: cand.harness,
        handoffIds,
        attemptId: attempt.attemptId,
        ...(failoverRebudgeted ? { failoverRebudget: failoverRebudgeted.diagnostics } : {}),
        ...(candidateS2Config ? { effectiveS2RunConfig: candidateS2Config } : {}),
      };
    } catch (err) {
      if (brainSessionKey && existingBrainSlot && deps.brainExecutorSessions) {
        try {
          deps.brainExecutorSessions.markSlotStatus({
            ...brainSessionKey,
            expectedRunId: params.baseStepReq.runId,
            status: "aborted",
          });
        } catch { /* ignore */ }
      }
      const errMsg = err instanceof Error ? err.message : String(err ?? "");
      const activeRun = deps.activeS2RunAborts.get(params.baseStepReq.runId);
      const isOutcomeUnknown = /OutcomeUnknown|failed_dirty/i.test(errMsg);
      const abortReason = resolveObservedAbortReason(activeRun, params.baseStepReq.signal, err);
      const isAborted = !isOutcomeUnknown && abortReason !== null;
      const isDirty = dispatchedEffectIds.length > 0 || isOutcomeUnknown;
      const attemptStatus: ExecutorAttemptStatus = isAborted
        ? "aborted"
        : isDirty
          ? "failed_dirty"
          : "failed_clean";
      try {
        if (reuseAcceptedAttempt) {
          if (stepDispatched && (!anyUsageObserved || unsettledDispatchPending)) {
            deps.store.attempts.latchAttemptCostUnsettled(attempt.attemptId);
          }
          const rawSummary = params.getEffectSummary?.();
          const terminalSummary = rawSummary
            ? {
                ...rawSummary,
                tools: rawSummary.tools.map((t) => (t.status === "running" ? { ...t, status: "error" as const } : t)),
              }
            : undefined;
          const settledErr = deps.store.attempts.settleDetachedAttempt(attempt.attemptId, {
            status: attemptStatus,
            stopReason: isAborted ? mapAbortReasonToStopReason(abortReason) : null,
            ...(terminalSummary ? { effectSummary: terminalSummary } : {}),
          });
          if (settledErr) publishDetachedRunSettlement(deps, { space, attemptId: attempt.attemptId });
        } else {
          deps.store.attempts.settleAttempt(attempt.attemptId, attemptStatus);
        }
        deps.store.attempts.recordRunRuntimeMeta({
          spaceId: space?.id ?? null,
          runId: params.baseStepReq.runId,
          botId: bot?.id ?? null,
          ownerActorId: activeRun?.ownerActorId ?? runOwnerActorId,
          ...(isAborted && abortReason ? { abortReason } : {}),
        });
      } catch {
        // Safe exit if DB already closed after bounded shutdown drain timeout
      }

      if (attemptStatus === "aborted") {
        throw redactFallbackError(err, fallbackKeyRedactor);
      }

      const nextCand = candidates[idx + 1] ?? null;
      const hasTargetAdapter = Boolean(
        nextCand && (deps.executorRegistry.getExact(nextCand.harness) ?? deps.executorRegistry.resolve(nextCand.harness)),
      );
      const decision = evaluateSafeCheckpointFailover({
        err,
        validateBasis: params.validateRunBasis,
        attemptStatus,
        dispatchedEffectIds,
        allowedProviders,
        nextCandidate: nextCand,
        hasTargetAdapter,
      });
      if (!decision.allowed || !nextCand || !decision.reason) {
        throw redactFallbackError(err, fallbackKeyRedactor);
      }

      const mandates = space ? deps.store.listMandates(space.id) : [];
      const deliberations = space ? deps.store.listDeliberations(space.id) : [];
      const synthesis = space ? deps.synthesisStore.getLatest(space.id) : null;
      const commitments = space ? deps.commitmentStore.listCommitments({ spaceId: space.id }) : [];
      const situationFrame = space
        ? buildSituationFrame({ spaceId: space.id, mandates, deliberations, commitments, nowMs: deps.nowMs() })
        : null;
      const mandateFingerprint = crypto
        .createHash("sha256")
        .update(JSON.stringify(mandates.filter((m) => m.status === "active").map((m) => [m.id, m.updatedAtMs])), "utf8")
        .digest("hex");

      const bundle: HandoffBundleV1 = buildHandoffBundleV1({
        runId: params.baseStepReq.runId,
        spaceId: space?.id ?? null,
        compartmentId,
        botId: bot?.id ?? null,
        sourceCompartmentIds: params.sourceCompartmentIds,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        mandateFingerprint,
        fromHarness: cand.harness,
        fromProvider: cand.provider,
        fromModelId: cand.modelId,
        toHarness: nextCand.harness,
        toProvider: nextCand.provider,
        toModelId: nextCand.modelId,
        failoverReason: decision.reason,
        synthesis,
        mandates,
        deliberations,
        situationFrame,
        recentToolSummaries: bridgeHandle?.getToolTranscripts() ?? [],
        committedEffectIds: [],
        nowMs: deps.nowMs(),
      });

      const rendered = renderHandoffPromptContext(bundle);
      const fw = space ? deps.getLeakFirewallForSpace(space.id) : deps.getLeakFirewallForAuth(auth);
      if (fw.inspect(rendered).action === "block") {
        throw new Error("SecretLeakBlocked: HandoffBundleV1 failed OutboundLeakFirewall inspection");
      }

      deps.envelopeStore.saveCompartmentArtifact(
        compartmentId,
        "handoffs",
        `handoff_${bundle.handoffId}`,
        bundle,
        deps.nowMs(),
      );
      deps.store.attempts.linkHandoffArtifact(attempt.attemptId, bundle.handoffId, bundle.sourceCompartmentIds);
      handoffIds.push(bundle.handoffId);

      deps.store.emitEvent({
        type: "executor.failover",
        spaceId: space?.id ?? null,
        entityId: bundle.handoffId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          runId: params.baseStepReq.runId,
          attemptId: attempt.attemptId,
          handoffId: bundle.handoffId,
          fromHarness: cand.harness,
          fromProvider: cand.provider,
          toHarness: nextCand.harness,
          toProvider: nextCand.provider,
          reason: decision.reason,
        },
      });

      currentDynamicContext = [currentDynamicContext, rendered].filter(Boolean).join("\n\n");
    } finally {
      params.setMutationHook?.(null);
      fallbackKeyRedactor?.clear();
      if (attemptRedactor && attemptRedactor !== params.redactor) attemptRedactor.clear();
      await bridgeHandle?.close().catch(() => {});
      sockDir?.cleanup();
      worktreeHandle?.cleanup();
    }
  }

  throw new Error("ExecutorFailoverExhausted");
}
