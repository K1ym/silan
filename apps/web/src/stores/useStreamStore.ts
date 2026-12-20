/**
 * Zustand v5 Per-Thread Streaming Buffer Store (`apps/web/src/stores/useStreamStore.ts`).
 * Coalesces high-frequency SSE chunks via `requestAnimationFrame` and preserves exact
 * object references for all unaffected `threadId` entries (`0` unrelated re-renders).
 */

import { create } from "zustand";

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
}): StreamTurnPhase {
  if (input.status === "error") return "error";
  if (input.text && input.text.length > 0) return "streaming";
  if (input.toolCalls && input.toolCalls.length > 0) return "working";
  if (input.thinking && input.thinking.trim().length > 0) return "thinking";
  return "waiting";
}

export type StreamingTurnState = {
  threadId: string; turnId: string | null; spaceId: string | null; conversationId: string | null;
  status: "streaming" | "done" | "error"; text: string; thinking: string;
  toolCalls: StreamingToolCall[]; error: string | null; startedAtMs: number; updatedAtMs: number;
};

type StreamMeta = { turnId?: string | null; spaceId?: string | null; conversationId?: string | null };

type StreamStoreState = {
  buffers: Record<string, StreamingTurnState>;
  startStream: (threadId: string, meta?: StreamMeta) => void;
  appendTextDelta: (threadId: string, delta: string) => void;
  appendThinkingDelta: (threadId: string, delta: string) => void;
  pushToolCall: (threadId: string, toolCall: StreamingToolCall) => void;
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
    status: "streaming", text: "", thinking: "", toolCalls: [], error: null, startedAtMs: now, updatedAtMs: now,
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
