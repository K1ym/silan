import type {
  Api,
  AssistantMessage,
  CacheRetention,
  Context,
  ImageContent,
  Message,
  Model,
  TextContent,
  Tool,
  ToolCall,
  Usage,
} from "@earendil-works/pi-ai";
import { calculateCost } from "@earendil-works/pi-ai";
import { IdSchema, SpaceIdSchema, type UsageOrigin } from "../../../contracts/src/index.ts";
import { createPatternStreamingScrubber, type OutputRedactor } from "../../../secrets/src/index.ts";
import type { ResolvedModelPricing } from "./context-window.ts";
import { buildTranscriptPiContext } from "./model-transcript.ts";
import type { ModelTurnMessage, ModelTurnRequest, ModelTurnUsageSummary } from "./types.ts";
import type { ToolSelectionResult } from "./turn-routing.ts";

export interface NormalizedTurnBounds {
  provider: string;
  modelId: string;
  spaceId: string | null;
  taskId: string | undefined;
  runId: string | undefined;
  turnId: string | undefined;
  cacheRetention: CacheRetention;
}

/**
 * Validates and normalizes all request identifiers and numeric/cache bounds pre-flight
 * so SpendRecordSchema.parse() can never fail after a provider call has been dispatched.
 */
export function validateTurnRequestBounds(
  req: ModelTurnRequest,
  defaultCacheRetention: CacheRetention,
): NormalizedTurnBounds {
  const provider = typeof req.provider === "string" ? req.provider.trim() : "";
  if (provider.length < 1 || provider.length > 64) {
    throw new Error("InvalidProvider: provider must be a non-empty string (1..64 chars)");
  }
  const modelId = typeof req.modelId === "string" ? req.modelId.trim() : "";
  if (modelId.length < 1 || modelId.length > 128) {
    throw new Error("InvalidModelId: modelId must be a non-empty string (1..128 chars)");
  }

  let spaceId: string | null = null;
  if (req.spaceId !== undefined && req.spaceId !== null) {
    const parsedSpace = SpaceIdSchema.safeParse(req.spaceId);
    if (!parsedSpace.success) {
      throw new Error("InvalidSpaceId: spaceId must be a valid identifier (1..128 chars, no control chars)");
    }
    spaceId = parsedSpace.data;
  }

  let taskId: string | undefined;
  if (req.taskId !== undefined) {
    const parsedTask = IdSchema.safeParse(req.taskId);
    if (!parsedTask.success) {
      throw new Error("InvalidTaskId: taskId must be a valid identifier (1..128 chars, no control chars)");
    }
    taskId = parsedTask.data;
  }

  let runId: string | undefined;
  if (req.runId !== undefined) {
    const parsedRun = IdSchema.safeParse(req.runId);
    if (!parsedRun.success) {
      throw new Error("InvalidRunId: runId must be a valid identifier (1..128 chars, no control chars)");
    }
    runId = parsedRun.data;
  }

  let turnId: string | undefined;
  if (req.turnId !== undefined) {
    const parsedTurn = IdSchema.safeParse(req.turnId);
    if (!parsedTurn.success) {
      throw new Error("InvalidTurnId: turnId must be a valid identifier (1..128 chars, no control chars)");
    }
    turnId = parsedTurn.data;
  }

  const cacheRetention = req.cacheRetention ?? defaultCacheRetention;
  if (cacheRetention !== "none" && cacheRetention !== "short" && cacheRetention !== "long") {
    throw new Error("InvalidCacheRetention: cacheRetention must be 'none', 'short', or 'long'");
  }

  if (req.maxTokens !== undefined) {
    if (typeof req.maxTokens !== "number" || !Number.isSafeInteger(req.maxTokens) || req.maxTokens <= 0) {
      throw new Error("InvalidMaxTokens: maxTokens must be a positive safe integer");
    }
  }
  if (req.estimatedMinCostUsd !== undefined) {
    if (
      typeof req.estimatedMinCostUsd !== "number" ||
      !Number.isFinite(req.estimatedMinCostUsd) ||
      req.estimatedMinCostUsd < 0
    ) {
      throw new Error("InvalidEstimatedMinCostUsd: estimatedMinCostUsd must be a non-negative finite number");
    }
  }
  if (req.temperature !== undefined) {
    if (typeof req.temperature !== "number" || !Number.isFinite(req.temperature) || req.temperature < 0) {
      throw new Error("InvalidTemperature: temperature must be a non-negative finite number");
    }
  }

  return { provider, modelId, spaceId, taskId, runId, turnId, cacheRetention };
}

