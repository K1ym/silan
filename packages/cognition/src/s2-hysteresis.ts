import type { S2SoftHarnessPolicy } from "../../contracts/src/index.ts";
import { estimateMemoryTokens } from "../../memory/src/index.ts";

export const DEFAULT_SOFT_COMPACTION_RATIO = 0.65;
export const DEFAULT_HYSTERESIS_TARGET_RATIO = 0.35;
export const DEFAULT_EXTERNAL_CONSTRAINTS_MAX_TOKENS = 500;

export const S2_EXTERNAL_CONSTRAINTS_MARKER = "[Active Constraints & Exceptions — Tail Reference]";

export const S2_COMPACTION_HISTORY_RECOVERY_HINT =
  'Lossless history recovery: If you need verbatim wording, exact figures, prior decision rationales, or draft/delivery status from compacted earlier turns, call doc_search(sources: ["history"], query: "...") and then doc_read_window(targetKind: "history_turn", turnId: "..."). For folded tool outputs listed in <vault-refs>, call recall_evidence(resultId: "...").';

const TAIL_FENCE_HEADER = [
  S2_EXTERNAL_CONSTRAINTS_MARKER,
  '<active_constraints_tail authority="context_only">',
].join("\n");

const TAIL_FENCE_FOOTER = [
  "</active_constraints_tail>",
  "[/Active Constraints & Exceptions]",
].join("\n");

export interface HysteresisCompactionPlanInput {
  readonly contextWindow: number;
  /**
   * Optional direct soft-compaction ceiling (e.g. configured workingContextWindow, pricing-tier ceiling,
   * or unknown-window conservative working target). Applied directly without multiplying a second time by
   * `softCompactionRatio`, while still bounded by the hard-window output/safety reserve (`legacyThresholdTokens`).
   */
  readonly workingContextTargetTokens?: number;
  readonly basePromptTokens: number;
  readonly currentHistoryTokens: number;
  readonly policy: S2SoftHarnessPolicy;
  /** Token cost of the dynamically tail-attached external active constraints block (independent of history). */
  readonly externalConstraintsTokens?: number;
  /** Optional explicit token allowance reserved for the synthesized checkpoint summary message. */
  readonly estimatedCheckpointTokens?: number;
}

export interface HysteresisCompactionPlan {
  /** `"hysteresis"` when `policy.compaction.softCompactionRatio` is configured; `"legacy"` otherwise. */
  readonly mode: "hysteresis" | "legacy";
  readonly enabled: boolean;
  readonly contextWindow: number;
  readonly basePromptTokens: number;
  readonly externalConstraintsTokens: number;
  readonly currentHistoryTokens: number;
  readonly totalTokensBefore: number;
  readonly occupancyBefore: number;
  readonly legacyThresholdTokens: number;
  readonly triggerThresholdTokens: number;
  readonly softCompactionRatio: number | null;
  readonly hysteresisTargetRatio: number | null;
  readonly hysteresisTargetTotalTokens: number | null;
  readonly keepRecentBudgetTokens: number;
  readonly estimatedCheckpointTokens: number;
  readonly shouldCompact: boolean;
}

export interface HysteresisCompactionDiagnostics {
  readonly mode: "hysteresis" | "legacy";
  readonly contextWindow: number;
  readonly triggerThresholdTokens: number;
  readonly softCompactionRatio: number | null;
  readonly hysteresisTargetRatio: number | null;
  readonly totalTokensBefore: number;
  readonly totalTokensAfter: number;
  readonly occupancyBefore: number;
  readonly occupancyAfter: number;
  readonly achievedHysteresisTarget: boolean;
  readonly compactedMessageCount: number;
}

