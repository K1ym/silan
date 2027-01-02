import type { ToolCall } from "@earendil-works/pi-ai";
import {
  computeCoEditManifestDigest,
  createBuiltinS2ToolRegistry,
  type S2HistoryMessage,
  type S2ToolRegistry,
} from "../../../../packages/cognition/src/index.ts";
import {
  BatchCoEditManifestSchema,
  S2_PERSISTED_TRAJECTORY_MAX_TOKENS,
  S2PersistedTurnTrajectorySchema,
  S2SuspendedFiberStateSchema,
  type Bot,
  type BotCapPreset,
  type S2ExecutionTrace,
  type S2PersistedHistoryMessage,
  type S2PersistedVaultEntry,
  type S2PromptBundle,
  type S2SoftHarnessPolicy,
  type S2ToolCallTrace,
  type Space,
  type ThinkingEffort,
  type TurnWeight,
} from "../../../../packages/contracts/src/index.ts";
import type { MemoryAccessContext } from "../../../../packages/memory/src/index.ts";
import { NoteBoundaryError } from "../../../../packages/notes/src/index.ts";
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
import { inspectExecutorOutputPayload } from "../security/sensitive-write-guard.ts";
import type { ActiveWorkTouchedTarget } from "./active-work-store.ts";
import {
  persistCompactionCheckpointFromTurn,
  resolveCrossTurnCompactionContinuity,
} from "./compaction-continuity.ts";
import { buildSpaceAsyncSubtaskS2Tools } from "./delegation-plugin.ts";
import { discoverSpaceMcpS2Tools } from "./mcp-plugin.ts";
import {
  collectShreddedExclusions,
  estimateModelHistoryTokens,
  PRIOR_HISTORY_FETCH_MIN_TURNS,
  type PriorConversationTurnSummary,
  type SelectedPriorHistoryWindow,
} from "./prior-history.ts";
import { isS2FiberShredded } from "./saga-backend.ts";
import { isPersonalInboxSpace } from "./context-space.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import type { RuntimeS2RunConfig } from "./space-instructions.ts";
import {
  buildTraceArtifactId,
  isPersistedOriginExcluded,
  loadRecentS2Trajectories,
  loadS2ConversationVault,
  saveS2ConversationVault,
  saveS2ResumeSnapshot,
  saveS2TurnTrajectory,
  scrubAndRepairPersistedHistory,
  type S2ResumeAttachmentSegmentRef,
} from "./trajectory-store.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";