export function buildPiContext(params: {
  model: Model<Api>;
  promptSlots: {
    systemPrompt: string;
    staticSystemSections?: Readonly<Record<string, string>>;
    dynamicTurnContext?: string;
  };
  userText: string;
  images?: readonly ImageContent[];
  history?: readonly ModelTurnMessage[];
  toolSelection: ToolSelectionResult;
  nowMs: number;
}): Context {
  return buildTranscriptPiContext(params);
}

function toSafeNonNegInt(n: number | undefined): number {
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(n));
}

export function summarizeModelUsage(
  model: Model<Api>,
  usage: Usage | undefined,
  opts?: { readonly pricing?: ResolvedModelPricing },
): ModelTurnUsageSummary {
  const inputTokens = toSafeNonNegInt(usage?.input);
  const outputTokens = toSafeNonNegInt(usage?.output);
  const cacheReadTokens = toSafeNonNegInt(usage?.cacheRead);
  const cacheWriteTokens = toSafeNonNegInt(usage?.cacheWrite);
  const summedTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  const totalTokens = usage?.totalTokens !== undefined ? Math.max(summedTokens, toSafeNonNegInt(usage.totalTokens)) : summedTokens;
  const totalPromptTokens = inputTokens + cacheReadTokens + cacheWriteTokens;
  const cachedRatio = totalPromptTokens > 0 ? Math.min(1, Math.max(0, cacheReadTokens / totalPromptTokens)) : 0;

  const rawProviderTotal =
    typeof usage?.cost?.total === "number" && Number.isFinite(usage.cost.total) && usage.cost.total >= 0
      ? usage.cost.total
      : 0;
  const providerReportedCost = usage?.cost?.totalFromProvider === true || rawProviderTotal > 0;
  let costUsd = rawProviderTotal;
  if (costUsd === 0 && usage && (inputTokens > 0 || outputTokens > 0 || cacheReadTokens > 0 || cacheWriteTokens > 0)) {
    const computed = calculateCost(model, {
      ...usage,
      input: inputTokens,
      output: outputTokens,
      cacheRead: cacheReadTokens,
      cacheWrite: cacheWriteTokens,
      totalTokens,
      cost: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
      },
    });
    costUsd = Number.isFinite(computed.total) && computed.total >= 0 ? computed.total : 0;
  }
  const pricingMeta = opts?.pricing
    ? {
        pricingStatus: opts.pricing.status,
        costKnown: providerReportedCost || opts.pricing.status === "known",
      }
    : {};
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens,
    cachedRatio,
    costUsd: Math.max(0, costUsd),
    ...pricingMeta,
  };
}

export interface FinalTurnUsageSummary extends ModelTurnUsageSummary {
  usageOrigin: UsageOrigin;
}

const UNAVAILABLE_USAGE_SUMMARY: FinalTurnUsageSummary = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 0,
  cachedRatio: 0,
  costUsd: 0,
  usageOrigin: "unavailable",
};

/**
 * Computes the final spend usage summary and honest `usageOrigin` for either a completed turn
 * or a failed/aborted/rejected/abandoned turn:
 * - Provider-reported usage (`tokens > 0`, including `$0` free models, or `costUsd > 0`) -> `"reported"`.
 * - Failed/aborted turn with partial reported input + estimated streamed output, OR no reported usage
 *   with observed provider activity and non-zero estimatable tokens -> `"estimated"`.
 * - Completed turn with all-0 usage, OR failed/rejected turn with zero provider activity or
 *   all-0 unestimatable tokens -> `"unavailable"` (never returns `null` and never misreports unknown as verified `$0`).
 */