export interface BuildExternalActiveConstraintsInput {
  /** Current-period exceptions with expiry / next-period restoration conditions (Priority 1). */
  readonly currentPeriodExceptions?: readonly string[];
  /** Overturn / flip premises that invalidate prior decisions (Priority 1). */
  readonly overturnConditions?: readonly string[];
  /** Standing long-term constraints & human-stated rules/negations (Priority 2). */
  readonly constraints?: readonly string[];
  /** Active space blockers (Priority 3). */
  readonly activeBlockers?: readonly string[];
  /** Domain-neutral active work state lines (Priority 4). */
  readonly activeWorkLines?: readonly string[];
  /** Hard token ceiling (default 500, clamped to 64..1000). */
  readonly maxTokens?: number;
}

export interface ExternalActiveConstraintsTailResult {
  readonly text: string;
  readonly estimatedTokens: number;
  readonly maxTokens: number;
  readonly truncated: boolean;
  readonly includedCounts: {
    readonly currentPeriodExceptions: number;
    readonly overturnConditions: number;
    readonly constraints: number;
    readonly activeBlockers: number;
    readonly activeWorkLines: number;
  };
}

/**
 * Conservative CJK + ASCII token estimator aligned with `@silan/memory` (`UTF-8 bytes / 3.2`):
 * counts ~0.94 tokens per CJK character and ~0.31 tokens per ASCII character.
 */
export function estimateS2MixedTokens(text: string): number {
  return estimateMemoryTokens(text);
}

