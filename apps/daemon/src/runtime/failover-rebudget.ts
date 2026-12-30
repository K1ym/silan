import {
  clampExternalActiveConstraintsBlock,
  computeHysteresisCompactionPlan,
  DEFAULT_EXTERNAL_CONSTRAINTS_MAX_TOKENS,
  DEFAULT_S2_SOFT_HARNESS_POLICY,
  estimateS2MessageTokens,
  estimateS2MixedTokens,
} from "../../../../packages/cognition/src/index.ts";
import type { FailoverCandidate } from "../../../../packages/contracts/src/index.ts";
import { buildL1OverflowHint, computeMemoryBudgets } from "../../../../packages/memory/src/index.ts";
import {
  resolveEffectiveStepCostCapUsd,
  type ExecutorStepRequest,
  type FailoverRebudgetDiagnostics,
} from "../../../../packages/ports/src/executor/index.ts";
import {
  estimateToolSchemaTokens,
  formatModelRuntimePromptSection,
  type ModelPort,
  type ModelTurnMessage,
  type ToolSelectionResult,
} from "../../../../packages/ports/src/model/index.ts";
import { resolveTurnContextBudgets, type TurnContextBudgets } from "../s2/turn-context-budget.ts";

export class FailoverInputExceedsHardWindowError extends Error {
  readonly fromProvider: string;
  readonly fromModelId: string;
  readonly toProvider: string;
  readonly toModelId: string;
  readonly candidateHardContextWindow: number;
  readonly requiredMinimumTokens: number;
  readonly pinnedImageCount: number;

  constructor(params: {
    readonly fromProvider: string;
    readonly fromModelId: string;
    readonly toProvider: string;
    readonly toModelId: string;
    readonly candidateHardContextWindow: number;
    readonly requiredMinimumTokens: number;
    readonly pinnedImageCount: number;
  }) {
    super(
      `FailoverInputExceedsHardWindow: minimum pinned input (${params.requiredMinimumTokens} tokens, ` +
        `images=${params.pinnedImageCount}) exceeds failover candidate ${params.toProvider}/${params.toModelId} ` +
        `hard context window (${params.candidateHardContextWindow} tokens)`,
    );
    this.name = "FailoverInputExceedsHardWindowError";
    this.fromProvider = params.fromProvider;
    this.fromModelId = params.fromModelId;
    this.toProvider = params.toProvider;
    this.toModelId = params.toModelId;
    this.candidateHardContextWindow = params.candidateHardContextWindow;
    this.requiredMinimumTokens = params.requiredMinimumTokens;
    this.pinnedImageCount = params.pinnedImageCount;
  }
}

export interface RebudgetFailoverStepParams {
  readonly modelPort: Pick<ModelPort, "resolveModelProfile">;
  readonly primary: Pick<FailoverCandidate, "provider" | "modelId">;
  readonly candidate: Pick<FailoverCandidate, "provider" | "modelId">;
  readonly baseStepReq: ExecutorStepRequest;
  readonly effectiveDynamicContext: string;
  readonly toolSelection: ToolSelectionResult;
  readonly candidateBudgets?: TurnContextBudgets;
}

export interface RebudgetFailoverStepResult {
  readonly dynamicContext: string;
  readonly history: readonly ModelTurnMessage[] | undefined;
  readonly candidateBudgets: TurnContextBudgets;
  readonly diagnostics: FailoverRebudgetDiagnostics;
}

const MEMORY_SECTION_HEADERS = {
  analogies: new Set(["# Cross-Domain Structural Analogies (De-Nouned)"]),
  l1: new Set(["# L1 Memory Catalog", "# Bot Private L1 Catalog"]),
  l0: new Set(["# L0 Memory", "# L0 Memory Context", "# Bot Private L0 Memory"]),
} as const;

const HISTORY_READBACK_TOOLS = ["doc_search", "doc_read_window"] as const;
const L1_TRUNCATED_HINT_RX = /^\[\+(\d+)\s+more memories truncated;.*\]$/;

