/**
 * Zustand v5 Per-Thread Streaming Buffer Store (`apps/web/src/stores/useStreamStore.ts`).
 * Coalesces high-frequency SSE chunks via `requestAnimationFrame` and preserves exact
 * object references for all unaffected `threadId` entries (`0` unrelated re-renders).
 */

import { create } from "zustand";
import { redactAllSecrets } from "../lib/promptHelpers.ts";
import type { S2LiveToolStep, S2RuntimeNotice } from "../lib/v055Contracts.ts";

const STEP_OUTPUT_TAIL_LIMIT = 600;

function scrubFixpoint(text: string): string {
  let cur = text;
  for (let pass = 0; pass < 5; pass += 1) {
    const res = redactAllSecrets(cur);
    if (res.redactedCount === 0) break;
    cur = res.cleaned;
  }
  return cur;
}

function appendBoundedOutput(prev: string | undefined, delta: string): string {
  const scrubbed = scrubFixpoint((prev ?? "") + delta);
  return scrubbed.length <= STEP_OUTPUT_TAIL_LIMIT
    ? scrubbed
    : scrubbed.slice(scrubbed.length - STEP_OUTPUT_TAIL_LIMIT);
}

export type StreamingToolCall = {
  id?: string;
  name: string;
  args?: Record<string, unknown>;
  status?: "requested" | "running" | "done" | "error";
  resultPreview?: string;
};

export type StreamTurnPhase = "waiting" | "thinking" | "working" | "streaming" | "error";

export function deriveStreamPhase(input: {
  status?: "streaming" | "done" | "error";
  text?: string;
  thinking?: string;
  toolCalls?: readonly { status?: string }[];
  liveSteps?: readonly { status?: string }[];
}): StreamTurnPhase {
  if (input.status === "error") return "error";
  if (input.text && input.text.length > 0) return "streaming";
  if ((input.toolCalls && input.toolCalls.length > 0) || (input.liveSteps && input.liveSteps.length > 0)) return "working";
  if (input.thinking && input.thinking.trim().length > 0) return "thinking";
  return "waiting";
}

export type StreamingTurnState = {
  threadId: string; turnId: string | null; spaceId: string | null; conversationId: string | null;
  runId: string | null;
  status: "streaming" | "done" | "error"; text: string; thinking: string;
  toolCalls: StreamingToolCall[]; liveSteps: S2LiveToolStep[]; runtimeNotice: S2RuntimeNotice | null;
  error: string | null; startedAtMs: number; updatedAtMs: number;
};

type StreamMeta = { turnId?: string | null; spaceId?: string | null; conversationId?: string | null; runId?: string | null };

type StreamStoreState = {
  buffers: Record<string, StreamingTurnState>;
  startStream: (threadId: string, meta?: StreamMeta) => void;
  setRunId: (threadId: string, runId: string | null) => void;
  appendTextDelta: (threadId: string, delta: string) => void;
  appendThinkingDelta: (threadId: string, delta: string) => void;
  pushToolCall: (threadId: string, toolCall: StreamingToolCall) => void;
  startToolStep: (threadId: string, step: { callId: string; toolName: string; stepIndex?: number; startedAtMs?: number }) => void;
  appendToolStepUpdate: (threadId: string, callId: string, delta: string) => void;
  finishToolStep: (threadId: string, finish: { callId: string; toolName?: string; status: "done" | "error"; durationMs?: number; outputSha256?: string }) => void;
  setRuntimeNotice: (threadId: string, notice: S2RuntimeNotice | null) => void;
  completeStream: (threadId: string, finalText?: string) => void;
  failStream: (threadId: string, error: string) => void;
  clearStream: (threadId: string) => void;
  flushNow: () => void;
  resetAll: () => void;
};

const pendingDeltas = new Map<string, { text: string; thinking: string }>();
let scheduledKind: "raf" | "timeout" | null = null;
let scheduledHandle: ReturnType<typeof setTimeout> | number | null = null;

function cancelScheduledFlush(): void {
  if (scheduledHandle === null) return;
  if (scheduledKind === "raf" && typeof globalThis.cancelAnimationFrame === "function") {
    globalThis.cancelAnimationFrame(scheduledHandle as number);
  } else {
    clearTimeout(scheduledHandle as ReturnType<typeof setTimeout>);
  }
  scheduledHandle = null;
  scheduledKind = null;
}