function safeNonNegInt(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

/**
 * Computes the one-shot hysteresis soft compaction plan vs. seamless legacy fallback.
 *
 * - When `policy.compaction.softCompactionRatio` is absent (`undefined`), returns `mode: "legacy"`
 *   with the exact legacy `ctxWindow - min(reserveTokensCap, max(512, floor(ctxWindow * reserveTokensRatio)))`
 *   threshold and `keepRecentTokens` budget (100% rollback & small-window test compatibility).
 * - When `policy.compaction.softCompactionRatio` is configured, triggers at
 *   `min(legacyThreshold, floor(ctxWindow * softCompactionRatio))` and contracts recent history in
 *   one shot so total occupancy drops to `<= floor(ctxWindow * hysteresisTargetRatio)`, establishing
 *   a long-lived stable prefix without per-turn incremental prefix churn.
 */
export function computeHysteresisCompactionPlan(
  input: HysteresisCompactionPlanInput,
): HysteresisCompactionPlan {
  const ctxWindow = safeNonNegInt(input.contextWindow);
  const basePromptTokens = safeNonNegInt(input.basePromptTokens);
  const externalConstraintsTokens = safeNonNegInt(input.externalConstraintsTokens);
  const currentHistoryTokens = safeNonNegInt(input.currentHistoryTokens);
  const totalTokensBefore = basePromptTokens + externalConstraintsTokens + currentHistoryTokens;
  const occupancyBefore = ctxWindow > 0 ? totalTokensBefore / ctxWindow : 0;
  const compPolicy = input.policy.compaction;

  const workingCeiling =
    input.workingContextTargetTokens !== undefined
      ? safeNonNegInt(input.workingContextTargetTokens)
      : 0;
  const hasWorkingCeiling = workingCeiling > 0;
  const legacyReserveTokens =
    ctxWindow > 0
      ? Math.min(compPolicy.reserveTokensCap, Math.max(512, Math.floor(ctxWindow * compPolicy.reserveTokensRatio)))
      : 0;
  const legacyThresholdTokens = ctxWindow > 0 ? Math.max(512, ctxWindow - legacyReserveTokens) : 0;
  const legacyKeepRecentTokens =
    ctxWindow > 0
      ? Math.min(compPolicy.keepRecentTokensCap, Math.max(512, Math.floor(ctxWindow * compPolicy.keepRecentTokensRatio)))
      : 512;

  const softRatio = compPolicy.softCompactionRatio;
  if (softRatio === undefined) {
    const legacyEffectiveTrigger = hasWorkingCeiling
      ? Math.min(legacyThresholdTokens, Math.max(512, workingCeiling))
      : legacyThresholdTokens;
    return {
      mode: "legacy",
      enabled: compPolicy.enabled,
      contextWindow: ctxWindow,
      basePromptTokens,
      externalConstraintsTokens,
      currentHistoryTokens,
      totalTokensBefore,
      occupancyBefore,
      legacyThresholdTokens,
      triggerThresholdTokens: legacyEffectiveTrigger,
      softCompactionRatio: null,
      hysteresisTargetRatio: null,
      hysteresisTargetTotalTokens: null,
      keepRecentBudgetTokens: legacyKeepRecentTokens,
      estimatedCheckpointTokens: 0,
      shouldCompact: compPolicy.enabled && ctxWindow > 0 && totalTokensBefore > legacyEffectiveTrigger,
    };
  }

  const softThresholdTokens = hasWorkingCeiling
    ? Math.max(512, workingCeiling)
    : ctxWindow > 0
      ? Math.max(512, Math.floor(ctxWindow * softRatio))
      : 0;
  const triggerThresholdTokens = Math.min(legacyThresholdTokens, softThresholdTokens);

  const fallbackTargetRatio = Math.min(
    DEFAULT_HYSTERESIS_TARGET_RATIO,
    Math.max(0.15, Number((softRatio - 0.05).toFixed(4))),
  );
  const rawTargetRatio = compPolicy.hysteresisTargetRatio ?? fallbackTargetRatio;
  const effectiveTargetRatio = rawTargetRatio < softRatio ? rawTargetRatio : fallbackTargetRatio;
  const hysteresisTargetTotalTokens = hasWorkingCeiling
    ? Math.max(256, Math.min(triggerThresholdTokens - 1, Math.floor(triggerThresholdTokens * (effectiveTargetRatio / softRatio))))
    : ctxWindow > 0
      ? Math.max(256, Math.floor(ctxWindow * effectiveTargetRatio))
      : 0;

  const estimatedCheckpointTokens =
    input.estimatedCheckpointTokens !== undefined
      ? safeNonNegInt(input.estimatedCheckpointTokens)
      : Math.min(1024, Math.max(192, Math.floor(hysteresisTargetTotalTokens * 0.14)));

  const maxRecentForHysteresis = Math.max(
    0,
    hysteresisTargetTotalTokens - basePromptTokens - externalConstraintsTokens - estimatedCheckpointTokens,
  );
  const keepRecentBudgetTokens = Math.min(legacyKeepRecentTokens, maxRecentForHysteresis);

  return {
    mode: "hysteresis",
    enabled: compPolicy.enabled,
    contextWindow: ctxWindow,
    basePromptTokens,
    externalConstraintsTokens,
    currentHistoryTokens,
    totalTokensBefore,
    occupancyBefore,
    legacyThresholdTokens,
    triggerThresholdTokens,
    softCompactionRatio: softRatio,
    hysteresisTargetRatio: effectiveTargetRatio,
    hysteresisTargetTotalTokens,
    keepRecentBudgetTokens,
    estimatedCheckpointTokens,
    shouldCompact: compPolicy.enabled && ctxWindow > 0 && totalTokensBefore > triggerThresholdTokens,
  };
}

/** Evaluates post-compaction occupancy and whether the hysteresis target ceiling was achieved. */
export function evaluateHysteresisCompactionOutcome(params: {
  readonly plan: HysteresisCompactionPlan;
  readonly historyTokensAfter: number;
  readonly compactedMessageCount: number;
}): HysteresisCompactionDiagnostics {
  const { plan } = params;
  const safeAfterHistory = safeNonNegInt(params.historyTokensAfter);
  const totalTokensAfter = plan.basePromptTokens + plan.externalConstraintsTokens + safeAfterHistory;
  const occupancyAfter = plan.contextWindow > 0 ? totalTokensAfter / plan.contextWindow : 0;
  const achievedHysteresisTarget =
    plan.mode === "hysteresis" && plan.hysteresisTargetTotalTokens !== null
      ? totalTokensAfter <= plan.hysteresisTargetTotalTokens
      : totalTokensAfter <= plan.triggerThresholdTokens;

  return {
    mode: plan.mode,
    contextWindow: plan.contextWindow,
    triggerThresholdTokens: plan.triggerThresholdTokens,
    softCompactionRatio: plan.softCompactionRatio,
    hysteresisTargetRatio: plan.hysteresisTargetRatio,
    totalTokensBefore: plan.totalTokensBefore,
    totalTokensAfter,
    occupancyBefore: plan.occupancyBefore,
    occupancyAfter,
    achievedHysteresisTarget,
    compactedMessageCount: safeNonNegInt(params.compactedMessageCount),
  };
}

function sanitizeTailLine(raw: string): string {
  return raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .replace(
      /\[(\s*\/?\s*active\s+constraints\s*&\s*exceptions[^\]]*)\]/gi,
      (_m, inner: string) => `(quoted ${inner.trim()})`,
    )
    .replace(
      /<(\s*\/?\s*active_constraints_tail\b[^>]*)>/gi,
      (_m, inner: string) => `(quoted ${inner.trim()})`,
    )
    .trim();
}

