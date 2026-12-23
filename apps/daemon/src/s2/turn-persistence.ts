import type { ToolCall } from "@earendil-works/pi-ai";
import {
  createBuiltinS2ToolRegistry,
  type S2HistoryMessage,
  type S2ToolRegistry,
} from "../../../../packages/cognition/src/index.ts";
import {
  S2SuspendedFiberStateSchema,
  type Bot,
  type BotCapPreset,
  type S2PersistedHistoryMessage,
  type S2PersistedVaultEntry,
  type S2SoftHarnessPolicy,
  type Space,
  type ThinkingEffort,
  type TurnWeight,
} from "../../../../packages/contracts/src/index.ts";
import {
  CompartmentEnvelopeStore,
  assertArtifactsDirIntegrity,
} from "../../../../packages/ports/src/effects/index.ts";
import {
  redactOutboundWireText,
  redactOutboundWireUnknown,
  type ExecutorStepResult,
} from "../../../../packages/ports/src/executor/index.ts";
import type { ModelTurnMessage } from "../../../../packages/ports/src/model/index.ts";
import type { OutputRedactor } from "../../../../packages/secrets/src/index.ts";
import { computeSpaceMandateFingerprint } from "../services/trust-cells.ts";
import { isBotCompartmentShredded, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { discoverSpaceMcpS2Tools } from "./mcp-plugin.ts";
import type { RuntimeS2RunConfig } from "./space-instructions.ts";
import {
  loadRecentS2Trajectories,
  loadS2ConversationVault,
  saveS2ConversationVault,
  saveS2ResumeSnapshot,
  saveS2TurnTrajectory,
  scrubAndRepairPersistedHistory,
} from "./trajectory-store.ts";
import { listBotTurnsPaginatedInDb } from "../stores/settings.ts";
import type { DaemonAuthContext, RouteMemoryWikiDeps, RouteSafeDaemonDeps, RouteStorageCoreDeps } from "../types.ts";

export function collectShreddedExclusions(
  deps: Pick<RouteStorageCoreDeps, "store"> & Pick<RouteMemoryWikiDeps, "memoryStore">,
): {
  excludedBotIds: Set<string>;
  excludedCompartmentIds: Set<string>;
} {
  const excludedBotIds = new Set<string>();
  const excludedCompartmentIds = new Set<string>();
  for (const b of deps.store.bots.listBots({ includeArchived: true })) {
    if (isBotCompartmentShredded(deps, b)) {
      excludedBotIds.add(b.id);
      excludedCompartmentIds.add(b.compartmentId);
    }
  }
  for (const sp of deps.store.listSpaces({ includeArchived: true })) {
    if (isSpaceCompartmentShredded(deps, sp)) excludedCompartmentIds.add(sp.compartmentId);
  }
  for (const p of deps.store.listPendingShredCompartments()) excludedCompartmentIds.add(p.compartmentId);
  return { excludedBotIds, excludedCompartmentIds };
}

export interface S2HistoryOrigin {
  readonly botId: string | null;
  readonly botCompartmentId: string | null;
}

function clampToolName128(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length <= 128) return trimmed || "unknown_tool";
  let end = 128;
  const code = trimmed.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return trimmed.slice(0, end).trim() || "unknown_tool";
}

