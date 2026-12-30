import {
  ToolResultVault,
  type RecalledToolResultPage,
  type RecallToolResultOptions,
  type StoredToolResult,
} from "./tool-compaction.ts";

export const S2_FOLD_CHUNK_STEPS = 4;
export const S2_FOLD_SOFT_INLINE_TOKENS = 6_000;
export const S2_FOLD_TARGET_TOKENS = 2_400;

export interface S2FoldableHistoryEntry {
  role: "system" | "user" | "assistant" | "toolResult";
  content: string;
  toolCallId?: string;
  toolName?: string;
}

export interface S2ChunkFolderOptions {
  spaceId?: string;
  beatId?: string;
  chunkSteps?: number;
  softInlineTokenCeiling?: number;
  targetTokens?: number;
  estimateTokens?: (text: string) => number;
}

interface TrackedToolOutput {
  readonly resultId: string;
  readonly callId: string;
  readonly toolName: string;
  readonly stepIndex: number;
  readonly historyIndex: number;
  observedByModel: boolean;
}

export interface S2FoldStats {
  readonly compactionsTriggered: number;
  readonly compactedResultCount: number;
  readonly totalInlineTokens: number;
  readonly totalVaultEntries: number;
}

/**
 * Chunk-boundary reversible context folder over `ToolResultVault`.
 *
 * Tool outputs stay strictly append-only inside each `K = 4`-step chunk so serialized
 * prompt prefixes stay byte-identical across consecutive model calls (KV/prompt cache hit >= 70%).
 * Compaction runs ONLY at chunk boundaries (`stepIndex % K === 0`), explicit `forceBoundary`,
 * or when inline tool tokens exceed `softInlineTokenCeiling`, while keeping 100% lossless
 * paginated recall via `recall_evidence`.
 */
export class S2ChunkFolder {
  readonly vault: ToolResultVault;
  private readonly chunkSteps: number;
  private readonly softInlineTokenCeiling: number;
  private readonly targetTokens: number;
  private readonly trackedByResultId = new Map<string, TrackedToolOutput>();
  private compactionsTriggered = 0;
  private compactedResultCount = 0;

  constructor(opts: S2ChunkFolderOptions = {}) {
    this.vault = new ToolResultVault({
      spaceId: opts.spaceId,
      beatId: opts.beatId,
      estimateTokens: opts.estimateTokens,
    });
    this.chunkSteps = Math.max(1, Math.floor(opts.chunkSteps ?? S2_FOLD_CHUNK_STEPS));
    this.softInlineTokenCeiling = Math.max(
      256,
      Math.floor(opts.softInlineTokenCeiling ?? S2_FOLD_SOFT_INLINE_TOKENS),
    );
    this.targetTokens = Math.max(
      128,
      Math.min(this.softInlineTokenCeiling, Math.floor(opts.targetTokens ?? S2_FOLD_TARGET_TOKENS)),
    );
  }

  recordOutput(params: {
    callId: string;
    toolName: string;
    content: string;
    stepIndex: number;
    historyIndex: number;
  }): StoredToolResult {
    const stored = this.vault.recordToolResult({
      toolName: params.toolName,
      content: params.content,
    });
    this.trackedByResultId.set(stored.resultId, {
      resultId: stored.resultId,
      callId: params.callId,
      toolName: params.toolName,
      stepIndex: params.stepIndex,
      historyIndex: params.historyIndex,
      observedByModel: false,
    });
    return stored;
  }

  /** Marks all currently tracked tool outputs as having been delivered to at least one model step. */
  markAllObserved(): void {
    for (const tracked of this.trackedByResultId.values()) {
      tracked.observedByModel = true;
    }
  }

  private getTrackedInlineTokens(): number {
    let total = 0;
    for (const id of this.trackedByResultId.keys()) {
      const entry = this.vault.get(id);
      if (entry) total += entry.inlineTokens;
    }
    return total;
  }

