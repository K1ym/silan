import {
  buildActiveWorkGoalWithDelivered,
  composeTurnUserPromptWithDelivered,
  filterS2ToolsForCapabilities,
  getS2ToolDescriptor,
  S2_TOOL_DESCRIPTORS,
  type ComposedDeliveredUserMessage,
  type S2DeliveredQueuedMessage,
} from "../../../../packages/cognition/src/index.ts";
import {
  attenuateBotCapPreset,
  DEFAULT_BOT_CAP_PRESET,
  normalizeBotHarness,
  S2_TOOL_NAMES,
  type Bot,
  type BotCapPreset,
  type S2PromptBundle,
  type SpaceBot,
  type TurnWeight,
} from "../../../../packages/contracts/src/index.ts";
import type { Right } from "../../../../packages/kernel/src/index.ts";
import { redactOutboundWireText, type ExecutorPort } from "../../../../packages/ports/src/executor/index.ts";
import {
  classifyTurnWeight,
  selectLightweightToolsWithActivation,
  selectTurnTools,
  type ToolSelectionResult,
  type TurnToolDefinition,
} from "../../../../packages/ports/src/model/index.ts";
import type { OutboundLeakFirewall, OutputRedactor, PreSendSecretScanner } from "../../../../packages/secrets/src/index.ts";
import { inspectSensitiveWritePayload } from "../security/sensitive-write-guard.ts";
import type { RouteSafeDaemonDeps } from "../types.ts";
import { filterToolsForBot, filterToolsForPreparedSpeaker, type PreparedSpaceTurnSpeaker } from "./bot-turn.ts";
import { EXTERNAL_CLI_HARNESSES, resolveProviderEgressOrigins } from "./executor-failover-runner.ts";
import { isConfiguredExternalHarnessRunnable, SILAN_TURN_TOOLS } from "./tools.ts";

export const S2_TOOL_NAME_SET = new Set<string>(S2_TOOL_NAMES);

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
 * Wave E2 Standalone Routing Gate (`Plan §3.7` + `§4.3` + `Minor-2`).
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

export function s2DescriptorsToTurnTools(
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
