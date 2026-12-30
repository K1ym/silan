import { extractMemoryTargetRefs } from "./target-ref.ts";
import {
  L0_MAX_TOKENS,
  L0_MIN_TOKENS,
  L0_WINDOW_RATIO,
  L1_MAX_TOKENS,
  L1_MIN_TOKENS,
  L1_WINDOW_RATIO,
  MemoryValidationError,
} from "./types.ts";
import type {
  AssembledL0Result,
  AssembledL1Result,
  L1CatalogItem,
  MemoryStructuredSignals,
  MemoryTemporalScope,
  MemoryWindowBudgets,
  ProjectedMemoryEntry,
} from "./types.ts";

const utf8Encoder = new TextEncoder();

const L1_CATALOG_ITEM_SIGNALS = Symbol("silan.memory.l1CatalogItemSignals");

type L1CatalogItemWithInternalSignals = L1CatalogItem & {
  readonly [L1_CATALOG_ITEM_SIGNALS]?: MemoryStructuredSignals;
};

const KNOWN_TEMPORAL_SCOPES: Readonly<Record<string, MemoryTemporalScope>> = {
  "temporal:current_period_exception": "current_period_exception",
  "temporal:long_term_preference": "long_term_preference",
  "temporal:draft_status": "draft_status",
  "temporal:general_fact": "general_fact",
};

const STRUCTURED_EXCEPTION_TAGS = new Set([
  "exception",
  "exception:current_period",
  "temporary",
  "period_exception",
  "current_period",
  "例外",
  "临时",
  "本期例外",
]);
const STRUCTURED_OVERTURN_TAGS = new Set([
  "overturn",
  "flip",
  "flip_condition",
  "premise",
  "翻案",
  "翻案前提",
  "推翻条件",
]);
const STRUCTURED_CONSTRAINT_TAGS = new Set([
  "constraint",
  "rule",
  "policy",
  "negation",
  "redline",
  "约束",
  "规则",
  "禁止",
  "红线",
]);

/**
 * Extracts minimal known structured signals from a projected memory entry without
 * retaining raw tags. Explicit `temporal:*` tags take precedence over companion/legacy tags.
 */
export function extractMemoryStructuredSignals(
  entry: Pick<
    ProjectedMemoryEntry,
    "tags" | "pinned" | "validFromMs" | "validToMs" | "expiresAtMs" | "lifecycleState" | "supersededAtMs"
  >,
): MemoryStructuredSignals {
  let explicitTemporal: MemoryTemporalScope | null = null;
  let fallbackTemporal: MemoryTemporalScope | null = null;
  let hasExceptionTag = false;
  let hasOverturnTag = false;
  let hasConstraintTag = false;

  for (const rawTag of entry.tags ?? []) {
    const tag = rawTag.trim().toLowerCase();
    if (!tag) continue;
    const knownTemporal = KNOWN_TEMPORAL_SCOPES[tag];
    if (knownTemporal && explicitTemporal === null) {
      explicitTemporal = knownTemporal;
    }
    if (fallbackTemporal === null) {
      if (tag === "exception:current_period") fallbackTemporal = "current_period_exception";
      else if (tag === "preference:baseline") fallbackTemporal = "long_term_preference";
      else if (tag === "status:draft_unsent") fallbackTemporal = "draft_status";
    }
    if (STRUCTURED_EXCEPTION_TAGS.has(tag)) hasExceptionTag = true;
    if (STRUCTURED_OVERTURN_TAGS.has(tag)) hasOverturnTag = true;
    if (STRUCTURED_CONSTRAINT_TAGS.has(tag)) hasConstraintTag = true;
  }

  return Object.freeze({
    temporalScope: explicitTemporal ?? fallbackTemporal,
    hasExceptionTag,
    hasOverturnTag,
    hasConstraintTag,
    pinned: entry.pinned === true,
    validFromMs: entry.validFromMs,
    validToMs: entry.validToMs ?? null,
    expiresAtMs: entry.expiresAtMs ?? null,
    targetRef: extractMemoryTargetRefs(entry.tags)[0] ?? null,
    isActive: entry.lifecycleState !== "archived" && entry.supersededAtMs === null,
  });
}

