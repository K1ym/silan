import crypto from "node:crypto";

export const S2_QUEUE_MAX_ITEMS = 8;
export const S2_QUEUE_MAX_MESSAGE_BYTES = 32 * 1024;

export type S2QueueDeliveryMode = "all" | "one-at-a-time";

export interface S2QueuedMessage {
  readonly id: string;
  readonly kind: "steer" | "follow_up";
  readonly text: string;
  readonly actorId: string;
  readonly enqueuedAtMs: number;
  readonly mode?: S2QueueDeliveryMode;
}

export type S2QueueEnqueueResult =
  | { readonly ok: true; readonly id: string; readonly queueDepth: number }
  | {
      readonly ok: false;
      readonly code: "QueueClosed" | "QueueFull" | "MessageEmpty" | "MessageTooLarge";
      readonly queueDepth: number;
    };

export interface S2MessageQueueOptions {
  readonly steeringMode?: S2QueueDeliveryMode;
  readonly followUpMode?: S2QueueDeliveryMode;
  readonly maxItemsPerQueue?: number;
  readonly maxMessageBytes?: number;
  readonly nowMs?: () => number;
}

/**
 * Pure Ring-1.5 bounded steering & follow-up message queue (`Target #3`, Wave S2-W2).
 *
 * Enforces hard per-queue ceilings (`<= 8` items, `<= 32 KiB` UTF-8 per message) and honors
 * run-locked `policy.loop.steeringMode` / `policy.loop.followUpMode` (`"all" | "one-at-a-time"`).
 * Zero I/O, zero npm deps (`BOUNDARY-3` Rank 6).
 */
export class S2MessageQueue {
  private readonly steeringMode: S2QueueDeliveryMode;
  private readonly followUpMode: S2QueueDeliveryMode;
  private readonly maxItemsPerQueue: number;
  private readonly maxMessageBytes: number;
  private readonly nowMs: () => number;
  private readonly steering: S2QueuedMessage[] = [];
  private readonly followUps: S2QueuedMessage[] = [];
  private closed = false;

  constructor(opts: S2MessageQueueOptions = {}) {
    this.steeringMode = opts.steeringMode ?? "one-at-a-time";
    this.followUpMode = opts.followUpMode ?? "one-at-a-time";
    this.maxItemsPerQueue = Math.max(1, Math.min(S2_QUEUE_MAX_ITEMS, Math.floor(opts.maxItemsPerQueue ?? S2_QUEUE_MAX_ITEMS)));
    this.maxMessageBytes = Math.max(
      256,
      Math.min(S2_QUEUE_MAX_MESSAGE_BYTES, Math.floor(opts.maxMessageBytes ?? S2_QUEUE_MAX_MESSAGE_BYTES)),
    );
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  private enqueue(
    target: S2QueuedMessage[],
    kind: "steer" | "follow_up",
    rawText: string,
    actorId: string,
    mode?: S2QueueDeliveryMode,
  ): S2QueueEnqueueResult {
    if (this.closed) {
      return { ok: false, code: "QueueClosed", queueDepth: target.length };
    }
    const text = rawText.trim();
    if (text.length === 0) {
      return { ok: false, code: "MessageEmpty", queueDepth: target.length };
    }
    if (Buffer.byteLength(text, "utf8") > this.maxMessageBytes) {
      return { ok: false, code: "MessageTooLarge", queueDepth: target.length };
    }
    if (target.length >= this.maxItemsPerQueue) {
      return { ok: false, code: "QueueFull", queueDepth: target.length };
    }
    const id = `${kind === "steer" ? "steer" : "fup"}_${crypto.randomBytes(6).toString("hex")}`;
    target.push({
      id,
      kind,
      text,
      actorId,
      enqueuedAtMs: this.nowMs(),
      ...(mode ? { mode } : {}),
    });
    return { ok: true, id, queueDepth: target.length };
  }

  enqueueSteer(text: string, actorId: string, opts?: { mode?: S2QueueDeliveryMode }): S2QueueEnqueueResult {
    return this.enqueue(this.steering, "steer", text, actorId, opts?.mode);
  }

  enqueueFollowUp(text: string, actorId: string): S2QueueEnqueueResult {
    return this.enqueue(this.followUps, "follow_up", text, actorId);
  }

  drainSteering(): S2QueuedMessage[] {
    if (this.closed || this.steering.length === 0) return [];
    const effectiveMode = this.steering[0]?.mode ?? this.steeringMode;
    if (effectiveMode === "all") {
      return this.steering.splice(0, this.steering.length);
    }
    const first = this.steering.shift();
    return first ? [first] : [];
  }

  drainFollowUp(): S2QueuedMessage[] {
    if (this.closed || this.followUps.length === 0) return [];
    if (this.followUpMode === "all") {
      return this.followUps.splice(0, this.followUps.length);
    }
    const first = this.followUps.shift();
    return first ? [first] : [];
  }

  hasPendingSteering(): boolean {
    return !this.closed && this.steering.length > 0;
  }

  hasPendingFollowUp(): boolean {
    return !this.closed && this.followUps.length > 0;
  }

  isClosed(): boolean {
    return this.closed;
  }

  getDepths(): { readonly steering: number; readonly followUp: number } {
    return { steering: this.steering.length, followUp: this.followUps.length };
  }

  close(): void {
    this.closed = true;
    this.steering.length = 0;
    this.followUps.length = 0;
  }
}

export async function pullQueuedMessages(
  kind: "steer" | "follow_up",
  queue?: S2MessageQueue,
  getter?: () => Promise<readonly S2QueuedMessage[]> | readonly S2QueuedMessage[],
): Promise<readonly S2QueuedMessage[]> {
  const fromQueue = queue ? (kind === "steer" ? queue.drainSteering() : queue.drainFollowUp()) : [];
  if (fromQueue.length > 0) return fromQueue;
  if (!getter) return [];
  const pulled = await getter();
  return pulled && pulled.length > 0 ? pulled : [];
}

export function formatQueuedPreview(messages: readonly S2QueuedMessage[]): string {
  return messages
    .map((m) => m.text.replace(/\s+/g, " ").trim())
    .join(" | ")
    .slice(0, 200);
}

export async function injectQueuedMessages(params: {
  kind: "steer" | "follow_up";
  stepIndex: number;
  queue?: S2MessageQueue;
  getter?: () => Promise<readonly S2QueuedMessage[]> | readonly S2QueuedMessage[];
  history: Array<{ role: "system" | "user" | "assistant" | "toolResult"; content: string; timestampMs?: number }>;
  assistantPrelude?: string;
  nowMs: () => number;
  onDelivered?: (ev: { type: "steering_delivered" | "followup_delivered"; stepIndex: number; count: number; preview: string }) => void;
}): Promise<number> {
  const msgs = await pullQueuedMessages(params.kind, params.queue, params.getter);
  if (msgs.length === 0) return 0;
  if (params.assistantPrelude !== undefined) {
    params.history.push({ role: "assistant", content: params.assistantPrelude, timestampMs: params.nowMs() });
  }
  for (const m of msgs) {
    params.history.push({ role: "user", content: m.text, timestampMs: m.enqueuedAtMs || params.nowMs() });
  }
  params.onDelivered?.({
    type: params.kind === "steer" ? "steering_delivered" : "followup_delivered",
    stepIndex: params.stepIndex,
    count: msgs.length,
    preview: formatQueuedPreview(msgs),
  });
  return msgs.length;
}
