import type { S2PromptBundle, S2SoftHarnessPolicy } from "../../contracts/src/index.ts";
import type { S2ChunkFolder } from "./s2-folding.ts";
import {
  computeHysteresisCompactionPlan,
  estimateS2MixedTokens,
  evaluateHysteresisCompactionOutcome,
  S2_COMPACTION_HISTORY_RECOVERY_HINT,
  type HysteresisCompactionDiagnostics,
} from "./s2-hysteresis.ts";
import {
  S2ExecutionAbortError,
  sliceUtf16Safe,
  type S2HistoryMessage,
  type S2LifecycleEvent,
  type S2ToolCallInput,
  type SingleToolExecOutcome,
} from "./s2-kernel-helpers.ts";

export interface S2CompactionManifest {
  readonly readFiles: string[];
  readonly modifiedFiles: string[];
  readonly touchedNotes: string[];
  readonly vaultRefs: string[];
  readonly evictedReadTargets: string[];
}

export interface S2CompactionSummarizer {
  readonly contextWindow?: number;
  /** Optional direct proactive-compaction soft ceiling (not re-discounted by `softCompactionRatio`). */
  readonly workingContextTargetTokens?: number;
  /** Actual model hard context window ceiling (used when validating pinned media preservation). */
  readonly hardContextWindow?: number;
  /**
   * Structural runtime origin predicate identifying the current turn's non-evictable message
   * (e.g. initial user prompt carrying attached images). Must NEVER guess from user text.
   */
  readonly isPinnedCurrentTurnMessage?: (msg: S2HistoryMessage) => boolean;
  /** Additional non-text token overhead (e.g. attached image tokens) carried by the pinned message. */
  readonly pinnedMessageExtraTokens?: number;
  readonly hasRemainingBudget?: () => boolean;
  readonly summarizeCompaction?: (input: {
    systemPrompt: string;
    userPrompt: string;
    signal: AbortSignal;
  }) => Promise<string | null>;
}

export const S2_CHECKPOINT_MARKER = "[S2 Working Checkpoint]";

const S2_RUNTIME_CHECKPOINT_ORIGIN = Symbol("silan.s2.runtimeCheckpointOrigin");
type RuntimeCheckpointTaggedMessage = S2HistoryMessage & {
  [S2_RUNTIME_CHECKPOINT_ORIGIN]?: true;
};

/** Marks a runtime-synthesized L2 checkpoint message with a non-forgeable module-private Symbol. */
function markRuntimeS2CheckpointMessage(msg: S2HistoryMessage): S2HistoryMessage {
  return { ...msg, [S2_RUNTIME_CHECKPOINT_ORIGIN]: true } as S2HistoryMessage;
}

/**
 * Returns true ONLY for genuine runtime-synthesized S2 working checkpoints created in this process
 * (never spoofable via user text, prior history text, or deserialized JSON payloads).
 */
export function isRuntimeS2CheckpointMessage(msg: S2HistoryMessage): boolean {
  return (
    msg.role === "user" &&
    (msg as RuntimeCheckpointTaggedMessage)[S2_RUNTIME_CHECKPOINT_ORIGIN] === true
  );
}

/** Strips the internal runtime checkpoint Symbol before returning `s2History` outside the S2 runtime. */
export function stripRuntimeS2CheckpointOrigin(msg: S2HistoryMessage): S2HistoryMessage {
  if (!(S2_RUNTIME_CHECKPOINT_ORIGIN in msg)) return msg;
  const copy: RuntimeCheckpointTaggedMessage = { ...(msg as RuntimeCheckpointTaggedMessage) };
  delete copy[S2_RUNTIME_CHECKPOINT_ORIGIN];
  return copy;
}

/**
 * Fail-closed diagnosable abort error raised when preserving the current turn's attached media
 * and original user prompt cannot fit within the model's hard context window.
 */
export class S2PinnedMediaOverflowError extends Error {
  readonly code = "S2PinnedMediaOverflow" as const;
  readonly hardContextWindow: number;
  readonly requiredTokens: number;
  readonly reason: string;