export function computeFinalTurnUsageSummary(params: {
  model: Model<Api>;
  msg: AssistantMessage | undefined;
  allowActivityFallback: boolean;
  sawProviderActivity: boolean;
  emittedOutputChars: number;
  estInputTokens: number;
  pricing?: ResolvedModelPricing;
}): FinalTurnUsageSummary {
  const { model, msg, allowActivityFallback, sawProviderActivity, emittedOutputChars, estInputTokens, pricing } = params;
  const usageOpts = pricing ? { pricing } : undefined;
  let usageSummary = summarizeModelUsage(model, msg?.usage, usageOpts);
  const parts = msg ? extractAssistantMessageParts(msg) : null;
  const msgOutputChars = parts ? parts.text.length + parts.thinking.length : 0;
  const observedOutputChars = Math.max(emittedOutputChars, msgOutputChars);
  const hasToolCalls = (parts?.toolCalls.length ?? 0) > 0;
  const hadActivity = sawProviderActivity || observedOutputChars > 0 || hasToolCalls || Boolean(msg?.responseId);

  const hasReportedUsage =
    usageSummary.costUsd > 0 ||
    usageSummary.inputTokens > 0 ||
    usageSummary.outputTokens > 0 ||
    usageSummary.cacheReadTokens > 0 ||
    usageSummary.cacheWriteTokens > 0;

  const unavailableWithPricing = (): FinalTurnUsageSummary => ({
    ...UNAVAILABLE_USAGE_SUMMARY,
    ...(pricing ? { pricingStatus: pricing.status, costKnown: false } : {}),
  });

  if (allowActivityFallback) {
    if (!hasReportedUsage) {
      if (!hadActivity) return unavailableWithPricing();
      const estOut = observedOutputChars > 0 ? Math.max(1, Math.ceil(observedOutputChars / 4)) : 0;
      const input = Math.max(0, Math.ceil(estInputTokens));
      if (input === 0 && estOut === 0) return unavailableWithPricing();
      usageSummary = summarizeModelUsage(
        model,
        {
          input,
          output: estOut,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: input + estOut,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        usageOpts,
      );
      return { ...usageSummary, usageOrigin: "estimated" };
    }
    if (usageSummary.outputTokens === 0 && observedOutputChars > 0) {
      const estOut = Math.max(1, Math.ceil(observedOutputChars / 4));
      const recomputed = summarizeModelUsage(
        model,
        {
          input: usageSummary.inputTokens,
          output: estOut,
          cacheRead: usageSummary.cacheReadTokens,
          cacheWrite: usageSummary.cacheWriteTokens,
          totalTokens:
            usageSummary.inputTokens + estOut + usageSummary.cacheReadTokens + usageSummary.cacheWriteTokens,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        usageOpts,
      );
      return {
        ...recomputed,
        costUsd: Math.max(usageSummary.costUsd, recomputed.costUsd),
        usageOrigin: "estimated",
      };
    }
    return { ...usageSummary, usageOrigin: "reported" };
  }

  return {
    ...usageSummary,
    usageOrigin: hasReportedUsage ? "reported" : "unavailable",
  };
}

export function linkAbortSignal(external?: AbortSignal): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  if (!external) {
    return { controller, cleanup: () => {} };
  }
  const onAbort = () => {
    if (!controller.signal.aborted) {
      controller.abort(external.reason ?? new Error("RequestAborted"));
    }
  };
  if (external.aborted) {
    onAbort();
    return { controller, cleanup: () => {} };
  }
  external.addEventListener("abort", onAbort, { once: true });
  return {
    controller,
    cleanup: () => external.removeEventListener("abort", onAbort),
  };
}

export function extractAssistantMessageParts(msg: AssistantMessage): {
  text: string;
  thinking: string;
  toolCalls: ToolCall[];
} {
  const textParts: string[] = [];
  const thinkingParts: string[] = [];
  const toolCalls: ToolCall[] = [];
  for (const block of msg.content) {
    if (block.type === "text") textParts.push(block.text);
    else if (block.type === "thinking") thinkingParts.push(block.thinking);
    else if (block.type === "toolCall") toolCalls.push(block);
  }
  return {
    text: textParts.join(""),
    thinking: thinkingParts.join(""),
    toolCalls,
  };
}

export function createStreamingChunkRedactor(
  redactor?: OutputRedactor,
  opts?: { scrubUnregisteredPatterns?: boolean; outboundRedactor?: OutputRedactor },
): {
  push(chunk: string): string;
  flush(): string;
} {
  let buf = "";
  let outBuf = "";
  const outboundRedactor = opts?.outboundRedactor;
  const patternScrubber = opts?.scrubUnregisteredPatterns ? createPatternStreamingScrubber() : null;
  const pushOutbound = (chunk: string): string => {
    if (!chunk) return "";
    if (!outboundRedactor || outboundRedactor.size() === 0) return chunk;
    outBuf += chunk;
    const step = outboundRedactor.redactSafeStreamingPrefix(outBuf, { anonymous: true });
    outBuf = step.remainder;
    return step.emitted;
  };
  return {
    push(chunk: string): string {
      if (!chunk) return "";
      let mid = chunk;
      if (redactor && redactor.size() > 0) {
        buf += chunk;
        const step = redactor.redactSafeStreamingPrefix(buf);
        buf = step.remainder;
        mid = step.emitted;
      }
      if (!mid) return "";
      const afterOut = pushOutbound(mid);
      if (!afterOut) return "";
      return patternScrubber ? patternScrubber.push(afterOut) : afterOut;
    },
    flush(): string {
      let mid = "";
      if (buf) {
        mid = redactor ? redactor.redactText(buf) : buf;
        buf = "";
      }
      let afterOut = mid ? pushOutbound(mid) : "";
      if (outBuf) {
        afterOut += outboundRedactor ? outboundRedactor.redactText(outBuf, { anonymous: true }) : outBuf;
        outBuf = "";
      }
      if (patternScrubber) {
        const p1 = afterOut ? patternScrubber.push(afterOut) : "";
        return `${p1}${patternScrubber.flush()}`;
      }
      return afterOut;
    },
  };
}