function dedupeLines(items: readonly string[] | undefined): string[] {
  if (!items || items.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    if (typeof raw !== "string") continue;
    const clean = sanitizeTailLine(raw);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function truncateCodePointsToTokenBudget(text: string, maxTokens: number): string {
  if (maxTokens <= 0 || !text) return "";
  if (estimateS2MixedTokens(text) <= maxTokens) return text;
  const chars = Array.from(text);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = mid < chars.length ? `${chars.slice(0, mid).join("")}…` : text;
    if (estimateS2MixedTokens(candidate) <= maxTokens) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  if (lo <= 0) return "";
  return lo < chars.length ? `${chars.slice(0, lo).join("")}…` : text;
}

interface TailSelection {
  currentPeriodExceptions: string[];
  overturnConditions: string[];
  constraints: string[];
  activeBlockers: string[];
  activeWorkLines: string[];
}

function renderTailSections(sel: TailSelection): string {
  const sections: string[] = [];
  if (sel.currentPeriodExceptions.length > 0) {
    sections.push(
      "Current-Period Exceptions & Restoration:\n" +
        sel.currentPeriodExceptions.map((s) => `- ${s}`).join("\n"),
    );
  }
  if (sel.overturnConditions.length > 0) {
    sections.push(
      "Overturn Premises:\n" + sel.overturnConditions.map((s) => `- ${s}`).join("\n"),
    );
  }
  if (sel.constraints.length > 0) {
    sections.push(
      "Standing Constraints:\n" + sel.constraints.map((s) => `- ${s}`).join("\n"),
    );
  }
  if (sel.activeBlockers.length > 0) {
    sections.push(
      "Active Blockers:\n" + sel.activeBlockers.map((s) => `- ${s}`).join("\n"),
    );
  }
  if (sel.activeWorkLines.length > 0) {
    sections.push(
      "Active Work:\n" + sel.activeWorkLines.map((s) => `- ${s}`).join("\n"),
    );
  }
  if (sections.length === 0) return "";
  return `${TAIL_FENCE_HEADER}\n${sections.join("\n")}\n${TAIL_FENCE_FOOTER}`;
}

function tryAppendBoundedItems(params: {
  sel: TailSelection;
  key: keyof TailSelection;
  candidates: readonly string[];
  tokenCap: number;
  allowFirstItemTrim: boolean;
}): boolean {
  const { sel, key, candidates, tokenCap, allowFirstItemTrim } = params;
  const existing = new Set(sel[key]);
  let allFitVerbatim = true;
  for (const item of candidates) {
    if (existing.has(item)) continue;
    sel[key].push(item);
    if (estimateS2MixedTokens(renderTailSections(sel)) <= tokenCap) {
      existing.add(item);
      continue;
    }
    sel[key].pop();
    allFitVerbatim = false;
    if (allowFirstItemTrim && sel[key].length === 0) {
      // Binary-search trim the highest-priority item in this bucket so a verbose single entry never starves the section.
      const chars = Array.from(item);
      let lo = 0;
      let hi = chars.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        const candidate = `${chars.slice(0, mid).join("")}…`;
        sel[key].push(candidate);
        const ok = estimateS2MixedTokens(renderTailSections(sel)) <= tokenCap;
        sel[key].pop();
        if (ok) lo = mid;
        else hi = mid - 1;
      }
      if (lo >= 8) {
        const trimmed = `${chars.slice(0, lo).join("")}…`;
        sel[key].push(trimmed);
        existing.add(trimmed);
      }
    }
    break;
  }
  return allFitVerbatim;
}

/**
 * Builds a domain-neutral tail-appended external active constraints / current-period exceptions /
 * overturn premises block strictly bounded to `<= maxTokens` (default `500` tokens, CJK + ASCII).
 *
 * Truncation strictly honors priority:
 * **Current-Period Exceptions & Overturn Premises > Standing Constraints > Active Blockers > Active Work**.
 */
export function buildExternalActiveConstraintsTailBlockWithStats(
  input: BuildExternalActiveConstraintsInput,
): ExternalActiveConstraintsTailResult {
  const maxTokens = Math.max(
    64,
    Math.min(1000, Math.floor(input.maxTokens ?? DEFAULT_EXTERNAL_CONSTRAINTS_MAX_TOKENS)),
  );
  const currentPeriodExceptions = dedupeLines(input.currentPeriodExceptions);
  const overturnConditions = dedupeLines(input.overturnConditions);
  const constraints = dedupeLines(input.constraints);
  const activeBlockers = dedupeLines(input.activeBlockers);
  const activeWorkLines = dedupeLines(input.activeWorkLines);

  const totalInputs =
    currentPeriodExceptions.length +
    overturnConditions.length +
    constraints.length +
    activeBlockers.length +
    activeWorkLines.length;
  if (totalInputs === 0) {
    return {
      text: "",
      estimatedTokens: 0,
      maxTokens,
      truncated: false,
      includedCounts: {
        currentPeriodExceptions: 0,
        overturnConditions: 0,
        constraints: 0,
        activeBlockers: 0,
        activeWorkLines: 0,
      },
    };
  }

  const fullSel: TailSelection = {
    currentPeriodExceptions,
    overturnConditions,
    constraints,
    activeBlockers,
    activeWorkLines,
  };
  const fullText = renderTailSections(fullSel);
  const fullTokens = estimateS2MixedTokens(fullText);
  if (fullTokens <= maxTokens) {
    return {
      text: fullText,
      estimatedTokens: fullTokens,
      maxTokens,
      truncated: false,
      includedCounts: {
        currentPeriodExceptions: currentPeriodExceptions.length,
        overturnConditions: overturnConditions.length,
        constraints: constraints.length,
        activeBlockers: activeBlockers.length,
        activeWorkLines: activeWorkLines.length,
      },
    };
  }

  const sel: TailSelection = {
    currentPeriodExceptions: [],
    overturnConditions: [],
    constraints: [],
    activeBlockers: [],
    activeWorkLines: [],
  };

  // Priority 1: Current-Period Exceptions & Overturn Premises (fair split if both exist, then full P1 backfill).
  let p1Complete = true;
  if (currentPeriodExceptions.length > 0 && overturnConditions.length > 0) {
    const p1SplitCap = Math.max(48, Math.floor(maxTokens * 0.52));
    tryAppendBoundedItems({
      sel,
      key: "currentPeriodExceptions",
      candidates: currentPeriodExceptions,
      tokenCap: p1SplitCap,
      allowFirstItemTrim: true,
    });
    const ovComplete = tryAppendBoundedItems({
      sel,
      key: "overturnConditions",
      candidates: overturnConditions,
      tokenCap: maxTokens,
      allowFirstItemTrim: true,
    });
    const exComplete = tryAppendBoundedItems({
      sel,
      key: "currentPeriodExceptions",
      candidates: currentPeriodExceptions,
      tokenCap: maxTokens,
      allowFirstItemTrim: false,
    });
    p1Complete =
      ovComplete &&
      exComplete &&
      sel.currentPeriodExceptions.every((line, i) => line === currentPeriodExceptions[i]);
  } else {
    const exComplete = tryAppendBoundedItems({
      sel,
      key: "currentPeriodExceptions",
      candidates: currentPeriodExceptions,
      tokenCap: maxTokens,
      allowFirstItemTrim: true,
    });
    const ovComplete = tryAppendBoundedItems({
      sel,
      key: "overturnConditions",
      candidates: overturnConditions,
      tokenCap: maxTokens,
      allowFirstItemTrim: true,
    });
    p1Complete = exComplete && ovComplete;
  }

  // Priority 2: Standing Constraints (only admitted once all Priority 1 items fit verbatim).
  const p2Complete =
    p1Complete &&
    tryAppendBoundedItems({
      sel,
      key: "constraints",
      candidates: constraints,
      tokenCap: maxTokens,
      allowFirstItemTrim: true,
    });

  // Priority 3: Active Blockers (only admitted once all higher-priority tiers fit verbatim).
  const p3Complete =
    p2Complete &&
    tryAppendBoundedItems({
      sel,
      key: "activeBlockers",
      candidates: activeBlockers,
      tokenCap: maxTokens,
      allowFirstItemTrim: false,
    });

  // Priority 4: Active Work Lines (lowest priority).
  if (p3Complete) {
    tryAppendBoundedItems({
      sel,
      key: "activeWorkLines",
      candidates: activeWorkLines,
      tokenCap: maxTokens,
      allowFirstItemTrim: false,
    });
  }

  let rendered = renderTailSections(sel);
  if (estimateS2MixedTokens(rendered) > maxTokens) {
    rendered = truncateCodePointsToTokenBudget(rendered, maxTokens);
  }
  return {
    text: rendered,
    estimatedTokens: estimateS2MixedTokens(rendered),
    maxTokens,
    truncated: true,
    includedCounts: {
      currentPeriodExceptions: sel.currentPeriodExceptions.length,
      overturnConditions: sel.overturnConditions.length,
      constraints: sel.constraints.length,
      activeBlockers: sel.activeBlockers.length,
      activeWorkLines: sel.activeWorkLines.length,
    },
  };
}

/** Convenience wrapper returning the rendered `<= maxTokens` tail block string (`""` if empty). */
export function buildExternalActiveConstraintsTailBlock(
  input: BuildExternalActiveConstraintsInput,
): string {
  return buildExternalActiveConstraintsTailBlockWithStats(input).text;
}

/**
 * Normalizes and enforces the `<= maxTokens` ceiling on a pre-rendered external active constraints
 * tail block supplied directly to `runS2ExecutionLoop` / `S2ExecutorAdapter`.
 * Preserves already-bounded blocks verbatim without altering bytes.
 */
export function clampExternalActiveConstraintsBlock(
  rawBlock: string | undefined,
  maxTokens = DEFAULT_EXTERNAL_CONSTRAINTS_MAX_TOKENS,
): string {
  if (typeof rawBlock !== "string") return "";
  const cleaned = rawBlock.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  if (!cleaned) return "";
  const cap = Math.max(64, Math.min(1000, Math.floor(maxTokens)));
  if (estimateS2MixedTokens(cleaned) <= cap) return cleaned;
  return truncateCodePointsToTokenBudget(cleaned, cap);
}