  constructor(params: { hardContextWindow: number; requiredTokens: number; reason: string }) {
    super(
      `S2PinnedMediaOverflow: ${params.reason} (required≈${params.requiredTokens} tokens, hardContextWindow=${params.hardContextWindow})`,
    );
    this.name = "S2PinnedMediaOverflowError";
    this.hardContextWindow = params.hardContextWindow;
    this.requiredTokens = params.requiredTokens;
    this.reason = params.reason;
  }
}

export function estimateS2MessageTokens(msg: S2HistoryMessage): number {
  let tokens = estimateS2MixedTokens(msg.content);
  if (msg.toolCalls) {
    for (const tc of msg.toolCalls) {
      tokens += estimateS2MixedTokens(tc.name) + estimateS2MixedTokens(JSON.stringify(tc.arguments)) + 8;
    }
  }
  if (msg.sections) tokens += estimateS2MixedTokens(JSON.stringify(msg.sections));
  return tokens + 8;
}

export function estimateS2HistoryTokens(history: readonly S2HistoryMessage[]): number {
  let total = 0;
  for (const m of history) total += estimateS2MessageTokens(m);
  return total;
}

function advanceOneAtomicBoundary(history: readonly S2HistoryMessage[], start: number): number {
  let idx = start;
  if (idx >= history.length) return idx;
  const cur = history[idx]!;
  if (cur.role === "system" || cur.role === "toolResult") {
    return idx + 1;
  }
  if (cur.role === "user") {
    idx += 1;
    while (idx < history.length && history[idx]?.role === "system") idx += 1;
    return idx;
  }
  // `assistant`: always move the assistant message AND all its paired `toolResult`s atomically.
  idx += 1;
  while (idx < history.length && history[idx]?.role === "toolResult") idx += 1;
  return idx;
}

/**
 * Safe cut-point algorithm: preserves recent `keepRecentTokens` without EVER splitting
 * an `assistant(toolCalls) <-> toolResult` group. Under `emergencyOverflow`, guarantees
 * meaningful shrinkage across multi-turn, `activate_tools`-first, post-checkpoint (`system` delta),
 * and single-step heavy-`toolResult` histories (`QA-W2-B1`, `RT-W2-NB1`).
 */
export function findSafeCompactionCutIndex(
  history: readonly S2HistoryMessage[],
  keepRecentTokens: number,
  emergencyOverflow: boolean,
): number {
  if (history.length <= 1) return 0;
  let kept = 0;
  let cutIndex = history.length - 1;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const cost = estimateS2MessageTokens(history[i]!);
    if (i < history.length - 1 && kept + cost > keepRecentTokens) {
      cutIndex = i + 1;
      break;
    }
    kept += cost;
    cutIndex = i;
  }
  while (cutIndex > 0 && history[cutIndex]?.role === "toolResult") {
    cutIndex -= 1;
  }
  if (
    cutIndex > 0 &&
    history[cutIndex - 1]?.role === "assistant" &&
    (history[cutIndex - 1]?.toolCalls?.length ?? 0) > 0
  ) {
    cutIndex -= 1;
  }
  if (emergencyOverflow) {
    const totalNonSystemTokens = estimateS2HistoryTokens(history.filter((m) => m.role !== "system"));
    const minCompactedTokens = Math.floor(totalNonSystemTokens * 0.5);
    const hasProgress = (endIdx: number): boolean => {
      if (endIdx <= 0) return false;
      const slice = history.slice(0, endIdx);
      const hasAssistantOrTool = slice.some((m) => m.role === "assistant" || m.role === "toolResult");
      if (!hasAssistantOrTool) return false;
      const compactedTokens = estimateS2HistoryTokens(slice.filter((m) => m.role !== "system"));
      return compactedTokens >= minCompactedTokens;
    };
    while (cutIndex < history.length && !hasProgress(cutIndex)) {
      const next = advanceOneAtomicBoundary(history, cutIndex);
      if (next <= cutIndex) break;
      cutIndex = next;
    }
  }
  return cutIndex;
}

