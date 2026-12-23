/**
 * Pure non-visual detached-run projection, sidebar session-entry, stop-target & re-entry notice helpers
 * (`apps/web/src/hooks/detachedRunProjection.ts`), re-exported by `apps/web/src/hooks/detachedRunSync.ts`.
 * - Scopes active running state strictly to `(spaceId, conversationId)` (zero cross-thread bleed).
 * - Never fabricates history turns (`turns: []` only for pending in-session sidebar entries).
 * - Projects observed progress into `useStreamStore` so existing `StreamingTurnRow` / `PromptBar` work without DOM edits.
 */

import type { QueryClient } from "@tanstack/react-query";
import {
  getCachedS2RunStatus,
  isDetachedRunTerminal,
  listTrackedDetachedRuns,
  preferFresherDetachedRun,
  type S2StopRunTarget,
} from "@/api/s2RunApi";
import type { DetachedRunStatusView } from "@/api/silanTypes";
import { mergeSessionThreads } from "@/hooks/storeDefaults";
import { getS2DecisionState } from "@/hooks/useS2Decision";
import { queryKeys } from "@/lib/queryKeys";
import type { BatchCoEditManifest, S2ExecutionTrace } from "@/lib/v05Contracts";
import { useStreamStore } from "@/stores/useStreamStore";
import type { ConversationTurn, Persona, SessionThreadSummary } from "@/types/domain";

export type ActiveDetachedRunProjection = {
  spaceId: string;
  runId: string;
  conversationId: string | null;
  startedAtMs: number;
  view: DetachedRunStatusView | null;
  stopRequested: boolean;
  source: "run_status" | "tracked" | "decision_submitting";
};

export type KnownFiberRunRef = { spaceId: string; runId: string; conversationId: string | null };

