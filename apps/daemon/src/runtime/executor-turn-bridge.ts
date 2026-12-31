import crypto from "node:crypto";
import type { ImageContent } from "@earendil-works/pi-ai";
import {
  buildActiveWorkGoalWithDelivered, composeTurnUserPromptWithDelivered, filterS2ToolsForCapabilities,
  getS2ToolDescriptor, getS2ToolDescriptors, S2MessageQueue, S2_TOOL_DESCRIPTORS,
  type ComposedDeliveredUserMessage, type S2DeliveredQueuedMessage,
} from "../../../../packages/cognition/src/index.ts";
import {
  DEFAULT_BOT_CAP_PRESET, attenuateBotCapPreset, hasExplicitTurnSpendCap, normalizeBotHarness, S2_TOOL_NAMES,
  type Bot, type BotCapPreset, type FailoverCandidate, type S2PromptBundle, type Space, type SpaceBot,
  type ThinkingEffort, type TurnWeight,
} from "../../../../packages/contracts/src/index.ts";
import type { Right } from "../../../../packages/kernel/src/index.ts";
import type { MemoryAccessContext } from "../../../../packages/memory/src/index.ts";
import {
  redactOutboundWireText, type ExecutorEvent, type ExecutorPort, type ExecutorStepRequest, type ExecutorStepResult,
} from "../../../../packages/ports/src/executor/index.ts";
import {
  BudgetExceededError, classifyTurnWeight, estimateToolSchemaTokens, resolveModelProfile, resolveRunModelProfile,
  selectLightweightToolsWithActivation, selectTurnTools, UnverifiedModelPricingError, type ModelStreamEvent,
  type ModelStreamHandle, type ModelTurnMessage, type ModelTurnResult, type ResolvedContextWindow,
  type ToolSelectionResult, type TurnToolDefinition,
} from "../../../../packages/ports/src/model/index.ts";
import type { OutboundLeakFirewall, OutputRedactor, PreSendSecretScanner } from "../../../../packages/secrets/src/index.ts";
import {
  executeStepWithSafeFailover, EXTERNAL_CLI_HARNESSES, resolveProviderEgressOrigins, type SafeFailoverRunResult,
} from "./executor-failover-runner.ts";
import { publishDetachedRunSettlement } from "./detached-runs.ts";
import { buildExplicitDirectoryGrantGuidelines, buildRuntimeS2RunConfig, type RuntimeS2RunConfig } from "../s2/space-instructions.ts";
import type { ActiveWorkTouchedTarget } from "../s2/active-work-store.ts";
import { createS2ToolBackend, mintSpaceS2Cap, resolveSpaceOwnerGrantEligible, scopeAuthToSpace } from "../s2/tool-backend.ts";
import { buildOmittedHistoryContextBlock, type SelectedPriorHistoryWindow } from "../s2/prior-history.ts";
import { persistS2TurnOutcome, prepareS2TurnHydrationAndMcp } from "../s2/turn-persistence.ts";
import type { S2ResumeAttachmentSegmentRef } from "../s2/trajectory-store.ts";
import { inspectExecutorOutputPayload, inspectSensitiveWritePayload, resolveSensitiveWriteFirewall } from "../security/sensitive-write-guard.ts";
import { buildTurnRedactor, getCallerSpaceScanner, isConfiguredExternalHarnessRunnable, SILAN_TURN_TOOLS } from "./tools.ts";
import { filterToolsForBot, filterToolsForPreparedSpeaker, type PreparedSpaceTurnSpeaker } from "./bot-turn.ts";
import type { DetachedAttemptEffectSummary } from "../stores/attempts.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";

const S2_TOOL_NAME_SET = new Set<string>(S2_TOOL_NAMES);

/**
 * Composes a turn's initial redacted prompt with owner-verified, wire-redacted, and
 * sensitive-write-scrubbed `/steer` and `/follow-up` messages from S2 queue delivery,
 * plus a bounded `activeWorkGoal` that leads with the latest delivered intervention(s)
 * so long initial prompts never slice away corrections in `activeWorkStore.currentGoal`.
 */
export function composeSafeDeliveredTurnUserPrompt(params: {
  readonly initialPrompt: string;
  readonly deliveredMessages?: readonly S2DeliveredQueuedMessage[];
  readonly expectedActorId: string;
  readonly authorizedRedactor?: OutputRedactor;
  readonly outboundRedactor?: OutputRedactor;
  readonly firewall?: OutboundLeakFirewall | null;
  readonly scanner?: PreSendSecretScanner | null;
}): {
  readonly userPrompt: string;
  readonly deliveredMessages: readonly ComposedDeliveredUserMessage[];
  readonly activeWorkGoal: string;
} {
  const composed = composeTurnUserPromptWithDelivered({
    initialPrompt: params.initialPrompt,
    deliveredMessages: params.deliveredMessages,
    expectedActorId: params.expectedActorId,
    transformText: (text) => {
      const wireSafe = redactOutboundWireText(text, params.authorizedRedactor, params.outboundRedactor);
      if (!params.firewall && !params.scanner) return wireSafe;
      const guard = inspectSensitiveWritePayload({
        firewall: params.firewall,
        scanner: params.scanner,
        texts: [wireSafe],
        sourceKind: "memory",
      });
      return guard.clean ? wireSafe : guard.scrubbedText;
    },
  });
  return {
    ...composed,
    activeWorkGoal: buildActiveWorkGoalWithDelivered({
      initialPrompt: params.initialPrompt,
      deliveredMessages: composed.deliveredMessages,
    }),
  };
}

export type StandaloneHarnessResolution =
  | {
      ok: true;
      executedHarness: string;
      speakerHarness: string;
      isExternal: boolean;
    }
  | {
      ok: false;
      status: 501;
      error: string;
    };

/**
 * Wave E2 Standalone Routing Gate (`Plan §3.7` + `§4.3` + `Minor-2`):
 * 1. Explicit per-turn external harness (`body.harness` in `codex`/`claude`/`pi`/`acp`/`antigravity`):
 *    - If `disableExternalHarnesses === true` (zero-CLI benchmark mode): fail closed `501 ExternalHarnessDisabled`.
 *    - Otherwise route directly through Wave E2 `--unshare-all` OS confinement + Unix-socket MCP bridge!
 * 2. Stored Bot external `defaultHarness` / `harnessOverride` (`body.harness` omitted):
 *    - When `!disableExternalHarnesses` and the external executor is registered/available, execute via that
 *      external harness (`executedHarness === speakerHarness === lookupKey`) rather than silently downgrading to `"model"`.
 *    - Fall back to `"model"` (preserving `speakerHarness`) only when external harnesses are disabled or unavailable.
 * 3. Built-in `"s2"` / `"model"`: route directly to `S2ExecutorAdapter` / `ModelExecutorAdapter`.
 */
