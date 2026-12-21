import crypto from "node:crypto";
import type { ImageContent, TextContent, ToolCall } from "@earendil-works/pi-ai";
import type { S2PromptBundle } from "../../../contracts/src/index.ts";
import type {
  S2HistoryMessage,
  S2LifecycleEvent,
  S2ToolBackend,
  S2ToolDescriptor,
} from "../../../cognition/src/index.ts";
import type { CapToken, Microkernel, Right } from "../../../kernel/src/index.ts";
import type { OutputRedactor } from "../../../secrets/src/index.ts";
import {
  createStreamingChunkRedactor,
  type ModelTurnMessage,
  type TurnToolDefinition,
} from "../model/index.ts";
import {
  emitRedactedExecutorEvent,
  redactExecutorText,
  type ExecutorEvent,
  type ExecutorStepRequest,
} from "./types.ts";

/** Normalizes upstream provider toolCall IDs to safe 1..128 non-control chars so `IdSchema` never throws. */
export function normalizeToolCallId(rawId: unknown, stepIndex: number, idx: number): string {
  const fallback = `tc_${stepIndex}_${idx}`;
  if (typeof rawId !== "string") return fallback;
  const cleaned = rawId.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (cleaned.length === 0) return fallback;
  if (cleaned.length <= 128) return cleaned;
  const suffix = `_${stepIndex}_${idx}`;
  let maxPrefix = Math.max(0, 128 - suffix.length);
  if (maxPrefix > 0) {
    const lastCode = cleaned.charCodeAt(maxPrefix - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) maxPrefix -= 1;
  }
  const prefix = cleaned.slice(0, maxPrefix);
  return prefix.length > 0 ? `${prefix}${suffix}` : fallback;
}

export function defaultS2Cap(kernel: Microkernel, req: ExecutorStepRequest, allowFileWrite: boolean): CapToken {
  const bootNow = kernel.clock.bootNowMs();
  const rights: Right[] = (req.capCeiling.allowedRights as Right[]).filter(
    (r) => r === "ReadPlain" || r === "Propose" || (r === "Commit" && req.spaceId !== null),
  );
  if (!rights.includes("ReadPlain")) rights.push("ReadPlain");
  const target = req.spaceId ? `space:${req.spaceId}` : `compartment:${req.compartmentId}`;
  return {
    id: `cap_s2_${crypto.randomUUID().slice(0, 12)}`,
    issuer: "s2-executor",
    subject: req.botId ?? "brain",
    compartment: req.compartmentId,
    allowedActions: rights.flatMap((right) => [
      { right, target, purpose: "*", worldScope: "real" as const },
      ...(right === "Commit" && allowFileWrite && req.spaceId !== null
        ? [{ right, target: "*", purpose: "file_write", worldScope: "real" as const }]
        : []),
    ]),
    issuedEpoch: kernel.getAuthorityEpoch(),
    execExpiresBootMs: bootNow + 10 * 60_000,
    kekExpiresBootMs: bootNow + 10 * 60_000,
    worldScope: "real",
    maxDisclosureBits: 0,
  };
}

export function createNoopReadOnlyBackend(): S2ToolBackend {
  const fail = (name: string): Promise<never> =>
    Promise.reject(new Error(`S2BackendNotConfigured: '${name}' requires a daemon Space backend`));
  return {
    docCatalog: () => fail("doc_catalog"),
    docReadWindow: () => fail("doc_read_window"),
    docSearch: () => fail("doc_search"),
    sandboxCompute: () => fail("sandbox_compute"),
    notePatchBlocks: () => fail("note_patch_blocks"),
    filesPatchBatch: () => fail("files_patch_batch"),
    verifyRecipe: () => fail("verify_recipe"),
    requestConfirmation: () => fail("request_confirmation"),
  };
}

export function toTurnToolDefs(
  tools: readonly S2ToolDescriptor[],
  promptBundle?: S2PromptBundle,
): TurnToolDefinition[] {
  return tools.map((t) => ({
    name: t.name,
    description: promptBundle?.toolPrompts[t.name]?.description?.trim() || t.description,
    parameters: t.parameters,
    tier: t.tier,
    priority: t.priority,
    requiresFileWrite: t.requiresFileWrite,
  }));
}

export function modelHistoryToS2(history: readonly ModelTurnMessage[] | undefined): S2HistoryMessage[] {
  if (!history || history.length === 0) return [];
  const out: S2HistoryMessage[] = [];
  for (const m of history) {
    if (m.role === "system") {
      out.push({
        role: "system",
        content: m.content,
        ...(m.sections ? { sections: { ...m.sections } } : {}),
        ...(m.toolsRemoved ? { toolsRemoved: [...m.toolsRemoved] } : {}),
        timestampMs: m.timestampMs,
      });
      continue;
    }
    const text =
      typeof m.content === "string"
        ? m.content
        : m.content
            .filter((b): b is TextContent => b.type === "text")
            .map((b) => b.text)
            .join("");
    if (m.role === "toolResult") {
      out.push({
        role: "toolResult",
        content: text,
        toolCallId: m.toolCallId,
        toolName: m.toolName,
        isError: m.isError,
        timestampMs: m.timestampMs,
      });
    } else if (m.role === "assistant") {
      out.push({
        role: "assistant",
        content: text,
        toolCalls: m.toolCalls?.map((tc) => ({
          id: tc.id,
          name: tc.name,
          arguments: tc.arguments,
        })),
        timestampMs: m.timestampMs,
      });
    } else {
      out.push({ role: "user", content: text, timestampMs: m.timestampMs });
    }
  }
  return out;
}