function readNonEmptyStr(val: unknown): string | null {
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

function collectConversationFiberIds(
  queryClient: QueryClient,
  spaceId: string,
  conversationId: string,
  turns: readonly ConversationTurn[],
  threadRuns: readonly DetachedRunStatusView[],
): string[] {
  const queue: string[] = [];
  const seen = new Set<string>();
  const push = (id: string | null | undefined) => {
    const clean = id?.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    queue.push(clean);
  };
  for (const t of turns) {
    if (t.role !== "agent" || (t.turnSpaceId && t.turnSpaceId !== spaceId)) continue;
    push(t.suspendedFiberId);
    push(t.reentryGrantFiberId);
    push(t.s2Trace?.suspendedFiberId);
  }
  for (const r of threadRuns) {
    if (r.spaceId === spaceId && (!r.conversationId || r.conversationId === conversationId)) {
      push(r.suspendedFiberId);
    }
  }
  for (let i = 0; i < queue.length && seen.size < 16; i += 1) {
    const fid = queue[i]!;
    const raw = queryClient.getQueryData<Record<string, unknown>>(["s2Decision", spaceId, fid]);
    const rec = raw && typeof raw.receipt === "object" && raw.receipt ? (raw.receipt as Record<string, unknown>) : null;
    const cont = rec && typeof rec.continuation === "object" && rec.continuation ? (rec.continuation as Record<string, unknown>) : null;
    push(readNonEmptyStr(cont?.nextSuspendedFiberId));
  }
  return queue;
}

export function extractContinuationRunFromDecision(
  raw: Record<string, unknown>,
): { runId: string; attemptId: string | null } | null {
  const rec = raw.receipt && typeof raw.receipt === "object" ? (raw.receipt as Record<string, unknown>) : null;
  const cont = rec?.continuation && typeof rec.continuation === "object" ? (rec.continuation as Record<string, unknown>) : null;
  const isRunningCont =
    raw.continuationStatus === "running" ||
    cont?.kind === "running_detached" ||
    cont?.kind === "detached_running";
  if (!isRunningCont) return null;
  const runId =
    readNonEmptyStr(raw.continuationRunId) ??
    readNonEmptyStr(cont?.detachedRunId) ??
    readNonEmptyStr(cont?.continuationRunId) ??
    readNonEmptyStr(cont?.runId);
  if (!runId) return null;
  const attemptId =
    readNonEmptyStr(raw.continuationAttemptId) ??
    readNonEmptyStr(cont?.detachedAttemptId) ??
    readNonEmptyStr(cont?.continuationAttemptId);
  return { runId, attemptId };
}

/** Resolves the active running detached/continuation run strictly scoped to `(spaceId, conversationId)`. */
export function resolveActiveDetachedRun(params: {
  queryClient: QueryClient;
  spaceId: string | null;
  conversationId: string | null | undefined;
  threadRuns: readonly DetachedRunStatusView[];
  turns: readonly ConversationTurn[];
  stopRequestedRunIds?: ReadonlySet<string>;
  knownFiberRuns?: ReadonlyMap<string, KnownFiberRunRef>;
}): ActiveDetachedRunProjection | null {
  const cleanSpace = params.spaceId?.trim() || null;
  const cleanConv = params.conversationId?.trim() || null;
  if (!cleanSpace || !cleanConv) return null;
  const isStopReq = (runId: string) => Boolean(params.stopRequestedRunIds?.has(runId));

  const runningView = params.threadRuns.find(
    (r) => r.spaceId === cleanSpace && r.conversationId === cleanConv && r.runStatus === "running",
  );
  if (runningView) {
    return {
      spaceId: runningView.spaceId,
      runId: runningView.runId,
      conversationId: runningView.conversationId,
      startedAtMs: runningView.startedAtMs,
      view: runningView,
      stopRequested: isStopReq(runningView.runId),
      source: "run_status",
    };
  }

  const convRunIds = new Set(
    params.threadRuns
      .filter((r) => r.spaceId === cleanSpace && (!r.conversationId || r.conversationId === cleanConv))
      .map((r) => r.runId),
  );
  const tracked = listTrackedDetachedRuns(params.queryClient, { spaceId: cleanSpace, conversationId: cleanConv })
    .filter((ref) => ref.conversationId === cleanConv || (ref.conversationId === null && convRunIds.has(ref.runId)))
    .sort((a, b) => (b.startedAtMs ?? 0) - (a.startedAtMs ?? 0));

  for (const ref of tracked) {
    const cached =
      params.threadRuns.find((r) => r.spaceId === cleanSpace && r.runId === ref.runId) ??
      getCachedS2RunStatus(params.queryClient, cleanSpace, ref.runId);
    if (cached && isDetachedRunTerminal(cached.runStatus) && (!ref.attemptId || cached.attemptId === ref.attemptId)) {
      continue;
    }
    return {
      spaceId: cleanSpace,
      runId: ref.runId,
      conversationId: ref.conversationId ?? cleanConv,
      startedAtMs: cached?.startedAtMs ?? ref.startedAtMs ?? Date.now(),
      view: cached && cached.runStatus === "running" ? cached : null,
      stopRequested: isStopReq(ref.runId),
      source: "tracked",
    };
  }

  const fiberIds = collectConversationFiberIds(params.queryClient, cleanSpace, cleanConv, params.turns, params.threadRuns);
  for (let i = fiberIds.length - 1; i >= 0; i -= 1) {
    const fid = fiberIds[i]!;
    const raw = params.queryClient.getQueryData<Record<string, unknown>>(["s2Decision", cleanSpace, fid]);
    if (!raw || typeof raw !== "object") continue;
    const contRef = extractContinuationRunFromDecision(raw);
    if (contRef) {
      const cached =
        params.threadRuns.find((r) => r.spaceId === cleanSpace && r.runId === contRef.runId) ??
        getCachedS2RunStatus(params.queryClient, cleanSpace, contRef.runId);
      const isSameAttemptTerminal = Boolean(
        cached && isDetachedRunTerminal(cached.runStatus) && (!contRef.attemptId || cached.attemptId === contRef.attemptId),
      );
      if (!isSameAttemptTerminal) {
        return {
          spaceId: cleanSpace,
          runId: contRef.runId,
          conversationId: cleanConv,
          startedAtMs: cached?.startedAtMs ?? (typeof raw.updatedAtMs === "number" ? raw.updatedAtMs : Date.now()),
          view: cached && cached.runStatus === "running" ? cached : null,
          stopRequested: isStopReq(contRef.runId),
          source: "tracked",
        };
      }
    }
    if (raw.phase === "submitting" && raw.requestedContinueRun === true) {
      const originRunId =
        params.threadRuns.find((r) => r.spaceId === cleanSpace && r.suspendedFiberId === fid)?.runId ??
        params.knownFiberRuns?.get(`${cleanSpace}\0${fid}`)?.runId ??
        null;
      if (originRunId) {
        return {
          spaceId: cleanSpace,
          runId: originRunId,
          conversationId: cleanConv,
          startedAtMs: typeof raw.updatedAtMs === "number" ? raw.updatedAtMs : Date.now(),
          view: null,
          stopRequested: isStopReq(originRunId),
          source: "decision_submitting",
        };
      }
    }
  }

  return null;
}

export function buildDetachedInFlightProjection(
  activeRun: ActiveDetachedRunProjection | null,
  persona: Persona,
): { prompt: string; speaker: Persona; spaceId: string | null; startedAtMs: number } | null {
  if (!activeRun) return null;
  return { prompt: "", speaker: persona, spaceId: activeRun.spaceId, startedAtMs: activeRun.startedAtMs };
}

function buildDetachedProgressDetail(activeRun: ActiveDetachedRunProjection): string {
  if (activeRun.stopRequested) return "正在停止本次后台运行，等待宿主确认…";
  if (activeRun.source === "decision_submitting") return "正在继续执行已确认的任务…";
  const view = activeRun.view;
  if (!view) return "任务正在后台运行中，可随时停止或等待完成后查看结果";
  const runningTools = view.tools.filter((t) => t.status === "running").length;
  const parts: string[] = ["后台运行中"];
  if (runningTools > 0) parts.push(`正在执行 ${runningTools} 项步骤`);
  else if (view.tools.length > 0) parts.push(`已记录 ${view.tools.length} 步工具进展`);
  if (view.batches.length > 0) parts.push(`${view.batches.length} 组变更`);
  if (view.notes.length > 0) parts.push(`${view.notes.length} 篇笔记更新`);
  if (view.knownCostUsd > 0) parts.push(`已知费用 $${view.knownCostUsd.toFixed(4)}`);
  return parts.join(" · ");
}

/** Projects read-only observed detached run progress into `useStreamStore` so existing `StreamingTurnRow` renders without DOM edits. */
export function syncDetachedRunToStreamStore(
  threadKey: string,
  activeRun: ActiveDetachedRunProjection,
): void {
  const store = useStreamStore.getState();
  store.startStream(threadKey, {
    spaceId: activeRun.spaceId,
    conversationId: activeRun.conversationId,
    runId: activeRun.runId,
    turnId: activeRun.view?.turnId ?? null,
  });
  const tools = activeRun.view?.tools ?? [];
  for (let i = 0; i < tools.length; i += 1) {
    const t = tools[i]!;
    const callId = t.callId ?? `detached-tool-${i}-${t.toolName}`;
    store.startToolStep(threadKey, {
      callId,
      toolName: t.toolName,
      ...(t.stepIndex !== undefined ? { stepIndex: t.stepIndex } : {}),
      startedAtMs: activeRun.startedAtMs,
    });
    if (t.status !== "running") {
      store.finishToolStep(threadKey, {
        callId,
        toolName: t.toolName,
        status: t.status === "error" || t.status === "blocked" ? "error" : "done",
      });
    }
  }
  store.setRuntimeNotice(threadKey, {
    kind: "detached_running",
    detail: buildDetachedProgressDetail(activeRun),
    atMs: activeRun.startedAtMs,
  });
}

/** Upserts an in-session sidebar entry (`turns: []`, zero fabricated history) for a first-turn detached conversation. */
export function upsertPendingDetachedThreadEntry(
  prev: readonly SessionThreadSummary[],
  params: {
    id: string;
    spaceId: string;
    conversationId: string;
    promptText: string;
    speaker: Persona;
    startedAtMs?: number;
  },
): SessionThreadSummary[] {
  const cleanSpaceId = params.spaceId.trim();
  const cleanConvId = params.conversationId.trim();
  if (!cleanSpaceId || !cleanConvId) return prev as SessionThreadSummary[];
  const existing = prev.find((x) => x.id === params.id || x.conversationId === cleanConvId);
  const title = existing?.title ?? (params.promptText.replace(/\s+/g, " ").trim().slice(0, 28) || "后台运行中的对话");
  const entry: SessionThreadSummary = {
    id: params.id,
    title,
    scopeKind: "space",
    spaceId: cleanSpaceId,
    conversationId: cleanConvId,
    persona: params.speaker,
    turns: [],
    persisted: true,
    turnsLoaded: false,
    updatedAtMs: params.startedAtMs ?? Date.now(),
  };
  return [entry, ...prev.filter((x) => x.id !== params.id && x.conversationId !== cleanConvId)].slice(0, 20);
}

/** Merges persisted threads with in-session entries while pruning stale space entries for deleted/shredded spaces. */
export function mergeSessionThreadsWithDetached(
  persistedThreads: readonly SessionThreadSummary[],
  localThreads: readonly SessionThreadSummary[],
  spaces: readonly { id: string }[],
): SessionThreadSummary[] {
  const validSpaceIds = new Set(spaces.map((s) => s.id));
  const filteredLocal = localThreads.filter(
    (lt) => lt.scopeKind !== "space" || (Boolean(lt.spaceId) && validSpaceIds.has(lt.spaceId!)),
  );
  return mergeSessionThreads(persistedThreads, filteredLocal);
}

/** Concise honest toast when re-entering a thread whose latest run ended without committing a turn (never fabricates turns). */
export function formatDetachedReentryNotice(runs: readonly DetachedRunStatusView[]): string | null {
  if (runs.length === 0 || runs.some((r) => r.runStatus === "running")) return null;
  const latest = runs[0]!;
  if (latest.hasCommittedTurn || latest.runStatus === "completed" || latest.runStatus === "suspended") return null;
  const costNote =
    latest.costState === "unsettled"
      ? "（部分费用待结算）"
      : latest.knownCostUsd > 0
        ? `（已知费用 $${latest.knownCostUsd.toFixed(4)}）`
        : "";
  const replayNote = latest.replayForbidden ? "，已禁止自动重放" : "，不会自动重放";
  switch (latest.runStatus) {
    case "stopped":
      return `该对话上一次后台运行已停止，未落盘正式回复${costNote}${replayNote}`;
    case "revoked":
      return `该对话上一次后台运行因权限收回已中止${costNote}${replayNote}`;
    case "interrupted":
      return `该对话上一次后台运行因服务中断未完成${costNote}${replayNote}`;
    case "failed_dirty":
      return `该对话上一次后台运行失败且可能存在已发出操作${costNote}${replayNote}`;
    case "failed_clean":
      return `该对话上一次后台运行失败，未产生已提交回复${costNote}`;
    default:
      return null;
  }
}

export function resolveDefaultStopTarget(params: {
  inFlight: boolean;
  activeDetachedRun: ActiveDetachedRunProjection | null;
}): S2StopRunTarget | undefined {
  if (params.inFlight || !params.activeDetachedRun) return undefined;
  return { spaceId: params.activeDetachedRun.spaceId, runId: params.activeDetachedRun.runId };
}

/** Clears `s2Trace.suspendedFiberId` to `null` unless it matches an explicitly allowed live `suspendedFiberId`. */
export function sanitizeCarriedS2Trace(
  trace: S2ExecutionTrace | null | undefined,
  allowedSuspendedFiberId: string | null | undefined,
): S2ExecutionTrace | undefined {
  if (!trace) return undefined;
  const allowed = allowedSuspendedFiberId?.trim() || null;
  if (!trace.suspendedFiberId || trace.suspendedFiberId === allowed) return trace;
  return { ...trace, suspendedFiberId: null };
}

export function hasConversationTurnDiff(a: readonly ConversationTurn[], b: readonly ConversationTurn[]): boolean {
  if (a.length !== b.length) return true;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x.id !== y.id || x.role !== y.role) return true;
    if (x.role === "agent" && y.role === "agent") {
      if (x.suspendedFiberId !== y.suspendedFiberId) return true;
      if (x.reentryGrantFiberId !== y.reentryGrantFiberId) return true;
      if ((x.s2Trace?.suspendedFiberId ?? null) !== (y.s2Trace?.suspendedFiberId ?? null)) return true;
      if ((x.batchIds?.join(",") ?? "") !== (y.batchIds?.join(",") ?? "")) return true;
      if ((x.reentryBatchIds?.join(",") ?? "") !== (y.reentryBatchIds?.join(",") ?? "")) return true;
      if (x.content.kind !== y.content.kind) return true;
      if (x.content.kind === "answer" && y.content.kind === "answer" && x.content.text !== y.content.text) return true;
    }
  }
  return false;
}