interface DynamicSectionBlock {
  readonly kind: "analogies" | "l1" | "l0" | "other";
  readonly header?: string;
  readonly lines: string[];
  readonly existingTruncatedCount: number;
}

function estimateModelMessageTokens(msg: ModelTurnMessage): number {
  const text =
    typeof msg.content === "string"
      ? msg.content
      : msg.content.map((p) => (p.type === "text" ? p.text : "")).join("");
  const imageTokens =
    typeof msg.content === "string"
      ? 0
      : msg.content.filter((p) => p.type === "image").length * 1000;
  if (msg.role === "assistant" && msg.toolCalls?.length) {
    return (
      estimateS2MessageTokens({
        role: "assistant",
        content: text,
        toolCalls: msg.toolCalls.map((tc) => ({ id: tc.id, name: tc.name, arguments: tc.arguments })),
      }) + imageTokens
    );
  }
  if (msg.role === "system") {
    return estimateS2MessageTokens({
      role: "system",
      content: text,
      ...(msg.sections ? { sections: msg.sections } : {}),
    });
  }
  return estimateS2MessageTokens({ role: msg.role, content: text }) + imageTokens;
}

function estimateHistoryTokens(messages: readonly ModelTurnMessage[] | undefined): number {
  if (!messages || messages.length === 0) return 0;
  let total = 0;
  for (const m of messages) total += estimateModelMessageTokens(m);
  return total;
}

/**
 * Parses top-level daemon-assembled dynamicContext blocks strictly by structural headers
 * (`# L0 Memory`, `# L1 Memory Catalog`, `# Cross-Domain Structural Analogies (De-Nouned)`, etc.)
 * without modifying unknown/attachment/handoff blocks or guessing semantics from keywords.
 */
function parseDynamicContextBlocks(text: string): DynamicSectionBlock[] {
  if (!text.trim()) return [];
  const rawChunks = text.split(
    /\n\n+|(?<=\n)(?=# (?:L0 Memory|Bot Private L0 Memory|L1 Memory|Bot Private L1 Memory|Cross-Domain Structural Analogies)\b)/,
  );
  const blocks: DynamicSectionBlock[] = [];
  for (const chunk of rawChunks) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    const lines = trimmed.split("\n");
    const first = lines[0]?.trim() ?? "";
    const bodyLines = lines.slice(1);
    const allBulletOrHint =
      bodyLines.length > 0 &&
      bodyLines.every((l) => {
        const t = l.trim();
        return t.startsWith("- [") || L1_TRUNCATED_HINT_RX.test(t);
      });

    if (allBulletOrHint && MEMORY_SECTION_HEADERS.analogies.has(first)) {
      blocks.push({ kind: "analogies", header: first, lines: bodyLines, existingTruncatedCount: 0 });
    } else if (allBulletOrHint && MEMORY_SECTION_HEADERS.l1.has(first)) {
      let existingTruncatedCount = 0;
      const entries: string[] = [];
      for (const l of bodyLines) {
        const m = L1_TRUNCATED_HINT_RX.exec(l.trim());
        if (m?.[1]) existingTruncatedCount += Number(m[1]);
        else entries.push(l);
      }
      blocks.push({ kind: "l1", header: first, lines: entries, existingTruncatedCount });
    } else if (allBulletOrHint && MEMORY_SECTION_HEADERS.l0.has(first)) {
      blocks.push({ kind: "l0", header: first, lines: bodyLines, existingTruncatedCount: 0 });
    } else {
      blocks.push({ kind: "other", lines: [trimmed], existingTruncatedCount: 0 });
    }
  }
  return blocks;
}

