/**
 * Browser-pure per-QueryClient detached S2 run status parser, cache, tracked-run registry & event bus
 * (`apps/web/src/api/s2RunStore.ts`), re-exported by `apps/web/src/api/s2RunApi.ts`.
 * - Scrubs secret patterns before caching (`redactAllSecrets`).
 * - Attempt-aware freshness guard (`preferFresherDetachedRun`) handles multi-attempt `/resume` continuations.
 * - Event bus (`subscribeS2RunStatusEvents`) decouples `useThreadStream` sync from downstream `useS2Decision`.
 */

import type { QueryClient } from "@tanstack/react-query";
import { redactAllSecrets } from "../lib/promptHelpers.ts";
import type {
  DetachedPublicRunStatus,
  DetachedRunCostState,
  DetachedRunStatusView,
  ObservedBatchEffect,
  ObservedNoteEffect,
  ObservedToolEffect,
} from "./silanWebLiveTypes.ts";

const VALID_PUBLIC_RUN_STATUSES = new Set<DetachedPublicRunStatus>([
  "running",
  "suspended",
  "completed",
  "stopped",
  "revoked",
  "interrupted",
  "failed_clean",
  "failed_dirty",
]);
const VALID_COST_STATES = new Set<DetachedRunCostState>(["reported", "estimated", "unsettled", "none"]);
const VALID_TOOL_STATUSES = new Set<ObservedToolEffect["status"]>(["running", "ok", "error", "blocked", "suspended"]);

function scrubText(text: string): string {
  return redactAllSecrets(text).cleaned;
}

function strArr(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
}

function parseBatches(raw: unknown): ObservedBatchEffect[] {
  if (!Array.isArray(raw)) return [];
  const out: ObservedBatchEffect[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    if (typeof r.batchId !== "string" || !r.batchId.trim() || typeof r.status !== "string" || !r.status.trim()) continue;
    out.push({
      batchId: r.batchId.trim(),
      status: r.status.trim(),
      summary: typeof r.summary === "string" ? scrubText(r.summary) : "",
      fiberId: typeof r.fiberId === "string" && r.fiberId.trim() ? r.fiberId.trim() : null,
      filesCount: typeof r.filesCount === "number" && Number.isFinite(r.filesCount) ? r.filesCount : 0,
      notesCount: typeof r.notesCount === "number" && Number.isFinite(r.notesCount) ? r.notesCount : 0,
      undoable: r.undoable === true,
      conflictPaths: strArr(r.conflictPaths),
      ambiguousEffectIds: strArr(r.ambiguousEffectIds),
    });
  }
  return out;
}

function parseNotes(raw: unknown): ObservedNoteEffect[] {
  if (!Array.isArray(raw)) return [];
  const out: ObservedNoteEffect[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    if (typeof r.noteId !== "string" || !r.noteId.trim()) continue;
    out.push({
      noteId: r.noteId.trim(),
      title: typeof r.title === "string" ? scrubText(r.title) : "",
      revision: typeof r.revision === "number" && Number.isFinite(r.revision) ? r.revision : 0,
      updatedAtMs: typeof r.updatedAtMs === "number" && Number.isFinite(r.updatedAtMs) ? r.updatedAtMs : 0,
    });
  }
  return out;
}

function parseTools(raw: unknown): ObservedToolEffect[] {
  if (!Array.isArray(raw)) return [];
  const out: ObservedToolEffect[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    if (typeof r.toolName !== "string" || !r.toolName.trim()) continue;
    const status =
      typeof r.status === "string" && VALID_TOOL_STATUSES.has(r.status as ObservedToolEffect["status"])
        ? (r.status as ObservedToolEffect["status"])
        : "running";
    out.push({
      ...(typeof r.callId === "string" && r.callId ? { callId: r.callId } : {}),
      toolName: r.toolName.trim(),
      status,
      ...(typeof r.stepIndex === "number" && Number.isFinite(r.stepIndex) ? { stepIndex: r.stepIndex } : {}),
    });
  }
  return out;
}