const REENTRY_EXECUTED_BATCH_STATUSES = new Set(["committed", "undone", "undo_partial_conflict"]);

/**
 * Overlays server-authoritative `includeRunStatus=1` re-entry hints from THIS response onto matched main-agent turns:
 * - Never fabricates pending hints from cache; leaves A2 default `recovery` untouched when `allowRuns === false`.
 * - Matches strictly on `(spaceId, conversationId, turnId)` using only the freshest run per `turnId`.
 * - P0 #2: Sets `reentryGrantFiberId` ONLY when latest run is `suspended`, `batches` is empty, `tools` records a
 *   `suspended` `request_confirmation`, and no fresh non-invalidated `s2Fiber` cache already proves non-`suspended`.
 * - P1 #3: Sets `reentryBatchIds` ONLY for real server-observed `committed`/`undone`/`undo_partial_conflict` batches
 *   with zero `ambiguousEffectIds` (never `staged`, `rejected`, `rolled_back`, or `ambiguous`).
 */
export function attachDetachedRunReentryHints(
  turns: readonly ConversationTurn[],
  runs: readonly DetachedRunStatusView[],
  ctx: { spaceId: string | null; conversationId: string | null; allowRuns: boolean; queryClient?: QueryClient },
): ConversationTurn[] {
  const spaceId = ctx.spaceId?.trim() || null;
  const conversationId = ctx.conversationId?.trim() || null;
  if (!ctx.allowRuns || !spaceId || !conversationId || turns.length === 0 || runs.length === 0) {
    return turns as ConversationTurn[];
  }

  const latestRunByTurnId = new Map<string, DetachedRunStatusView>();
  for (const run of runs) {
    if (run.spaceId !== spaceId || run.conversationId !== conversationId) continue;
    const tid = run.turnId?.trim();
    if (!tid) continue;
    const prev = latestRunByTurnId.get(tid);
    latestRunByTurnId.set(tid, prev ? preferFresherDetachedRun(prev, run) : run);
  }
  if (latestRunByTurnId.size === 0) return turns as ConversationTurn[];

  let changed = false;
  const out = turns.map((turn) => {
    if (turn.role !== "agent" || turn.turnSpaceId !== spaceId) return turn;
    if (turn.isRole || turn.speakerBotId || turn.autoAttachedBot) return turn;
    const run = latestRunByTurnId.get(turn.id);
    if (!run) return turn;

    const existingBatchIds = new Set(turn.batchIds ?? []);
    const executedBatchIds: string[] = [];
    for (const b of run.batches) {
      if (
        REENTRY_EXECUTED_BATCH_STATUSES.has(b.status) &&
        b.ambiguousEffectIds.length === 0 &&
        b.batchId &&
        !existingBatchIds.has(b.batchId) &&
        !executedBatchIds.includes(b.batchId)
      ) {
        executedBatchIds.push(b.batchId);
      }
    }

    const hasSuspendedConfirmation =
      !turn.suspendedFiberId &&
      existingBatchIds.size === 0 &&
      executedBatchIds.length === 0 &&
      run.runStatus === "suspended" &&
      Boolean(run.suspendedFiberId?.trim()) &&
      run.batches.length === 0 &&
      run.tools.some((t) => t.toolName === "request_confirmation" && t.status === "suspended");

    const candidateFiberId = hasSuspendedConfirmation ? run.suspendedFiberId!.trim() : null;
    const fiberCacheProvesSettled = Boolean(
      candidateFiberId &&
        ctx.queryClient &&
        (() => {
          const fKey = ["s2Fiber", spaceId, candidateFiberId] as const;
          const st = ctx.queryClient.getQueryState(fKey);
          const cached = ctx.queryClient.getQueryData<{ status?: unknown }>(fKey);
          return Boolean(st && !st.isInvalidated && cached && typeof cached.status === "string" && cached.status !== "suspended");
        })(),
    );
    const nextGrantFiberId = candidateFiberId && !fiberCacheProvesSettled ? candidateFiberId : undefined;
    const nextReentryBatchIds = executedBatchIds.length > 0 ? executedBatchIds : undefined;
    if (!nextGrantFiberId && !nextReentryBatchIds) return turn;
    changed = true;
    return {
      ...turn,
      ...(nextGrantFiberId ? { reentryGrantFiberId: nextGrantFiberId } : {}),
      ...(nextReentryBatchIds ? { reentryBatchIds: nextReentryBatchIds } : {}),
    };
  });
  return changed ? out : (turns as ConversationTurn[]);
}

