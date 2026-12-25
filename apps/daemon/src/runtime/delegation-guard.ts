/**
 * Hard code-level delegation boundaries & optional 90/10 model-split preset (`B1` / Bunny Mechanism 3).
 *
 * Three non-negotiable runtime hard locks (never prompt-only soft advice):
 *  1. Max delegation depth = 1 (`assertDelegationDepthAllowed` throws `DelegationDepthExceededError` at depth >= 2).
 *  2. Verbatim `user_words` tail attachment (`buildDelegatedPromptWithUserWords`, zero-paraphrase fidelity).
 *  3. Return payload > 4,000 tokens auto-bounded to ~800 head + ~800 tail tokens + explicit `traceRef` pointer.
 *
 * Plus optional `@Bot` 90/10 strong-coordinator / fast-worker preset (default `enabled: false`, forced off at K=1).
 */

export const MAX_DELEGATION_DEPTH = 1 as const;
export const DELEGATION_RETURN_MAX_TOKENS = 4_000;
export const DELEGATION_RETURN_KEEP_HEAD_TOKENS = 800;
export const DELEGATION_RETURN_KEEP_TAIL_TOKENS = 800;
export const DEFAULT_DELEGATION_MODEL_PRESET_ENABLED = false as const;

export const DELEGATION_USER_WORDS_OPEN_TAG = '<user_words verbatim="true" authoritative="true">';
export const DELEGATION_USER_WORDS_CLOSE_TAG = "</user_words>";

export class DelegationDepthExceededError extends Error {
  readonly code = "DELEGATION_DEPTH_EXCEEDED" as const;
  readonly attemptedDepth: number;
  readonly maxDepth: number;

  constructor(attemptedDepth: number, maxDepth: number = MAX_DELEGATION_DEPTH) {
    super(
      `DelegationDepthExceeded: delegation depth ${attemptedDepth} exceeds hard limit ${maxDepth} (nested delegation is forbidden)`,
    );
    this.name = "DelegationDepthExceededError";
    this.attemptedDepth = attemptedDepth;
    this.maxDepth = maxDepth;
  }
}

/**
 * Hard Lock 1: Enforces delegation depth cap (`MAX_DELEGATION_DEPTH = 1`).
 * Rejects non-integers, negative depths, and any depth > `maxDepth` (depth >= 2 by default).
 */
export function assertDelegationDepthAllowed(nextDepth: number, maxDepth: number = MAX_DELEGATION_DEPTH): number {
  if (!Number.isInteger(maxDepth) || maxDepth < 0) {
    throw new Error(`InvalidMaxDelegationDepth: expected non-negative integer, got ${String(maxDepth)}`);
  }
  if (!Number.isInteger(nextDepth) || nextDepth < 0) {
    throw new Error(`InvalidDelegationDepth: expected non-negative integer, got ${String(nextDepth)}`);
  }
  if (nextDepth > maxDepth) {
    throw new DelegationDepthExceededError(nextDepth, maxDepth);
  }
  return nextDepth;
}

/** Computes `currentDepth + 1` and enforces Hard Lock 1 before dispatching a child delegation. */
export function computeNextDelegationDepth(
  currentDepth = 0,
  maxDepth: number = MAX_DELEGATION_DEPTH,
): number {
  if (!Number.isInteger(currentDepth) || currentDepth < 0) {
    throw new Error(`InvalidDelegationDepth: currentDepth must be a non-negative integer, got ${String(currentDepth)}`);
  }
  return assertDelegationDepthAllowed(currentDepth + 1, maxDepth);
}

export interface BuildDelegatedPromptInput {
  readonly coordinatorBrief: string;
  readonly userWords: string;
  readonly activeWorkBlock?: string;
}

/**
 * Hard Lock 2: Deterministically attaches the original `userWords` verbatim inside a clear tail boundary block
 * so coordinator briefs can never paraphrase away hard identifiers, exceptions, or human constraints.
 */
export function buildDelegatedPromptWithUserWords(input: BuildDelegatedPromptInput): string {
  if (typeof input.coordinatorBrief !== "string") {
    throw new Error("InvalidCoordinatorBrief: coordinatorBrief must be a string");
  }
  if (typeof input.userWords !== "string" || input.userWords.trim().length === 0) {
    throw new Error("DelegationUserWordsRequired: userWords must be a non-empty verbatim string");
  }
  const sections: string[] = [];
  const brief = input.coordinatorBrief.trim();
  if (brief.length > 0) {
    sections.push(`[Coordinator Brief]\n${brief}`);
  }
  const activeWork = typeof input.activeWorkBlock === "string" ? input.activeWorkBlock.trim() : "";
  if (activeWork.length > 0) {
    sections.push(activeWork);
  }
  sections.push(
    [
      "[Original User Words — Verbatim]",
      DELEGATION_USER_WORDS_OPEN_TAG,
      input.userWords,
      DELEGATION_USER_WORDS_CLOSE_TAG,
    ].join("\n"),
  );
  return sections.join("\n\n");
}