export { collectShreddedExclusions };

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
    const rawThinking =
      m.role === "assistant" && typeof (m as { thinking?: unknown }).thinking === "string"
        ? ((m as { thinking?: string }).thinking ?? "")
        : "";
    const safeMsgThinking = rawThinking.trim().length > 0 ? redactOutboundWireText(rawThinking, authRed, outRed) : "";
    return {
      role: m.role,
      content: redactOutboundWireText(m.content, authRed, outRed),
      ...(safeMsgThinking.trim().length > 0 ? { thinking: safeMsgThinking } : {}),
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
  promptBundle?: S2PromptBundle;
  history: readonly ModelTurnMessage[];
  priorHistoryWindow?: SelectedPriorHistoryWindow;
  baseAuthorizedTools: readonly string[];
  baseInitialMountedTools: readonly string[];
  enableExplicitDirectoryGrants?: boolean;
  delegationDepth?: number;
  provider?: string;
  modelId?: string;
  userPrompt?: string;
  taskId?: string;
  memoryCtx?: MemoryAccessContext;
  redactor?: OutputRedactor;
  onBeforeMutatingEffect?: (effectRef: string) => void;
}): Promise<{
  s2ToolRegistry?: S2ToolRegistry;
  authorizedTools: string[];
  initialMountedTools: string[];
  enrichedHistory: ModelTurnMessage[];
  initialVaultEntries: S2PersistedVaultEntry[];
  omittedHistoryContextBlock?: string;
}> {
  const { deps, space, bot, compartmentId, conversationId } = params;
  const { excludedBotIds, excludedCompartmentIds } = collectShreddedExclusions(deps);
  const initialVaultEntries = loadS2ConversationVault({
    dataDir: deps.dataDir, kernel: deps.kernel, compartmentId, conversationId, excludedBotIds, excludedCompartmentIds,
    callerBotId: bot?.id ?? null, callerBotCompartmentId: bot?.compartmentId ?? null,
  });

  // Enrich prior conversation turns with persisted tool trajectories (<= 4 recent turns / <= 8,000t, bounded by context budget) & embed per-message provenance (`RT3-W3-B1`).
  const defaultPriorBotId = space === null ? (bot?.id ?? null) : null;
  const defaultPriorBotCmp = space === null ? (bot?.compartmentId ?? null) : null;
  let enrichedHistory: ModelTurnMessage[] = params.history.map((m) => ({
    ...m,
    producerBotId: m.producerBotId !== undefined ? m.producerBotId : defaultPriorBotId,
    producerCompartmentId: m.producerCompartmentId !== undefined ? m.producerCompartmentId : defaultPriorBotCmp,
    isCurrentTurn: false,
  }));
  const fallbackTurnLimit = Math.max(
    1,
    Math.min(200, Math.floor(params.history.length / 2) || PRIOR_HISTORY_FETCH_MIN_TURNS),
  );
  const priorTurns: readonly PriorConversationTurnSummary[] = params.priorHistoryWindow
    ? params.priorHistoryWindow.priorTurns
    : space
      ? deps.store.listSpaceTurnsPaginated(space.id, {
          conversationId,
          limit: fallbackTurnLimit,
          excludedBotIds,
          excludedCompartmentIds,
        })
      : bot
        ? deps.store.listBotTurnsPaginated(bot.id, {
            conversationId,
            limit: fallbackTurnLimit,
            excludedBotIds,
            excludedCompartmentIds,
          })
        : [];
  if (priorTurns.length > 0 && params.history.length === priorTurns.length * 2) {
    const rawPriorTokens =
      params.priorHistoryWindow?.rawPriorHistoryTokens ?? estimateModelHistoryTokens(params.history);
    const availableExpansionTokens =
      params.priorHistoryWindow !== undefined
        ? Math.max(0, params.priorHistoryWindow.effectiveInlineBudgetTokens - rawPriorTokens)
        : undefined;
    const trajMaxTokens =
      availableExpansionTokens !== undefined
        ? Math.min(S2_PERSISTED_TRAJECTORY_MAX_TOKENS, rawPriorTokens + availableExpansionTokens)
        : undefined;
    const trajs =
      trajMaxTokens === 0
        ? []
        : loadRecentS2Trajectories({
            dataDir: deps.dataDir, kernel: deps.kernel, compartmentId, conversationId,
            turnIds: priorTurns.map((t) => t.id), excludedBotIds, excludedCompartmentIds,
            ...(trajMaxTokens !== undefined ? { maxTokens: trajMaxTokens } : {}),
          });
    const trajByTurnId = new Map(trajs.map((t) => [t.turnId, t]));
    const origins: S2HistoryOrigin[] = priorTurns.map((prior) => {
      const traj = trajByTurnId.get(prior.id);
      const speakerBotId = prior.speaker?.kind === "bot" ? (prior.speaker.botId ?? null) : null;
      const turnBotId = traj?.botId ?? speakerBotId ?? defaultPriorBotId;
      const turnBotCmp =
        traj?.botCompartmentId ??
        (turnBotId ? (deps.store.bots.getBot(turnBotId)?.compartmentId ?? null) : null);
      return { botId: turnBotId, botCompartmentId: turnBotCmp };
    });
    const expandedByIndex = new Map<number, ModelTurnMessage[]>();
    let expansionUsed = 0;
    for (let i = priorTurns.length - 1; i >= 0; i -= 1) {
      const prior = priorTurns[i]!;
      const traj = trajByTurnId.get(prior.id);
      if (!traj || (traj.trace.l2CompactionsTriggered ?? 0) > 0 || !traj.messages.some((m) => m.role === "toolResult")) continue;
      const candidateMsgs = persistedToModelHistory(traj.messages, origins[i]!);
      if (availableExpansionTokens !== undefined) {
        const rawPairTokens = estimateModelHistoryTokens([params.history[i * 2]!, params.history[i * 2 + 1]!]);
        const delta = Math.max(0, estimateModelHistoryTokens(candidateMsgs) - rawPairTokens);
        if (expansionUsed + delta > availableExpansionTokens) continue;
        expansionUsed += delta;
      }
      expandedByIndex.set(i, candidateMsgs);
    }
    const rebuilt: ModelTurnMessage[] = [];
    for (let i = 0; i < priorTurns.length; i += 1) {
      const expanded = expandedByIndex.get(i);
      if (expanded) {
        rebuilt.push(...expanded);
      } else {
        const origin = origins[i]!;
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
  const buildContinuityBlock = (canActivateTools: boolean): string | undefined =>
    resolveCrossTurnCompactionContinuity({
      deps,
      auth: params.auth,
      space,
      bot,
      compartmentId,
      conversationId,
      priorHistoryWindow: params.priorHistoryWindow,
      enrichedHistory,
      initialVaultEntries,
      usingLegacyToolSet: params.usingLegacyToolSet,
      authorizedTools,
      initialMountedTools,
      canActivateTools,
      promptBundle: params.promptBundle,
      redactor: params.redactor,
      memoryCtx: params.memoryCtx,
      excludedBotIds,
      excludedCompartmentIds,
    }).contextBlock;
  if (params.usingLegacyToolSet) {
    const omittedHistoryContextBlock = buildContinuityBlock(false);
    return {
      authorizedTools,
      initialMountedTools,
      enrichedHistory,
      initialVaultEntries,
      ...(omittedHistoryContextBlock ? { omittedHistoryContextBlock } : {}),
    };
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
    const subtaskTools = buildSpaceAsyncSubtaskS2Tools({
      deps,
      auth: params.auth,
      space,
      bot,
      runId: params.runId,
      turnId: params.turnId,
      conversationId,
      capCeiling: params.capCeiling,
      delegationDepth: params.delegationDepth,
      provider: params.provider,
      modelId: params.modelId,
      userPrompt: params.userPrompt,
      taskId: params.taskId,
      onBeforeMutatingEffect: params.onBeforeMutatingEffect,
    });
    if (subtaskTools.tools.length > 0) {
      registry.registerMany(subtaskTools.tools);
      for (const name of subtaskTools.toolNames) {
        if (!authorizedTools.includes(name)) authorizedTools.push(name);
      }
    }
  }
  const canActivateTools =
    registry.has("activate_tools") && params.capCeiling.allowedRights.includes("ReadPlain");
  const omittedHistoryContextBlock = buildContinuityBlock(canActivateTools);
  return {
    s2ToolRegistry: registry,
    authorizedTools,
    initialMountedTools,
    enrichedHistory,
    initialVaultEntries,
    ...(omittedHistoryContextBlock ? { omittedHistoryContextBlock } : {}),
  };
}

const COMMITTED_CONTINUATION_BATCH_STATUSES = new Set<string>([
  "committed",
  "undone",
  "undo_partial_conflict",
]);

/**
 * On a verified same-(space, conversation, turn, run, actor) continuation (`priorStepsOffset !== undefined`),
 * carries forward ONLY verified committed direct note writes and verifiable committed note-bearing batch refs
 * from the prior `s2_trace_<turnId>` without resurrecting old suspended fibers, approvals, staged/rejected/
 * ambiguous batches, raw text, or purged/excluded origins.
 */
function mergePriorContinuationTrace(params: {
  deps: RouteSafeDaemonDeps;
  space: Space | null;
  bot: Bot | null;
  compartmentId: string;
  conversationId: string;
  turnId: string;
  runId: string;
  actorId: string;
  priorStepsOffset?: number;
  nextTrace: S2ExecutionTrace;
}): S2ExecutionTrace {
  const { deps, space, bot, compartmentId, conversationId, turnId, runId, actorId, nextTrace } = params;
  if (
    params.priorStepsOffset === undefined ||
    space === null ||
    bot !== null ||
    space.spaceKind !== "personal" ||
    space.status !== "active" ||
    space.lifecycleState !== "active" ||
    space.archivedAtMs !== null ||
    space.compartmentId !== compartmentId ||
    deps.kernel.isClockTrapped()
  ) {
    return nextTrace;
  }

  const { excludedBotIds, excludedCompartmentIds } = collectShreddedExclusions(deps);
  if (excludedCompartmentIds.has(compartmentId)) return nextTrace;

  let envStore: CompartmentEnvelopeStore;
  let rawPrior: unknown;
  try {
    assertArtifactsDirIntegrity(deps.dataDir, compartmentId);
    envStore = new CompartmentEnvelopeStore({ dataDir: deps.dataDir, kernel: deps.kernel });
    rawPrior = envStore.loadCompartmentArtifact<unknown>(compartmentId, "sessions", buildTraceArtifactId(turnId));
  } catch {
    return nextTrace;
  }
  if (!rawPrior) return nextTrace;

  const parsedPrior = S2PersistedTurnTrajectorySchema.safeParse(rawPrior);
  if (!parsedPrior.success) return nextTrace;
  const prior = parsedPrior.data;
  if (
    prior.turnId !== turnId ||
    prior.runId !== runId ||
    prior.trace.runId !== runId ||
    prior.conversationId !== conversationId ||
    prior.spaceId !== space.id ||
    prior.compartmentId !== compartmentId ||
    prior.actorId !== actorId ||
    prior.botId !== null ||
    prior.botCompartmentId !== null ||
    prior.messages.some((m) => isPersistedOriginExcluded(m, excludedBotIds, excludedCompartmentIds))
  ) {
    return nextTrace;
  }

  const isInboxSpace = isPersonalInboxSpace(space);
  const isLiveOwnedNote = (noteId: string): boolean => {
    try {
      const note = isInboxSpace
        ? deps.noteStore.getNote(noteId)
        : deps.noteStore.getNote(noteId, { spaceId: space.id });
      if (!note || note.id !== noteId || note.wikiStatus === "archived" || excludedCompartmentIds.has(note.compartmentId)) {
        return false;
      }
      if (!isInboxSpace) {
        return note.spaceId === space.id && note.compartmentId === compartmentId;
      }
      const noteSpace = deps.store.getSpace(note.spaceId);
      return Boolean(
        noteSpace &&
          noteSpace.spaceKind === "personal" &&
          noteSpace.status === "active" &&
          noteSpace.lifecycleState === "active" &&
          noteSpace.archivedAtMs === null &&
          noteSpace.compartmentId === note.compartmentId &&
          !isSpaceCompartmentShredded(deps, noteSpace) &&
          !excludedCompartmentIds.has(noteSpace.compartmentId),
      );
    } catch (err) {
      if (err instanceof NoteBoundaryError) return false;
      return false;
    }
  };

  const isVerifiedCommittedNoteBatch = (batchId: string): boolean => {
    let rawBatch: unknown;
    try {
      rawBatch = envStore.loadCompartmentArtifact<unknown>(compartmentId, "sessions", `batch_${batchId}`);
    } catch {
      return false;
    }
    if (!rawBatch) return false;
    const parsedBatch = BatchCoEditManifestSchema.safeParse(rawBatch);
    if (!parsedBatch.success) return false;
    const batch = parsedBatch.data;
    if (
      !COMMITTED_CONTINUATION_BATCH_STATUSES.has(batch.status) ||
      batch.batchId !== batchId ||
      batch.spaceId !== space.id ||
      batch.compartmentId !== compartmentId ||
      batch.botId !== null ||
      batch.botCompartmentId !== null ||
      batch.actorId !== actorId ||
      batch.actorScope !== "silan:brain" ||
      batch.ownership.ownerSpaceId !== space.id ||
      batch.ownership.ownerBotId !== null ||
      batch.ownership.runId !== runId ||
      (batch.fiberId !== null && isS2FiberShredded(deps.store, space.id, batch.fiberId)) ||
      batch.ambiguousEffectIds.length > 0 ||
      batch.notes.length === 0 ||
      batch.priorNoteSnapshots.length === 0 ||
      computeCoEditManifestDigest(batch) !== batch.manifestDigestSha256
    ) {
      return false;
    }
    const hasAmbiguousFile = batch.files.some((f) => {
      if (f.commitState === "outcome_unknown") return true;
      try {
        const st = deps.kernel.getEffect(f.preassignedEffectId)?.state;
        return st === "OutcomeUnknown" || st === "Dispatched";
      } catch {
        return true;
      }
    });
    if (hasAmbiguousFile) return false;
    const snapIds = new Set(batch.priorNoteSnapshots.map((s) => s.noteId));
    return batch.notes.some((n) => snapIds.has(n.noteId) && isLiveOwnedNote(n.noteId));
  };

  const carriedCalls: S2ToolCallTrace[] = [];
  const noteCallIdx = new Map<string, number>();
  const carriedBatchIds: string[] = [];
  const seenBatchIds = new Set<string>(nextTrace.batchIds);
  for (const c of nextTrace.toolCalls) {
    if (c.batchId) seenBatchIds.add(c.batchId);
  }

  for (const call of prior.trace.toolCalls) {
    if ((call.toolName === "note_patch_blocks" || call.toolName === "note_create") && call.status === "ok" && call.noteId) {
      if (!isLiveOwnedNote(call.noteId)) continue;
      const sanitized: S2ToolCallTrace = {
        stepIndex: call.stepIndex,
        callId: call.callId,
        toolName: call.toolName,
        effectClass: "reversible",
        status: "ok",
        durationMs: call.durationMs,
        compacted: false,
        noteId: call.noteId,
        ...(call.noteRevision !== undefined ? { noteRevision: call.noteRevision } : {}),
      };
      const prevIdx = noteCallIdx.get(call.noteId);
      if (prevIdx === undefined) {
        noteCallIdx.set(call.noteId, carriedCalls.length);
        carriedCalls.push(sanitized);
      } else {
        const prev = carriedCalls[prevIdx]!;
        if (
          sanitized.noteRevision !== undefined &&
          (prev.noteRevision === undefined || sanitized.noteRevision >= prev.noteRevision)
        ) {
          carriedCalls[prevIdx] = sanitized;
        }
      }
    } else if (
      call.toolName === "files_patch_batch" &&
      call.batchId &&
      (call.status === "ok" || call.status === "suspended") &&
      !seenBatchIds.has(call.batchId) &&
      isVerifiedCommittedNoteBatch(call.batchId)
    ) {
      seenBatchIds.add(call.batchId);
      carriedBatchIds.push(call.batchId);
      carriedCalls.push({
        stepIndex: call.stepIndex,
        callId: call.callId,
        toolName: "files_patch_batch",
        effectClass: "reversible",
        status: "ok",
        durationMs: call.durationMs,
        compacted: false,
        batchId: call.batchId,
      });
    }
  }

  for (const batchId of prior.trace.batchIds) {
    if (!batchId || seenBatchIds.has(batchId) || !isVerifiedCommittedNoteBatch(batchId)) continue;
    seenBatchIds.add(batchId);
    carriedBatchIds.push(batchId);
    carriedCalls.push({
      stepIndex: 0,
      callId: `prior_batch_${batchId}`.slice(0, 128),
      toolName: "files_patch_batch",
      effectClass: "reversible",
      status: "ok",
      durationMs: 0,
      compacted: false,
      batchId,
    });
  }

  if (carriedCalls.length === 0 && carriedBatchIds.length === 0) return nextTrace;

  // Preserve `batchIds` strictly as the new trace's batchIds while a new suspension is live (A2 `batchIds.length === 1` invariant);
  // carried prior committed batches remain in `toolCalls` with `status: "ok"` (never `"suspended"`, zero old `fiberId`).
  const mergedBatchIds = nextTrace.suspendedFiberId
    ? [...nextTrace.batchIds]
    : [...carriedBatchIds, ...nextTrace.batchIds];

  return {
    ...nextTrace,
    suspendedFiberId: nextTrace.suspendedFiberId,
    batchIds: mergedBatchIds,
    toolCalls: [...carriedCalls, ...nextTrace.toolCalls],
    ...(prior.trace.thinkingDurationMs !== undefined || nextTrace.thinkingDurationMs !== undefined
      ? { thinkingDurationMs: (prior.trace.thinkingDurationMs ?? 0) + (nextTrace.thinkingDurationMs ?? 0) }
      : {}),
  };
}

export function persistS2TurnOutcome(params: {
  deps: RouteSafeDaemonDeps;
  space: Space | null;
  personalContextSpace?: Space | null;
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
  taskId?: string | null;
  staticSystemPrefix: string;
  dynamicContext: string;
  attachmentDynamicSegment?: S2ResumeAttachmentSegmentRef;
  s2ContextWindowOverride?: number;
  memoryCtx?: MemoryAccessContext;
  userPrompt?: string;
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
  const outFw = space ? deps.getLeakFirewallForSpace(space.id) : deps.leakFirewall;
  for (let idx = 0; idx < turnMessages.length; idx += 1) {
    const msg = turnMessages[idx]!;
    if (msg.role === "assistant" && typeof msg.thinking === "string" && msg.thinking.trim().length > 0) {
      const thCheck = inspectExecutorOutputPayload({ firewall: outFw, texts: [msg.thinking] });
      if (thCheck.action !== "allow") {
        turnMessages[idx] = { ...msg, thinking: thCheck.scrubbedText };
      }
    }
  }
  let safeFinalThinking = redactOutboundWireText(stepResult.modelTurnResult?.thinking ?? "", params.redactor, deps.redactor);
  if (safeFinalThinking.trim().length > 0) {
    const thCheck = inspectExecutorOutputPayload({ firewall: outFw, texts: [safeFinalThinking] });
    if (thCheck.action !== "allow") safeFinalThinking = thCheck.scrubbedText;
  }
  let safeFinalText = redactOutboundWireText(stepResult.text, params.redactor, deps.redactor);
  if (safeFinalText.trim().length > 0 || safeFinalThinking.trim().length > 0) {
    if (safeFinalText.trim().length > 0) {
      const outCheck = inspectExecutorOutputPayload({ firewall: outFw, texts: [safeFinalText] });
      if (outCheck.action !== "allow") safeFinalText = outCheck.scrubbedText;
    }
    const last = turnMessages[turnMessages.length - 1];
    if (!last || last.role !== "assistant" || (safeFinalText.trim().length > 0 && last.content !== safeFinalText)) {
      const includeFinalThinking =
        safeFinalThinking.trim().length > 0 &&
        !(last?.role === "assistant" && last.thinking === safeFinalThinking);
      turnMessages.push({
        role: "assistant",
        content: safeFinalText,
        ...(includeFinalThinking ? { thinking: safeFinalThinking } : {}),
        timestampMs: nowMs,
        producerBotId: currentOrigin.botId,
        producerCompartmentId: currentOrigin.botCompartmentId,
        isCurrentTurn: true,
      });
    } else if (safeFinalThinking.trim().length > 0 && !last.thinking) {
      turnMessages[turnMessages.length - 1] = { ...last, thinking: safeFinalThinking };
    }
  }
  const safeVaultEntries = stepResult.s2VaultEntries?.length
    ? toRedactedVaultEntries(stepResult.s2VaultEntries, bot, params.redactor, deps.redactor)
    : [];

  if (stepResult.s2Trace) {
    try {
      const mergedBase = mergePriorContinuationTrace({
        deps,
        space,
        bot,
        compartmentId,
        conversationId: params.conversationId,
        turnId: params.turnId,
        runId: params.runId,
        actorId: params.actorId,
        priorStepsOffset: params.priorStepsOffset,
        nextTrace: stepResult.s2Trace,
      });
      const hasPersistedThinking = turnMessages.some(
        (m) => m.role === "assistant" && typeof m.thinking === "string" && m.thinking.trim().length > 0,
      );
      const mergedTrace =
        mergedBase.thinkingDurationMs === undefined && hasPersistedThinking
          ? { ...mergedBase, thinkingDurationMs: Math.max(0, Math.round(stepResult.usage?.durationMs ?? 0)) }
          : mergedBase;
      saveS2TurnTrajectory({
        dataDir: deps.dataDir, kernel: deps.kernel,
        trajectory: {
          version: 1, turnId: params.turnId, runId: params.runId, conversationId: params.conversationId,
          spaceId: space?.id ?? null, botId: bot?.id ?? null, botCompartmentId: bot?.compartmentId ?? null,
          compartmentId, actorId: params.actorId,
          promptBundleHash: mergedTrace.promptBundleHash ?? params.s2RunConfig.promptBundleHash,
          policyHash: mergedTrace.policyHash ?? params.s2RunConfig.policyHash,
          messages: turnMessages,
          trace: mergedTrace, createdAtMs: nowMs,
        },
      });
    } catch { /* isolated non-fatal persistence */ }
  }
  if ((stepResult.s2Trace?.l2CompactionsTriggered ?? 0) > 0 && stepResult.suspendedFiberId == null) {
    try {
      const { excludedBotIds, excludedCompartmentIds } = collectShreddedExclusions(deps);
      persistCompactionCheckpointFromTurn({
        deps, space, bot, compartmentId, conversationId: params.conversationId, turnId: params.turnId,
        runId: params.runId, actorId: params.actorId, actorScope: params.actorScope,
        fullHistory, persistedFull, stepResult, excludedBotIds, excludedCompartmentIds,
        redactor: params.redactor, memoryCtx: params.memoryCtx, validateRunBasis: params.validateRunBasis, nowMs,
      });
    } catch { /* isolated non-fatal compaction checkpoint persistence */ }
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
  if (space !== null && deps.activeWorkStore && params.validateRunBasis().ok) {
    try {
      const addTouchedTargets: ActiveWorkTouchedTarget[] = [];
      for (const tc of stepResult.s2Trace?.toolCalls ?? []) {
        if ((tc.toolName === "note_patch_blocks" || tc.toolName === "note_create") && tc.status === "ok" && tc.noteId) {
          addTouchedTargets.push({
            kind: "note",
            ref: tc.noteId,
            ...(tc.noteRevision !== undefined ? { revision: tc.noteRevision } : {}),
          });
        }
      }
      for (const bid of stepResult.batchIds ?? []) {
        addTouchedTargets.push({ kind: "artifact", ref: `batch:${bid}` });
      }
      const turnRecord = deps.store.getChatTurnById(space.id, params.turnId);
      const rawGoal = params.userPrompt || turnRecord?.userPrompt || "";
      const scrubbedGoalBase = redactOutboundWireText(rawGoal, params.redactor, deps.redactor).slice(0, 1000);
      const goalGuard = scrubbedGoalBase
        ? inspectExecutorOutputPayload({ firewall: deps.getLeakFirewallForSpace(space.id), texts: [scrubbedGoalBase] })
        : null;
      const safeGoal = goalGuard && goalGuard.action !== "allow" ? goalGuard.scrubbedText.slice(0, 1000) : scrubbedGoalBase;
      deps.activeWorkStore.mergeActiveWorkDelta({
        spaceId: space.id,
        conversationId: params.conversationId,
        compartmentId: space.compartmentId,
        ...(safeGoal.trim().length > 0 ? { currentGoal: safeGoal } : {}),
        ...(addTouchedTargets.length > 0 ? { addTouchedTargets } : {}),
        lastExecutor: "s2",
        updatedAtMs: nowMs,
      });
    } catch { /* non-fatal active-work persistence */ }
  }
  if (stepResult.suspendedFiberId && space !== null && stepResult.s2PendingToolCallId) {
    try {
      const fiberId = stepResult.suspendedFiberId;
      const effectiveCtxSpaceId = params.personalContextSpace?.id ?? params.s2RunConfig.contextSpaceId ?? undefined;
      saveS2ResumeSnapshot({
        dataDir: deps.dataDir, kernel: deps.kernel,
        ...(effectiveCtxSpaceId ? { contextSpaceId: effectiveCtxSpaceId } : {}),
        ...(params.personalContextSpace ? { mountedFolders: params.personalContextSpace.mountedFolders } : {}),
        ...(params.attachmentDynamicSegment ? { attachmentSegment: params.attachmentDynamicSegment } : {}),
        ...(params.s2ContextWindowOverride !== undefined ? { s2ContextWindowOverride: params.s2ContextWindowOverride } : {}),
        ...(params.memoryCtx?.validAtMs !== undefined ? { memoryValidAtMs: params.memoryCtx.validAtMs } : {}),
        ...(params.memoryCtx?.targetRef ? { memoryTargetRef: params.memoryCtx.targetRef } : {}),
        ...(params.memoryCtx?.timeZone ? { memoryTimeZone: params.memoryCtx.timeZone } : {}),
        ...(params.s2RunConfig.turnProfile ? { turnProfile: params.s2RunConfig.turnProfile } : {}),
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
          maxSpendUsdPerTurn: params.maxSpendUsdPerTurn,
          ...(params.taskId ? { taskId: params.taskId } : {}),
          turnHistoryStartIndex: startIdx, vaultSnapshot: safeVaultEntries, createdAtMs: nowMs,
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