function isHandledDecisionAnchor(qc: QueryClient, spaceId: string, fiberId: string): boolean {
  const state = getS2DecisionState(qc, spaceId, fiberId);
  if (!state) return false;
  if (state.phase === "submitting") return true;
  if (state.phase === "settled") return state.receipt?.action.kind !== "still_staged";
  if (state.phase === "error" && state.error) {
    return state.error.kind === "unknown_outcome" && !state.error.shouldClearStaleDisplay;
  }
  return false;
}

function isFiberInDecisionChain(qc: QueryClient, spaceId: string, anchorFiberId: string, targetFiberId: string): boolean {
  let cursor: string | null = anchorFiberId.trim() || null;
  const target = targetFiberId.trim();
  if (!cursor || !target) return false;
  const seen = new Set<string>();
  for (let depth = 0; depth <= 8 && cursor; depth += 1) {
    if (cursor === target) return true;
    if (seen.has(cursor)) return false;
    seen.add(cursor);
    const state = getS2DecisionState(qc, spaceId, cursor);
    if (!state || state.phase !== "settled" || !state.receipt) return false;
    if (state.receipt.continuation.kind === "suspended_again") {
      cursor = state.receipt.continuation.nextSuspendedFiberId?.trim() || null;
      continue;
    }
    return false;
  }
  return false;
}