function tokenWeightForCodePoint(cp: number): number {
  // CJK Unified Ideographs, CJK Extensions, CJK Symbols/Punctuation, Hiragana, Katakana, Hangul, Fullwidth forms
  if (
    (cp >= 0x3000 && cp <= 0x30ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff00 && cp <= 0xffef) ||
    (cp >= 0x20000 && cp <= 0x2fa1f)
  ) {
    return 1.0;
  }
  if (cp > 0x7f) {
    return 0.6;
  }
  return 0.25;
}

/**
 * Bilingual (CJK + English) deterministic token estimator safe against surrogate pairs.
 * CJK/fullwidth code points weight ~1.0 token, ASCII ~0.25 token (4 chars/token), other non-ASCII ~0.6 token.
 */
export function estimateBilingualTokens(text: string): number {
  if (!text) return 0;
  let units = 0;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    units += tokenWeightForCodePoint(cp);
    i += cp > 0xffff ? 2 : 1;
  }
  return Math.ceil(units);
}

function sliceHeadByTokens(text: string, targetTokens: number): { text: string; tokens: number; endIndex: number } {
  let units = 0;
  let endIndex = 0;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    const weight = tokenWeightForCodePoint(cp);
    if (units + weight > targetTokens && endIndex > 0) {
      break;
    }
    units += weight;
    endIndex = i + step;
    i = endIndex;
    if (units >= targetTokens) break;
  }
  return { text: text.slice(0, endIndex), tokens: Math.ceil(units), endIndex };
}

function sliceTailByTokens(text: string, targetTokens: number): { text: string; tokens: number; startIndex: number } {
  let units = 0;
  let startIndex = text.length;
  let i = text.length;
  while (i > 0) {
    let cpStart = i - 1;
    const low = text.charCodeAt(cpStart);
    if (low >= 0xdc00 && low <= 0xdfff && cpStart > 0) {
      const high = text.charCodeAt(cpStart - 1);
      if (high >= 0xd800 && high <= 0xdbff) {
        cpStart -= 1;
      }
    }
    const cp = text.codePointAt(cpStart)!;
    const weight = tokenWeightForCodePoint(cp);
    if (units + weight > targetTokens && startIndex < text.length) {
      break;
    }
    units += weight;
    startIndex = cpStart;
    i = cpStart;
    if (units >= targetTokens) break;
  }
  return { text: text.slice(startIndex), tokens: Math.ceil(units), startIndex };
}

export interface BoundDelegationReturnInput {
  readonly content: string;
  readonly traceRef: string;
  readonly maxTokens?: number;
  readonly keepHeadTokens?: number;
  readonly keepTailTokens?: number;
}

export interface BoundDelegationReturnResult {
  readonly content: string;
  readonly truncated: boolean;
  readonly originalTokens: number;
  readonly finalTokens: number;
  readonly headTokens: number;
  readonly tailTokens: number;
  readonly omittedTokens: number;
  readonly omittedChars: number;
  readonly traceRef: string;
}

/**
 * Hard Lock 3: Bounds delegated return payloads exceeding `maxTokens` (default 4,000 tokens).
 * Deterministically preserves head ~800 tokens + tail ~800 tokens and injects an explicit `traceRef`
 * pointer with omission statistics in the middle so nothing is silently lost.
 */