function renderDynamicBlocks(blocks: readonly DynamicSectionBlock[]): string {
  const parts: string[] = [];
  for (const b of blocks) {
    if (b.kind === "other") {
      parts.push(b.lines.join("\n"));
      continue;
    }
    if (b.kind === "analogies") {
      if (b.lines.length > 0 && b.header) parts.push(`${b.header}\n${b.lines.join("\n")}`);
      continue;
    }
    if (b.kind === "l1" && b.header) {
      const renderedLines = [...b.lines];
      if (b.existingTruncatedCount > 0) renderedLines.push(buildL1OverflowHint(b.existingTruncatedCount));
      if (renderedLines.length > 0) parts.push(`${b.header}\n${renderedLines.join("\n")}`);
      continue;
    }
    if (b.kind === "l0" && b.header) {
      if (b.lines.length > 0) parts.push(`${b.header}\n${b.lines.join("\n")}`);
    }
  }
  return parts.join("\n\n");
}

function trimSectionEntriesToTokenBudget(params: {
  readonly header: string;
  readonly entries: readonly string[];
  readonly existingTruncatedCount: number;
  readonly includeOverflowHint: boolean;
  readonly maxTokens: number;
  readonly scaleTokens: (raw: number) => number;
}): { readonly kept: string[]; readonly droppedCount: number; readonly totalTruncatedCount: number } {
  const kept: string[] = [];
  for (let i = 0; i < params.entries.length; i += 1) {
    const trialEntries = [...kept, params.entries[i]!];
    const remaining = params.entries.length - trialEntries.length;
    const totalTruncated = params.existingTruncatedCount + remaining;
    const trialLines = [params.header, ...trialEntries];
    if (params.includeOverflowHint && totalTruncated > 0) {
      trialLines.push(buildL1OverflowHint(totalTruncated));
    }
    const trialTokens = params.scaleTokens(estimateS2MixedTokens(trialLines.join("\n")));
    if (trialTokens <= params.maxTokens) {
      kept.push(params.entries[i]!);
    } else {
      break;
    }
  }
  const droppedCount = params.entries.length - kept.length;
  return {
    kept,
    droppedCount,
    totalTruncatedCount: params.existingTruncatedCount + droppedCount,
  };
}

interface AtomicHistoryUnit {
  readonly messages: ModelTurnMessage[];
  readonly tokens: number;
  readonly userTurnCount: number;
}

/**
 * Groups `ModelTurnMessage[]` into atomic tool-pair-safe units so re-budgeting NEVER separates
 * an `assistant(toolCalls)` from its corresponding `toolResult` messages or leaves orphan tool results.
 */
function groupHistoryIntoAtomicUnits(
  history: readonly ModelTurnMessage[],
  scaleTokens: (raw: number) => number,
): AtomicHistoryUnit[] {
  const units: AtomicHistoryUnit[] = [];
  let i = 0;
  while (i < history.length) {
    const cur = history[i]!;
    if (cur.role === "user") {
      const group: ModelTurnMessage[] = [cur];
      i += 1;
      while (i < history.length && history[i]!.role !== "user") {
        group.push(history[i]!);
        i += 1;
      }
      units.push({
        messages: group,
        tokens: scaleTokens(estimateHistoryTokens(group)),
        userTurnCount: 1,
      });
      continue;
    }
    if (cur.role === "assistant" && cur.toolCalls && cur.toolCalls.length > 0) {
      const group: ModelTurnMessage[] = [cur];
      i += 1;
      while (i < history.length && history[i]!.role === "toolResult") {
        group.push(history[i]!);
        i += 1;
      }
      units.push({
        messages: group,
        tokens: scaleTokens(estimateHistoryTokens(group)),
        userTurnCount: 0,
      });
      continue;
    }
    units.push({
      messages: [cur],
      tokens: scaleTokens(estimateModelMessageTokens(cur)),
      userTurnCount: 0,
    });
    i += 1;
  }
  return units;
}

