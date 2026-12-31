import {
  buildS2SystemPromptSections,
  clampExternalActiveConstraintsBlock,
  computeHysteresisCompactionPlan,
  DEFAULT_EXTERNAL_CONSTRAINTS_MAX_TOKENS,
  DEFAULT_S2_PROMPT_FRAGMENTS,
  estimateS2MessageTokens,
  estimateS2MixedTokens,
  getS2ToolDescriptors,
  renderSafePromptTemplate,
  type S2PromptFragments,
} from "../../../../packages/cognition/src/index.ts";
import type {
  Bot,
  S2PromptBundle,
  S2SoftHarnessPolicy,
  Space,
  SpeakerAttribution,
} from "../../../../packages/contracts/src/index.ts";
import {
  formatModelRuntimePromptSection,
  resolveRunModelProfile,
  resolveProactiveCompactionContextWindow,
  resolveWorkingContextTargetTokens,
  type ModelTurnMessage,
  type ResolvedModelProfile,
  type ResolvedWorkingContext,
} from "../../../../packages/ports/src/model/index.ts";
import { isBotCompartmentShredded, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import type { RouteMemoryWikiDeps, RouteStorageCoreDeps } from "../types.ts";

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

export const PRIOR_HISTORY_FETCH_MIN_TURNS = 12;
export const PRIOR_HISTORY_FETCH_MAX_TURNS = 128;
const MIN_ESTIMATED_TOKENS_PER_TURN = 24;

export interface PriorConversationTurnSummary {
  readonly id: string;
  readonly userPrompt: string;
  readonly assistantReply: string;
  readonly createdAtMs: number;
  readonly speaker: SpeakerAttribution | null;
}

export interface PriorHistoryBudget {
  readonly contextWindow: number;
  readonly triggerThresholdTokens: number;
  readonly fixedTurnTokens: number;
  readonly safePreTriggerBudget: number;
  readonly priorHistoryBudgetTokens: number;
}

export interface SelectedPriorHistoryWindow {
  readonly conversationId: string;
  readonly priorTurns: readonly PriorConversationTurnSummary[];
  readonly history: ModelTurnMessage[];
  readonly contextWindow: number;
  readonly priorHistoryBudgetTokens: number;
  readonly effectiveInlineBudgetTokens: number;
  readonly rawPriorHistoryTokens: number;
  readonly omittedEarlierTurnCount: number;
  readonly hasMoreOmittedTurns: boolean;
  readonly oldestInlineTurnId: string | null;
}

export interface AvailableVaultRecallRef {
  readonly resultId: string;
  readonly toolName: string;
  readonly totalLines: number;
}

export interface BuildOmittedHistoryNoticeParams {
  readonly conversationId: string;
  readonly inlineTurnCount: number;
  readonly omittedEarlierTurnCount: number;
  readonly hasMoreOmittedTurns: boolean;
  readonly oldestInlineTurnId: string | null;
  readonly usingLegacyToolSet: boolean;
  readonly authorizedTools: readonly string[];
  readonly initialMountedTools: readonly string[];
  readonly canActivateTools?: boolean;
  readonly promptBundle: S2PromptBundle;
  readonly promptFragments?: S2PromptFragments;
  readonly availableVaultRefs?: readonly AvailableVaultRecallRef[];
}

const HISTORY_READBACK_TOOL_NAMES = ["doc_search", "doc_read_window"] as const;

export function estimateModelHistoryMessageTokens(msg: ModelTurnMessage): number {
  const text =
    typeof msg.content === "string"
      ? msg.content
      : msg.content
          .map((part) => (part.type === "text" ? part.text : ""))
          .join("");
  if (msg.role === "assistant" && msg.toolCalls?.length) {
    return estimateS2MessageTokens({
      role: "assistant",
      content: text,
      toolCalls: msg.toolCalls.map((tc) => ({
        id: tc.id,
        name: tc.name,
        arguments: tc.arguments,
      })),
    });
  }
  if (msg.role === "system") {
    return estimateS2MessageTokens({
      role: "system",
      content: text,
      ...(msg.sections ? { sections: msg.sections } : {}),
    });
  }
  return estimateS2MessageTokens({
    role: msg.role,
    content: text,
  });
}

export function estimateModelHistoryTokens(messages: readonly ModelTurnMessage[]): number {
  let total = 0;
  for (const m of messages) total += estimateModelHistoryMessageTokens(m);
  return total;
}

function estimateRawTurnTokens(turn: Pick<PriorConversationTurnSummary, "userPrompt" | "assistantReply">): number {
  return (
    estimateS2MessageTokens({ role: "user", content: turn.userPrompt }) +
    estimateS2MessageTokens({ role: "assistant", content: turn.assistantReply })
  );
}

/**
 * Computes the Step-0 inline prior-history token budget aligned 1:1 with S2's hysteresis/legacy
 * compaction trigger and `S2ExecutorAdapter` token accounting, so loading prior turns from SQLite
 * utilizes large windows without blindly over-fetching or triggering spurious Step-0 compactions
 * on small context windows.
 */
export function computePriorHistoryBudget(params: {
  readonly contextWindow: number;
  readonly hardContextWindow?: number;
  /** Optional direct proactive-compaction soft ceiling (not re-discounted by `softCompactionRatio`). */
  readonly workingContextTargetTokens?: number;
  readonly policy: S2SoftHarnessPolicy;
  readonly staticSystemPrefix: string;
  readonly dynamicContext: string;
  readonly externalActiveConstraintsBlock?: string;
  readonly currentUserPrompt: string;
  readonly mountedToolSchemaTokens: number;
  readonly extraStaticPromptChars?: number;
}): PriorHistoryBudget {
  const requestedWindow = Math.max(0, Math.floor(params.contextWindow));
  const hardWindow =
    params.hardContextWindow !== undefined ? Math.max(0, Math.floor(params.hardContextWindow)) : requestedWindow;
  const effectiveHardWindow = Math.min(requestedWindow, hardWindow);
  const workingTarget =
    params.workingContextTargetTokens !== undefined
      ? Math.min(effectiveHardWindow, Math.max(0, Math.floor(params.workingContextTargetTokens)))
      : undefined;
  const extraStaticChars = Math.max(0, Math.floor(params.extraStaticPromptChars ?? 0));
  // `dynamicContext` is embedded once inside `initialUserPayload` (`currentUserTokens`) — never double-count in `basePromptTokens`.
  const basePromptTokens =
    Math.ceil((params.staticSystemPrefix.length + extraStaticChars) / 4) +
    Math.max(0, Math.floor(params.mountedToolSchemaTokens));
  const normalizedExternalConstraints = clampExternalActiveConstraintsBlock(
    params.externalActiveConstraintsBlock,
    params.policy.compaction.externalConstraintsMaxTokens ?? DEFAULT_EXTERNAL_CONSTRAINTS_MAX_TOKENS,
  );
  const externalConstraintsTokens = normalizedExternalConstraints
    ? estimateS2MixedTokens(normalizedExternalConstraints)
    : 0;
  const initialUserPayload = params.dynamicContext
    ? `${params.dynamicContext}\n\n${params.currentUserPrompt}`
    : params.currentUserPrompt;
  const currentUserTokens = estimateS2MessageTokens({ role: "user", content: initialUserPayload });

  const plan = computeHysteresisCompactionPlan({
    contextWindow: effectiveHardWindow,
    ...(workingTarget !== undefined && workingTarget > 0 ? { workingContextTargetTokens: workingTarget } : {}),
    basePromptTokens,
    externalConstraintsTokens,
    currentHistoryTokens: currentUserTokens,
    policy: params.policy,
  });
  const fixedTurnTokens = basePromptTokens + externalConstraintsTokens + currentUserTokens;
  const hardSafeBudget = Math.max(0, effectiveHardWindow - fixedTurnTokens);
  const safePreTriggerBudget = Math.min(hardSafeBudget, Math.max(0, plan.triggerThresholdTokens - fixedTurnTokens));

  // Separate initial Step-0 prior-history loading from post-compaction hysteresis fallback (35%):
  // reserve explainable headroom for current-turn tool outputs & assistant replies below the soft trigger,
  // bounded by policy `folding.softInlineTokenCeiling` and scaled by `compaction.reserveTokensRatio`.
  const turnGrowthReserveTokens = Math.min(
    params.policy.folding.softInlineTokenCeiling,
    Math.floor(safePreTriggerBudget * params.policy.compaction.reserveTokensRatio),
  );
  const priorHistoryBudgetTokens = Math.max(0, safePreTriggerBudget - turnGrowthReserveTokens);

  return {
    contextWindow: workingTarget !== undefined && workingTarget > 0 ? workingTarget : plan.contextWindow,
    triggerThresholdTokens: plan.triggerThresholdTokens,
    fixedTurnTokens,
    safePreTriggerBudget,
    priorHistoryBudgetTokens,
  };
}

/**
 * Estimates the additional Step-0 token overhead incurred when `noticeBlock` is appended
 * once into `dynamicContext` -> `initialUserPayload` (aligned 1:1 with `S2ExecutorAdapter`,
 * zero duplicate accounting).
 */
export function estimateDynamicNoticeOverheadTokens(noticeBlock: string): number {
  if (!noticeBlock) return 0;
  return estimateS2MixedTokens(`\n\n${noticeBlock}`) + 2;
}

/**
 * Builds a dynamic-context disclosure block when earlier conversation turns were omitted from
 * inline history. Emits zero hardcoded instruction prose: combines structured boundary facts
 * with authorized tool guidance drawn strictly from the live `promptBundle` and `promptFragments`.
 */
export function buildOmittedHistoryContextBlock(params: BuildOmittedHistoryNoticeParams): string {
  if (params.omittedEarlierTurnCount <= 0) return "";
  const fragments = params.promptFragments ?? DEFAULT_S2_PROMPT_FRAGMENTS;
  const sep = fragments.systemSections.listSeparator;
  const authSet = new Set(params.authorizedTools);
  const mountedSet = new Set(params.initialMountedTools);
  const canActivate =
    !params.usingLegacyToolSet &&
    (params.canActivateTools === true || mountedSet.has("activate_tools") || authSet.has("activate_tools"));

  const authorizedHistoryTools = params.usingLegacyToolSet
    ? []
    : HISTORY_READBACK_TOOL_NAMES.filter((name) => authSet.has(name));
  const reachableHistoryTools = canActivate
    ? authorizedHistoryTools
    : authorizedHistoryTools.filter((name) => mountedSet.has(name));
  const deferredHistoryTools = reachableHistoryTools.filter((name) => !mountedSet.has(name));

  const lines: string[] = [
    "# Conversation History Window",
    `- conversationId: ${params.conversationId}`,
    `- inlineTurns: ${params.inlineTurnCount}`,
    `- omittedEarlierTurns: ${params.omittedEarlierTurnCount}${params.hasMoreOmittedTurns ? "+" : ""}`,
    `- oldestInlineTurnId: ${params.oldestInlineTurnId ?? "none"}`,
    `- authorizedHistoryTools: ${reachableHistoryTools.length > 0 ? reachableHistoryTools.join(sep) : "none"}`,
  ];
  const seen = new Set<string>(lines);
  const pushLine = (line: string): void => {
    const trimmed = line.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    lines.push(trimmed);
  };

  if (deferredHistoryTools.length > 0 && canActivate) {
    pushLine(
      renderSafePromptTemplate(fragments.systemSections.deferredToolsNotice, {
        toolNames: deferredHistoryTools.join(sep),
      }),
    );
    for (const rule of params.promptBundle.toolPrompts.activate_tools?.guidelines ?? []) {
      const clean = rule.trim();
      if (clean) pushLine(renderSafePromptTemplate(fragments.systemSections.ruleItem, { rule: clean }));
    }
  }

  const reachableSet = new Set<string>(reachableHistoryTools);
  for (const toolName of reachableHistoryTools) {
    const entry = params.promptBundle.toolPrompts[toolName];
    if (!entry) continue;
    const siblingForbidden = HISTORY_READBACK_TOOL_NAMES.filter((n) => n !== toolName && !reachableSet.has(n));
    const historyGuidelines = entry.guidelines.filter((g) => {
      if (!/history/i.test(g)) return false;
      return !siblingForbidden.some((unauth) => g.includes(unauth));
    });
    if (historyGuidelines.length > 0) {
      for (const rule of historyGuidelines) {
        pushLine(renderSafePromptTemplate(fragments.systemSections.ruleItem, { rule: rule.trim() }));
      }
    } else if (entry.snippet.trim().length > 0) {
      pushLine(
        renderSafePromptTemplate(fragments.systemSections.toolItem, {
          name: toolName,
          snippet: entry.snippet.trim(),
        }),
      );
    }
  }

  const vaultRefs = params.availableVaultRefs ?? [];
  const recallAuthorized = !params.usingLegacyToolSet && authSet.has("recall_evidence") && (canActivate || mountedSet.has("recall_evidence"));
  if (vaultRefs.length > 0 && recallAuthorized) {
    pushLine(fragments.compactionContinuity.vaultRecallHeader);
    for (const ref of vaultRefs.slice(0, 8)) {
      pushLine(`- ${ref.resultId} (${ref.toolName}, ${ref.totalLines} lines)`);
    }
    const recallEntry = params.promptBundle.toolPrompts.recall_evidence;
    if (recallEntry) {
      for (const rule of recallEntry.guidelines) {
        if (rule.trim()) pushLine(renderSafePromptTemplate(fragments.systemSections.ruleItem, { rule: rule.trim() }));
      }
    }
  }

  return lines.join("\n");
}

/**
 * Queries a bounded recent slice of conversation turns (respecting live shredded exclusions)
 * and selects the contiguous newest suffix fitting inside the context-window-derived token
 * budget. Never silently truncates: records exact omission counts and reserves notice overhead
 * whenever older turns remain in sovereign storage.
 */
export function selectBudgetedPriorTurns(params: {
  readonly deps: Pick<RouteStorageCoreDeps, "store"> & Pick<RouteMemoryWikiDeps, "memoryStore">;
  readonly excludedBotIds?: ReadonlySet<string>;
  readonly excludedCompartmentIds?: ReadonlySet<string>;
  readonly space: Pick<Space, "id"> | null;
  readonly bot: Pick<Bot, "id"> | null;
  readonly conversationId: string;
  readonly contextWindow: number;
  readonly hardContextWindow?: number;
  readonly modelProfile?: ResolvedModelProfile | null;
  readonly effectiveWorkingContext?: ResolvedWorkingContext | null;
  readonly effectiveHardContextWindowKnown?: boolean;
  readonly turnCapUsd?: number | null;
  readonly policy: S2SoftHarnessPolicy;
  readonly promptBundle: S2PromptBundle;
  readonly staticSystemPrefix: string;
  readonly dynamicContext: string;
  readonly externalActiveConstraintsBlock?: string;
  readonly currentUserPrompt: string;
  readonly mountedToolSchemaTokens: number;
  readonly usingLegacyToolSet: boolean;
  readonly authorizedTools: readonly string[];
  readonly initialMountedTools: readonly string[];
}): SelectedPriorHistoryWindow {
  const exclusions =
    params.excludedBotIds && params.excludedCompartmentIds
      ? { excludedBotIds: params.excludedBotIds, excludedCompartmentIds: params.excludedCompartmentIds }
      : collectShreddedExclusions(params.deps);
  const policyHasSoftRatio = params.policy.compaction.softCompactionRatio !== undefined;
  const resolvedHardWindow =
    params.hardContextWindow !== undefined && params.modelProfile
      ? Math.min(params.hardContextWindow, params.modelProfile.contextWindow)
      : (params.hardContextWindow ?? params.modelProfile?.contextWindow);
  const rawHardWindow = resolvedHardWindow ?? params.modelProfile?.contextWindow ?? params.contextWindow;
  const effectiveHardWindow =
    params.hardContextWindow === undefined && params.contextWindow < rawHardWindow
      ? params.contextWindow
      : rawHardWindow;
  const hardWindowCapped = Boolean(params.modelProfile && effectiveHardWindow < params.modelProfile.contextWindow);
  // Tightening a request cap NEVER proves an unknown model's true hardware context capacity.
  const effectiveHardKnown =
    params.effectiveHardContextWindowKnown ??
    (params.modelProfile ? params.modelProfile.contextWindowKnown : true);
  const effectiveWorkingContext = params.effectiveWorkingContext ?? (params.modelProfile
    ? resolveRunModelProfile(params.modelProfile, {
        requestCap: effectiveHardWindow, softRatio: params.policy.compaction.softCompactionRatio,
      }).workingContext
    : null);
  const workingContextTargetTokens =
    params.modelProfile && effectiveWorkingContext
      ? resolveWorkingContextTargetTokens({
          hardContextWindow: effectiveHardWindow,
          contextWindowKnown: effectiveHardKnown,
          workingContext: effectiveWorkingContext,
        })
      : undefined;
  const resolvedProactiveWindow =
    params.modelProfile && effectiveWorkingContext
      ? resolveProactiveCompactionContextWindow({
          hardContextWindow: effectiveHardWindow,
          contextWindowKnown: effectiveHardKnown,
          workingContext: effectiveWorkingContext,
          policyHasSoftRatio,
        })
      : params.contextWindow;
  const effectiveContextWindow = Math.min(resolvedProactiveWindow, effectiveHardWindow, params.contextWindow);
  const effectiveWorkingTarget =
    workingContextTargetTokens !== undefined
      ? Math.min(workingContextTargetTokens, effectiveHardWindow, params.contextWindow)
      : undefined;
  const modelRuntimeChars =
    params.modelProfile && effectiveWorkingContext
      ? formatModelRuntimePromptSection({
          provider: params.modelProfile.provider ?? "unknown",
          modelId: params.modelProfile.modelId,
          hardContextWindow: effectiveHardWindow,
          hardContextWindowKnown: effectiveHardKnown,
          hardContextWindowSource: hardWindowCapped ? "override" : params.modelProfile.source,
          maxOutputTokens: params.modelProfile.maxTokens,
          maxOutputTokensSource: params.modelProfile.maxTokensSource,
          workingContext: effectiveWorkingContext,
          proactiveCompactionContextWindow: effectiveContextWindow,
          pricing: params.modelProfile.pricing,
          turnCapUsd: params.turnCapUsd,
        }).length
      : 0;
  let s2PromptDeltaChars = 0;
  if (!params.usingLegacyToolSet) {
    const allDescs = getS2ToolDescriptors();
    const authSet = new Set(params.authorizedTools);
    const mountedSet = new Set(params.initialMountedTools);
    const deferredDescs = allDescs.filter(
      (d) => d.name !== "activate_tools" && authSet.has(d.name) && !mountedSet.has(d.name),
    );
    if (deferredDescs.length > 0) {
      const sep = DEFAULT_S2_PROMPT_FRAGMENTS.systemSections.listSeparator;
      const noticeHeader = renderSafePromptTemplate(
        DEFAULT_S2_PROMPT_FRAGMENTS.systemSections.deferredToolsNotice,
        { toolNames: deferredDescs.map((d) => d.name).join(sep) },
      );
      const deferredLinesChars = deferredDescs.reduce(
        (sum, d) => sum + d.name.length + d.description.length + 8,
        noticeHeader.length,
      );
      s2PromptDeltaChars = deferredLinesChars;
    }
  }
  const extraStaticPromptChars = modelRuntimeChars + s2PromptDeltaChars;
  const budget = computePriorHistoryBudget({
    contextWindow: effectiveHardWindow,
    hardContextWindow: effectiveHardWindow,
    ...(effectiveWorkingTarget !== undefined ? { workingContextTargetTokens: effectiveWorkingTarget } : {}),
    policy: params.policy,
    staticSystemPrefix: params.staticSystemPrefix,
    dynamicContext: params.dynamicContext,
    externalActiveConstraintsBlock: params.externalActiveConstraintsBlock,
    currentUserPrompt: params.currentUserPrompt,
    mountedToolSchemaTokens: params.mountedToolSchemaTokens,
    extraStaticPromptChars,
  });

  const fetchCap = Math.min(
    PRIOR_HISTORY_FETCH_MAX_TURNS,
    Math.max(
      PRIOR_HISTORY_FETCH_MIN_TURNS,
      Math.ceil(budget.priorHistoryBudgetTokens / MIN_ESTIMATED_TOKENS_PER_TURN),
    ),
  );
  const probeLimit = Math.min(200, fetchCap + 1);

  const fetched: PriorConversationTurnSummary[] = params.space
    ? params.deps.store
        .listSpaceTurnsPaginated(params.space.id, {
          conversationId: params.conversationId,
          limit: probeLimit,
          excludedBotIds: exclusions.excludedBotIds,
          excludedCompartmentIds: exclusions.excludedCompartmentIds,
        })
        .map((t) => ({
          id: t.id,
          userPrompt: t.userPrompt,
          assistantReply: t.assistantReply,
          createdAtMs: t.createdAtMs,
          speaker: t.speaker,
        }))
    : params.bot
      ? params.deps.store
          .listBotTurnsPaginated(params.bot.id, {
            conversationId: params.conversationId,
            limit: probeLimit,
            excludedBotIds: exclusions.excludedBotIds,
            excludedCompartmentIds: exclusions.excludedCompartmentIds,
          })
          .map((t) => ({
            id: t.id,
            userPrompt: t.userPrompt,
            assistantReply: t.assistantReply,
            createdAtMs: t.createdAtMs,
            speaker: t.speaker,
          }))
      : [];

  const hasMoreBeyondFetchCap = fetched.length > fetchCap;
  const windowCandidates = hasMoreBeyondFetchCap ? fetched.slice(fetched.length - fetchCap) : fetched;
  const turnCosts = windowCandidates.map(estimateRawTurnTokens);
  const totalWindowTokens = turnCosts.reduce((sum, n) => sum + n, 0);

  let selectedTurns: PriorConversationTurnSummary[];
  let rawPriorHistoryTokens: number;
  let effectiveInlineBudgetTokens: number;
  let omittedEarlierTurnCount: number;
  let hasMoreOmittedTurns: boolean;

  if (!hasMoreBeyondFetchCap && totalWindowTokens <= budget.priorHistoryBudgetTokens) {
    selectedTurns = windowCandidates;
    rawPriorHistoryTokens = totalWindowTokens;
    effectiveInlineBudgetTokens = budget.priorHistoryBudgetTokens;
    omittedEarlierTurnCount = 0;
    hasMoreOmittedTurns = false;
  } else {
    const sampleOldestId = windowCandidates[windowCandidates.length - 1]?.id ?? null;
    const sampleNotice = buildOmittedHistoryContextBlock({
      conversationId: params.conversationId,
      inlineTurnCount: windowCandidates.length,
      omittedEarlierTurnCount: Math.max(1, windowCandidates.length),
      hasMoreOmittedTurns: true,
      oldestInlineTurnId: sampleOldestId,
      usingLegacyToolSet: params.usingLegacyToolSet,
      authorizedTools: params.authorizedTools,
      initialMountedTools: params.initialMountedTools,
      promptBundle: params.promptBundle,
    });
    const noticeOverheadTokens = estimateDynamicNoticeOverheadTokens(sampleNotice);
    effectiveInlineBudgetTokens = Math.max(0, budget.priorHistoryBudgetTokens - noticeOverheadTokens);

    const pickedReversed: PriorConversationTurnSummary[] = [];
    let usedTokens = 0;
    for (let i = windowCandidates.length - 1; i >= 0; i -= 1) {
      const cost = turnCosts[i]!;
      if (usedTokens + cost > effectiveInlineBudgetTokens) break;
      pickedReversed.push(windowCandidates[i]!);
      usedTokens += cost;
    }
    selectedTurns = pickedReversed.reverse();
    rawPriorHistoryTokens = usedTokens;
    const droppedFromWindow = windowCandidates.length - selectedTurns.length;
    omittedEarlierTurnCount = droppedFromWindow + (hasMoreBeyondFetchCap ? 1 : 0);
    hasMoreOmittedTurns = hasMoreBeyondFetchCap;
  }

  const history: ModelTurnMessage[] = selectedTurns.flatMap((t) => [
    { role: "user" as const, content: t.userPrompt, timestampMs: t.createdAtMs },
    { role: "assistant" as const, content: t.assistantReply, timestampMs: t.createdAtMs },
  ]);

  return {
    conversationId: params.conversationId,
    priorTurns: selectedTurns,
    history,
    contextWindow: budget.contextWindow,
    priorHistoryBudgetTokens: budget.priorHistoryBudgetTokens,
    effectiveInlineBudgetTokens,
    rawPriorHistoryTokens,
    omittedEarlierTurnCount,
    hasMoreOmittedTurns,
    oldestInlineTurnId: selectedTurns[0]?.id ?? null,
  };
}