/** Fail-closed parser & secret scrubber for `DetachedRunStatusView`. Returns `null` for malformed payloads. */
export function parseDetachedRunStatusView(raw: unknown): DetachedRunStatusView | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const runId = typeof r.runId === "string" ? r.runId.trim() : "";
  const attemptId = typeof r.attemptId === "string" ? r.attemptId.trim() : "";
  const spaceId = typeof r.spaceId === "string" ? r.spaceId.trim() : "";
  if (!runId || !attemptId || !spaceId) return null;
  if (typeof r.runStatus !== "string" || !VALID_PUBLIC_RUN_STATUSES.has(r.runStatus as DetachedPublicRunStatus)) return null;
  if (typeof r.costState !== "string" || !VALID_COST_STATES.has(r.costState as DetachedRunCostState)) return null;
  if (typeof r.startedAtMs !== "number" || !Number.isFinite(r.startedAtMs)) return null;
  if (typeof r.knownCostUsd !== "number" || !Number.isFinite(r.knownCostUsd) || r.knownCostUsd < 0) return null;
  if (typeof r.replayForbidden !== "boolean" || typeof r.hasCommittedTurn !== "boolean") return null;
  let attemptCount: number | undefined;
  if (r.attemptCount !== undefined) {
    if (typeof r.attemptCount !== "number" || !Number.isInteger(r.attemptCount) || r.attemptCount < 1) return null;
    attemptCount = r.attemptCount;
  }

  let turn: DetachedRunStatusView["turn"] = null;
  if (r.turn && typeof r.turn === "object" && !Array.isArray(r.turn)) {
    const t = r.turn as Record<string, unknown>;
    if (typeof t.id === "string" && t.id.trim() && typeof t.conversationId === "string" && t.conversationId.trim() && typeof t.assistantReply === "string") {
      turn = {
        id: t.id.trim(),
        conversationId: t.conversationId.trim(),
        assistantReply: scrubText(t.assistantReply),
        mode: typeof t.mode === "string" ? t.mode : null,
        createdAtMs: typeof t.createdAtMs === "number" && Number.isFinite(t.createdAtMs) ? t.createdAtMs : 0,
      };
    }
  }
  return {
    runId,
    attemptId,
    ...(attemptCount !== undefined ? { attemptCount } : {}),
    spaceId,
    conversationId: typeof r.conversationId === "string" && r.conversationId.trim() ? r.conversationId.trim() : null,
    turnId: typeof r.turnId === "string" && r.turnId.trim() ? r.turnId.trim() : null,
    clientRequestId: typeof r.clientRequestId === "string" && r.clientRequestId.trim() ? r.clientRequestId.trim() : null,
    attemptStatus: typeof r.attemptStatus === "string" && r.attemptStatus ? r.attemptStatus : r.runStatus,
    runStatus: r.runStatus as DetachedPublicRunStatus,
    stopReason: typeof r.stopReason === "string" && r.stopReason.trim() ? r.stopReason.trim() : null,
    suspendedFiberId: typeof r.suspendedFiberId === "string" && r.suspendedFiberId.trim() ? r.suspendedFiberId.trim() : null,
    replayForbidden: r.replayForbidden,
    startedAtMs: r.startedAtMs,
    endedAtMs: typeof r.endedAtMs === "number" && Number.isFinite(r.endedAtMs) ? r.endedAtMs : null,
    knownCostUsd: r.knownCostUsd,
    costState: r.costState as DetachedRunCostState,
    dispatchedEffectIds: strArr(r.dispatchedEffectIds),
    unknownEffectIds: strArr(r.unknownEffectIds),
    batches: parseBatches(r.batches),
    notes: parseNotes(r.notes),
    tools: parseTools(r.tools),
    hasCommittedTurn: r.hasCommittedTurn,
    replyText: typeof r.replyText === "string" ? scrubText(r.replyText) : null,
    turn,
  };
}

export function isDetachedRunTerminal(runStatus: DetachedPublicRunStatus): boolean {
  return runStatus !== "running";
}

export function s2RunStatusQueryKey(spaceId: string, runId: string) {
  return ["s2RunStatus", spaceId, runId] as const;
}

export function s2ConversationRunsQueryKey(spaceId: string, conversationId: string) {
  return ["s2ConversationRuns", spaceId, conversationId] as const;
}

export type S2RunSyncSource = "reentry" | "stop_run" | "focus" | "ws" | "stream_detached" | "manual";