function buildFailoverRebudgetNotice(params: {
  readonly fromProvider: string;
  readonly fromModelId: string;
  readonly toProvider: string;
  readonly toModelId: string;
  readonly primaryHardWindow: number;
  readonly candidateHardWindow: number;
  readonly candidateWorkingTokens: number;
  readonly remainingHistoryMessages: number;
  readonly droppedHistoryMessages: number;
  readonly droppedHistoryTurns: number;
  readonly trimmedL0Entries: number;
  readonly trimmedL1Entries: number;
  readonly trimmedAnalogies: boolean;
  readonly authorizedTools: readonly string[] | undefined;
  readonly initialMountedTools: readonly string[] | undefined;
}): string {
  const authSet = new Set(params.authorizedTools ?? []);
  const mountedSet = new Set(params.initialMountedTools ?? []);
  const canActivate = mountedSet.has("activate_tools") || authSet.has("activate_tools");
  const authorizedHistoryTools = HISTORY_READBACK_TOOLS.filter((name) => authSet.has(name));
  const reachableTools = canActivate
    ? authorizedHistoryTools
    : authorizedHistoryTools.filter((name) => mountedSet.has(name));

  const lines = [
    "# Failover Context Re-Budget",
    `- switchedFrom: ${params.fromProvider}/${params.fromModelId} (hardWindow=${params.primaryHardWindow})`,
    `- switchedTo: ${params.toProvider}/${params.toModelId} (hardWindow=${params.candidateHardWindow}, workingTarget=${params.candidateWorkingTokens})`,
    `- inlineHistoryMessagesRemaining: ${params.remainingHistoryMessages}`,
    `- droppedHistoryTurns: ${params.droppedHistoryTurns} (messages=${params.droppedHistoryMessages})`,
  ];
  if (params.trimmedL0Entries > 0) lines.push(`- trimmedL0MemoryEntries: ${params.trimmedL0Entries}`);
  if (params.trimmedL1Entries > 0) lines.push(`- trimmedL1CatalogEntries: ${params.trimmedL1Entries}`);
  if (params.trimmedAnalogies) lines.push(`- trimmedCrossDomainAnalogies: true`);
  lines.push(`- authorizedHistoryTools: ${reachableTools.length > 0 ? reachableTools.join(", ") : "none"}`);
  return lines.join("\n");
}

/**
 * Re-budgets failover candidate inputs strictly downward when switching to a smaller-window model
 * (or when failover payload + handoff bundle exceeds the candidate's Step-0 operating budget), while
 * structurally guaranteeing ZERO disclosure expansion when switching to a larger model.
 */