function collectToolCallTargets(
  call: S2ToolCallInput,
  manifest: {
    readFiles: Set<string>;
    modifiedFiles: Set<string>;
    touchedNotes: Set<string>;
    evictedReadTargets: Set<string>;
  },
): void {
  const args = call.arguments;
  const pathVal = typeof args.path === "string" && args.path.trim() ? args.path.trim() : null;
  const noteVal = typeof args.noteId === "string" && args.noteId.trim() ? args.noteId.trim() : null;
  if (call.name === "doc_read_window") {
    if (pathVal) { manifest.readFiles.add(pathVal); manifest.evictedReadTargets.add(`file:${pathVal}`); }
    if (noteVal) { manifest.touchedNotes.add(noteVal); manifest.evictedReadTargets.add(`note:${noteVal}`); }
    const turnVal = typeof args.turnId === "string" && args.turnId.trim() ? args.turnId.trim() : null;
    if (turnVal) { manifest.evictedReadTargets.add(`history_turn:${turnVal}`); }
  } else if (call.name === "doc_search") {
    if (typeof args.query === "string" && args.query.trim()) {
      const validSuffix =
        typeof args.validAtIso === "string" && args.validAtIso.trim()
          ? `@validAt=${args.validAtIso.trim()}`
          : "";
      const targetSuffix =
        typeof args.targetRef === "string" && args.targetRef.trim()
          ? `@target=${args.targetRef.trim().toLowerCase()}`
          : "";
      manifest.evictedReadTargets.add(`search:${args.query.trim()}${validSuffix}${targetSuffix}`);
    }
  } else if (call.name === "recall_evidence") {
    if (typeof args.resultId === "string" && args.resultId.trim()) {
      manifest.evictedReadTargets.add(`vault:${args.resultId.trim()}`);
    }
  } else if (call.name === "note_patch_blocks" && noteVal) {
    manifest.touchedNotes.add(noteVal);
  } else if (call.name === "files_patch_batch") {
    if (Array.isArray(args.files)) {
      for (const f of args.files) {
        if (f && typeof f === "object" && typeof (f as { path?: unknown }).path === "string") {
          manifest.modifiedFiles.add(String((f as { path: string }).path).trim());
        }
      }
    }
    if (Array.isArray(args.notes)) {
      for (const n of args.notes) {
        if (n && typeof n === "object" && typeof (n as { noteId?: unknown }).noteId === "string") {
          manifest.touchedNotes.add(String((n as { noteId: string }).noteId).trim());
        }
      }
    }
  }
}

export function extractCompactionManifest(
  compactedMessages: readonly S2HistoryMessage[],
  folder: S2ChunkFolder,
): S2CompactionManifest {
  const readFiles = new Set<string>();
  const modifiedFiles = new Set<string>();
  const touchedNotes = new Set<string>();
  const vaultRefs = new Set<string>();
  const evictedReadTargets = new Set<string>();

  for (const m of compactedMessages) {
    if (m.role === "assistant" && m.toolCalls) {
      for (const tc of m.toolCalls) {
        collectToolCallTargets(tc, { readFiles, modifiedFiles, touchedNotes, evictedReadTargets });
        const rid = folder.getResultIdForCallId(tc.id);
        if (rid) vaultRefs.add(rid);
      }
    } else if (m.role === "toolResult") {
      if (m.toolCallId) {
        const rid = folder.getResultIdForCallId(m.toolCallId);
        if (rid) vaultRefs.add(rid);
      }
      for (const hit of m.content.matchAll(/\b((?:tr|vr)_[a-zA-Z0-9_-]{4,64})\b/g)) {
        if (hit[1]) vaultRefs.add(hit[1]);
      }
    } else if (isRuntimeS2CheckpointMessage(m)) {
      for (const [tag, targetSet] of [
        ["read-files", readFiles],
        ["modified-files", modifiedFiles],
        ["touched-notes", touchedNotes],
        ["vault-refs", vaultRefs],
      ] as const) {
        const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(m.content);
        if (match?.[1]) {
          for (const line of match[1].split("\n").map((s) => s.trim()).filter(Boolean)) {
            if (line !== "(none)") targetSet.add(line);
          }
        }
      }
    }
  }
  return {
    readFiles: [...readFiles].sort(),
    modifiedFiles: [...modifiedFiles].sort(),
    touchedNotes: [...touchedNotes].sort(),
    vaultRefs: [...vaultRefs].sort(),
    evictedReadTargets: [...evictedReadTargets].sort(),
  };
}