export function resolveStandaloneTurnHarness(params: {
  requestedHarness?: string;
  configuredHarness?: string;
  disableExternalHarnesses?: boolean;
  executorRegistry?: { getExact(harness: string): ExecutorPort | undefined };
  isConfiguredExternalAvailable?: boolean;
}): StandaloneHarnessResolution {
  if (params.requestedHarness !== undefined) {
    const norm = normalizeBotHarness(params.requestedHarness);
    if (norm === "s2" || norm === "model") {
      return { ok: true, executedHarness: norm, speakerHarness: norm, isExternal: false };
    }
    if (EXTERNAL_CLI_HARNESSES.has(norm)) {
      if (params.disableExternalHarnesses) {
        return {
          ok: false,
          status: 501,
          error: `ExternalHarnessDisabled: harness '${params.requestedHarness}' is disabled in zero-CLI mode`,
        };
      }
      const lookup = norm === "claude_cli" ? "claude" : norm;
      return { ok: true, executedHarness: lookup, speakerHarness: lookup, isExternal: true };
    }
    return {
      ok: false,
      status: 501,
      error: `ExternalHarnessUnsupported: unknown harness '${params.requestedHarness}'`,
    };
  }

  if (!params.configuredHarness) {
    return { ok: true, executedHarness: "s2", speakerHarness: "s2", isExternal: false };
  }
  const normCfg = normalizeBotHarness(params.configuredHarness);
  if (normCfg === "s2" || normCfg === "model") {
    return { ok: true, executedHarness: normCfg, speakerHarness: normCfg, isExternal: false };
  }
  const lookupKey = normCfg === "claude_cli" ? "claude" : normCfg;
  if (EXTERNAL_CLI_HARNESSES.has(lookupKey)) {
    const canRouteExternal =
      !params.disableExternalHarnesses &&
      params.isConfiguredExternalAvailable !== false &&
      (!params.executorRegistry || Boolean(params.executorRegistry.getExact(lookupKey)));
    if (canRouteExternal) {
      return { ok: true, executedHarness: lookupKey, speakerHarness: lookupKey, isExternal: true };
    }
    return { ok: true, executedHarness: "model", speakerHarness: params.configuredHarness, isExternal: false };
  }
  if (normCfg.length > 0) {
    return { ok: true, executedHarness: "model", speakerHarness: params.configuredHarness, isExternal: false };
  }
  return { ok: true, executedHarness: "s2", speakerHarness: "s2", isExternal: false };
}

export async function resolveConfiguredStandaloneTurnHarness(
  deps: RouteSafeDaemonDeps,
  params: { readonly requestedHarness?: string; readonly configuredHarness?: string; readonly provider?: string; readonly apiKey?: string },
): Promise<StandaloneHarnessResolution> {
  if (params.requestedHarness !== undefined || !params.configuredHarness) {
    return resolveStandaloneTurnHarness({ ...params, disableExternalHarnesses: deps.disableExternalHarnesses });
  }
  const normCfg = normalizeBotHarness(params.configuredHarness);
  const lookupKey = normCfg === "claude_cli" ? "claude" : normCfg;
  if (!EXTERNAL_CLI_HARNESSES.has(lookupKey)) {
    return resolveStandaloneTurnHarness({ configuredHarness: params.configuredHarness, disableExternalHarnesses: deps.disableExternalHarnesses });
  }
  const egress = params.provider ? resolveProviderEgressOrigins(deps, params.provider) : { allowedOrigins: [], localGatewayOrigins: [] };
  const isConfiguredExternalAvailable = await isConfiguredExternalHarnessRunnable(deps, {
    lookupHarness: lookupKey, provider: params.provider, apiKey: params.apiKey,
    allowedEgressCount: egress.allowedOrigins.length + egress.localGatewayOrigins.length,
  });
  return resolveStandaloneTurnHarness({
    configuredHarness: params.configuredHarness, disableExternalHarnesses: deps.disableExternalHarnesses,
    executorRegistry: deps.executorRegistry, isConfiguredExternalAvailable,
  });
}

function s2DescriptorsToTurnTools(
  descs: readonly (typeof S2_TOOL_DESCRIPTORS)[number][],
  promptBundle?: S2PromptBundle,
): TurnToolDefinition[] {
  return descs.map((d) => ({
    name: d.name,
    description: promptBundle?.toolPrompts[d.name]?.description?.trim() || d.description,
    parameters: d.parameters,
    tier: d.tier,
    priority: d.priority,
    requiresFileWrite: d.requiresFileWrite,
  }));
}

