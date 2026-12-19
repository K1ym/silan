import crypto from "node:crypto";
import type { OutputRedactor, PreSendSecretScanner } from "../../../secrets/src/index.ts";
import type { ModelPort } from "../model/index.ts";
import {
  assertOutboundPromptClean,
  emitRedactedExecutorEvent,
  parseStructuredPayload,
  redactExecutorText,
  sha256Text,
  type ExecutorCapabilities,
  type ExecutorPort,
  type ExecutorStepRequest,
  type ExecutorStepResult,
  type ExecutorToolTranscript,
} from "./types.ts";

export interface ModelExecutorAdapterOptions {
  modelPort: ModelPort;
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
  nowMs?: () => number;
}

/**
 * Built-in default ExecutorPort over @earendil-works/pi-ai (`ModelPort`).
 * Streams redacted delta/thinking/tool/usage events and reports exact token + cache + USD accounting.
 */
export class ModelExecutorAdapter implements ExecutorPort {
  readonly capabilities: ExecutorCapabilities = {
    harness: "model",
    supportsStreaming: true,
    supportsResume: false,
    supportsToolCalls: true,
    supportsStructuredOutput: true,
    requiresExternalBinary: false,
  };

  private readonly modelPort: ModelPort;
  private readonly redactor?: OutputRedactor;
  private readonly scanner?: PreSendSecretScanner;
  private readonly nowMs: () => number;

  constructor(opts: ModelExecutorAdapterOptions) {
    this.modelPort = opts.modelPort;
    this.redactor = opts.redactor;
    this.scanner = opts.scanner;
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  async isAvailable(): Promise<{ available: boolean; reason?: string }> {
    return { available: true };
  }

  async executeStep(req: ExecutorStepRequest): Promise<ExecutorStepResult> {
    assertOutboundPromptClean(this.scanner, req);
    if (req.signal.aborted) {
      throw new Error("ExecutorAborted: signal already aborted before model dispatch");
    }

    const startMs = this.nowMs();
    emitRedactedExecutorEvent(req.onEvent, this.redactor, { type: "status", state: "thinking" });

    const userText = req.outputSchema
      ? `${req.prompt}\n\nRespond with a valid JSON object matching this schema:\n${JSON.stringify(req.outputSchema)}`
      : req.prompt;

    const handle = this.modelPort.streamTurn({
      provider: req.provider,
      modelId: req.modelId,
      spaceId: req.spaceId,
      taskId: `collab:${req.runId}`,
      staticSystemPrefix: req.staticSystemPrefix,
      dynamicContext: req.dynamicContext,
      userText,
      explicitWeight: "heavyweight",
      maxTokens: req.maxTokens,
      apiKey: req.apiKey,
      signal: req.signal,
    });

    const toolTranscripts: ExecutorToolTranscript[] = [];
    for await (const ev of handle.events) {
      if (ev.type === "text_delta") {
        emitRedactedExecutorEvent(req.onEvent, this.redactor, { type: "delta", text: ev.delta });
      } else if (ev.type === "thinking_delta") {
        emitRedactedExecutorEvent(req.onEvent, this.redactor, { type: "thinking", text: ev.delta });
      } else if (ev.type === "tool_call") {
        const callId = `tc_${crypto.randomUUID().slice(0, 12)}`;
        const serialized = redactExecutorText(JSON.stringify(ev.toolCall), this.redactor);
        const outputSha256 = sha256Text(serialized);
        emitRedactedExecutorEvent(req.onEvent, this.redactor, {
          type: "tool_start",
          toolName: ev.toolCall.name,
          callId,
        });
        emitRedactedExecutorEvent(req.onEvent, this.redactor, {
          type: "tool_end",
          toolName: ev.toolCall.name,
          callId,
          status: "ok",
          outputSha256,
        });
        toolTranscripts.push({
          toolName: ev.toolCall.name,
          status: "ok",
          outputSha256,
          excerpt: serialized.slice(0, 400),
        });
      } else if (ev.type === "error") {
        emitRedactedExecutorEvent(req.onEvent, this.redactor, {
          type: "status",
          state: "error",
          detail: ev.errorMessage,
        });
      }
    }

    const turn = await handle.result();
    const safeText = redactExecutorText(turn.text, this.redactor);
    const structuredPayload = parseStructuredPayload(safeText);
    const durationMs = Math.max(0, this.nowMs() - startMs);

    emitRedactedExecutorEvent(req.onEvent, this.redactor, {
      type: "usage",
      inputTokens: turn.usage.inputTokens,
      outputTokens: turn.usage.outputTokens,
      costUsd: turn.usage.costUsd,
    });
    emitRedactedExecutorEvent(req.onEvent, this.redactor, { type: "status", state: "done" });

    return {
      text: safeText,
      ...(structuredPayload ? { structuredPayload } : {}),
      toolTranscripts,
      usage: {
        inputTokens: turn.usage.inputTokens,
        outputTokens: turn.usage.outputTokens,
        cacheReadTokens: turn.usage.cacheReadTokens,
        cacheWriteTokens: turn.usage.cacheWriteTokens,
        costUsd: turn.usage.costUsd,
        durationMs,
      },
      harness: "model",
      provider: req.provider,
      modelId: req.modelId,
    };
  }
}