export function toRedactedPersistedHistory(
  history: readonly S2HistoryMessage[],
  authRed?: OutputRedactor,
  outRed?: OutputRedactor,
  defaultOrigin?: S2HistoryOrigin,
): S2PersistedHistoryMessage[] {
  return history.map((m) => {
    const isPrior = m.isCurrentTurn === false;
    const producerBotId = isPrior
      ? (m.producerBotId ?? null)
      : (m.producerBotId !== undefined ? m.producerBotId : (defaultOrigin?.botId ?? null));
    const producerCompartmentId = isPrior
      ? (m.producerCompartmentId ?? null)
      : (m.producerCompartmentId !== undefined ? m.producerCompartmentId : (defaultOrigin?.botCompartmentId ?? null));
    return {
      role: m.role,
      content: redactOutboundWireText(m.content, authRed, outRed),
      ...(m.toolCallId !== undefined ? { toolCallId: m.toolCallId } : {}),
      ...(m.toolName !== undefined ? { toolName: clampToolName128(m.toolName) } : {}),
      ...(m.isError !== undefined ? { isError: m.isError } : {}),
      ...(m.timestampMs !== undefined ? { timestampMs: m.timestampMs } : {}),
      producerBotId,
      producerCompartmentId,
      ...(m.contributingBotIds?.length ? { contributingBotIds: [...m.contributingBotIds] } : {}),
      ...(m.contributingCompartmentIds?.length ? { contributingCompartmentIds: [...m.contributingCompartmentIds] } : {}),
      isCurrentTurn: isPrior ? false : true,
      ...(m.sections
        ? {
            sections: Object.fromEntries(
              Object.entries(m.sections).map(([k, v]) => [k, v === null ? null : redactOutboundWireText(v, authRed, outRed)]),
            ),
          }
        : {}),
      ...(m.toolsAdded?.length ? { toolsAddedNames: m.toolsAdded.map((t) => t.name) } : {}),
      ...(m.toolsRemoved?.length ? { toolsRemovedNames: m.toolsRemoved.map((t) => t.name) } : {}),
      ...(m.toolCalls?.length
        ? {
            toolCalls: m.toolCalls.map((tc) => ({
              id: tc.id,
              name: clampToolName128(tc.name),
              arguments: redactOutboundWireUnknown(tc.arguments, authRed, outRed) as Record<string, unknown>,
            })),
          }
        : {}),
    };
  });
}

export function toRedactedVaultEntries(
  entries: readonly S2PersistedVaultEntry[],
  bot: Bot | null,
  authRed?: OutputRedactor,
  outRed?: OutputRedactor,
): S2PersistedVaultEntry[] {
  return entries.map((e) => ({
    ...e,
    toolName: clampToolName128(e.toolName),
    rawContent: redactOutboundWireText(e.rawContent, authRed, outRed),
    inlineContent: redactOutboundWireText(e.inlineContent, authRed, outRed),
    producerBotId: e.producerBotId !== undefined ? e.producerBotId : (bot?.id ?? null),
    producerCompartmentId: e.producerCompartmentId !== undefined ? e.producerCompartmentId : (bot?.compartmentId ?? null),
  }));
}

function persistedToModelHistory(msgs: readonly S2PersistedHistoryMessage[], fallbackOrigin: S2HistoryOrigin): ModelTurnMessage[] {
  const out: ModelTurnMessage[] = [];
  for (const m of msgs) {
    if (m.role === "system") continue;
    const prov = {
      producerBotId: m.producerBotId !== undefined ? m.producerBotId : fallbackOrigin.botId,
      producerCompartmentId: m.producerCompartmentId !== undefined ? m.producerCompartmentId : fallbackOrigin.botCompartmentId,
      ...(m.contributingBotIds?.length ? { contributingBotIds: [...m.contributingBotIds] } : {}),
      ...(m.contributingCompartmentIds?.length ? { contributingCompartmentIds: [...m.contributingCompartmentIds] } : {}),
      isCurrentTurn: false,
    };
    if (m.role === "toolResult") {
      out.push({
        role: "toolResult",
        toolCallId: m.toolCallId ?? "unknown",
        toolName: m.toolName ?? "tool",
        content: m.content,
        isError: m.isError,
        timestampMs: m.timestampMs,
        ...prov,
      });
    } else if (m.role === "assistant") {
      out.push({
        role: "assistant",
        content: m.content,
        ...(m.toolCalls?.length
          ? { toolCalls: m.toolCalls.map((tc) => ({ type: "toolCall" as const, id: tc.id, name: tc.name, arguments: tc.arguments as ToolCall["arguments"] })) }
          : {}),
        timestampMs: m.timestampMs,
        ...prov,
      });
    } else {
      out.push({ role: "user", content: m.content, timestampMs: m.timestampMs, ...prov });
    }
  }
  return out;
}