export type S2RunStatusSyncEvent =
  | {
      type: "run_updated";
      source: S2RunSyncSource;
      spaceId: string;
      runId: string;
      conversationId: string | null;
      run: DetachedRunStatusView;
    }
  | {
      type: "space_shredded";
      source: S2RunSyncSource;
      spaceId: string;
      runId: string | null;
    };

export type TrackedDetachedRunRef = {
  spaceId: string;
  runId: string;
  conversationId: string | null;
  attemptId?: string | null;
  startedAtMs?: number;
};

type RunEventListener = (ev: S2RunStatusSyncEvent) => void;
type TrackedRunsListener = () => void;

const runEventListenersByClient = new WeakMap<QueryClient, Set<RunEventListener>>();
const trackedListenersByClient = new WeakMap<QueryClient, Set<TrackedRunsListener>>();
const trackedRunsByClient = new WeakMap<QueryClient, Map<string, TrackedDetachedRunRef>>();

function getListeners(qc: QueryClient): Set<RunEventListener> {
  let set = runEventListenersByClient.get(qc);
  if (!set) { set = new Set(); runEventListenersByClient.set(qc, set); }
  return set;
}

function getTrackedListeners(qc: QueryClient): Set<TrackedRunsListener> {
  let set = trackedListenersByClient.get(qc);
  if (!set) { set = new Set(); trackedListenersByClient.set(qc, set); }
  return set;
}

function getTrackedMap(qc: QueryClient): Map<string, TrackedDetachedRunRef> {
  let map = trackedRunsByClient.get(qc);
  if (!map) { map = new Map(); trackedRunsByClient.set(qc, map); }
  return map;
}

function emitRunSyncEvent(qc: QueryClient, ev: S2RunStatusSyncEvent): void {
  for (const listener of Array.from(getListeners(qc))) {
    try { listener(ev); } catch { /* isolate listener errors */ }
  }
}

function emitTrackedRunsChanged(qc: QueryClient): void {
  for (const listener of Array.from(getTrackedListeners(qc))) {
    try { listener(); } catch { /* isolate listener errors */ }
  }
}

/** Subscribe to read-only detached run status transitions for a `QueryClient` (used by `useThreadStream` and future `useS2Decision`). */
export function subscribeS2RunStatusEvents(qc: QueryClient, listener: RunEventListener): () => void {
  const set = getListeners(qc);
  set.add(listener);
  return () => { set.delete(listener); };
}

/** Subscribe to changes in the per-QueryClient tracked detached run registry (e.g. `meta` or post-confirmation `/resume`). */
export function subscribeTrackedDetachedRuns(qc: QueryClient, listener: TrackedRunsListener): () => void {
  const set = getTrackedListeners(qc);
  set.add(listener);
  return () => { set.delete(listener); };
}

/** Registers an active detached `runId` (from SSE `meta` or future `/resume` `continuationRunId`) for WS/focus/stop sync. */
export function registerTrackedDetachedRun(
  qc: QueryClient,
  target: { spaceId: string; runId: string; conversationId?: string | null; attemptId?: string | null; startedAtMs?: number },
): void {
  const spaceId = target.spaceId.trim();
  const runId = target.runId.trim();
  if (!spaceId || !runId) return;
  const key = `${spaceId}\0${runId}`;
  const prev = getTrackedMap(qc).get(key);
  const next: TrackedDetachedRunRef = {
    spaceId,
    runId,
    conversationId: target.conversationId?.trim() || prev?.conversationId || null,
    attemptId: target.attemptId?.trim() || prev?.attemptId || null,
    startedAtMs: target.startedAtMs ?? prev?.startedAtMs ?? Date.now(),
  };
  if (
    prev &&
    prev.conversationId === next.conversationId &&
    prev.attemptId === next.attemptId &&
    prev.startedAtMs === next.startedAtMs
  ) {
    return;
  }
  getTrackedMap(qc).set(key, next);
  emitTrackedRunsChanged(qc);
}

export function unregisterTrackedDetachedRun(qc: QueryClient, spaceId: string, runId: string): void {
  if (getTrackedMap(qc).delete(`${spaceId.trim()}\0${runId.trim()}`)) {
    emitTrackedRunsChanged(qc);
  }
}