/**
 * Reads non-enumerable internal structured signals retained on an assembled `L1CatalogItem`.
 * Returns `undefined` for legacy/manual or JSON-deserialized catalog items.
 */
export function readL1CatalogItemSignals(item: L1CatalogItem): MemoryStructuredSignals | undefined {
  return (item as L1CatalogItemWithInternalSignals)[L1_CATALOG_ITEM_SIGNALS];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Conservative UTF-8 token estimator aligned with ModelPort so CJK and JSON
 * density never silently exceed model window budgets.
 */
export function estimateMemoryTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(utf8Encoder.encode(text).byteLength / 3.2);
}

/**
 * Computes L0 and L1 token budgets from the model's real context window W:
 * - L0: clamp(round(W * 0.01), 300, 1200)
 * - L1: clamp(round(W * 0.015), 400, 2400)
 */
export function computeMemoryBudgets(contextWindowTokens: number): MemoryWindowBudgets {
  if (!Number.isFinite(contextWindowTokens) || contextWindowTokens <= 0) {
    throw new MemoryValidationError(`Invalid contextWindowTokens: ${String(contextWindowTokens)}`);
  }
  const normalizedW = Math.floor(contextWindowTokens);
  return {
    contextWindowTokens: normalizedW,
    l0BudgetTokens: clamp(Math.round(normalizedW * L0_WINDOW_RATIO), L0_MIN_TOKENS, L0_MAX_TOKENS),
    l1BudgetTokens: clamp(Math.round(normalizedW * L1_WINDOW_RATIO), L1_MIN_TOKENS, L1_MAX_TOKENS),
  };
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function truncateCodePoints(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  if (maxChars <= 1) return chars.slice(0, Math.max(0, maxChars)).join("");
  return `${chars.slice(0, maxChars - 1).join("")}…`;
}

export function formatL0EntryBlock(entry: ProjectedMemoryEntry): string {
  const scopeTag = entry.spaceId ? `${entry.scope}:${entry.spaceId}` : entry.scope;
  const pinMark = entry.pinned ? " [pinned]" : "";
  const title = collapseWhitespace(entry.title);
  const content = collapseWhitespace(entry.content);
  const quote = collapseWhitespace(entry.evidenceQuote);
  return `- [${entry.id}@r${entry.revision}] (${scopeTag})${pinMark} ${title}: ${content} (evidence: "${quote}")`;
}

export function formatL1SingleLine(entry: ProjectedMemoryEntry): string {
  const scopeTag = entry.spaceId ? `${entry.scope}:${entry.spaceId}` : entry.scope;
  const title = truncateCodePoints(collapseWhitespace(entry.title), 72);
  const preview = truncateCodePoints(collapseWhitespace(entry.content), 96);
  const tags = entry.tags.length > 0 ? ` #${entry.tags.slice(0, 3).join(" #")}` : "";
  return `- [${entry.id}] (${scopeTag}) ${title} — ${preview}${tags}`;
}

export function buildL1OverflowHint(truncatedCount: number): string {
  return `[+${truncatedCount} more memories truncated; call searchMemory or openMemory to inspect]`;
}

/**
 * Deterministic L0 assembler (timestamp-free so static prompt prefixes stay cache-safe).
 */
export function assembleL0WithinBudget(
  candidates: readonly ProjectedMemoryEntry[],
  budgetTokens: number,
  tokenEstimator: (text: string) => number = estimateMemoryTokens,
  totalCandidateCount?: number,
): AssembledL0Result {
  const effectiveTotal = Math.max(candidates.length, totalCandidateCount ?? candidates.length);
  const selected: ProjectedMemoryEntry[] = [];
  const blocks: string[] = [];

  for (let i = 0; i < candidates.length; i++) {
    const entry = candidates[i];
    const block = formatL0EntryBlock(entry);
    const nextText = blocks.length === 0 ? block : `${blocks.join("\n")}\n${block}`;
    if (tokenEstimator(nextText) <= budgetTokens) {
      selected.push(entry);
      blocks.push(block);
    } else if (selected.length === 0) {
      // Fit a conservatively shortened version of the top-priority L0 entry rather than dropping everything.
      const fallback = truncateCodePoints(block, Math.max(32, Math.floor(budgetTokens * 2)));
      if (tokenEstimator(fallback) <= budgetTokens) {
        selected.push(entry);
        blocks.push(fallback);
      }
      break;
    } else {
      break;
    }
  }

  const text = blocks.join("\n");
  return {
    budgetTokens,
    usedTokens: tokenEstimator(text),
    entries: selected,
    truncatedCount: Math.max(0, effectiveTotal - selected.length),
    text,
  };
}

/**
 * Deterministic L1 compact single-line catalog assembler with explicit truncatedCount overflow hint.
 * Guarantees total rendered text (including overflow hint when truncated) stays <= budgetTokens.
 */
export function assembleL1CatalogWithinBudget(
  candidates: readonly ProjectedMemoryEntry[],
  budgetTokens: number,
  tokenEstimator: (text: string) => number = estimateMemoryTokens,
  totalCandidateCount?: number,
): AssembledL1Result {
  const effectiveTotal = Math.max(candidates.length, totalCandidateCount ?? candidates.length);
  const items: L1CatalogItem[] = [];
  const lines: string[] = [];

  for (let i = 0; i < candidates.length; i++) {
    const entry = candidates[i];
    const line = formatL1SingleLine(entry);
    const remainingIfAdded = effectiveTotal - (i + 1);
    const trialLines = [...lines, line];
    if (remainingIfAdded > 0) {
      trialLines.push(buildL1OverflowHint(remainingIfAdded));
    }
    const trialText = trialLines.join("\n");
    if (tokenEstimator(trialText) <= budgetTokens) {
      const item: L1CatalogItem = {
        id: entry.id,
        lineageId: entry.lineageId,
        revision: entry.revision,
        scope: entry.scope,
        spaceId: entry.spaceId ?? null,
        title: entry.title,
        line,
        estimatedTokens: tokenEstimator(line),
      };
      Object.defineProperty(item, L1_CATALOG_ITEM_SIGNALS, {
        value: extractMemoryStructuredSignals(entry),
        enumerable: false,
        writable: false,
        configurable: false,
      });
      items.push(item);
      lines.push(line);
    } else {
      break;
    }
  }

  const truncatedCount = Math.max(0, effectiveTotal - items.length);
  let overflowHint: string | null = null;
  if (truncatedCount > 0) {
    const hint = buildL1OverflowHint(truncatedCount);
    const withHint = lines.length > 0 ? `${lines.join("\n")}\n${hint}` : hint;
    if (tokenEstimator(withHint) <= budgetTokens) {
      overflowHint = hint;
      lines.push(hint);
    } else {
      // Shed last item if needed so the overflow notice fits cleanly within budget.
      while (items.length > 0) {
        items.pop();
        lines.pop();
        const nextTruncated = effectiveTotal - items.length;
        const nextHint = buildL1OverflowHint(nextTruncated);
        const candidateText = lines.length > 0 ? `${lines.join("\n")}\n${nextHint}` : nextHint;
        if (tokenEstimator(candidateText) <= budgetTokens) {
          overflowHint = nextHint;
          lines.push(nextHint);
          break;
        }
      }
      if (!overflowHint) {
        const finalHint = buildL1OverflowHint(effectiveTotal - items.length);
        overflowHint = finalHint;
        if (tokenEstimator(finalHint) <= budgetTokens) {
          lines.push(finalHint);
        }
      }
    }
  }

  const text = lines.join("\n");
  return {
    budgetTokens,
    usedTokens: tokenEstimator(text),
    items,
    truncatedCount: Math.max(0, effectiveTotal - items.length),
    overflowHint,
    text,
  };
}