export function boundDelegationReturnPayload(input: BoundDelegationReturnInput): BoundDelegationReturnResult {
  if (typeof input.content !== "string") {
    throw new Error("InvalidDelegationPayload: content must be a string");
  }
  const cleanTraceRef = typeof input.traceRef === "string" ? input.traceRef.trim() : "";
  if (!cleanTraceRef) {
    throw new Error("DelegationTraceRefRequired: traceRef must be a non-empty pointer to raw trace");
  }
  const maxTokens = Math.floor(input.maxTokens ?? DELEGATION_RETURN_MAX_TOKENS);
  const keepHeadTokens = Math.floor(input.keepHeadTokens ?? DELEGATION_RETURN_KEEP_HEAD_TOKENS);
  const keepTailTokens = Math.floor(input.keepTailTokens ?? DELEGATION_RETURN_KEEP_TAIL_TOKENS);
  if (!Number.isFinite(maxTokens) || maxTokens <= 0) {
    throw new Error(`InvalidDelegationMaxTokens: ${String(input.maxTokens)}`);
  }
  if (!Number.isFinite(keepHeadTokens) || keepHeadTokens <= 0 || !Number.isFinite(keepTailTokens) || keepTailTokens <= 0) {
    throw new Error("InvalidDelegationKeepTokens: keepHeadTokens and keepTailTokens must be positive integers");
  }
  if (keepHeadTokens + keepTailTokens >= maxTokens) {
    throw new Error("InvalidDelegationKeepTokens: keepHeadTokens + keepTailTokens must be strictly less than maxTokens");
  }

  const originalTokens = estimateBilingualTokens(input.content);
  if (originalTokens <= maxTokens) {
    return {
      content: input.content,
      truncated: false,
      originalTokens,
      finalTokens: originalTokens,
      headTokens: originalTokens,
      tailTokens: 0,
      omittedTokens: 0,
      omittedChars: 0,
      traceRef: cleanTraceRef,
    };
  }

  const head = sliceHeadByTokens(input.content, keepHeadTokens);
  const tail = sliceTailByTokens(input.content, keepTailTokens);
  if (head.endIndex >= tail.startIndex) {
    return {
      content: input.content,
      truncated: false,
      originalTokens,
      finalTokens: originalTokens,
      headTokens: originalTokens,
      tailTokens: 0,
      omittedTokens: 0,
      omittedChars: 0,
      traceRef: cleanTraceRef,
    };
  }

  const omittedChars = tail.startIndex - head.endIndex;
  const omittedTokens = Math.max(1, originalTokens - head.tokens - tail.tokens);
  const middlePointer = [
    "",
    `[... Delegation output truncated: omitted ~${omittedTokens} tokens (${omittedChars} chars) out of ~${originalTokens} tokens; preserved head ~${head.tokens} tokens and tail ~${tail.tokens} tokens.]`,
    `[Full Raw Trace Pointer: ${cleanTraceRef}]`,
    "",
  ].join("\n");
  const boundedContent = `${head.text}${middlePointer}${tail.text}`;
  const finalTokens = estimateBilingualTokens(boundedContent);

  return {
    content: boundedContent,
    truncated: true,
    originalTokens,
    finalTokens,
    headTokens: head.tokens,
    tailTokens: tail.tokens,
    omittedTokens,
    omittedChars,
    traceRef: cleanTraceRef,
  };
}

export interface DelegationModelSpec {
  readonly provider: string;
  readonly modelId: string;
}

export type DelegationPresetRole = "coordinator" | "worker";

export interface DelegationModelPresetConfig {
  /** Default `false`: opt-in `@Bot` 90/10 split; disabling reverts to direct single-task routing. */
  readonly enabled: boolean;
  readonly strongModel: DelegationModelSpec;
  readonly fastModel: DelegationModelSpec;
}

export function createDefaultDelegationModelPresetConfig(params: {
  strongModel: DelegationModelSpec;
  fastModel: DelegationModelSpec;
  enabled?: boolean;
}): DelegationModelPresetConfig {
  return {
    enabled: params.enabled ?? DEFAULT_DELEGATION_MODEL_PRESET_ENABLED,
    strongModel: params.strongModel,
    fastModel: params.fastModel,
  };
}

export interface ResolveDelegationModelPresetInput {
  readonly enabled?: boolean;
  readonly taskFanoutCount: number;
  readonly role: DelegationPresetRole;
  readonly strongModel: DelegationModelSpec;
  readonly fastModel: DelegationModelSpec;
}

export type ResolveDelegationModelPresetResult =
  | {
      readonly applied: false;
      readonly mode: "direct_single_task";
      readonly reason: "preset_disabled" | "single_task_fanout";
      readonly selectedModel: DelegationModelSpec;
    }
  | {
      readonly applied: true;
      readonly mode: "split_90_10";
      readonly role: DelegationPresetRole;
      readonly selectedModel: DelegationModelSpec;
    };

/**
 * Optional `@Bot` background 90/10 model-split preset.
 * Forced OFF (`{ applied: false, mode: "direct_single_task" }`) whenever `!enabled` (default `false`)
 * OR `taskFanoutCount <= 1` (single task K=1 keeps direct execution to avoid 31%-41% coordination overhead).
 * Only when `enabled === true && taskFanoutCount > 1` assigns `strongModel` to coordinator and `fastModel` to workers.
 */
export function resolveDelegationModelPreset(
  input: ResolveDelegationModelPresetInput,
): ResolveDelegationModelPresetResult {
  const isEnabled = input.enabled ?? DEFAULT_DELEGATION_MODEL_PRESET_ENABLED;
  if (!isEnabled) {
    return {
      applied: false,
      mode: "direct_single_task",
      reason: "preset_disabled",
      selectedModel: input.strongModel,
    };
  }
  const fanout = Number.isFinite(input.taskFanoutCount) ? Math.floor(input.taskFanoutCount) : 0;
  if (fanout <= 1) {
    return {
      applied: false,
      mode: "direct_single_task",
      reason: "single_task_fanout",
      selectedModel: input.strongModel,
    };
  }
  return {
    applied: true,
    mode: "split_90_10",
    role: input.role,
    selectedModel: input.role === "coordinator" ? input.strongModel : input.fastModel,
  };
}
