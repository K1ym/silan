import crypto from "node:crypto";
import type { ImageContent } from "@earendil-works/pi-ai";
import {
  filterS2ToolsForCapabilities,
  S2_TOOL_DESCRIPTORS,
} from "../../../packages/cognition/src/index.ts";
import {
  DEFAULT_BOT_CAP_PRESET,
  attenuateBotCapPreset,
  normalizeBotHarness,
  S2_TOOL_NAMES,
  type Bot,
  type BotCapPreset,
  type Space,
  type SpaceBot,
  type ThinkingEffort,
  type TurnWeight,
} from "../../../packages/contracts/src/index.ts";
import type { Right } from "../../../packages/kernel/src/index.ts";
import type { MemoryAccessContext } from "../../../packages/memory/src/index.ts";
import {
  type ExecutorStepRequest,
  type ExecutorStepResult,
} from "../../../packages/ports/src/executor/index.ts";
import {
  resolveContextWindow,
  selectTurnTools,
  type ModelStreamEvent,
  type ModelStreamHandle,
  type ModelTurnMessage,
  type ModelTurnResult,
  type ToolSelectionResult,
  type TurnToolDefinition,
} from "../../../packages/ports/src/model/index.ts";
import type { OutputRedactor, PreSendSecretScanner } from "../../../packages/secrets/src/index.ts";
import { createS2ToolBackend, mintSpaceS2Cap } from "./s2-tool-backend.ts";
import { SILAN_TURN_TOOLS } from "./runtime-tools.ts";
import { filterToolsForBot, filterToolsForPreparedSpeaker, type PreparedSpaceTurnSpeaker } from "./runtime-bot-turn.ts";
import type { DaemonAuthContext, DaemonRouterDeps } from "./types.ts";

const S2_TOOL_NAME_SET = new Set<string>(S2_TOOL_NAMES);
const EXTERNAL_HARNESSES = new Set(["codex", "claude", "pi", "acp", "antigravity"]);

export type StandaloneHarnessResolution =
  | {
      ok: true;
      executedHarness: "s2" | "model";
      speakerHarness: string;
    }
  | {
      ok: false;
      status: 501;
      error: string;
    };

/**
 * Wave E1 Standalone Routing Gate (`Plan §3.7`):
 * 1. Explicit per-turn external harness request (`body.harness` in external slugs) -> fail closed `501 ExternalHarnessConfinementPending`.
 * 2. Legacy stored Bot preference (`body.harness` omitted, stored harness is external slug e.g. `"claude"`) ->
 *    execute safely via `ModelExecutorAdapter`, keep `speaker.harness` as configured Bot preference, emit `executedHarness: "model"`.
 * 3. Built-in `"s2"` / `"model"` (Brain default `"s2"`, new Bots default `"s2"`, or explicit `body.harness: "s2" | "model"`) ->
 *    execute via `S2ExecutorAdapter` / `ModelExecutorAdapter`.
 */
export function resolveStandaloneTurnHarness(params: {
  requestedHarness?: string;
  configuredHarness?: string;
}): StandaloneHarnessResolution {
  if (params.requestedHarness !== undefined) {
    const norm = normalizeBotHarness(params.requestedHarness);
    if (norm === "s2" || norm === "model") {
      return { ok: true, executedHarness: norm, speakerHarness: norm };
    }
    return {
      ok: false,
      status: 501,
      error: `ExternalHarnessConfinementPending: harness '${params.requestedHarness}' requires Wave E2 OS confinement`,
    };
  }

  if (!params.configuredHarness) {
    return { ok: true, executedHarness: "s2", speakerHarness: "s2" };
  }
  const normCfg = normalizeBotHarness(params.configuredHarness);
  if (normCfg === "s2" || normCfg === "model") {
    return { ok: true, executedHarness: normCfg, speakerHarness: normCfg };
  }
  if (EXTERNAL_HARNESSES.has(normCfg) || normCfg.length > 0) {
    return {
      ok: true,
      executedHarness: "model",
      speakerHarness: params.configuredHarness,
    };
  }
  return { ok: true, executedHarness: "s2", speakerHarness: "s2" };
}