export function listTrackedDetachedRuns(
  qc: QueryClient,
  filter?: { spaceId?: string | null; conversationId?: string | null },
): TrackedDetachedRunRef[] {
  const sp = filter?.spaceId?.trim() || null;
  const conv = filter?.conversationId?.trim() || null;
  const out: TrackedDetachedRunRef[] = [];
  for (const ref of getTrackedMap(qc).values()) {
    if (sp && ref.spaceId !== sp) continue;
    if (conv && ref.conversationId && ref.conversationId !== conv) continue;
    out.push(ref);
  }
  return out;
}

/**
 * Shared multi-attempt freshness predicate for both `s2RunStore` and `useS2Decision`.
 * Backend `run-status.ts` shares `earliestAttempt.startedAtMs` across attempts, so `attemptCount`
 * is compared first to prevent out-of-order older attempts from overwriting a newer attempt's state.
 */
export function isIncomingDetachedRunStale(
  prev: DetachedRunStatusView,
  incoming: DetachedRunStatusView,
): boolean {
  const prevCount =
    typeof prev.attemptCount === "number" && Number.isInteger(prev.attemptCount) && prev.attemptCount >= 1
      ? prev.attemptCount
      : null;
  const inCount =
    typeof incoming.attemptCount === "number" && Number.isInteger(incoming.attemptCount) && incoming.attemptCount >= 1
      ? incoming.attemptCount
      : null;
  if (prevCount !== null && inCount !== null && inCount !== prevCount) {
    return inCount < prevCount;
  }
  if (prev.attemptId === incoming.attemptId) {
    return isDetachedRunTerminal(prev.runStatus) && !isDetachedRunTerminal(incoming.runStatus);
  }
  if (incoming.startedAtMs !== prev.startedAtMs) {
    return incoming.startedAtMs < prev.startedAtMs;
  }
  if (prev.endedAtMs !== null && incoming.endedAtMs !== null && incoming.endedAtMs !== prev.endedAtMs) {
    return incoming.endedAtMs < prev.endedAtMs;
  }
  if (prev.runStatus !== "suspended" && isDetachedRunTerminal(prev.runStatus) && incoming.runStatus === "suspended") {
    return true;
  }
  return false;
}

export function preferFresherDetachedRun(
  prev: DetachedRunStatusView | null | undefined,
  incoming: DetachedRunStatusView,
): DetachedRunStatusView {
  if (!prev) return incoming;
  return isIncomingDetachedRunStale(prev, incoming) ? prev : incoming;
}

export function mergeDetachedRunViews(
  prev: readonly DetachedRunStatusView[],
  incoming: readonly DetachedRunStatusView[],
  scope?: { spaceId?: string | null; conversationId?: string | null },
): DetachedRunStatusView[] {
  const byRunId = new Map<string, DetachedRunStatusView>();
  const sp = scope?.spaceId?.trim() || null;
  const conv = scope?.conversationId?.trim() || null;
  const matches = (r: DetachedRunStatusView) => (!sp || r.spaceId === sp) && (!conv || r.conversationId === conv);
  for (const r of prev) if (matches(r)) byRunId.set(r.runId, r);
  for (const r of incoming) {
    if (!matches(r)) continue;
    byRunId.set(r.runId, preferFresherDetachedRun(byRunId.get(r.runId), r));
  }
  return Array.from(byRunId.values()).sort((a, b) => b.startedAtMs - a.startedAtMs || a.runId.localeCompare(b.runId));
}

export function getCachedS2RunStatus(
  qc: QueryClient,
  spaceId: string | null | undefined,
  runId: string | null | undefined,
): DetachedRunStatusView | null {
  const sp = spaceId?.trim();
  const rid = runId?.trim();
  return sp && rid ? (qc.getQueryData<DetachedRunStatusView | null>(s2RunStatusQueryKey(sp, rid)) ?? null) : null;
}

export function getCachedConversationRuns(
  qc: QueryClient,
  spaceId: string | null | undefined,
  conversationId: string | null | undefined,
): DetachedRunStatusView[] {
  const sp = spaceId?.trim();
  const conv = conversationId?.trim();
  return sp && conv ? (qc.getQueryData<DetachedRunStatusView[]>(s2ConversationRunsQueryKey(sp, conv)) ?? []) : [];
}