export function redactUnknownForHistory(value: unknown, redactor: OutputRedactor | undefined): unknown {
  if (typeof value === "string") return redactExecutorText(value, redactor);
  if (Array.isArray(value)) return value.map((v) => redactUnknownForHistory(v, redactor));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactUnknownForHistory(v, redactor);
    }
    return out;
  }
  return value;
}

export function s2HistoryToModel(
  s2History: readonly S2HistoryMessage[],
  initialUserIndex: number,
  images: readonly ImageContent[] | undefined,
  redactor: OutputRedactor | undefined,
  extraTrailingToolsRemoved?: ReadonlyArray<{ name: string }>,
  promptBundle?: S2PromptBundle,
): ModelTurnMessage[] {
  const mapped: ModelTurnMessage[] = s2History.map((m, idx) => {
    if (m.role === "system") {
      return {
        role: "system",
        content: m.content,
        ...(m.sections ? { sections: { ...m.sections } } : {}),
        ...(m.toolsAdded && m.toolsAdded.length > 0 ? { toolsAdded: toTurnToolDefs(m.toolsAdded, promptBundle) } : {}),
        ...(m.toolsRemoved && m.toolsRemoved.length > 0 ? { toolsRemoved: [...m.toolsRemoved] } : {}),
        timestampMs: m.timestampMs,
      };
    }
    if (m.role === "toolResult") {
      return {
        role: "toolResult",
        toolCallId: m.toolCallId ?? `tc_${idx}`,
        toolName: m.toolName ?? "tool",
        content: redactExecutorText(m.content, redactor),
        isError: m.isError,
        timestampMs: m.timestampMs,
      };
    }
    if (m.role === "assistant") {
      const toolCalls: ToolCall[] | undefined = m.toolCalls?.map((tc) => ({
        type: "toolCall",
        id: tc.id,
        name: tc.name,
        arguments: redactUnknownForHistory(tc.arguments, redactor) as ToolCall["arguments"],
      }));
      return {
        role: "assistant",
        content: redactExecutorText(m.content, redactor),
        ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
        timestampMs: m.timestampMs,
      };
    }
    if (idx === initialUserIndex && images && images.length > 0) {
      return {
        role: "user",
        content: [{ type: "text", text: m.content }, ...images],
        timestampMs: m.timestampMs,
      };
    }
    return { role: "user", content: m.content, timestampMs: m.timestampMs };
  });

  if (extraTrailingToolsRemoved && extraTrailingToolsRemoved.length > 0) {
    mapped.push({
      role: "system",
      content: "",
      toolsRemoved: [...extraTrailingToolsRemoved],
    });
  }
  return mapped;
}

/**
 * Stateful real-time lifecycle forwarder that wraps per-`(callId, stream)` `tool_update` deltas in
 * `createStreamingChunkRedactor(..., { scrubUnregisteredPatterns: true })` and flushes before `tool_end`
 * so secrets split across consecutive progress chunks can never leak.
 */
export function createS2LifecycleForwarder(
  onEvent: ((ev: ExecutorEvent) => void) | undefined,
  redactor: OutputRedactor | undefined,
): (ev: S2LifecycleEvent) => void {
  const streamRedactors = new Map<
    string,
    { callId: string; toolName: string; stream: "stdout" | "stderr" | "progress"; redactor: ReturnType<typeof createStreamingChunkRedactor> }
  >();

  return (ev: S2LifecycleEvent) => {
    if (!onEvent) return;
    if (ev.type === "tool_start") {
      emitRedactedExecutorEvent(onEvent, redactor, {
        type: "tool_start",
        toolName: ev.toolName,
        callId: ev.callId,
        stepIndex: ev.stepIndex,
      });
    } else if (ev.type === "tool_update") {
      const key = `${ev.callId}:${ev.stream}`;
      let entry = streamRedactors.get(key);
      if (!entry) {
        entry = {
          callId: ev.callId,
          toolName: ev.toolName,
          stream: ev.stream,
          redactor: createStreamingChunkRedactor(redactor, { scrubUnregisteredPatterns: true }),
        };
        streamRedactors.set(key, entry);
      }
      const safeDelta = entry.redactor.push(ev.delta);
      if (safeDelta) {
        emitRedactedExecutorEvent(onEvent, redactor, {
          type: "tool_update",
          toolName: ev.toolName,
          callId: ev.callId,
          stream: ev.stream,
          delta: safeDelta,
        });
      }
    } else if (ev.type === "tool_end") {
      for (const [key, entry] of [...streamRedactors.entries()]) {
        if (entry.callId !== ev.callId) continue;
        const tail = entry.redactor.flush();
        streamRedactors.delete(key);
        if (tail) {
          emitRedactedExecutorEvent(onEvent, redactor, {
            type: "tool_update",
            toolName: entry.toolName,
            callId: entry.callId,
            stream: entry.stream,
            delta: tail,
          });
        }
      }
      emitRedactedExecutorEvent(onEvent, redactor, {
        type: "tool_end",
        toolName: ev.toolName,
        callId: ev.callId,
        status: ev.status,
        durationMs: ev.durationMs,
        outputSha256: ev.outputSha256,
      });
    }
  };
}