function areAllBatchesTerminalReadOnly(qc: QueryClient, spaceId: string, batchIds: readonly string[]): boolean {
  if (batchIds.length === 0) return false;
  for (const bid of batchIds) {
    const manifest = qc.getQueryData<BatchCoEditManifest | undefined>(queryKeys.s2Batch(spaceId, bid));
    if (!manifest || (manifest.status !== "committed" && manifest.status !== "rolled_back")) return false;
  }
  return true;
}

function mergeMatchedAgentTurn(
  prev: Extract<ConversationTurn, { role: "agent" }>,
  loaded: Extract<ConversationTurn, { role: "agent" }>,
  opts?: { queryClient?: QueryClient; spaceId?: string | null },
): Extract<ConversationTurn, { role: "agent" }> {
  const spaceId = loaded.turnSpaceId?.trim() || opts?.spaceId?.trim() || null;
  if (!spaceId || prev.turnSpaceId !== spaceId) return loaded;

  const qc = opts?.queryClient;
  const prevFiberId = prev.suspendedFiberId ?? prev.reentryGrantFiberId ?? prev.s2Trace?.suspendedFiberId ?? null;
  const loadedFiberId = loaded.suspendedFiberId ?? loaded.reentryGrantFiberId ?? null;
  const loadedHasRecovery = Boolean(loadedFiberId || (loaded.batchIds && loaded.batchIds.length > 0));
  const keepPrevAnchor = (): Extract<ConversationTurn, { role: "agent" }> => {
    const keptBatchIds = prev.batchIds && prev.batchIds.length > 0 ? prev.batchIds : undefined;
    const extraReentryBatches = (loaded.reentryBatchIds ?? []).filter((bid) => !keptBatchIds?.includes(bid));
    return {
      ...loaded,
      ...(prev.suspendedFiberId ? { suspendedFiberId: prev.suspendedFiberId } : {}),
      ...(prev.reentryGrantFiberId ? { reentryGrantFiberId: prev.reentryGrantFiberId } : {}),
      ...(keptBatchIds ? { batchIds: keptBatchIds } : {}),
      ...(extraReentryBatches.length > 0 ? { reentryBatchIds: extraReentryBatches } : { reentryBatchIds: undefined }),
      ...(prev.s2Trace ? { s2Trace: prev.s2Trace } : {}),
      ...(prev.executedHarness ? { executedHarness: prev.executedHarness } : {}),
    };
  };

  if (!loadedHasRecovery) {
    if (prevFiberId) {
      // A2 strict guard: ONLY preserve same-turn card anchor when THIS session already handled `prevFiberId`
      // (buttons locked out for receipt/undo/revoke/detached-progress/follow-up chain). Never resurrect undecided/stale/410 buttons!
      if (qc && isHandledDecisionAnchor(qc, spaceId, prevFiberId)) return keepPrevAnchor();
      return { ...loaded, ...(prev.executedHarness ? { executedHarness: prev.executedHarness } : {}) };
    }
    const safeTrace = prev.s2Trace && !prev.s2Trace.suspendedFiberId ? prev.s2Trace : undefined;
    const safeBatches =
      qc && prev.batchIds && prev.batchIds.length > 0 && areAllBatchesTerminalReadOnly(qc, spaceId, prev.batchIds)
        ? prev.batchIds
        : undefined;
    return {
      ...loaded,
      ...(safeBatches ? { batchIds: safeBatches } : {}),
      ...(safeTrace ? { s2Trace: safeTrace } : {}),
      ...(prev.executedHarness ? { executedHarness: prev.executedHarness } : {}),
    };
  }

  const safeCarriedTrace = sanitizeCarriedS2Trace(prev.s2Trace, loaded.suspendedFiberId);

  if (prevFiberId && loadedFiberId && prevFiberId !== loadedFiberId) {
    if (qc && isHandledDecisionAnchor(qc, spaceId, prevFiberId) && isFiberInDecisionChain(qc, spaceId, prevFiberId, loadedFiberId)) {
      return keepPrevAnchor();
    }
    return {
      ...loaded,
      ...(safeCarriedTrace ? { s2Trace: safeCarriedTrace } : {}),
      ...(prev.executedHarness ? { executedHarness: prev.executedHarness } : {}),
    };
  }

  if (!loaded.suspendedFiberId && loaded.reentryGrantFiberId && prevFiberId === loaded.reentryGrantFiberId) {
    if (qc && isHandledDecisionAnchor(qc, spaceId, prevFiberId)) return keepPrevAnchor();
  }

  return {
    ...loaded,
    ...(safeCarriedTrace ? { s2Trace: safeCarriedTrace } : {}),
    ...(prev.executedHarness ? { executedHarness: prev.executedHarness } : {}),
  };
}