function formatManifestXml(m: S2CompactionManifest): string {
  const block = (tag: string, items: readonly string[]) =>
    `<${tag}>\n${items.length > 0 ? items.join("\n") : "(none)"}\n</${tag}>`;
  return [
    block("read-files", m.readFiles),
    block("modified-files", m.modifiedFiles),
    block("touched-notes", m.touchedNotes),
    block("vault-refs", m.vaultRefs),
  ].join("\n");
}

function buildDeterministicCheckpointSummary(compacted: readonly S2HistoryMessage[]): string {
  const userMsgs = compacted.filter((m) => m.role === "user" && !isRuntimeS2CheckpointMessage(m));
  const firstUser = userMsgs[0];
  const latestUser = userMsgs.length > 1 ? userMsgs[userMsgs.length - 1] : undefined;
  const priorCheckpoint = compacted.find((m) => isRuntimeS2CheckpointMessage(m));
  const lines: string[] = ["Deterministic checkpoint (zero-LLM fallback):"];
  if (firstUser) {
    lines.push(`- Original goal: ${firstUser.content.slice(0, 600)}`);
  } else if (priorCheckpoint) {
    const priorGoalMatch = /^- Original goal:\s*(.+)$/m.exec(priorCheckpoint.content);
    if (priorGoalMatch?.[1]) {
      lines.push(`- Original goal: ${priorGoalMatch[1].slice(0, 400)}`);
    }
  }
  if (latestUser && latestUser.content.trim() !== firstUser?.content.trim()) {
    lines.push(`- Latest user instruction: ${latestUser.content.slice(0, 600)}`);
  }
  if (priorCheckpoint) lines.push("- Prior checkpoint preserved above.");
  const toolSteps = compacted
    .filter((m) => m.role === "assistant" && (m.toolCalls?.length ?? 0) > 0)
    .map((m) => m.toolCalls!.map((tc) => tc.name).join(", "));
  if (toolSteps.length > 0) lines.push(`- Compacted tool steps (${toolSteps.length}): ${toolSteps.slice(-8).join(" -> ")}`);
  return lines.join("\n");
}

/** Anti-compaction-livelock guard (`arXiv:2612.29384`): halts repeated compact -> re-read evicted target cycles with zero writes. */
export class S2CompactionLivelockGuard {
  private readonly threshold: number;
  private readonly evictedReadTargets = new Set<string>();
  private hasCompactedBefore = false;
  private hasWriteSinceCompaction = false;
  private repeatedTargetsSinceCompaction = new Set<string>();
  private consecutiveCycles = 0;

  constructor(threshold: number) {
    this.threshold = Math.max(1, Math.floor(threshold));
  }

  recordEvictedTargets(targets: readonly string[]): void {
    for (const t of targets) this.evictedReadTargets.add(t);
    this.hasWriteSinceCompaction = false;
    this.repeatedTargetsSinceCompaction.clear();
  }

  recordStepToolOutcomes(calls: readonly S2ToolCallInput[], outcomes: readonly SingleToolExecOutcome[]): void {
    const okSet = new Set(
      outcomes.filter((o) => o.trace.status === "ok" || o.trace.status === "suspended").map((o) => o.callId),
    );
    for (const tc of calls) {
      if (
        (tc.name === "files_patch_batch" ||
          tc.name === "note_patch_blocks" ||
          tc.name === "note_create" ||
          tc.name === "canvas_create" ||
          tc.name === "bot_create") &&
        okSet.has(tc.id)
      ) {
        this.hasWriteSinceCompaction = true;
        this.consecutiveCycles = 0;
        continue;
      }
      const probe = {
        readFiles: new Set<string>(),
        modifiedFiles: new Set<string>(),
        touchedNotes: new Set<string>(),
        evictedReadTargets: new Set<string>(),
      };
      collectToolCallTargets(tc, probe);
      for (const target of probe.evictedReadTargets) {
        if (this.evictedReadTargets.has(target)) this.repeatedTargetsSinceCompaction.add(target);
      }
    }
  }