function s2DescriptorsToTurnTools(
  descs: typeof S2_TOOL_DESCRIPTORS,
): TurnToolDefinition[] {
  return descs.map((d) => ({
    name: d.name,
    description: d.description,
    parameters: d.parameters,
    tier: d.tier,
    priority: d.priority,
    requiresFileWrite: d.requiresFileWrite,
  }));
}

export function selectStandaloneTurnTools(params: {
  executedHarness: "s2" | "model";
  turnWeight: TurnWeight;
  spaceId: string | null;
  isHuman?: boolean;
  prepared?: PreparedSpaceTurnSpeaker;
  bot?: Bot | null;
}): {
  effectiveAllTools: TurnToolDefinition[];
  toolSelection: ToolSelectionResult;
  allowedToolNames: Set<string>;
  droppedToolNames: string[];
  usingLegacyToolSet: boolean;
} {
  const activeBot = params.prepared?.bot ?? params.bot ?? null;
  const whitelist = activeBot?.toolWhitelist ?? [];
  const hasExplicitLegacyOnlyWhitelist =
    whitelist.length > 0 && whitelist.every((name) => !S2_TOOL_NAME_SET.has(name));

  if (params.executedHarness === "model" || hasExplicitLegacyOnlyWhitelist) {
    const effectiveAllTools = params.prepared
      ? filterToolsForPreparedSpeaker(SILAN_TURN_TOOLS, params.prepared)
      : activeBot
        ? filterToolsForBot(SILAN_TURN_TOOLS, activeBot)
        : [...SILAN_TURN_TOOLS];
    const toolSelection = selectTurnTools(effectiveAllTools, params.turnWeight);
    const allowedToolNames = new Set(toolSelection.tools.map((t) => t.name));
    const droppedToolNames = SILAN_TURN_TOOLS.filter((t) => !allowedToolNames.has(t.name)).map((t) => t.name);
    return {
      effectiveAllTools,
      toolSelection,
      allowedToolNames,
      droppedToolNames,
      usingLegacyToolSet: true,
    };
  }

  const activeSpaceBot = params.prepared?.spaceBot ?? null;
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
  });
  const effectiveAllTools = s2DescriptorsToTurnTools(s2Filtered);
  const toolSelection = selectTurnTools(effectiveAllTools, params.turnWeight);
  const allowedToolNames = new Set(toolSelection.tools.map((t) => t.name));
  const droppedToolNames = S2_TOOL_DESCRIPTORS.filter((t) => !allowedToolNames.has(t.name)).map((t) => t.name);
  return {
    effectiveAllTools,
    toolSelection,
    allowedToolNames,
    droppedToolNames,
    usingLegacyToolSet: false,
  };
}

export interface BridgedTurnExecution {
  readonly handle: ModelStreamHandle;
  readonly ready: Promise<void>;
  getStepResult(): ExecutorStepResult | null;
}

/**
 * Bridges standalone `/api/runtime/turn` and `/api/bots/:id/turn` through `deps.executorRegistry`
 * (`S2ExecutorAdapter` / `ModelExecutorAdapter`) into a standard `ModelStreamHandle` for
 * `createGuardedTurnSseResponse`, while registering the run in `deps.activeS2RunAborts`.
 */