/**
 * Merges in-place synced persisted turns by `turn.id`:
 * - Keeps trailing optimistic user bubble while a detached run is still running.
 * - Preserves same-session handled agent card anchors (`suspendedFiberId`/`batchIds`/`s2Trace`/`executedHarness`)
 *   when the server omits `recovery` after `resumed`, without EVER resurrecting undecided/expired/410 approve buttons (A2).
 */
export function mergeSyncedThreadTurns(
  prevTurns: readonly ConversationTurn[],
  loadedTurns: readonly ConversationTurn[],
  runs: readonly DetachedRunStatusView[],
  opts?: { queryClient?: QueryClient; spaceId?: string | null },
): ConversationTurn[] | null {
  if (loadedTurns.length === 0) return null;
  const prevAgentsById = new Map<string, Extract<ConversationTurn, { role: "agent" }>>();
  for (const t of prevTurns) if (t.role === "agent") prevAgentsById.set(t.id, t);
  const reconciledLoaded: ConversationTurn[] = loadedTurns.map((t) => {
    if (t.role !== "agent") return t;
    const prev = prevAgentsById.get(t.id);
    return prev ? mergeMatchedAgentTurn(prev, t, opts) : t;
  });

  const last = prevTurns[prevTurns.length - 1];
  const hasTrailingOptimisticUser = Boolean(last && last.role === "user" && /^u-\d+-[a-z0-9]+$/i.test(last.id));
  if (hasTrailingOptimisticUser && runs.some((r) => r.runStatus === "running") && reconciledLoaded.length <= prevTurns.length - 1) {
    return hasConversationTurnDiff(prevTurns.slice(0, -1), reconciledLoaded) ? [...reconciledLoaded, last] : null;
  }
  return hasConversationTurnDiff(prevTurns, reconciledLoaded) ? reconciledLoaded : null;
}