  evaluateCompactionCycle(): { tripped: boolean; consecutiveCycles: number; repeatedTargets: string[] } {
    const repeated = [...this.repeatedTargetsSinceCompaction].sort();
    if (this.hasCompactedBefore && repeated.length > 0 && !this.hasWriteSinceCompaction) {
      this.consecutiveCycles += 1;
    } else {
      this.consecutiveCycles = 0;
    }
    this.hasCompactedBefore = true;
    return {
      tripped: this.consecutiveCycles >= this.threshold,
      consecutiveCycles: this.consecutiveCycles,
      repeatedTargets: repeated,
    };
  }
}

/** Runs L1 force-fold + L2 safe-cut structured compaction (using locked `promptBundle.compaction` or zero-LLM fallback). */
export async function runL2ConversationCompaction(params: {
  history: S2HistoryMessage[];
  folder: S2ChunkFolder;
  policy: S2SoftHarnessPolicy;
  promptBundle: S2PromptBundle;
  recovery?: S2CompactionSummarizer;
  livelockGuard: S2CompactionLivelockGuard;
  emergencyOverflow: boolean;
  completedSteps: number;
  basePromptTokens?: number;
  externalConstraintsTokens?: number;
  signal: AbortSignal;
  nowMs: () => number;
  onLifecycleEvent?: (ev: S2LifecycleEvent) => void;
}): Promise<{
  compacted: boolean;
  livelockTripped: boolean;
  repeatedTargets: string[];
  manifest?: S2CompactionManifest;
  diagnostics?: HysteresisCompactionDiagnostics;
}> {
  const { history, folder, policy, promptBundle, recovery, livelockGuard } = params;
  const basePromptTokens = params.basePromptTokens ?? 0;
  const externalConstraintsTokens = params.externalConstraintsTokens ?? 0;
  const isPinned = recovery?.isPinnedCurrentTurnMessage;
  const hasPinnedInHistory = Boolean(isPinned && history.some((m) => isPinned(m)));
  const pinnedExtraTokens = hasPinnedInHistory
    ? Math.max(0, Math.floor(recovery?.pinnedMessageExtraTokens ?? 0))
    : 0;
  const historyTokensBeforeL1 = estimateS2HistoryTokens(history);

  folder.maybeFoldAtBoundary({ completedSteps: params.completedSteps, history, forceBoundary: true, nowMs: params.nowMs() });
  const ctxWindow = recovery?.contextWindow ?? 128_000;
  const hardWindow = Math.max(ctxWindow, recovery?.hardContextWindow ?? ctxWindow);
  const plan = computeHysteresisCompactionPlan({
    contextWindow: ctxWindow,
    ...(recovery?.workingContextTargetTokens !== undefined
      ? { workingContextTargetTokens: recovery.workingContextTargetTokens }
      : {}),
    basePromptTokens,
    externalConstraintsTokens,
    currentHistoryTokens: estimateS2HistoryTokens(history) + pinnedExtraTokens,
    policy,
  });
  const nonSystemHistoryTokens = estimateS2HistoryTokens(history.filter((m) => m.role !== "system"));
  const keepRecentTokens = params.emergencyOverflow
    ? Math.min(plan.keepRecentBudgetTokens, Math.max(128, Math.floor(nonSystemHistoryTokens * 0.35)))
    : plan.keepRecentBudgetTokens;
  let cutIndex = findSafeCompactionCutIndex(history, keepRecentTokens, params.emergencyOverflow);
  if (plan.mode === "hysteresis" && plan.hysteresisTargetTotalTokens !== null) {
    const recentBudget = Math.max(
      0,
      plan.hysteresisTargetTotalTokens -
        plan.basePromptTokens -
        plan.externalConstraintsTokens -
        plan.estimatedCheckpointTokens,
    );
    while (
      cutIndex < history.length &&
      estimateS2HistoryTokens(history.slice(cutIndex).filter((m) => m.role !== "system")) + pinnedExtraTokens > recentBudget
    ) {
      const next = advanceOneAtomicBoundary(history, cutIndex);
      if (next <= cutIndex) break;
      if (!params.emergencyOverflow && !history.slice(next).some((m) => m.role !== "system")) break;
      cutIndex = next;
    }
  }
  const totalTokensWithPinnedNow =
    basePromptTokens + externalConstraintsTokens + estimateS2HistoryTokens(history) + pinnedExtraTokens;
  if (cutIndex <= 0) {
    if (params.emergencyOverflow && hasPinnedInHistory) {
      throw new S2PinnedMediaOverflowError({
        hardContextWindow: hardWindow,
        requiredTokens: totalTokensWithPinnedNow,
        reason: "Cannot compact further without dropping current-turn attached image(s) and original prompt",
      });
    }
    return { compacted: false, livelockTripped: false, repeatedTargets: [] };
  }

  const sliceForCut = (idx: number) => {
    const compactedSlice = history.slice(0, idx);
    const recentSlice = history.slice(idx);
    const preservedSystemDeltas = compactedSlice.filter((m) => m.role === "system");
    const nonSystemCompacted = compactedSlice.filter((m) => m.role !== "system");
    const pinnedInRecent = isPinned ? recentSlice.some((m) => isPinned(m)) : false;
    const pinnedEvicted = isPinned && !pinnedInRecent ? nonSystemCompacted.find((m) => isPinned(m)) : undefined;
    const evictableCompacted = pinnedEvicted
      ? nonSystemCompacted.filter((m) => m !== pinnedEvicted)
      : nonSystemCompacted;
    return { compactedSlice, recentSlice, preservedSystemDeltas, nonSystemCompacted, pinnedEvicted, evictableCompacted };
  };

  let sliced = sliceForCut(cutIndex);
  // If retaining a pinned current-turn image message + recentSlice would exceed hardWindow,
  // advance cutIndex along atomic tool-paired boundaries to compact more of recentSlice first.
  if (hasPinnedInHistory && hardWindow > 0) {
    const estRetainedTotal = (s: ReturnType<typeof sliceForCut>): number =>
      basePromptTokens +
      externalConstraintsTokens +
      plan.estimatedCheckpointTokens +
      estimateS2HistoryTokens([
        ...s.preservedSystemDeltas,
        ...(s.pinnedEvicted ? [s.pinnedEvicted] : []),
        ...s.recentSlice,
      ]) +
      pinnedExtraTokens;
    while (sliced.recentSlice.length > 0 && estRetainedTotal(sliced) > hardWindow) {
      const next = advanceOneAtomicBoundary(history, cutIndex);
      if (next <= cutIndex) break;
      cutIndex = next;
      sliced = sliceForCut(cutIndex);
    }
  }

  const { recentSlice, preservedSystemDeltas, pinnedEvicted, evictableCompacted } = sliced;
  const hasOnlyCheckpointsToEvict =
    evictableCompacted.length > 0 && evictableCompacted.every((m) => isRuntimeS2CheckpointMessage(m));
  if (evictableCompacted.length === 0 || (params.emergencyOverflow && hasPinnedInHistory && hasOnlyCheckpointsToEvict)) {
    if (params.emergencyOverflow && hasPinnedInHistory) {
      throw new S2PinnedMediaOverflowError({
        hardContextWindow: hardWindow,
        requiredTokens: totalTokensWithPinnedNow,
        reason: "Cannot free additional context without dropping current-turn attached image(s) and original prompt",
      });
    }
    if (hasPinnedInHistory && hardWindow > 0 && totalTokensWithPinnedNow > hardWindow) {
      throw new S2PinnedMediaOverflowError({
        hardContextWindow: hardWindow,
        requiredTokens: totalTokensWithPinnedNow,
        reason: "Current-turn attached image(s) and original prompt exceed the model hard context window",
      });
    }
    return { compacted: false, livelockTripped: false, repeatedTargets: [] };
  }
  const mustCompactForHardWindow =
    hasPinnedInHistory && hardWindow > 0 && totalTokensWithPinnedNow > hardWindow;
  if (
    !params.emergencyOverflow &&
    !mustCompactForHardWindow &&
    (evictableCompacted.length < 2 || estimateS2HistoryTokens(evictableCompacted) < 512)
  ) {
    return { compacted: false, livelockTripped: false, repeatedTargets: [] };
  }

  // RT-W2-B2: Evaluate livelock ONLY after verifying a real compaction cut is eligible so no-op probes never mutate cycle counts.
  const livelockCheck = livelockGuard.evaluateCompactionCycle();
  if (livelockCheck.tripped) {
    params.onLifecycleEvent?.({
      type: "s2_status",
      kind: "compaction",
      detail: `CompactionLivelockHalted: repeated re-read of evicted target(s) [${livelockCheck.repeatedTargets.join(", ")}] across ${livelockCheck.consecutiveCycles} compactions without new writes`,
    });
    return { compacted: false, livelockTripped: true, repeatedTargets: livelockCheck.repeatedTargets };
  }

  const manifest = extractCompactionManifest(evictableCompacted, folder);
  const manifestXml = formatManifestXml(manifest);
  const buildCheckpointContent = (body: string): string =>
    `${S2_CHECKPOINT_MARKER}\n${body}\n\n${manifestXml}\n\n${S2_COMPACTION_HISTORY_RECOVERY_HINT}`;
  const retainedPrefixAfterCheckpoint: S2HistoryMessage[] = [
    ...preservedSystemDeltas,
    ...(pinnedEvicted ? [pinnedEvicted] : []),
    ...recentSlice,
  ];
  if (hasPinnedInHistory && hardWindow > 0) {
    const minCheckpointTokens = estimateS2MessageTokens({ role: "user", content: buildCheckpointContent("") });
    const minPossibleTotalAfter =
      basePromptTokens +
      externalConstraintsTokens +
      minCheckpointTokens +
      estimateS2HistoryTokens(retainedPrefixAfterCheckpoint) +
      pinnedExtraTokens;
    if (minPossibleTotalAfter > hardWindow) {
      throw new S2PinnedMediaOverflowError({
        hardContextWindow: hardWindow,
        requiredTokens: minPossibleTotalAfter,
        reason:
          "Current-turn attached image(s) and original prompt cannot fit inside the model hard context window even after compacting all other history",
      });
    }
  }
  const hasPriorCheckpoint = evictableCompacted.some((m) => isRuntimeS2CheckpointMessage(m));
  const instruction = hasPriorCheckpoint ? promptBundle.compaction.updatePrompt : promptBundle.compaction.initialPrompt;
  const serialized = evictableCompacted
    .map((m) => `[${m.role}${m.toolName ? `:${m.toolName}` : ""}] ${m.content.slice(0, 2000)}`)
    .join("\n")
    .slice(0, 24_000);

  let summaryBody: string | null = null;
  if (recovery?.summarizeCompaction && (recovery.hasRemainingBudget?.() ?? true)) {
    try {
      const llmSummary = await recovery.summarizeCompaction({
        systemPrompt: promptBundle.compaction.systemPrompt,
        userPrompt: `${instruction}\n\n---\n${serialized}`,
        signal: params.signal,
      });
      if (params.signal.aborted) {
        throw new S2ExecutionAbortError("S2Aborted", "S2 compaction aborted");
      }
      if (llmSummary && llmSummary.trim().length > 0) summaryBody = llmSummary.trim();
    } catch (err) {
      if (
        params.signal.aborted ||
        err instanceof S2ExecutionAbortError ||
        err instanceof S2PinnedMediaOverflowError ||
        (err instanceof Error &&
          (err.name === "AbortError" ||
            /^(StaleRunBasis|S2Aborted|S2PinnedMediaOverflow|CompartmentShredded|SecretLeakBlocked|FiberCancelled)/.test(err.message)))
      ) {
        throw err;
      }
      summaryBody = null;
    }
  }
  let finalBody = summaryBody ?? buildDeterministicCheckpointSummary(evictableCompacted);
  if (plan.mode === "hysteresis" && plan.hysteresisTargetTotalTokens !== null) {
    const retainedTokens = estimateS2HistoryTokens(retainedPrefixAfterCheckpoint) + pinnedExtraTokens;
    const shellTokens = estimateS2MessageTokens({ role: "user", content: buildCheckpointContent("") });
    const maxBodyTokens =
      plan.hysteresisTargetTotalTokens -
      plan.basePromptTokens -
      plan.externalConstraintsTokens -
      retainedTokens -
      shellTokens;
    const bodyTokens = estimateS2MixedTokens(finalBody);
    if (maxBodyTokens >= 32 && bodyTokens > maxBodyTokens) {
      const chars = Array.from(finalBody);
      let lo = 1;
      let hi = chars.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (estimateS2MixedTokens(`${chars.slice(0, mid).join("")}…`) <= maxBodyTokens) lo = mid;
        else hi = mid - 1;
      }
      const trimmed = chars.slice(0, lo).join("");
      finalBody = `${sliceUtf16Safe(trimmed, trimmed.length).trimEnd()}…`;
    }
  }
  const contribBotIds = new Set<string>();
  const contribCmpIds = new Set<string>();
  for (const m of evictableCompacted) {
    if (m.producerBotId) contribBotIds.add(m.producerBotId);
    if (m.producerCompartmentId) contribCmpIds.add(m.producerCompartmentId);
    if (m.contributingBotIds) for (const b of m.contributingBotIds) contribBotIds.add(b);
    if (m.contributingCompartmentIds) for (const c of m.contributingCompartmentIds) contribCmpIds.add(c);
  }
  const allCurrentTurn = evictableCompacted.length > 0 && evictableCompacted.every((m) => m.isCurrentTurn !== false);
  const checkpointMsg: S2HistoryMessage = markRuntimeS2CheckpointMessage({
    role: "user",
    content: buildCheckpointContent(finalBody),
    timestampMs: params.nowMs(),
    isCurrentTurn: allCurrentTurn,
    ...(contribBotIds.size > 0 ? { contributingBotIds: [...contribBotIds] } : {}),
    ...(contribCmpIds.size > 0 ? { contributingCompartmentIds: [...contribCmpIds] } : {}),
  });

  const nextHistory: S2HistoryMessage[] = [checkpointMsg, ...retainedPrefixAfterCheckpoint];
  const totalAfterTokens =
    basePromptTokens + externalConstraintsTokens + estimateS2HistoryTokens(nextHistory) + pinnedExtraTokens;
  if (hasPinnedInHistory && hardWindow > 0 && totalAfterTokens > hardWindow) {
    throw new S2PinnedMediaOverflowError({
      hardContextWindow: hardWindow,
      requiredTokens: totalAfterTokens,
      reason: "Current-turn attached image(s) and original prompt cannot fit inside the model hard context window even after compacting all other history",
    });
  }

  history.splice(0, history.length, ...nextHistory);
  livelockGuard.recordEvictedTargets(manifest.evictedReadTargets);
  const preDiagPlan = {
    ...plan,
    currentHistoryTokens: historyTokensBeforeL1 + pinnedExtraTokens,
    totalTokensBefore: historyTokensBeforeL1 + pinnedExtraTokens + basePromptTokens + externalConstraintsTokens,
    occupancyBefore: ctxWindow > 0 ? (historyTokensBeforeL1 + pinnedExtraTokens + basePromptTokens + externalConstraintsTokens) / ctxWindow : 0,
  };
  const diagnostics = evaluateHysteresisCompactionOutcome({
    plan: preDiagPlan,
    historyTokensAfter: estimateS2HistoryTokens(history) + pinnedExtraTokens,
    compactedMessageCount: evictableCompacted.length,
  });
  const detail =
    diagnostics.mode === "hysteresis"
      ? `Compacted ${evictableCompacted.length} earlier message(s) via hysteresis (${(diagnostics.occupancyBefore * 100).toFixed(1)}% -> ${(diagnostics.occupancyAfter * 100).toFixed(1)}%, trigger=${diagnostics.triggerThresholdTokens}t, target<=${Math.round((diagnostics.hysteresisTargetRatio ?? 0.35) * 100)}%, read=${manifest.readFiles.length}, modified=${manifest.modifiedFiles.length}, vaultRefs=${manifest.vaultRefs.length})`
      : `Compacted ${evictableCompacted.length} earlier message(s) into structured checkpoint (read=${manifest.readFiles.length}, modified=${manifest.modifiedFiles.length}, vaultRefs=${manifest.vaultRefs.length})`;
  params.onLifecycleEvent?.({
    type: "s2_status",
    kind: "compaction",
    detail,
  });
  return { compacted: true, livelockTripped: false, repeatedTargets: [], manifest, diagnostics };
}
