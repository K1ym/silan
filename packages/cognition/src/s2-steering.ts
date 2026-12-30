import crypto from "node:crypto";
import { DEFAULT_S2_PROMPT_FRAGMENTS } from "./s2-prompt.ts";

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

export interface S2DeliveredQueuedMessage {
  readonly id: string;
  readonly kind: "steer" | "follow_up";
  readonly text: string;
  readonly actorId: string;
  readonly enqueuedAtMs: number;
  readonly deliveredAtMs: number;
  readonly stepIndex: number;
}

export interface DeliveredUserPromptInput {
  readonly id: string;
  readonly kind: "steer" | "follow_up";
  readonly text: string;
  readonly actorId?: string;
}

export interface ComposedDeliveredUserMessage {
  readonly id: string;
  readonly kind: "steer" | "follow_up";
  readonly text: string;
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
  onDeliveredMessages?: (messages: readonly S2DeliveredQueuedMessage[]) => void;
}): Promise<number> {
  const msgs = await pullQueuedMessages(params.kind, params.queue, params.getter);
  if (msgs.length === 0) return 0;
  if (params.assistantPrelude !== undefined) {
    params.history.push({ role: "assistant", content: params.assistantPrelude, timestampMs: params.nowMs() });
  }
  const delivered: S2DeliveredQueuedMessage[] = [];
  for (const m of msgs) {
    const deliveredAtMs = params.nowMs();
    params.history.push({ role: "user", content: m.text, timestampMs: m.enqueuedAtMs || deliveredAtMs });
    delivered.push({
      id: m.id,
      kind: params.kind,
      text: m.text,
      actorId: m.actorId,
      enqueuedAtMs: m.enqueuedAtMs,
      deliveredAtMs,
      stepIndex: params.stepIndex,
    });
  }
  params.onDeliveredMessages?.(delivered);
  params.onDelivered?.({
    type: params.kind === "steer" ? "steering_delivered" : "followup_delivered",
    stepIndex: params.stepIndex,
    count: msgs.length,
    preview: formatQueuedPreview(msgs),
  });
  return msgs.length;
}

/**
 * Pure Ring-1.5 helper combining a turn's initial user prompt with actually-delivered
 * `/steer` and `/follow-up` queue messages in chronological delivery order.
 *
 * Never infers human utterances from mixed `role: "user"` history entries; enforces optional
 * owner `expectedActorId`, per-message `id` deduplication (idempotent), and caller-supplied
 * redaction/scrubbing (`transformText`). Returns `initialPrompt` unchanged when none apply.
 */
export function composeTurnUserPromptWithDelivered(params: {
  readonly initialPrompt: string;
  readonly deliveredMessages?: readonly DeliveredUserPromptInput[];
  readonly expectedActorId?: string;
  readonly transformText?: (text: string) => string;
}): {
  readonly userPrompt: string;
  readonly deliveredMessages: readonly ComposedDeliveredUserMessage[];
} {
  const rawList = params.deliveredMessages;
  if (!rawList || rawList.length === 0) {
    return { userPrompt: params.initialPrompt, deliveredMessages: [] };
  }

  const seenIds = new Set<string>();
  const normalized: ComposedDeliveredUserMessage[] = [];
  for (const msg of rawList) {
    if (params.expectedActorId !== undefined && msg.actorId !== params.expectedActorId) {
      continue;
    }
    if (msg.id.length > 0) {
      if (seenIds.has(msg.id)) continue;
      seenIds.add(msg.id);
    }
    const transformed = (params.transformText ? params.transformText(msg.text) : msg.text).trim();
    if (transformed.length === 0) continue;
    normalized.push({
      id: msg.id,
      kind: msg.kind,
      text: transformed,
    });
  }

  if (normalized.length === 0) {
    return { userPrompt: params.initialPrompt, deliveredMessages: [] };
  }

  const parts: string[] = [];
  const base = params.initialPrompt.trimEnd();
  if (base.length > 0) parts.push(base);
  for (const msg of normalized) {
    const label = DEFAULT_S2_PROMPT_FRAGMENTS.turnUpdates[msg.kind];
    parts.push(`${label}\n${msg.text}`);
  }
  return {
    userPrompt: parts.join("\n\n"),
    deliveredMessages: normalized,
  };
}

const DEFAULT_ACTIVE_WORK_GOAL_MAX_CHARS = 1000;

function collapseGoalWhitespace(text: string): string {
  return text.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
}

function truncateGoalUtf16Safe(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  if (maxChars === 1) return "…";
  let end = maxChars - 1;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1;
  return `${text.slice(0, Math.max(0, end)).trimEnd()}…`;
}

/**
 * Builds a bounded `activeWorkStore.currentGoal` summary (`<= maxChars`, default 1000) when
 * mid-turn `/steer` or `/follow-up` messages were delivered.
 *
 * Leads with the newest delivered intervention(s) plus an explicit reminder to check turn history
 * instead of putting a potentially long/superseded initial prompt first (avoiding prefix slicing
 * that leaves only an outdated decision, without using keyword heuristics).
 */
export function buildActiveWorkGoalWithDelivered(params: {
  readonly initialPrompt: string;
  readonly deliveredMessages?: readonly ComposedDeliveredUserMessage[];
  readonly maxChars?: number;
}): string {
  const delivered = params.deliveredMessages;
  if (!delivered || delivered.length === 0) return params.initialPrompt;
  const maxChars = Math.max(64, Math.floor(params.maxChars ?? DEFAULT_ACTIVE_WORK_GOAL_MAX_CHARS));

  const labels = DEFAULT_S2_PROMPT_FRAGMENTS.turnUpdates;
  const prefix = `${labels.historyHint} `;
  const parts: string[] = [];
  let used = prefix.length;
  for (let i = delivered.length - 1; i >= 0; i -= 1) {
    const msg = delivered[i]!;
    const tag = `${labels[msg.kind]} `;
    const entry = `${tag}${collapseGoalWhitespace(msg.text)}`;
    const sep = parts.length > 0 ? " | " : "";
    if (used + sep.length + entry.length <= maxChars) {
      parts.push(entry);
      used += sep.length + entry.length;
    } else {
      const remaining = maxChars - used - sep.length;
      if ((parts.length === 0 && remaining > 1) || remaining > tag.length + 8) {
        parts.push(truncateGoalUtf16Safe(entry, remaining));
      }
      break;
    }
  }
  return truncateGoalUtf16Safe(`${prefix}${parts.join(" | ")}`, maxChars);
}