export async function prepareS2TurnHydrationAndMcp(params: {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  space: Space | null;
  bot: Bot | null;
  compartmentId: string;
  conversationId: string;
  runId: string;
  turnId: string;
  turnWeight: TurnWeight;
  usingLegacyToolSet: boolean;
  capCeiling: BotCapPreset;
  policy: S2SoftHarnessPolicy;
  history: readonly ModelTurnMessage[];
  baseAuthorizedTools: readonly string[];
  baseInitialMountedTools: readonly string[];
  enableExplicitDirectoryGrants?: boolean;
  redactor?: OutputRedactor;
  onBeforeMutatingEffect?: (effectRef: string) => void;
}): Promise<{
  s2ToolRegistry?: S2ToolRegistry;
  authorizedTools: string[];
  initialMountedTools: string[];
  enrichedHistory: ModelTurnMessage[];
  initialVaultEntries: S2PersistedVaultEntry[];
}> {
  const { deps, space, bot, compartmentId, conversationId } = params;
  const { excludedBotIds, excludedCompartmentIds } = collectShreddedExclusions(deps);
  const initialVaultEntries = loadS2ConversationVault({
    dataDir: deps.dataDir, kernel: deps.kernel, compartmentId, conversationId, excludedBotIds, excludedCompartmentIds,
  });

  // Enrich prior conversation turns with persisted tool trajectories (<= 4 recent turns / <= 8,000t) & embed per-message provenance (`RT3-W3-B1`).
  const defaultPriorBotId = space === null ? (bot?.id ?? null) : null;
  const defaultPriorBotCmp = space === null ? (bot?.compartmentId ?? null) : null;
  let enrichedHistory: ModelTurnMessage[] = params.history.map((m) => ({
    ...m,
    producerBotId: m.producerBotId !== undefined ? m.producerBotId : defaultPriorBotId,
    producerCompartmentId: m.producerCompartmentId !== undefined ? m.producerCompartmentId : defaultPriorBotCmp,
    isCurrentTurn: false,
  }));
  const priorTurns = space
    ? deps.store.listChatTurns(space.id, conversationId, 12)
    : bot
      ? deps.store.listBotTurnsPaginated(bot.id, { conversationId, limit: 12, excludedBotIds, excludedCompartmentIds })
      : [];
  if (priorTurns.length > 0 && params.history.length === priorTurns.length * 2) {
    const trajs = loadRecentS2Trajectories({
      dataDir: deps.dataDir, kernel: deps.kernel, compartmentId, conversationId,
      turnIds: priorTurns.map((t) => t.id), excludedBotIds, excludedCompartmentIds,
    });
    const trajByTurnId = new Map(trajs.map((t) => [t.turnId, t]));
    const rebuilt: ModelTurnMessage[] = [];
    for (let i = 0; i < priorTurns.length; i += 1) {
      const prior = priorTurns[i]!;
      const traj = trajByTurnId.get(prior.id);
      const speakerBotId = prior.speaker?.kind === "bot" ? (prior.speaker.botId ?? null) : null;
      const turnBotId = traj?.botId ?? speakerBotId ?? defaultPriorBotId;
      const turnBotCmp =
        traj?.botCompartmentId ??
        (turnBotId ? (deps.store.bots.getBot(turnBotId)?.compartmentId ?? null) : null);
      const origin: S2HistoryOrigin = { botId: turnBotId, botCompartmentId: turnBotCmp };
      if (traj && traj.messages.some((m) => m.role === "toolResult")) {
        rebuilt.push(...persistedToModelHistory(traj.messages, origin));
      } else {
        rebuilt.push(
          { ...params.history[i * 2]!, producerBotId: origin.botId, producerCompartmentId: origin.botCompartmentId, isCurrentTurn: false },
          { ...params.history[i * 2 + 1]!, producerBotId: origin.botId, producerCompartmentId: origin.botCompartmentId, isCurrentTurn: false },
        );
      }
    }
    enrichedHistory = rebuilt;
  }

  const authorizedTools = [...params.baseAuthorizedTools];
  const initialMountedTools = [...params.baseInitialMountedTools];
  if (params.usingLegacyToolSet) {
    return { authorizedTools, initialMountedTools, enrichedHistory, initialVaultEntries };
  }

  const registry = createBuiltinS2ToolRegistry({
    enableExplicitDirectoryGrants: params.enableExplicitDirectoryGrants === true,
  });
  if (space !== null) {
    const mcp = await discoverSpaceMcpS2Tools({
      deps, space, bot, auth: params.auth, runId: params.runId, conversationId, turnId: params.turnId,
      capCeiling: bot || !params.auth.isHuman ? params.capCeiling : undefined, policy: params.policy,
      redactor: params.redactor, outboundRedactor: deps.redactor,
      onBeforeMutatingEffect: params.onBeforeMutatingEffect,
    });
    const whitelist = bot?.toolWhitelist?.length ? new Set(bot.toolWhitelist) : null;
    const allowedMcp = whitelist ? mcp.bindings.filter((b) => whitelist.has(b.safeName)) : mcp.bindings;
    if (allowedMcp.length > 0) {
      registry.registerMany(allowedMcp.map((b) => b.executable));
      const allowedSet = new Set(allowedMcp.map((b) => b.safeName));
      for (const b of allowedMcp) {
        if (!authorizedTools.includes(b.safeName)) authorizedTools.push(b.safeName);
      }
      if (params.turnWeight === "heavyweight") {
        for (const name of mcp.initialMountedNames) {
          if (allowedSet.has(name) && !initialMountedTools.includes(name)) initialMountedTools.push(name);
        }
      }
    }
  }
  return { s2ToolRegistry: registry, authorizedTools, initialMountedTools, enrichedHistory, initialVaultEntries };
}