export function startStandaloneExecutorTurn(params: {
  deps: DaemonRouterDeps;
  auth: DaemonAuthContext;
  executedHarness: "s2" | "model";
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
  staticSystemPrefix: string;
  dynamicContext: string;
  prompt: string;
  history: readonly ModelTurnMessage[];
  images?: readonly ImageContent[];
  thinkingEffort?: ThinkingEffort;
  turnWeight: TurnWeight;
  toolSelection: ToolSelectionResult;
  effectiveAllTools: readonly TurnToolDefinition[];
  usingLegacyToolSet: boolean;
  maxTokens?: number;
  apiKey?: string;
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
  memoryCtx?: MemoryAccessContext;
  validateRunBasis: () => { ok: true } | { ok: false; reason: string };
  abortController: AbortController;
}): BridgedTurnExecution {
  const { deps, executedHarness, space, bot } = params;
  const adapter = deps.executorRegistry.getExact(executedHarness) ?? deps.executorRegistry.resolve(executedHarness);
  if (!adapter) {
    throw new Error(`ExecutorNotRegistered: '${executedHarness}'`);
  }

  const runId = `run_${params.turnId}`;
  const compartmentId = space?.compartmentId ?? bot?.compartmentId ?? "system:audit";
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
  let notify: (() => void) | null = null;
  let streamEnded = false;
  let streamFailure: unknown = null;
  let stepResult: ExecutorStepResult | null = null;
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

  const pushEvent = (ev: ModelStreamEvent | { type: "__end__" }) => {
    queue.push(ev);
    if (notify) {
      const wake = notify;
      notify = null;
      wake();
    }
  };

  deps.activeS2RunAborts.set(runId, {
    spaceId: space?.id ?? null,
    botId: bot?.id ?? null,
    controller: params.abortController,
  });

  const s2Backend =
    executedHarness === "s2"
      ? createS2ToolBackend({
          deps,
          auth: params.auth,
          space,
          bot,
          actorId: params.actorId,
          actorScope: effectiveActorScope,
          runId,
          memoryCtx: params.memoryCtx,
          redactor: params.redactor,
          validateRunBasis: params.validateRunBasis,
        })
      : undefined;

  const s2Cap =
    executedHarness === "s2"
      ? mintSpaceS2Cap({
          deps,
          spaceId: space?.id ?? null,
          compartmentId,
          subject: bot ? `bot:${bot.id}` : params.auth.isHuman ? "brain" : nonHumanAgentScope,
          allowedRights: effectiveCap.allowedRights as Right[],
          allowFileWrite: effectiveCap.allowFileWrite && space !== null,
        })
      : undefined;

  const stepReq: ExecutorStepRequest = {
    runId,
    spaceId: space?.id ?? null,
    compartmentId,
    botId: bot?.id ?? null,
    botCompartmentId: bot?.compartmentId,
    provider: params.provider,
    modelId: params.modelId,
    staticSystemPrefix: params.staticSystemPrefix,
    dynamicContext: params.dynamicContext,
    prompt: params.prompt,
    turnKind: params.turnKind,
    taskId: params.taskId,
    conversationId: params.conversationId,
    history: params.history,
    images: params.images,
    thinkingEffort: params.thinkingEffort,
    explicitWeight: params.turnWeight,
    turnTools: params.usingLegacyToolSet ? params.effectiveAllTools : params.toolSelection.tools,
    allowedTools: params.toolSelection.tools.map((t) => t.name),
    capCeiling: effectiveCap,
    mountedFolders: space?.mountedFolders ?? [],
    maxTokens: params.maxTokens,
    maxCostUsd: effectiveCap.maxSpendUsdPerTurn,
    apiKey: params.apiKey,
    redactor: params.redactor,
    scanner: params.scanner,
    s2Backend,
    s2Kernel: deps.kernel,
    s2Cap,
    validateRunBasis: params.validateRunBasis,
    onModelStreamEvent: (ev) => pushEvent(ev),
    onStreamReady: () => resolveReady(),
    signal: params.abortController.signal,
  };

  const resultPromise: Promise<ModelTurnResult> = adapter
    .executeStep(stepReq)
    .then((res) => {
      resolveReady();
      stepResult = res;
      if (!res.modelTurnResult) {
        throw new Error(`ExecutorMissingModelTurnResult: harness '${res.harness}' returned no ModelTurnResult`);
      }
      return res.modelTurnResult;
    })
    .catch((err) => {
      streamFailure = err;
      rejectReady(err);
      throw err;
    })
    .finally(() => {
      deps.activeS2RunAborts.delete(runId);
      streamEnded = true;
      pushEvent({ type: "__end__" });
    });

  // Prevent unhandled rejection when caller iterates events before awaiting result()
  resultPromise.catch(() => {});

  const contextWindow = resolveContextWindow({
    provider: params.provider,
    modelId: params.modelId,
  });

  const events: AsyncIterable<ModelStreamEvent> = {
    async *[Symbol.asyncIterator]() {
      while (true) {
        while (queue.length > 0) {
          const item = queue.shift()!;
          if (item.type === "__end__") {
            if (streamFailure) throw streamFailure;
            return;
          }
          yield item;
        }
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
    handle: {
      turnWeight: params.turnWeight,
      toolSelection: params.toolSelection,
      contextWindow,
      events,
      result: () => resultPromise,
    },
    ready,
    getStepResult: () => stepResult,
  };
}