  maybeFoldAtBoundary(params: {
    completedSteps: number;
    history: S2FoldableHistoryEntry[];
    forceBoundary?: boolean;
    nowMs?: number;
  }): { triggered: boolean; compactedIds: string[]; tokensBefore: number; tokensAfter: number } {
    const tokensBefore = this.getTrackedInlineTokens();
    const atChunkBoundary =
      params.completedSteps > 0 && params.completedSteps % this.chunkSteps === 0;
    const overSoftCeiling = tokensBefore > this.softInlineTokenCeiling;

    if (!params.forceBoundary && !atChunkBoundary && !overSoftCeiling) {
      return { triggered: false, compactedIds: [], tokensBefore, tokensAfter: tokensBefore };
    }
    if (tokensBefore <= this.targetTokens && !params.forceBoundary) {
      return { triggered: false, compactedIds: [], tokensBefore, tokensAfter: tokensBefore };
    }

    const excludeIds = new Set<string>();
    for (const e of this.vault.list()) {
      if (!this.trackedByResultId.has(e.resultId)) {
        excludeIds.add(e.resultId);
      }
    }
    for (const tracked of this.trackedByResultId.values()) {
      if (!tracked.observedByModel && tracked.toolName === "recall_evidence") {
        excludeIds.add(tracked.resultId);
      }
    }
    const untrackedVaultTokens = Math.max(0, this.vault.getTotalInlineTokens() - tokensBefore);

    const res = this.vault.compactOldest({
      targetTokens: this.targetTokens + untrackedVaultTokens,
      excludeResultIds: excludeIds,
      nowMs: params.nowMs,
    });
    const tokensAfter = this.getTrackedInlineTokens();
    if (res.compactedIds.length === 0) {
      return { triggered: false, compactedIds: [], tokensBefore, tokensAfter };
    }

    for (const id of res.compactedIds) {
      const tracked = this.trackedByResultId.get(id);
      const entry = this.vault.get(id);
      if (!tracked || !entry) continue;
      let msg: S2FoldableHistoryEntry | undefined = params.history[tracked.historyIndex];
      if (!msg || msg.role !== "toolResult" || msg.toolCallId !== tracked.callId) {
        msg = params.history.find((m) => m.role === "toolResult" && m.toolCallId === tracked.callId);
      }
      if (msg) {
        msg.content = entry.inlineContent;
      }
    }

    this.compactionsTriggered += 1;
    this.compactedResultCount += res.compactedIds.length;
    return {
      triggered: true,
      compactedIds: res.compactedIds,
      tokensBefore,
      tokensAfter,
    };
  }

  recall(resultId: string, opts?: RecallToolResultOptions): RecalledToolResultPage {
    return this.vault.recallToolResult(resultId, opts);
  }

  getResultIdForCallId(callId: string): string | undefined {
    for (const tracked of this.trackedByResultId.values()) {
      if (tracked.callId === callId) return tracked.resultId;
    }
    return undefined;
  }

  listResultIds(): string[] {
    return [...this.trackedByResultId.keys()];
  }

  getStats(): S2FoldStats {
    return {
      compactionsTriggered: this.compactionsTriggered,
      compactedResultCount: this.compactedResultCount,
      totalInlineTokens: this.vault.getTotalInlineTokens(),
      totalVaultEntries: this.vault.size(),
    };
  }

  exportVaultEntries(): Array<{
    resultId: string;
    toolName: string;
    rawContent: string;
    inlineContent: string;
    compacted: boolean;
    totalChars: number;
    totalLines: number;
    recordedAtMs: number;
  }> {
    return this.vault.list().map((e) => ({
      resultId: e.resultId,
      toolName: e.toolName,
      rawContent: e.fullContent,
      inlineContent: e.inlineContent,
      compacted: e.compacted,
      totalChars: e.totalChars,
      totalLines: e.totalLines,
      recordedAtMs: e.recordedAtMs,
    }));
  }

  hydrateVaultEntries(
    entries: ReadonlyArray<{
      resultId: string;
      toolName: string;
      rawContent: string;
      inlineContent: string;
      compacted: boolean;
      totalChars: number;
      totalLines: number;
      recordedAtMs: number;
    }>,
  ): number {
    return this.vault.hydrateEntries(entries);
  }
}