export function publishDetachedRunStatus(
  qc: QueryClient,
  run: DetachedRunStatusView,
  source: S2RunSyncSource,
): DetachedRunStatusView {
  const key = s2RunStatusQueryKey(run.spaceId, run.runId);
  const effective = preferFresherDetachedRun(qc.getQueryData<DetachedRunStatusView | null>(key), run);
  qc.setQueryData<DetachedRunStatusView>(key, effective);
  if (effective.conversationId) {
    const convKey = s2ConversationRunsQueryKey(effective.spaceId, effective.conversationId);
    const prevList = qc.getQueryData<DetachedRunStatusView[]>(convKey) ?? [];
    qc.setQueryData<DetachedRunStatusView[]>(
      convKey,
      mergeDetachedRunViews(prevList, [effective], { spaceId: effective.spaceId, conversationId: effective.conversationId }),
    );
  }
  if (isDetachedRunTerminal(effective.runStatus)) {
    const trackKey = `${effective.spaceId}\0${effective.runId}`;
    const tracked = getTrackedMap(qc).get(trackKey);
    if (tracked && (!tracked.attemptId || tracked.attemptId === effective.attemptId)) {
      if (getTrackedMap(qc).delete(trackKey)) emitTrackedRunsChanged(qc);
    }
  } else {
    registerTrackedDetachedRun(qc, {
      spaceId: effective.spaceId,
      runId: effective.runId,
      conversationId: effective.conversationId,
      attemptId: effective.attemptId,
      startedAtMs: effective.startedAtMs,
    });
  }
  emitRunSyncEvent(qc, {
    type: "run_updated",
    source,
    spaceId: effective.spaceId,
    runId: effective.runId,
    conversationId: effective.conversationId,
    run: effective,
  });
  return effective;
}

export function publishConversationDetachedRuns(
  qc: QueryClient,
  spaceId: string,
  conversationId: string,
  runs: readonly DetachedRunStatusView[],
  source: S2RunSyncSource,
): DetachedRunStatusView[] {
  const scoped = mergeDetachedRunViews([], runs, { spaceId, conversationId });
  const convKey = s2ConversationRunsQueryKey(spaceId, conversationId);
  const existing = qc.getQueryData<DetachedRunStatusView[]>(convKey) ?? [];
  const next = scoped.map((r) => preferFresherDetachedRun(existing.find((e) => e.runId === r.runId), r));
  qc.setQueryData<DetachedRunStatusView[]>(convKey, next);
  for (const r of next) publishDetachedRunStatus(qc, r, source);
  return next;
}

export function purgeShreddedRunCache(
  qc: QueryClient,
  spaceId: string,
  source: S2RunSyncSource,
  runId: string | null = null,
): void {
  const sp = spaceId.trim();
  if (!sp) return;
  qc.removeQueries({ queryKey: ["s2RunStatus", sp] });
  qc.removeQueries({ queryKey: ["s2ConversationRuns", sp] });
  const tracked = getTrackedMap(qc);
  let removedAny = false;
  for (const [k, v] of tracked.entries()) {
    if (v.spaceId === sp) {
      tracked.delete(k);
      removedAny = true;
    }
  }
  if (removedAny) emitTrackedRunsChanged(qc);
  emitRunSyncEvent(qc, { type: "space_shredded", source, spaceId: sp, runId });
}

/** Pure predicate identifying WS events that should trigger read-only detached run sync for an active space. */
export function isDetachedRunWsEvent(
  ev: { type: string; spaceId?: string | null },
  activeSpaceId: string | null,
): boolean {
  const t = ev.type;
  const relevant =
    t === "runtime.turn" ||
    t === "s2.fiber_resumed" ||
    t.startsWith("s2.") ||
    t === "workspace_grant.revoked" ||
    t.startsWith("workspace_grant.") ||
    t.startsWith("batch_coedit.") ||
    t === "compartment.shredded" ||
    t === "space.deleted" ||
    t === "backup.restored";
  if (!relevant) return false;
  if (!activeSpaceId) return true;
  return ev.spaceId === null || ev.spaceId === undefined || ev.spaceId === activeSpaceId;
}