export function persistS2TurnOutcome(params: {
  deps: RouteSafeDaemonDeps;
  space: Space | null;
  bot: Bot | null;
  compartmentId: string;
  conversationId: string;
  turnId: string;
  runId: string;
  actorId: string;
  actorScope: string;
  provider: string;
  modelId: string;
  turnWeight: TurnWeight;
  thinkingEffort?: ThinkingEffort;
  maxTokens?: number;
  maxSpendUsdPerTurn: number | null;
  staticSystemPrefix: string;
  dynamicContext: string;
  s2RunConfig: RuntimeS2RunConfig;
  priorStepsOffset?: number;
  priorCostOffset?: number;
  stepResult: ExecutorStepResult;
  redactor?: OutputRedactor;
  validateRunBasis: () => { ok: true } | { ok: false; reason: string };
}): void {
  const { deps, space, bot, compartmentId, stepResult } = params;
  if (stepResult.harness !== "s2" || !params.validateRunBasis().ok) return;
  const nowMs = (deps.nowMs ?? Date.now)();
  const currentOrigin: S2HistoryOrigin = { botId: bot?.id ?? null, botCompartmentId: bot?.compartmentId ?? null };
  const fullHistory = stepResult.s2History ?? [];
  const persistedFull = toRedactedPersistedHistory(fullHistory, params.redactor, deps.redactor, currentOrigin);
  const firstCurrentIdx = persistedFull.findIndex((m) => m.isCurrentTurn !== false);
  const startIdx = firstCurrentIdx >= 0 ? firstCurrentIdx : persistedFull.length;
  const turnMessages = scrubAndRepairPersistedHistory(
    persistedFull.filter((m) => m.isCurrentTurn !== false),
  ).messages;
  const safeFinalText = redactOutboundWireText(stepResult.text, params.redactor, deps.redactor);
  if (safeFinalText.trim().length > 0) {
    const last = turnMessages[turnMessages.length - 1];
    if (!last || last.role !== "assistant" || last.content !== safeFinalText) {
      turnMessages.push({
        role: "assistant",
        content: safeFinalText,
        timestampMs: nowMs,
        producerBotId: currentOrigin.botId,
        producerCompartmentId: currentOrigin.botCompartmentId,
        isCurrentTurn: true,
      });
    }
  }
  const safeVaultEntries = stepResult.s2VaultEntries?.length
    ? toRedactedVaultEntries(stepResult.s2VaultEntries, bot, params.redactor, deps.redactor)
    : [];

  if (stepResult.s2Trace) {
    try {
      saveS2TurnTrajectory({
        dataDir: deps.dataDir, kernel: deps.kernel,
        trajectory: {
          version: 1, turnId: params.turnId, runId: params.runId, conversationId: params.conversationId,
          spaceId: space?.id ?? null, botId: bot?.id ?? null, botCompartmentId: bot?.compartmentId ?? null,
          compartmentId, actorId: params.actorId,
          promptBundleHash: stepResult.s2Trace.promptBundleHash ?? params.s2RunConfig.promptBundleHash,
          policyHash: stepResult.s2Trace.policyHash ?? params.s2RunConfig.policyHash,
          messages: turnMessages,
          trace: stepResult.s2Trace, createdAtMs: nowMs,
        },
      });
    } catch { /* isolated non-fatal persistence */ }
  }
  if (safeVaultEntries.length > 0) {
    try {
      saveS2ConversationVault({
        dataDir: deps.dataDir, kernel: deps.kernel, compartmentId, conversationId: params.conversationId,
        spaceId: space?.id ?? null, botId: space === null ? (bot?.id ?? null) : null,
        newEntries: safeVaultEntries, nowMs,
      });
    } catch { /* isolated non-fatal persistence */ }
  }
  if (stepResult.suspendedFiberId && space !== null && stepResult.s2PendingToolCallId) {
    try {
      const fiberId = stepResult.suspendedFiberId;
      saveS2ResumeSnapshot({
        dataDir: deps.dataDir, kernel: deps.kernel,
        snapshot: {
          version: 1, fiberId, runId: params.runId, turnId: params.turnId, conversationId: params.conversationId,
          spaceId: space.id, compartmentId: space.compartmentId, botId: bot?.id ?? null,
          botCompartmentId: bot?.compartmentId ?? null, actorId: params.actorId, actorScope: params.actorScope,
          provider: params.provider, modelId: params.modelId, turnWeight: params.turnWeight,
          ...(params.thinkingEffort ? { thinkingEffort: params.thinkingEffort } : {}),
          ...(params.maxTokens !== undefined ? { maxTokens: params.maxTokens } : {}),
          staticSystemPrefix: params.staticSystemPrefix, dynamicContext: params.dynamicContext,
          ...(params.s2RunConfig.workspaceSummary
            ? {
                workspaceSummary: {
                  ...(params.s2RunConfig.workspaceSummary.spaceName !== undefined ? { spaceName: params.s2RunConfig.workspaceSummary.spaceName } : {}),
                  ...(params.s2RunConfig.workspaceSummary.mountedFolderCount !== undefined ? { mountedFolderCount: params.s2RunConfig.workspaceSummary.mountedFolderCount } : {}),
                  ...(params.s2RunConfig.workspaceSummary.capabilitiesSummary !== undefined ? { capabilitiesSummary: [...params.s2RunConfig.workspaceSummary.capabilitiesSummary] } : {}),
                },
              }
            : {}),
          ...(params.s2RunConfig.spaceInstructions ? { spaceInstructions: params.s2RunConfig.spaceInstructions } : {}),
          pendingToolCallId: stepResult.s2PendingToolCallId,
          pendingToolName: clampToolName128(stepResult.s2PendingToolName ?? "files_patch_batch"),
          history: persistedFull,
          mountedToolNames: stepResult.s2MountedToolNames ?? [], authorizedToolNames: stepResult.s2AuthorizedToolNames ?? [],
          promptBundleHash: params.s2RunConfig.promptBundleHash, policyHash: params.s2RunConfig.policyHash,
          authorityEpoch: deps.kernel.getAuthorityEpoch(), mandateFingerprint: computeSpaceMandateFingerprint(deps.store, space.id),
          priorStepsExecuted: (params.priorStepsOffset ?? 0) + (stepResult.s2Trace?.stepsExecuted ?? 0),
          priorCostUsd: (params.priorCostOffset ?? 0) + (stepResult.usage.costUsd ?? 0),
          maxSpendUsdPerTurn: params.maxSpendUsdPerTurn, turnHistoryStartIndex: startIdx, vaultSnapshot: safeVaultEntries, createdAtMs: nowMs,
        },
      });
      assertArtifactsDirIntegrity(deps.dataDir, space.compartmentId);
      const envStore = new CompartmentEnvelopeStore({ dataDir: deps.dataDir, kernel: deps.kernel });
      const rawFiber = envStore.loadCompartmentArtifact(space.compartmentId, "sessions", `s2_fiber_${fiberId}`);
      const parsedFiber = S2SuspendedFiberStateSchema.safeParse(rawFiber);
      if (parsedFiber.success) {
        envStore.saveCompartmentArtifact(
          space.compartmentId, "sessions", `s2_fiber_${fiberId}`,
          { ...parsedFiber.data, pendingToolCallId: stepResult.s2PendingToolCallId, conversationId: params.conversationId, turnId: params.turnId, hasResumeSnapshot: true, updatedAtMs: nowMs },
          nowMs,
        );
      }
    } catch { /* isolated non-fatal persistence */ }
  }
}