export function selectStandaloneTurnTools(params: {
  executedHarness: string;
  turnWeight?: TurnWeight;
  explicitWeight?: TurnWeight;
  hasAttachments?: boolean;
  forceHeavy?: boolean;
  spaceId: string | null;
  isHuman?: boolean;
  prepared?: PreparedSpaceTurnSpeaker;
  bot?: Bot | null;
  spaceBot?: SpaceBot | null;
  maxLightweightTokens?: number;
  promptBundle?: S2PromptBundle;
  enableExplicitDirectoryGrants?: boolean;
}): {
  turnWeight: TurnWeight;
  canActivateTools: boolean;
  effectiveAllTools: TurnToolDefinition[];
  toolSelection: ToolSelectionResult;
  allowedToolNames: Set<string>;
  droppedToolNames: string[];
  usingLegacyToolSet: boolean;
} {
  const activeBot = params.prepared?.bot ?? params.bot ?? null;
  const activeSpaceBot = params.prepared?.spaceBot ?? params.spaceBot ?? null;
  const whitelist = activeBot?.toolWhitelist ?? [];
  const hasExplicitLegacyOnlyWhitelist =
    whitelist.length > 0 && whitelist.every((name) => !S2_TOOL_NAME_SET.has(name) && !name.startsWith("mcp__"));
  const effectiveExplicitWeight = params.explicitWeight ?? params.turnWeight;

  if (params.executedHarness === "model" || hasExplicitLegacyOnlyWhitelist) {
    const turnWeight = classifyTurnWeight({
      explicitWeight: effectiveExplicitWeight,
      hasAttachments: params.hasAttachments,
      forceHeavy: params.forceHeavy,
      canActivateTools: false,
    });
    const effectiveAllTools = params.prepared
      ? filterToolsForPreparedSpeaker(SILAN_TURN_TOOLS, params.prepared)
      : activeBot
        ? filterToolsForBot(SILAN_TURN_TOOLS, activeBot, activeSpaceBot)
        : [...SILAN_TURN_TOOLS];
    const toolSelection = selectTurnTools(effectiveAllTools, turnWeight, {
      maxLightweightTokens: params.maxLightweightTokens,
    });
    const allowedToolNames = new Set(toolSelection.tools.map((t) => t.name));
    const droppedToolNames = SILAN_TURN_TOOLS.filter((t) => !allowedToolNames.has(t.name)).map((t) => t.name);
    return {
      turnWeight,
      canActivateTools: false,
      effectiveAllTools,
      toolSelection,
      allowedToolNames,
      droppedToolNames,
      usingLegacyToolSet: true,
    };
  }

  const isHumanCaller = params.isHuman !== false;
  const capPreset: BotCapPreset = activeBot
    ? attenuateBotCapPreset(activeBot.capPreset, activeSpaceBot?.capCeiling)
    : isHumanCaller
      ? {
          ...DEFAULT_BOT_CAP_PRESET,
          allowFileWrite: params.spaceId !== null,
          allowedRights: params.spaceId !== null ? ["ReadPlain", "Propose", "Commit"] : ["ReadPlain", "Propose"],
        }
      : {
          ...DEFAULT_BOT_CAP_PRESET,
          allowFileWrite: false,
          allowedRights: ["ReadPlain"],
        };
  const s2Filtered = filterS2ToolsForCapabilities({
    spaceId: params.spaceId,
    allowFileWrite: capPreset.allowFileWrite && params.spaceId !== null,
    allowedRights: capPreset.allowedRights as Right[],
    allowedToolNames: whitelist.length > 0 ? whitelist : undefined,
    enableExplicitDirectoryGrants: params.enableExplicitDirectoryGrants === true,
  });
  const effectiveAllTools = s2DescriptorsToTurnTools(s2Filtered, params.promptBundle);
  // RT-W1-B5 / QA-W1-B3 / RT2-W1-B3: Whenever ANY authorized tool (heavy OR core) is deferred by tier/budget,
  // unconditionally reserve `activate_tools` first and fill remaining budget with core tools for 1:1 parity.
  const actDesc = getS2ToolDescriptor("activate_tools");
  const canActivateTools =
    params.executedHarness === "s2" &&
    Boolean(actDesc) &&
    capPreset.allowedRights.includes("ReadPlain");
  const turnWeight = classifyTurnWeight({
    explicitWeight: effectiveExplicitWeight,
    hasAttachments: params.hasAttachments,
    forceHeavy: params.forceHeavy,
    canActivateTools,
  });
  const toolSelection =
    turnWeight === "lightweight"
      ? selectLightweightToolsWithActivation({
          allTools: effectiveAllTools,
          activateTool: actDesc ? s2DescriptorsToTurnTools([actDesc], params.promptBundle)[0] : null,
          canActivate: canActivateTools,
          maxLightweightTokens: params.maxLightweightTokens,
        })
      : selectTurnTools(effectiveAllTools, turnWeight, {
          maxLightweightTokens: params.maxLightweightTokens,
          activateTool: actDesc ? s2DescriptorsToTurnTools([actDesc], params.promptBundle)[0] : null,
          canActivate: canActivateTools,
        });
  const allowedToolNames = new Set(effectiveAllTools.map((t) => t.name));
  if (toolSelection.tools.some((t) => t.name === "activate_tools")) {
    allowedToolNames.add("activate_tools");
  }
  const mountedSet = new Set(toolSelection.tools.map((t) => t.name));
  const droppedToolNames = S2_TOOL_DESCRIPTORS.filter(
    (t) => t.name !== "activate_tools" && !mountedSet.has(t.name),
  ).map((t) => t.name);
  return {
    turnWeight,
    canActivateTools,
    effectiveAllTools,
    toolSelection,
    allowedToolNames,
    droppedToolNames,
    usingLegacyToolSet: false,
  };
}

export interface BridgedTurnExecution {
  readonly runId: string;
  readonly promptBundleHash: string;
  readonly policyHash: string;
  readonly handle: ModelStreamHandle;
  readonly ready: Promise<void>;
  subscribeExecutorEvents(listener: (ev: ExecutorEvent) => void): () => void;
  /** Wakes & detaches any active `handle.events` SSE observer without aborting the underlying run (`B1`). */
  detachObserver(): void;
  getStepResult(): ExecutorStepResult | null;
  getEffectiveS2RunConfig(): RuntimeS2RunConfig;
  getFailoverMeta(): { executedHarness: string; handoffIds: string[] };
}

/**
 * Bridges standalone `/api/runtime/turn` and `/api/bots/:id/turn` through `deps.executorRegistry`
 * (`S2ExecutorAdapter`, `ModelExecutorAdapter`, and confined Wave E2 external CLI harnesses)
 * with safe-checkpoint failover (`HandoffBundleV1` + `executor_attempts`).
 */