function initBuffer(threadId: string, meta?: StreamMeta): StreamingTurnState {
  const now = Date.now();
  return {
    threadId, turnId: meta?.turnId ?? null, spaceId: meta?.spaceId ?? null, conversationId: meta?.conversationId ?? null,
    runId: meta?.runId ?? null, status: "streaming", text: "", thinking: "", toolCalls: [], liveSteps: [],
    runtimeNotice: null, error: null, startedAtMs: now, updatedAtMs: now,
  };
}

export const useStreamStore = create<StreamStoreState>((set) => {
  const flushPending = () => {
    scheduledHandle = null;
    scheduledKind = null;
    if (pendingDeltas.size === 0) return;
    const drained = Array.from(pendingDeltas.entries());
    pendingDeltas.clear();
    const now = Date.now();
    set((state) => {
      const next: Record<string, StreamingTurnState> = { ...state.buffers };
      let changed = false;
      for (const [threadId, d] of drained) {
        if (!d.text && !d.thinking) continue;
        const prev = next[threadId] ?? initBuffer(threadId);
        next[threadId] = { ...prev, text: d.text ? prev.text + d.text : prev.text, thinking: d.thinking ? prev.thinking + d.thinking : prev.thinking, updatedAtMs: now };
        changed = true;
      }
      return changed ? { buffers: next } : state;
    });
  };

  const scheduleFlush = () => {
    if (scheduledHandle !== null) return;
    if (typeof globalThis.requestAnimationFrame === "function") {
      scheduledKind = "raf";
      scheduledHandle = globalThis.requestAnimationFrame(flushPending);
    } else {
      scheduledKind = "timeout";
      scheduledHandle = setTimeout(flushPending, 16);
    }
  };

  const enqueueDelta = (threadId: string, field: "text" | "thinking", delta: string) => {
    if (!delta) return;
    const cur = pendingDeltas.get(threadId) ?? { text: "", thinking: "" };
    cur[field] += delta;
    pendingDeltas.set(threadId, cur);
    scheduleFlush();
  };

  return {
    buffers: {},
    startStream: (threadId, meta) => {
      pendingDeltas.delete(threadId);
      if (pendingDeltas.size === 0) cancelScheduledFlush();
      set((s) => ({ buffers: { ...s.buffers, [threadId]: initBuffer(threadId, meta) } }));
    },
    setRunId: (threadId, runId) => {
      set((s) => {
        const prev = s.buffers[threadId];
        if (prev && prev.runId === runId) return s;
        if (!prev && runId === null) return s;
        const base = prev ?? initBuffer(threadId);
        return { buffers: { ...s.buffers, [threadId]: { ...base, runId, updatedAtMs: Date.now() } } };
      });
    },
    appendTextDelta: (threadId, delta) => enqueueDelta(threadId, "text", delta),
    appendThinkingDelta: (threadId, delta) => enqueueDelta(threadId, "thinking", delta),
    pushToolCall: (threadId, toolCall) => {
      cancelScheduledFlush();
      flushPending();
      set((s) => {
        const prev = s.buffers[threadId] ?? initBuffer(threadId);
        let nextToolCalls: StreamingToolCall[];
        if (toolCall.id) {
          const idx = prev.toolCalls.findIndex((t) => t.id === toolCall.id);
          if (idx >= 0) {
            nextToolCalls = prev.toolCalls.slice();
            const existing = nextToolCalls[idx];
            nextToolCalls[idx] = {
              ...existing,
              ...toolCall,
              args: toolCall.args ?? existing.args,
              resultPreview: toolCall.resultPreview ?? existing.resultPreview,
            };
          } else {
            nextToolCalls = [...prev.toolCalls, toolCall];
          }
        } else {
          nextToolCalls = [...prev.toolCalls, toolCall];
        }
        return { buffers: { ...s.buffers, [threadId]: { ...prev, toolCalls: nextToolCalls, updatedAtMs: Date.now() } } };
      });
    },
    startToolStep: (threadId, step) => {
      const now = Date.now();
      set((s) => {
        const prev = s.buffers[threadId] ?? initBuffer(threadId);
        const idx = prev.liveSteps.findIndex((item) => item.callId === step.callId);
        const nextSteps = prev.liveSteps.slice();
        if (idx >= 0) {
          const existing = nextSteps[idx];
          nextSteps[idx] = {
            ...existing,
            toolName: step.toolName || existing.toolName,
            ...(step.stepIndex !== undefined ? { stepIndex: step.stepIndex } : {}),
            status: "running",
            startedAtMs: step.startedAtMs ?? existing.startedAtMs,
          };
        } else {
          nextSteps.push({
            callId: step.callId,
            toolName: step.toolName,
            ...(step.stepIndex !== undefined ? { stepIndex: step.stepIndex } : {}),
            status: "running",
            startedAtMs: step.startedAtMs ?? now,
          });
        }
        return { buffers: { ...s.buffers, [threadId]: { ...prev, liveSteps: nextSteps, updatedAtMs: now } } };
      });
    },
    appendToolStepUpdate: (threadId, callId, delta) => {
      if (!delta) return;
      const now = Date.now();
      set((s) => {
        const prev = s.buffers[threadId] ?? initBuffer(threadId);
        const idx = prev.liveSteps.findIndex((item) => item.callId === callId);
        const nextSteps = prev.liveSteps.slice();
        if (idx >= 0) {
          const existing = nextSteps[idx];
          nextSteps[idx] = {
            ...existing,
            outputPreview: appendBoundedOutput(existing.outputPreview, delta),
          };
        } else {
          nextSteps.push({
            callId,
            toolName: "tool",
            status: "running",
            startedAtMs: now,
            outputPreview: appendBoundedOutput(undefined, delta),
          });
        }
        return { buffers: { ...s.buffers, [threadId]: { ...prev, liveSteps: nextSteps, updatedAtMs: now } } };
      });
    },
    finishToolStep: (threadId, finish) => {
      const now = Date.now();
      set((s) => {
        const prev = s.buffers[threadId] ?? initBuffer(threadId);
        const idx = prev.liveSteps.findIndex((item) => item.callId === finish.callId);
        const nextSteps = prev.liveSteps.slice();
        if (idx >= 0) {
          const existing = nextSteps[idx];
          const computedDuration = finish.durationMs ?? Math.max(0, now - existing.startedAtMs);
          nextSteps[idx] = {
            ...existing,
            toolName: finish.toolName || existing.toolName,
            status: finish.status,
            endedAtMs: now,
            durationMs: computedDuration,
            ...(finish.outputSha256 ? { outputSha256: finish.outputSha256 } : {}),
          };
        } else {
          nextSteps.push({
            callId: finish.callId,
            toolName: finish.toolName || "tool",
            status: finish.status,
            startedAtMs: finish.durationMs !== undefined ? Math.max(0, now - finish.durationMs) : now,
            endedAtMs: now,
            ...(finish.durationMs !== undefined ? { durationMs: finish.durationMs } : {}),
            ...(finish.outputSha256 ? { outputSha256: finish.outputSha256 } : {}),
          });
        }
        return { buffers: { ...s.buffers, [threadId]: { ...prev, liveSteps: nextSteps, updatedAtMs: now } } };
      });
    },
    setRuntimeNotice: (threadId, notice) => {
      set((s) => {
        const prev = s.buffers[threadId];
        if (!prev && notice === null) return s;
        const base = prev ?? initBuffer(threadId);
        return { buffers: { ...s.buffers, [threadId]: { ...base, runtimeNotice: notice, updatedAtMs: Date.now() } } };
      });
    },
    completeStream: (threadId, finalText) => {
      cancelScheduledFlush();
      flushPending();
      set((s) => {
        const prev = s.buffers[threadId];
        if (!prev) return s;
        return { buffers: { ...s.buffers, [threadId]: { ...prev, status: "done", text: finalText ?? prev.text, updatedAtMs: Date.now() } } };
      });
    },
    failStream: (threadId, error) => {
      cancelScheduledFlush();
      flushPending();
      set((s) => {
        const prev = s.buffers[threadId] ?? initBuffer(threadId);
        return { buffers: { ...s.buffers, [threadId]: { ...prev, status: "error", error, updatedAtMs: Date.now() } } };
      });
    },
    clearStream: (threadId) => {
      pendingDeltas.delete(threadId);
      if (pendingDeltas.size === 0) cancelScheduledFlush();
      set((s) => {
        if (!(threadId in s.buffers)) return s;
        const next = { ...s.buffers };
        delete next[threadId];
        return { buffers: next };
      });
    },
    flushNow: () => { cancelScheduledFlush(); flushPending(); },
    resetAll: () => { cancelScheduledFlush(); pendingDeltas.clear(); set({ buffers: {} }); },
  };
});