export function rebudgetFailoverStepRequest(params: RebudgetFailoverStepParams): RebudgetFailoverStepResult {
  const policy = params.baseStepReq.s2Policy ?? DEFAULT_S2_SOFT_HARNESS_POLICY;
  const primaryBudgets = resolveTurnContextBudgets({
    modelPort: params.modelPort,
    provider: params.primary.provider,
    modelId: params.primary.modelId,
    requestedContextWindowTokens: params.baseStepReq.s2ContextWindowOverride,
    policy,
  });
  const candidateBudgets =
    params.candidateBudgets ??
    resolveTurnContextBudgets({
      modelPort: params.modelPort,
      provider: params.candidate.provider,
      modelId: params.candidate.modelId,
      requestedContextWindowTokens: params.baseStepReq.s2ContextWindowOverride,
      policy,
    });

  const direction: FailoverRebudgetDiagnostics["direction"] =
    candidateBudgets.hardContextWindow < primaryBudgets.hardContextWindow ||
    candidateBudgets.proactiveCompactionContextWindow < primaryBudgets.proactiveCompactionContextWindow
      ? "smaller"
      : candidateBudgets.hardContextWindow > primaryBudgets.hardContextWindow ||
          candidateBudgets.proactiveCompactionContextWindow > primaryBudgets.proactiveCompactionContextWindow
        ? "larger"
        : "equal";

  const candidateTokenScale = candidateBudgets.tokenScaleFactor;
  const scaleTokens = (raw: number): number =>
    candidateTokenScale > 1 ? Math.ceil(raw * candidateTokenScale) : Math.ceil(raw);

  const candidateModelRuntimeLen =
    candidateBudgets.modelProfile && candidateBudgets.workingContext
      ? formatModelRuntimePromptSection({
          provider: params.candidate.provider,
          modelId: params.candidate.modelId,
          hardContextWindow: candidateBudgets.hardContextWindow,
          hardContextWindowKnown: candidateBudgets.hardContextWindowKnown,
          hardContextWindowSource: candidateBudgets.requestCapApplied
            ? "override"
            : candidateBudgets.modelProfile.source,
          maxOutputTokens: candidateBudgets.modelProfile.maxTokens,
          maxOutputTokensSource: candidateBudgets.modelProfile.maxTokensSource,
          workingContext: candidateBudgets.workingContext,
          proactiveCompactionContextWindow: candidateBudgets.proactiveCompactionContextWindow,
          pricing: candidateBudgets.modelProfile.pricing,
          turnCapUsd: resolveEffectiveStepCostCapUsd(
            params.baseStepReq.maxCostUsd,
            params.baseStepReq.capCeiling.maxSpendUsdPerTurn,
          ),
        }).length
      : 0;

  const baseStaticLen = params.baseStepReq.staticSystemSections
    ? Object.values(params.baseStepReq.staticSystemSections).reduce((sum, s) => sum + s.length, 0)
    : params.baseStepReq.staticSystemPrefix.length + candidateModelRuntimeLen;
  const mountedToolTokens = Math.max(
    params.toolSelection.estimatedTokens,
    estimateToolSchemaTokens(params.baseStepReq.turnTools ?? []),
  );
  const basePromptTokens = scaleTokens(Math.ceil(baseStaticLen / 4) + mountedToolTokens);

  const normalizedExternalConstraints = clampExternalActiveConstraintsBlock(
    params.baseStepReq.externalActiveConstraintsBlock,
    policy.compaction.externalConstraintsMaxTokens ?? DEFAULT_EXTERNAL_CONSTRAINTS_MAX_TOKENS,
  );
  const externalConstraintsTokens = normalizedExternalConstraints
    ? scaleTokens(estimateS2MixedTokens(normalizedExternalConstraints))
    : 0;

  const pinnedImageCount = params.baseStepReq.images?.length ?? 0;
  const pinnedImageTokens = pinnedImageCount * 1000;
  const currentPromptTokens = scaleTokens(
    estimateS2MessageTokens({ role: "user", content: params.baseStepReq.prompt }),
  );
  const minimumPinnedTokens =
    basePromptTokens + externalConstraintsTokens + currentPromptTokens + pinnedImageTokens;

  const plan = computeHysteresisCompactionPlan({
    contextWindow: candidateBudgets.hardContextWindow,
    ...(candidateBudgets.workingContextTargetTokens !== undefined
      ? { workingContextTargetTokens: candidateBudgets.workingContextTargetTokens }
      : {}),
    basePromptTokens,
    externalConstraintsTokens,
    currentHistoryTokens: currentPromptTokens + pinnedImageTokens,
    policy,
  });

  if (
    minimumPinnedTokens > candidateBudgets.hardContextWindow ||
    (pinnedImageCount > 0 && minimumPinnedTokens > plan.legacyThresholdTokens)
  ) {
    throw new FailoverInputExceedsHardWindowError({
      fromProvider: params.primary.provider,
      fromModelId: params.primary.modelId,
      toProvider: params.candidate.provider,
      toModelId: params.candidate.modelId,
      candidateHardContextWindow: candidateBudgets.hardContextWindow,
      requiredMinimumTokens: minimumPinnedTokens,
      pinnedImageCount,
    });
  }

  const historyBefore = params.baseStepReq.history ?? [];
  const historyTokensBefore = scaleTokens(estimateHistoryTokens(historyBefore));
  const dynamicTokensBefore = params.effectiveDynamicContext
    ? scaleTokens(estimateS2MixedTokens(params.effectiveDynamicContext))
    : 0;
  const estimatedTokensBefore = minimumPinnedTokens + dynamicTokensBefore + historyTokensBefore;

  const safePreTriggerRemaining = Math.max(0, plan.triggerThresholdTokens - minimumPinnedTokens);
  const turnGrowthReserve = Math.min(
    policy.folding.softInlineTokenCeiling,
    Math.floor(safePreTriggerRemaining * policy.compaction.reserveTokensRatio),
  );
  const step0DiscretionaryTarget = Math.max(0, safePreTriggerRemaining - turnGrowthReserve);
  const candidateWorkingTokens =
    candidateBudgets.workingContext?.tokens ?? candidateBudgets.proactiveCompactionContextWindow;

  // Switching to equal/larger candidate when payload already fits: preserve verbatim with ZERO disclosure expansion.
  if (direction !== "smaller" && dynamicTokensBefore + historyTokensBefore <= step0DiscretionaryTarget) {
    return {
      dynamicContext: params.effectiveDynamicContext,
      history: params.baseStepReq.history,
      candidateBudgets,
      diagnostics: {
        rebudgeted: false,
        direction,
        disclosureExpanded: false,
        fromProvider: params.primary.provider,
        fromModelId: params.primary.modelId,
        toProvider: params.candidate.provider,
        toModelId: params.candidate.modelId,
        primaryHardContextWindow: primaryBudgets.hardContextWindow,
        candidateHardContextWindow: candidateBudgets.hardContextWindow,
        candidateWorkingContextTokens: candidateWorkingTokens,
        candidateProactiveWindowTokens: candidateBudgets.proactiveCompactionContextWindow,
        candidateTokenScaleFactor: candidateTokenScale,
        estimatedTokensBefore,
        estimatedTokensAfter: estimatedTokensBefore,
        historyMessagesBefore: historyBefore.length,
        historyMessagesAfter: historyBefore.length,
        droppedHistoryMessages: 0,
        droppedHistoryTurns: 0,
        trimmedL1Entries: 0,
        trimmedL0Entries: 0,
        trimmedAnalogies: false,
        preservedCurrentPrompt: true,
        preservedPinnedImages: true,
        preservedExternalConstraints: Boolean(normalizedExternalConstraints),
        preservedToolPairing: true,
        omissionNoticeInjected: false,
      },
    };
  }

  // Phase 1: Re-budget already-disclosed dynamicContext strictly downward (NEVER re-query wider compartments).
  const blocks = parseDynamicContextBlocks(params.effectiveDynamicContext).map((b) => ({
    ...b,
    lines: [...b.lines],
  }));
  const memBudgets = computeMemoryBudgets(candidateBudgets.memoryWindowTokens);
  let trimmedAnalogies = false;
  let trimmedL1Entries = 0;
  let trimmedL0Entries = 0;

  const currentDynamicTokens = (): number => {
    const rendered = renderDynamicBlocks(blocks);
    return rendered ? scaleTokens(estimateS2MixedTokens(rendered)) : 0;
  };

  // 1a. Drop lowest-priority cross-domain analogies first whenever over Step-0 budget.
  if (currentDynamicTokens() + historyTokensBefore > step0DiscretionaryTarget) {
    for (const b of blocks) {
      if (b.kind === "analogies" && b.lines.length > 0) {
        b.lines.length = 0;
        trimmedAnalogies = true;
      }
    }
  }

  // 1b. Enforce candidate's L1 catalog budget (subset prefix only) when smaller or over budget.
  for (let idx = 0; idx < blocks.length; idx += 1) {
    const b = blocks[idx]!;
    if (b.kind !== "l1" || !b.header) continue;
    const sectionBudget =
      direction === "smaller"
        ? Math.min(memBudgets.l1BudgetTokens, Math.max(0, step0DiscretionaryTarget))
        : memBudgets.l1BudgetTokens;
    const trimmed = trimSectionEntriesToTokenBudget({
      header: b.header,
      entries: b.lines,
      existingTruncatedCount: b.existingTruncatedCount,
      includeOverflowHint: true,
      maxTokens: sectionBudget,
      scaleTokens,
    });
    if (trimmed.droppedCount > 0) {
      trimmedL1Entries += trimmed.droppedCount;
      blocks[idx] = { ...b, lines: trimmed.kept, existingTruncatedCount: trimmed.totalTruncatedCount };
    }
  }

  // 1c. Enforce candidate's L0 budget (subset prefix only) if L0 exceeds candidate memoryWindowTokens or discretionary ceiling.
  for (let idx = 0; idx < blocks.length; idx += 1) {
    const b = blocks[idx]!;
    if (b.kind !== "l0" || !b.header) continue;
    const currentSectionTok = scaleTokens(estimateS2MixedTokens(`${b.header}\n${b.lines.join("\n")}`));
    const needTighten =
      (direction === "smaller" && currentSectionTok > memBudgets.l0BudgetTokens) ||
      currentDynamicTokens() > step0DiscretionaryTarget;
    if (!needTighten) continue;
    const otherDynTok = Math.max(0, currentDynamicTokens() - currentSectionTok);
    const maxL0Tok = Math.min(
      memBudgets.l0BudgetTokens,
      Math.max(0, step0DiscretionaryTarget - otherDynTok),
    );
    const trimmed = trimSectionEntriesToTokenBudget({
      header: b.header,
      entries: b.lines,
      existingTruncatedCount: 0,
      includeOverflowHint: false,
      maxTokens: maxL0Tok,
      scaleTokens,
    });
    if (trimmed.droppedCount > 0) {
      trimmedL0Entries += trimmed.droppedCount;
      blocks[idx] = { ...b, lines: trimmed.kept };
    }
  }

  // 1d. If dynamicContext alone STILL exceeds discretionary target, further shed L1 entries before touching history.
  if (currentDynamicTokens() > step0DiscretionaryTarget) {
    for (let idx = 0; idx < blocks.length; idx += 1) {
      const b = blocks[idx]!;
      if (b.kind !== "l1" || !b.header || b.lines.length === 0) continue;
      trimmedL1Entries += b.lines.length;
      blocks[idx] = {
        ...b,
        lines: [],
        existingTruncatedCount: b.existingTruncatedCount + b.lines.length,
      };
    }
  }

  let nextDynamicContext = renderDynamicBlocks(blocks);
  const dynamicTokensAfterPhase1 = nextDynamicContext ? scaleTokens(estimateS2MixedTokens(nextDynamicContext)) : 0;

  if (minimumPinnedTokens + dynamicTokensAfterPhase1 > candidateBudgets.hardContextWindow) {
    throw new FailoverInputExceedsHardWindowError({
      fromProvider: params.primary.provider,
      fromModelId: params.primary.modelId,
      toProvider: params.candidate.provider,
      toModelId: params.candidate.modelId,
      candidateHardContextWindow: candidateBudgets.hardContextWindow,
      requiredMinimumTokens: minimumPinnedTokens + dynamicTokensAfterPhase1,
      pinnedImageCount,
    });
  }

  // Phase 2: Re-budget prior history newest-first by atomic tool-pair-safe units.
  const units = groupHistoryIntoAtomicUnits(historyBefore, scaleTokens);
  const remainingForHistory = Math.max(0, step0DiscretionaryTarget - dynamicTokensAfterPhase1);
  let nextHistory: ModelTurnMessage[] = [...historyBefore];
  let droppedHistoryMessages = 0;
  let droppedHistoryTurns = 0;

  const buildNotice = (remainingMsgs: number, droppedMsgs: number, droppedTurns: number): string =>
    buildFailoverRebudgetNotice({
      fromProvider: params.primary.provider,
      fromModelId: params.primary.modelId,
      toProvider: params.candidate.provider,
      toModelId: params.candidate.modelId,
      primaryHardWindow: primaryBudgets.hardContextWindow,
      candidateHardWindow: candidateBudgets.hardContextWindow,
      candidateWorkingTokens,
      remainingHistoryMessages: remainingMsgs,
      droppedHistoryMessages: droppedMsgs,
      droppedHistoryTurns: droppedTurns,
      trimmedL0Entries,
      trimmedL1Entries,
      trimmedAnalogies,
      authorizedTools: params.baseStepReq.authorizedTools,
      initialMountedTools: params.baseStepReq.initialMountedTools,
    });

  if (historyTokensBefore > remainingForHistory && units.length > 0) {
    const worstCaseNotice = buildNotice(0, historyBefore.length, units.reduce((s, u) => s + u.userTurnCount, 0));
    const noticeReserve = scaleTokens(estimateS2MixedTokens(`\n\n${worstCaseNotice}`) + 4);
    const historyBudget = Math.max(0, remainingForHistory - noticeReserve);

    const selectedUnits: AtomicHistoryUnit[] = [];
    let usedTokens = 0;
    for (let u = units.length - 1; u >= 0; u -= 1) {
      const unit = units[u]!;
      if (usedTokens + unit.tokens <= historyBudget) {
        selectedUnits.unshift(unit);
        usedTokens += unit.tokens;
      } else {
        break;
      }
    }
    nextHistory = selectedUnits.flatMap((u) => u.messages);
    droppedHistoryMessages = historyBefore.length - nextHistory.length;
    const keptUserTurns = selectedUnits.reduce((s, u) => s + u.userTurnCount, 0);
    const totalUserTurns = units.reduce((s, u) => s + u.userTurnCount, 0);
    droppedHistoryTurns = Math.max(0, totalUserTurns - keptUserTurns);
  }

  // Phase 3: Append explicit authorized-only omission disclosure whenever any material was shed.
  const anyShed =
    droppedHistoryMessages > 0 || trimmedL0Entries > 0 || trimmedL1Entries > 0 || trimmedAnalogies;
  let omissionNoticeInjected = false;
  if (anyShed) {
    const notice = buildNotice(nextHistory.length, droppedHistoryMessages, droppedHistoryTurns);
    nextDynamicContext = nextDynamicContext ? `${nextDynamicContext}\n\n${notice}` : notice;
    omissionNoticeInjected = true;
  }

  const finalDynamicTokens = nextDynamicContext ? scaleTokens(estimateS2MixedTokens(nextDynamicContext)) : 0;
  const finalHistoryTokens = scaleTokens(estimateHistoryTokens(nextHistory));
  const estimatedTokensAfter = minimumPinnedTokens + finalDynamicTokens + finalHistoryTokens;

  return {
    dynamicContext: nextDynamicContext,
    history: params.baseStepReq.history ? nextHistory : undefined,
    candidateBudgets,
    diagnostics: {
      rebudgeted: anyShed,
      direction,
      disclosureExpanded: false,
      fromProvider: params.primary.provider,
      fromModelId: params.primary.modelId,
      toProvider: params.candidate.provider,
      toModelId: params.candidate.modelId,
      primaryHardContextWindow: primaryBudgets.hardContextWindow,
      candidateHardContextWindow: candidateBudgets.hardContextWindow,
      candidateWorkingContextTokens: candidateWorkingTokens,
      candidateProactiveWindowTokens: candidateBudgets.proactiveCompactionContextWindow,
      candidateTokenScaleFactor: candidateTokenScale,
      estimatedTokensBefore,
      estimatedTokensAfter,
      historyMessagesBefore: historyBefore.length,
      historyMessagesAfter: nextHistory.length,
      droppedHistoryMessages,
      droppedHistoryTurns,
      trimmedL1Entries,
      trimmedL0Entries,
      trimmedAnalogies,
      preservedCurrentPrompt: true,
      preservedPinnedImages: true,
      preservedExternalConstraints: Boolean(normalizedExternalConstraints),
      preservedToolPairing: true,
      omissionNoticeInjected,
    },
  };
}