export function startStandaloneExecutorTurn(params: {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  executedHarness: string;
  explicitHarnessRequested?: boolean;
  turnKind: "space_runtime" | "bot_direct";
  turnId: string;
  space: Space | null;
  bot: Bot | null;
  spaceBot?: SpaceBot | null;
  actorId: string;
  conversationId: string;
  taskId?: string;
  provider: string;
  modelId: string;
  fallbackCandidates?: readonly FailoverCandidate[];
  sourceCompartmentIds?: readonly string[];
  staticSystemPrefix: string;
  dynamicContext: string;
  attachmentDynamicSegment?: S2ResumeAttachmentSegmentRef;
  externalActiveConstraintsBlock?: string;
  prompt: string;
  history: readonly ModelTurnMessage[];
  priorHistoryWindow?: SelectedPriorHistoryWindow;
  images?: readonly ImageContent[];
  thinkingEffort?: ThinkingEffort;
  turnWeight: TurnWeight;
  turnProfile?: string | null;
  toolSelection: ToolSelectionResult;
  effectiveAllTools: readonly TurnToolDefinition[];
  usingLegacyToolSet: boolean;
  mutableAllowedToolNames?: Set<string>;
  maxTokens?: number;
  s2ContextWindowOverride?: number;
  apiKey?: string;
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
  /** Pre-locked Run-Scoped S2 config captured once at turn entry (prevents dual `getSnapshot()` races). */
  s2RunConfig?: RuntimeS2RunConfig;
  memoryCtx?: MemoryAccessContext;
  validateRunBasis: () => { ok: true } | { ok: false; reason: string };
  abortController: AbortController;
  /** Optional A3-2a-1 detached execution hooks (omitted on default legacy sync/SSE turns). */
  initialAttemptId?: string;
  deferCompletedSettlement?: boolean;
  onExecutorEvent?: (ev: ExecutorEvent) => void;
  onBeforeDispatchedEffect?: (effectId: string) => void;
  onBeforeProviderDispatch?: () => void;
  getEffectSummary?: () => DetachedAttemptEffectSummary;
  onDetachedFinalize?: (ctx: {
    outcome: SafeFailoverRunResult;
    stepResult: ExecutorStepResult;
    modelTurnResult: ModelTurnResult;
    attemptId: string;
    persistDefaultOutcome: () => void;
  }) => Promise<{ finalResult: ModelTurnResult }>;
  onDetachedCleanup?: () => void;
}): BridgedTurnExecution {
  const { deps, executedHarness, space, bot } = params;
  const runId = `run_${params.turnId}`;
  const compartmentId = space?.compartmentId ?? bot?.compartmentId ?? "system:audit";
  const effectiveScanner = getCallerSpaceScanner(deps, params.auth, space);
  // Keep space-bound execution carriers strictly space-scoped (matching `resume-runner.ts`):
  // named redaction + leak firewall + auth are scoped to `space.id`, while `ownerGrantEligible`
  // is derived once from the original request `auth` as a read-only boolean fact.
  const spaceScopedTurnRedactor =
    space && typeof deps.getRedactorForSpace === "function"
      ? buildTurnRedactor(deps.getRedactorForSpace(space.id), params.apiKey)
      : null;
  const effectiveRedactor = spaceScopedTurnRedactor ? spaceScopedTurnRedactor.executorRedactor : params.redactor;
  const s2ExecutionAuth = scopeAuthToSpace(params.auth, space);
  // Run-Scoped immutable snapshot lock: reuse caller-locked config when provided (single `getSnapshot()` per turn).
  const s2RunConfig =
    params.s2RunConfig ??
    buildRuntimeS2RunConfig({
      registry: deps.s2AssetRegistry,
      dataDir: deps.dataDir,
      space,
      botId: bot?.id ?? null,
      seamsStore: deps.seamsStore,
      turnProfile: params.turnProfile,
      turnTargetRef: params.memoryCtx?.targetRef ?? null,
      provider: params.provider,
      modelId: params.modelId,
      redactor: effectiveRedactor,
      scanner: effectiveScanner,
    });
  let effectiveS2RunConfig: RuntimeS2RunConfig = s2RunConfig;
  const capPreset: BotCapPreset = bot
    ? attenuateBotCapPreset(bot.capPreset, params.spaceBot?.capCeiling)
    : params.auth.isHuman
      ? {
          ...DEFAULT_BOT_CAP_PRESET,
          allowFileWrite: space !== null,
          allowedRights: space !== null ? ["ReadPlain", "Propose", "Commit"] : ["ReadPlain", "Propose"],
        }
      : {
          ...DEFAULT_BOT_CAP_PRESET,
          allowFileWrite: false,
          allowedRights: ["ReadPlain"],
        };
  const nonHumanAgentScope = `agent:${params.auth.principal?.trim() || "unknown"}`;
  const effectiveActorScope = bot ? `bot:${bot.id}` : params.auth.isHuman ? "silan:brain" : nonHumanAgentScope;
  const effectiveCap: BotCapPreset =
    space === null
      ? {
          ...capPreset,
          allowFileWrite: false,
          allowedRights: capPreset.allowedRights.filter((r) => r === "ReadPlain" || r === "Propose"),
        }
      : capPreset;

  const queue: Array<ModelStreamEvent | { type: "__end__" }> = [];
  const bufferedExecutorEvents: ExecutorEvent[] = [];
  let executorEventListener: ((ev: ExecutorEvent) => void) | null = null;
  let notify: (() => void) | null = null;
  let observerDetached = false;
  let streamEnded = false;
  let streamFailure: unknown = null;
  let stepResult: ExecutorStepResult | null = null;
  let finalExecutedHarness = executedHarness;
  let finalHandoffIds: string[] = [];
  let readySettled = false;
  let resolveReady!: () => void;
  let rejectReady!: (err: unknown) => void;
  const ready = new Promise<void>((res, rej) => {
    resolveReady = () => {
      if (readySettled) return;
      readySettled = true;
      res();
    };
    rejectReady = (err: unknown) => {
      if (readySettled) return;
      readySettled = true;
      rej(err);
    };
  });
  ready.catch(() => {});

  const wakeObserver = () => {
    if (notify) {
      const wake = notify;
      notify = null;
      wake();
    }
  };

  const pushEvent = (ev: ModelStreamEvent | { type: "__end__" }) => {
    if (observerDetached) return;
    queue.push(ev);
    wakeObserver();
  };

  const detachObserver = () => {
    observerDetached = true;
    queue.length = 0;
    bufferedExecutorEvents.length = 0;
    executorEventListener = null;
    wakeObserver();
  };

  const needsS2Backend =
    executedHarness === "s2" ||
    EXTERNAL_CLI_HARNESSES.has(executedHarness) ||
    Boolean(params.fallbackCandidates?.some((c) => c.harness === "s2" || EXTERNAL_CLI_HARNESSES.has(c.harness)));

  const steerQueue = needsS2Backend
    ? new S2MessageQueue({
        steeringMode: s2RunConfig.policy.loop.steeringMode,
        followUpMode: s2RunConfig.policy.loop.followUpMode,
        nowMs: deps.nowMs,
      })
    : undefined;

  deps.activeS2RunAborts.set(runId, {
    spaceId: space?.id ?? null,
    botId: bot?.id ?? null,
    ownerActorId: params.actorId,
    controller: params.abortController,
    steerQueue,
  });

  const ownerGrantEligible = resolveSpaceOwnerGrantEligible({
    deps,
    auth: params.auth,
    space,
    bot,
    actorId: params.actorId,
    actorScope: effectiveActorScope,
  });
  const enableExplicitDirectoryGrants = ownerGrantEligible && !params.usingLegacyToolSet;
  const explicitTurnToolMap = enableExplicitDirectoryGrants
    ? new Map(
        s2DescriptorsToTurnTools(
          getS2ToolDescriptors({ enableExplicitDirectoryGrants: true }),
          s2RunConfig.promptBundle,
        ).map((t) => [t.name, t]),
      )
    : null;
  const projectedTurnTools = params.usingLegacyToolSet
    ? params.effectiveAllTools
    : explicitTurnToolMap
      ? params.toolSelection.tools.map((t) => explicitTurnToolMap.get(t.name) ?? t)
      : params.toolSelection.tools;
  let activeOnBeforeMutation: ((effectRef: string) => void) | null = null;
  const s2Backend = needsS2Backend
    ? createS2ToolBackend({
        deps,
        auth: s2ExecutionAuth,
        ownerGrantEligible,
        space,
        bot,
        actorId: params.actorId,
        actorScope: effectiveActorScope,
        runId,
        memoryCtx: params.memoryCtx,
        redactor: effectiveRedactor,
        ...(space ? { leakFirewall: deps.getLeakFirewallForSpace(space.id) } : {}),
        validateRunBasis: params.validateRunBasis,
        onBeforeMutatingEffect: (effectRef) => activeOnBeforeMutation?.(effectRef),
      })
    : undefined;

  const s2Cap = needsS2Backend
    ? mintSpaceS2Cap({
        deps,
        spaceId: space?.id ?? null,
        compartmentId,
        subject: bot ? `bot:${bot.id}` : params.auth.isHuman ? "brain" : nonHumanAgentScope,
        allowedRights: effectiveCap.allowedRights as Right[],
        allowFileWrite: effectiveCap.allowFileWrite && space !== null,
      })
    : undefined;

  const activeWorkContextBlock =
    space && deps.activeWorkStore
      ? deps.activeWorkStore.formatActiveWorkTailBlock(space.id, params.conversationId) || undefined
      : undefined;

  const stepReq: ExecutorStepRequest = {
    runId,
    spaceId: space?.id ?? null,
    compartmentId,
    botId: bot?.id ?? null,
    botCompartmentId: bot?.compartmentId,
    ...(activeWorkContextBlock ? { activeWorkContextBlock } : {}),
    ...(params.externalActiveConstraintsBlock
      ? { externalActiveConstraintsBlock: params.externalActiveConstraintsBlock }
      : {}),
    provider: params.provider,
    modelId: params.modelId,
    staticSystemPrefix: s2RunConfig.promptBundle.systemPreamble || params.staticSystemPrefix,
    dynamicContext: params.dynamicContext,
    prompt: params.prompt,
    turnKind: params.turnKind,
    taskId: params.taskId,
    conversationId: params.conversationId,
    history: params.history,
    images: params.images,
    thinkingEffort: params.thinkingEffort,
    explicitWeight: params.turnWeight,
    turnTools: projectedTurnTools,
    allowedTools: params.toolSelection.tools.map((t) => t.name),
    authorizedTools: params.usingLegacyToolSet ? [] : params.effectiveAllTools.map((t) => t.name),
    initialMountedTools: params.usingLegacyToolSet ? [] : params.toolSelection.tools.map((t) => t.name),
    capCeiling: effectiveCap,
    mountedFolders: space?.mountedFolders ?? [],
    maxTokens: params.maxTokens,
    maxCostUsd: hasExplicitTurnSpendCap(effectiveCap.maxSpendUsdPerTurn) ? effectiveCap.maxSpendUsdPerTurn : null,
    apiKey: params.apiKey,
    redactor: effectiveRedactor,
    outboundRedactor: deps.redactor,
    scanner: effectiveScanner,
    s2Backend,
    s2Kernel: deps.kernel,
    s2Cap,
    s2Policy: s2RunConfig.policy,
    s2PromptBundle: s2RunConfig.promptBundle,
    s2PromptBundleHash: s2RunConfig.promptBundleHash,
    s2PolicyHash: s2RunConfig.policyHash,
    s2WorkspaceSummary: s2RunConfig.workspaceSummary,
    s2SpaceInstructions: s2RunConfig.spaceInstructions,
    ...(params.s2ContextWindowOverride !== undefined ? { s2ContextWindowOverride: params.s2ContextWindowOverride } : {}),
    ...(enableExplicitDirectoryGrants ? { s2ExtraGuidelines: buildExplicitDirectoryGrantGuidelines() } : {}),
    s2SteerQueue: steerQueue,
    validateRunBasis: params.validateRunBasis,
    onEvent: (ev) => {
      params.onExecutorEvent?.(ev);
      if (
        ev.type === "tool_start" ||
        ev.type === "tool_update" ||
        ev.type === "tool_end" ||
        ev.type === "s2_status"
      ) {
        if (observerDetached) return;
        if (executorEventListener) executorEventListener(ev);
        else if (bufferedExecutorEvents.length < 256) bufferedExecutorEvents.push(ev);
      }
    },
    onModelStreamEvent: (ev) => {
      if (ev.type === "done" || ev.type === "error") return;
      pushEvent(ev);
    },
    onStreamReady: () => resolveReady(),
    signal: params.abortController.signal,
  };

  const sourceCompartmentIds = [
    ...new Set([
      compartmentId,
      ...(bot?.compartmentId ? [bot.compartmentId] : []),
      ...(params.sourceCompartmentIds ?? []),
    ]),
  ];

  let activeContextWindow: ResolvedContextWindow = resolveRunModelProfile(
    deps.modelPort.resolveModelProfile(params.provider, params.modelId),
    { requestCap: params.s2ContextWindowOverride, softRatio: s2RunConfig.policy.compaction.softCompactionRatio },
  );

  const explicitTurnCapUsd = hasExplicitTurnSpendCap(effectiveCap.maxSpendUsdPerTurn)
    ? effectiveCap.maxSpendUsdPerTurn
    : null;

  const resultPromise: Promise<ModelTurnResult> = (async () => {
    let activePrimaryHarness = executedHarness;
    const configuredBotHarness = bot
      ? normalizeBotHarness(params.spaceBot?.harnessOverride ?? bot.defaultHarness)
      : undefined;
    const configuredBotLookup = configuredBotHarness === "claude_cli" ? "claude" : configuredBotHarness;
    if (
      !params.explicitHarnessRequested &&
      EXTERNAL_CLI_HARNESSES.has(activePrimaryHarness) &&
      configuredBotLookup === activePrimaryHarness
    ) {
      const lookupHarness = activePrimaryHarness === "claude_cli" ? "claude" : activePrimaryHarness;
      const egress = resolveProviderEgressOrigins(deps, params.provider);
      const runnable = await isConfiguredExternalHarnessRunnable(deps, {
        lookupHarness,
        provider: params.provider,
        apiKey: params.apiKey,
        allowedEgressCount: egress.allowedOrigins.length + egress.localGatewayOrigins.length,
      });
      if (!runnable) {
        activePrimaryHarness = "model";
        finalExecutedHarness = "model";
        const fallbackTools = selectStandaloneTurnTools({
          executedHarness: "model",
          explicitWeight: params.turnWeight,
          spaceId: space?.id ?? null,
          isHuman: params.auth.isHuman,
          bot,
          spaceBot: params.spaceBot,
          promptBundle: s2RunConfig.promptBundle,
        });
        stepReq.turnTools = fallbackTools.effectiveAllTools;
        stepReq.allowedTools = fallbackTools.toolSelection.tools.map((t) => t.name);
        stepReq.authorizedTools = [];
        stepReq.initialMountedTools = [];
        if (params.mutableAllowedToolNames) {
          for (const name of fallbackTools.allowedToolNames) params.mutableAllowedToolNames.add(name);
        }
      }
    }

    const budgetStatus = deps.modelPort.getBudgetStatus();
    const globalBudgetEnabled = budgetStatus.enabled !== false;
    const activeDailyCap = globalBudgetEnabled ? (budgetStatus.dailyCapUsd ?? null) : null;
    const activeTaskCap = globalBudgetEnabled ? (budgetStatus.perTaskCapUsd ?? null) : null;
    const primaryProfile = deps.modelPort.resolveModelProfile(params.provider, params.modelId);
    const externalPricingKnown =
      EXTERNAL_CLI_HARNESSES.has(activePrimaryHarness) &&
      !deps.modelPort.hasRegisteredProvider(params.provider) &&
      (resolveModelProfile({ provider: params.provider, modelId: params.modelId }).pricing.status !== "unknown" ||
        (activePrimaryHarness === "claude" &&
          params.provider.trim().toLowerCase() === "anthropic" &&
          /^claude-(?:3|4|(?:sonnet|opus|haiku)-[34])(?:[-.]|$)/i.test(params.modelId.trim())));
    if (primaryProfile.pricing.status === "unknown" && !externalPricingKnown) {
      if (explicitTurnCapUsd !== null) {
        throw new UnverifiedModelPricingError({
          scope: "task",
          spentUsd: 0,
          limitUsd: explicitTurnCapUsd,
          provider: params.provider,
          modelId: params.modelId,
        });
      }
      if (
        globalBudgetEnabled &&
        !budgetStatus.allowUnpricedUsage &&
        (activeDailyCap !== null || activeTaskCap !== null)
      ) {
        throw new UnverifiedModelPricingError({
          scope: activeDailyCap !== null ? "daily" : "task",
          spentUsd: activeDailyCap !== null ? budgetStatus.dailySpentUsd : 0,
          limitUsd: (activeDailyCap ?? activeTaskCap)!,
          provider: params.provider,
          modelId: params.modelId,
        });
      }
    }
    if (EXTERNAL_CLI_HARNESSES.has(activePrimaryHarness)) {
      if (activeDailyCap !== null && budgetStatus.dailySpentUsd >= activeDailyCap) {
        throw new BudgetExceededError("daily", budgetStatus.dailySpentUsd, activeDailyCap);
      }
      let remainingGlobalUsd = activeDailyCap !== null ? Math.max(0, activeDailyCap - budgetStatus.dailySpentUsd) : Number.POSITIVE_INFINITY;
      if (activeTaskCap !== null && params.taskId) {
        const taskSpent = deps.store
          .getSpendSummary()
          .records.reduce((s, r) => (r.taskId === params.taskId ? s + r.costUsd : s), 0);
        if (taskSpent >= activeTaskCap) {
          throw new BudgetExceededError("task", taskSpent, activeTaskCap);
        }
        remainingGlobalUsd = Math.min(remainingGlobalUsd, Math.max(0, activeTaskCap - taskSpent));
      }
      if (explicitTurnCapUsd !== null || Number.isFinite(remainingGlobalUsd)) {
        stepReq.maxCostUsd = Math.min(
          explicitTurnCapUsd ?? Number.POSITIVE_INFINITY,
          remainingGlobalUsd,
        );
      }
    }

    const activeNeedsS2Backend =
      activePrimaryHarness === "s2" ||
      EXTERNAL_CLI_HARNESSES.has(activePrimaryHarness) ||
      Boolean(params.fallbackCandidates?.some((c) => c.harness === "s2" || EXTERNAL_CLI_HARNESSES.has(c.harness)));
    if (activeNeedsS2Backend) {
      const prepared = await prepareS2TurnHydrationAndMcp({
        deps, auth: s2ExecutionAuth, space, bot, compartmentId, conversationId: params.conversationId,
        runId, turnId: params.turnId, turnWeight: params.turnWeight, usingLegacyToolSet: params.usingLegacyToolSet,
        capCeiling: effectiveCap, policy: s2RunConfig.policy, promptBundle: s2RunConfig.promptBundle,
        history: params.history, priorHistoryWindow: params.priorHistoryWindow,
        baseAuthorizedTools: stepReq.authorizedTools ?? [], baseInitialMountedTools: stepReq.initialMountedTools ?? [],
        enableExplicitDirectoryGrants,
        delegationDepth: stepReq.delegationDepth ?? 0,
        provider: params.provider,
        modelId: params.modelId,
        userPrompt: params.prompt,
        taskId: params.taskId,
        memoryCtx: params.memoryCtx,
        redactor: effectiveRedactor, onBeforeMutatingEffect: (ref) => activeOnBeforeMutation?.(ref),
      });
      if (prepared.s2ToolRegistry) stepReq.s2ToolRegistry = prepared.s2ToolRegistry;
      stepReq.authorizedTools = prepared.authorizedTools;
      stepReq.initialMountedTools = prepared.initialMountedTools;
      if (params.mutableAllowedToolNames) {
        for (const name of prepared.authorizedTools) params.mutableAllowedToolNames.add(name);
        if (
          activePrimaryHarness === "s2" &&
          !params.usingLegacyToolSet &&
          effectiveCap.allowedRights.includes("ReadPlain") &&
          prepared.authorizedTools.some((name) => !prepared.initialMountedTools.includes(name))
        ) {
          params.mutableAllowedToolNames.add("activate_tools");
        }
      }
      stepReq.history = prepared.enrichedHistory;
      if (prepared.omittedHistoryContextBlock) {
        stepReq.dynamicContext = stepReq.dynamicContext
          ? `${stepReq.dynamicContext}\n\n${prepared.omittedHistoryContextBlock}`
          : prepared.omittedHistoryContextBlock;
      }
      if (prepared.initialVaultEntries.length > 0) stepReq.s2InitialVaultEntries = prepared.initialVaultEntries;
    } else if (params.priorHistoryWindow && params.priorHistoryWindow.omittedEarlierTurnCount > 0) {
      const omittedBlock = buildOmittedHistoryContextBlock({
        conversationId: params.conversationId,
        inlineTurnCount: params.priorHistoryWindow.priorTurns.length,
        omittedEarlierTurnCount: params.priorHistoryWindow.omittedEarlierTurnCount,
        hasMoreOmittedTurns: params.priorHistoryWindow.hasMoreOmittedTurns,
        oldestInlineTurnId: params.priorHistoryWindow.oldestInlineTurnId,
        usingLegacyToolSet: true,
        authorizedTools: [],
        initialMountedTools: [],
        promptBundle: s2RunConfig.promptBundle,
      });
      if (omittedBlock) {
        stepReq.dynamicContext = stepReq.dynamicContext ? `${stepReq.dynamicContext}\n\n${omittedBlock}` : omittedBlock;
      }
    }
    const rebuildCandidateTurnTools = (candidateCfg: RuntimeS2RunConfig, candidateHarness: string) => {
      const rebuilt = selectStandaloneTurnTools({
        executedHarness: candidateHarness,
        explicitWeight: params.turnWeight,
        spaceId: space?.id ?? null,
        isHuman: params.auth.isHuman,
        bot,
        spaceBot: params.spaceBot,
        maxLightweightTokens: candidateCfg.policy.routing.lightweightToolBudgetTokens,
        promptBundle: candidateCfg.promptBundle,
        enableExplicitDirectoryGrants,
      });
      const filterCap = (tools: readonly TurnToolDefinition[]) =>
        effectiveCap.allowFileWrite ? [...tools] : tools.filter((t) => !t.requiresFileWrite);
      if (rebuilt.usingLegacyToolSet) {
        const legacyTools = filterCap(rebuilt.toolSelection.tools);
        if (params.mutableAllowedToolNames) {
          for (const t of legacyTools) params.mutableAllowedToolNames.add(t.name);
        }
        return {
          turnTools: legacyTools,
          toolSelection: {
            ...rebuilt.toolSelection,
            tools: legacyTools,
            estimatedTokens: estimateToolSchemaTokens(legacyTools),
          },
          allowedTools: legacyTools.map((t) => t.name),
          authorizedTools: [],
          initialMountedTools: [],
        };
      }
      const candExplicitMap = enableExplicitDirectoryGrants
        ? new Map(
            s2DescriptorsToTurnTools(
              getS2ToolDescriptors({ enableExplicitDirectoryGrants: true }),
              candidateCfg.promptBundle,
            ).map((t) => [t.name, t]),
          )
        : null;
      const projectedTools = filterCap(
        candExplicitMap
          ? rebuilt.toolSelection.tools.map((t) => candExplicitMap.get(t.name) ?? t)
          : rebuilt.toolSelection.tools,
      );
      const extraNonS2Tools = params.usingLegacyToolSet
        ? []
        : filterCap(
            params.effectiveAllTools.filter(
              (t) => !S2_TOOL_NAME_SET.has(t.name) && t.name !== "activate_tools",
            ),
          );
      const turnTools = [...projectedTools];
      for (const ext of extraNonS2Tools) {
        if (!turnTools.some((t) => t.name === ext.name)) turnTools.push(ext);
      }
      const blockedWriteToolNames = new Set(
        params.effectiveAllTools.filter((t) => t.requiresFileWrite).map((t) => t.name),
      );
      const allowExtraName = (name: string) =>
        !params.usingLegacyToolSet &&
        !S2_TOOL_NAME_SET.has(name) &&
        name !== "activate_tools" &&
        (effectiveCap.allowFileWrite || !blockedWriteToolNames.has(name));
      const extraAuthorized = (stepReq.authorizedTools ?? []).filter(allowExtraName);
      const authorizedTools = [
        ...new Set([
          ...filterCap(rebuilt.effectiveAllTools).map((t) => t.name),
          ...extraNonS2Tools.map((t) => t.name),
          ...extraAuthorized,
        ]),
      ];
      const extraInitialMounted = (stepReq.initialMountedTools ?? []).filter(allowExtraName);
      const initialMountedTools = [
        ...new Set([
          ...projectedTools.filter((t) => t.name !== "activate_tools").map((t) => t.name),
          ...extraInitialMounted,
        ]),
      ];
      if (params.mutableAllowedToolNames) {
        for (const name of authorizedTools) params.mutableAllowedToolNames.add(name);
        if (projectedTools.some((t) => t.name === "activate_tools")) {
          params.mutableAllowedToolNames.add("activate_tools");
        }
      }
      return {
        turnTools,
        toolSelection: {
          ...rebuilt.toolSelection,
          tools: turnTools,
          estimatedTokens: estimateToolSchemaTokens(turnTools),
        },
        allowedTools: turnTools.map((t) => t.name),
        authorizedTools,
        initialMountedTools,
      };
    };

    const outcome = await executeStepWithSafeFailover({
      deps, auth: params.auth, space, bot, compartmentId, sourceCompartmentIds,
      primary: { harness: activePrimaryHarness, provider: params.provider, modelId: params.modelId },
      fallbackCandidates: params.fallbackCandidates, baseStepReq: stepReq, s2Backend, s2Cap, effectiveCap,
      turnWeight: params.turnWeight, toolSelection: params.toolSelection,
      turnProfile: params.turnProfile, turnTargetRef: params.memoryCtx?.targetRef ?? null,
      currentS2RunConfig: s2RunConfig, rebuildCandidateTurnTools,
      redactor: effectiveRedactor,
      scanner: effectiveScanner, validateRunBasis: params.validateRunBasis,
      setMutationHook: (hook) => { activeOnBeforeMutation = hook; },
      onModelStreamEvent: (ev) => { if (ev.type !== "done" && ev.type !== "error") pushEvent(ev); },
      onStreamReady: () => resolveReady(),
      initialAttemptId: params.initialAttemptId,
      deferCompletedSettlement: params.deferCompletedSettlement,
      turnId: params.turnId,
      onBeforeDispatchedEffect: params.onBeforeDispatchedEffect,
      onBeforeProviderDispatch: params.onBeforeProviderDispatch,
      getEffectSummary: params.getEffectSummary,
    });
    if (outcome.effectiveS2RunConfig) {
      effectiveS2RunConfig = outcome.effectiveS2RunConfig;
    }
    const persistDefaultOutcome = () => {
      const effectiveActiveWorkGoal = composeSafeDeliveredTurnUserPrompt({
        initialPrompt: params.prompt,
        deliveredMessages: outcome.stepResult.s2DeliveredQueuedMessages,
        expectedActorId: params.actorId,
        authorizedRedactor: effectiveRedactor,
        outboundRedactor: deps.redactor,
        firewall: resolveSensitiveWriteFirewall(deps, params.auth, space),
        scanner: effectiveScanner,
      }).activeWorkGoal;
      persistS2TurnOutcome({
        deps, space, bot, compartmentId, conversationId: params.conversationId, turnId: params.turnId,
        runId, actorId: params.actorId, actorScope: effectiveActorScope, provider: outcome.stepResult.provider,
        modelId: outcome.stepResult.modelId, turnWeight: params.turnWeight, thinkingEffort: params.thinkingEffort,
        maxTokens: params.maxTokens, maxSpendUsdPerTurn: explicitTurnCapUsd, taskId: params.taskId ?? null,
        staticSystemPrefix: effectiveS2RunConfig.promptBundle.systemPreamble || stepReq.staticSystemPrefix, dynamicContext: params.dynamicContext, ...(params.attachmentDynamicSegment ? { attachmentDynamicSegment: params.attachmentDynamicSegment } : {}), ...(params.s2ContextWindowOverride !== undefined ? { s2ContextWindowOverride: params.s2ContextWindowOverride } : {}), memoryCtx: params.memoryCtx, userPrompt: effectiveActiveWorkGoal,
        s2RunConfig: effectiveS2RunConfig, stepResult: outcome.stepResult, redactor: effectiveRedactor,
        validateRunBasis: params.validateRunBasis,
      });
      if (
        space &&
        deps.activeWorkStore &&
        (outcome.executedHarness === "pi" || outcome.executedHarness === "codex") &&
        params.validateRunBasis().ok
      ) {
        try {
          const fw = resolveSensitiveWriteFirewall(deps, params.auth, space);
          const goalCandidate = effectiveRedactor ? effectiveRedactor.redactText(params.prompt) : params.prompt;
          const goalCheck = inspectExecutorOutputPayload({ firewall: fw, scanner: effectiveScanner, texts: [goalCandidate] });
          const safeGoal = (goalCheck.action !== "allow" ? goalCheck.scrubbedText : goalCandidate).slice(0, 1000);
          const addTouchedTargets: ActiveWorkTouchedTarget[] = [];
          for (const bid of outcome.stepResult.batchIds ?? []) {
            addTouchedTargets.push({ kind: "artifact", ref: `batch:${bid}` });
          }
          deps.activeWorkStore.mergeActiveWorkDelta({
            spaceId: space.id,
            conversationId: params.conversationId,
            compartmentId: space.compartmentId,
            ...(safeGoal.trim().length > 0 ? { currentGoal: safeGoal } : {}),
            ...(addTouchedTargets.length > 0 ? { addTouchedTargets } : {}),
            lastExecutor: outcome.executedHarness,
          });
        } catch { /* best-effort active-work persistence */ }
      }
    };
    stepResult = outcome.stepResult;
    finalExecutedHarness = outcome.executedHarness;
    finalHandoffIds = outcome.handoffIds;
    let finalModelResult = outcome.modelTurnResult;
    activeContextWindow = finalModelResult.contextWindow;
    if (params.onDetachedFinalize) {
      const finalized = await params.onDetachedFinalize({
        outcome,
        stepResult: outcome.stepResult,
        modelTurnResult: outcome.modelTurnResult,
        attemptId: outcome.attemptId,
        persistDefaultOutcome,
      });
      finalModelResult = finalized.finalResult;
    } else {
      persistDefaultOutcome();
    }
    resolveReady();
    pushEvent({ type: "done", result: finalModelResult });
    return finalModelResult;
  })()
    .catch((err) => {
      if (params.initialAttemptId && deps.store.attempts.hasDetachedSchema()) {
        try {
          const isDirty = deps.store.attempts.hasDispatchedEffects(params.initialAttemptId);
          const settled = deps.store.attempts.settleDetachedAttempt(params.initialAttemptId, {
            status: isDirty ? "failed_dirty" : "failed_clean",
            ...(params.getEffectSummary ? { effectSummary: params.getEffectSummary() } : {}),
          });
          if (settled) publishDetachedRunSettlement(deps, { space, attemptId: params.initialAttemptId });
        } catch {
          // Ignore if already settled or DB closed after shutdown drain timeout
        }
      }
      streamFailure = err;
      rejectReady(err);
      throw err;
    })
    .finally(() => {
      steerQueue?.close();
      deps.activeS2RunAborts.delete(runId);
      spaceScopedTurnRedactor?.clear();
      try { params.onDetachedCleanup?.(); } catch { /* ignore */ }
      streamEnded = true;
      pushEvent({ type: "__end__" });
    });

  // Prevent unhandled rejection when caller iterates events before awaiting result()
  resultPromise.catch(() => {});

  const events: AsyncIterable<ModelStreamEvent> = {
    async *[Symbol.asyncIterator]() {
      while (!observerDetached) {
        while (queue.length > 0) {
          if (observerDetached) return;
          const item = queue.shift()!;
          if (item.type === "__end__") {
            if (streamFailure) throw streamFailure;
            return;
          }
          yield item;
        }
        if (observerDetached) return;
        if (streamEnded) {
          if (streamFailure) throw streamFailure;
          return;
        }
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
      }
    },
  };

  return {
    runId,
    promptBundleHash: s2RunConfig.promptBundleHash,
    policyHash: s2RunConfig.policyHash,
    handle: {
      turnWeight: params.turnWeight,
      toolSelection: params.toolSelection,
      get contextWindow() {
        return activeContextWindow;
      },
      events,
      result: () => resultPromise,
    },
    ready,
    subscribeExecutorEvents(listener: (ev: ExecutorEvent) => void): () => void {
      if (observerDetached) return () => {};
      executorEventListener = listener;
      while (bufferedExecutorEvents.length > 0) {
        const queued = bufferedExecutorEvents.shift()!;
        listener(queued);
      }
      return () => {
        if (executorEventListener === listener) executorEventListener = null;
      };
    },
    detachObserver,
    getStepResult: () => stepResult,
    getEffectiveS2RunConfig: () => effectiveS2RunConfig,
    getFailoverMeta: () => ({ executedHarness: finalExecutedHarness, handoffIds: [...finalHandoffIds] }),
  };
}
