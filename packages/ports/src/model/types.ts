import type {
  AssistantMessage,
  CacheRetention,
  ImageContent,
  Models,
  TextContent,
  ToolCall,
} from "@earendil-works/pi-ai";
import type {
  ModelMetadataOverride,
  SpendBudgetConfigInput,
  SpendRecord,
  ThinkingEffort,
  TurnWeight,
  UsageOrigin,
} from "../../../contracts/src/index.ts";
import type { OutputRedactor } from "../../../secrets/src/index.ts";
import type { OpenAiCompatibleConfig } from "./openai-compatible.ts";
import type { ModelPricingStatus, ResolvedContextWindow } from "./context-window.ts";
import type { ModelProfileCalibrator } from "./profile-calibration.ts";
import type { SpendPersistenceStore } from "./spend-tracker.ts";
import type { ToolSelectionResult, TurnToolDefinition } from "./turn-routing.ts";

export interface ModelTurnMessageProvenance {
  producerBotId?: string | null;
  producerCompartmentId?: string | null;
  contributingBotIds?: readonly string[];
  contributingCompartmentIds?: readonly string[];
  isCurrentTurn?: boolean;
}

export type ModelTurnMessage = (
  | {
      role: "system";
      content: string;
      sections?: Record<string, string | null>;
      toolsAdded?: readonly TurnToolDefinition[];
      toolsRemoved?: ReadonlyArray<{ name: string }>;
      timestampMs?: number;
    }
  | {
      role: "user";
      content: string | Array<TextContent | ImageContent>;
      timestampMs?: number;
    }
  | {
      role: "assistant";
      content: string | Array<TextContent | ImageContent>;
      thinking?: string;
      thinkingSignature?: string;
      toolCalls?: readonly ToolCall[];
      timestampMs?: number;
    }
  | {
      role: "toolResult";
      toolCallId: string;
      toolName: string;
      content: string | Array<TextContent | ImageContent>;
      isError?: boolean;
      timestampMs?: number;
    }
) &
  ModelTurnMessageProvenance;

export type ModelTranscriptMessage = ModelTurnMessage;

export interface ModelTurnRequest {
  provider: string;
  modelId: string;
  spaceId?: string | null;
  taskId?: string;
  runId?: string;
  turnId?: string;
  /** Static system prompt prefix — strictly forbidden to include minute/second timestamps. */
  staticSystemPrefix: string;
  /** Optional named, ordered cache-preserving system sections (replaces flat `staticSystemPrefix` in leading `SystemMessage`). */
  staticSystemSections?: Readonly<Record<string, string>>;
  /** Dynamic per-turn context (e.g. SituationFrame); injected outside static prefix to preserve prompt cache. */
  dynamicContext?: string;
  userText: string;
  images?: readonly ImageContent[];
  history?: readonly ModelTurnMessage[];
  tools?: readonly TurnToolDefinition[];
  explicitWeight?: TurnWeight;
  maxLightweightToolTokens?: number;
  thinkingEffort?: ThinkingEffort;
  temperature?: number;
  maxTokens?: number;
  cacheRetention?: CacheRetention;
  sessionId?: string;
  apiKey?: string;
  estimatedMinCostUsd?: number;
  /** Optional explicit per-turn USD ceiling (enforces hard cap and unpriced-model gate when finite positive). */
  maxCostUsd?: number | null;
  /** Optional hook invoked strictly after local pre-flight & budget reserve pass, right before calling `models.streamSimple`. */
  onBeforeProviderDispatch?: () => void;
  /** Optional observer invoked synchronously when `ModelPort.recordTurnSpendOnce` persists spend (success, error, or abort). */
  onSpendSettled?: (record: SpendRecord) => void;
  signal?: AbortSignal;
}

export type ModelStreamEvent =
  | { type: "text_delta"; delta: string }
  | { type: "thinking_delta"; delta: string }
  | { type: "tool_call"; toolCall: ToolCall }
  | { type: "done"; result: ModelTurnResult }
  | { type: "error"; errorMessage: string };

export interface ModelTurnUsageSummary {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  cachedRatio: number;
  costUsd: number;
  usageOrigin?: UsageOrigin;
  /** Pricing resolution status for this turn ("known" vs "unknown"); unknown $0 MUST NOT be treated as verified free. */
  pricingStatus?: ModelPricingStatus;
  /** True when costUsd came from provider-billed cost or verified/configured pricing (including verified free $0). */
  costKnown?: boolean;
}

export interface ModelTerminalAssistantMeta {
  readonly stopReason: AssistantMessage["stopReason"];
  readonly errorMessage?: string;
  readonly provider: string;
  readonly api?: string;
  readonly modelId: string;
  readonly usage: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
    readonly totalTokens: number;
  };
  readonly retryAfterMs?: number;
}

/**
 * Typed model execution failure preserving `pi-ai`-compatible terminal assistant metadata & `Retry-After` hints
 * so Ring-1.5 S2 recovery can classify transient retries vs context overflow vs fail-closed fatal errors (`Wave S2-W2`).
 */
export class ModelTurnFailedError extends Error {
  readonly terminalAssistantMeta: ModelTerminalAssistantMeta;
  readonly retryAfterMs?: number;
  readonly status?: number;
  readonly isSpendError: boolean;

  constructor(
    message: string,
    meta: ModelTerminalAssistantMeta,
    opts?: { readonly retryAfterMs?: number; readonly status?: number; readonly isSpendError?: boolean; readonly cause?: unknown },
  ) {
    super(message, opts?.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "ModelTurnFailedError";
    this.terminalAssistantMeta = meta;
    this.retryAfterMs = opts?.retryAfterMs ?? meta.retryAfterMs;
    this.status = opts?.status;
    this.isSpendError = Boolean(opts?.isSpendError);
  }
}

export interface ModelProviderRateLimitEvent {
  readonly provider: string;
  readonly modelId: string;
  readonly status: number;
  readonly retryAfterMs?: number;
  readonly atMs: number;
}

export function extractRetryAfterMs(errOrMsg: unknown): number | undefined {
  if (errOrMsg && typeof errOrMsg === "object") {
    const obj = errOrMsg as Record<string, unknown>;
    if (typeof obj.retryAfterMs === "number" && Number.isFinite(obj.retryAfterMs) && obj.retryAfterMs >= 0) {
      return Math.floor(obj.retryAfterMs);
    }
    if (typeof obj.retryAfter === "string" || typeof obj.retryAfter === "number") {
      const secs = Number(obj.retryAfter);
      if (Number.isFinite(secs) && secs >= 0) return Math.floor(secs * 1000);
      const parsedDate = Date.parse(String(obj.retryAfter));
      if (Number.isFinite(parsedDate)) return Math.max(0, parsedDate - Date.now());
    }
    const headers = obj.headers as Record<string, unknown> | { get?: (k: string) => string | null } | undefined;
    const readHeader = (name: string): unknown => {
      if (!headers) return undefined;
      if (typeof (headers as { get?: unknown }).get === "function") {
        return (headers as { get: (k: string) => string | null }).get(name) ?? undefined;
      }
      const rec = headers as Record<string, unknown>;
      for (const [k, v] of Object.entries(rec)) {
        if (k.toLowerCase() === name) return v;
      }
      return undefined;
    };
    const rawMsHeader = readHeader("retry-after-ms");
    if (typeof rawMsHeader === "string" || typeof rawMsHeader === "number") {
      const ms = Number(rawMsHeader);
      if (Number.isFinite(ms) && ms >= 0) return Math.floor(ms);
    }
    const rawHeader = readHeader("retry-after");
    if (typeof rawHeader === "string" || typeof rawHeader === "number") {
      const secs = Number(rawHeader);
      if (Number.isFinite(secs) && secs >= 0) return Math.floor(secs * 1000);
      const parsedDate = Date.parse(String(rawHeader));
      if (Number.isFinite(parsedDate)) return Math.max(0, parsedDate - Date.now());
    }
  }
  const text = errOrMsg instanceof Error ? errOrMsg.message : typeof errOrMsg === "string" ? errOrMsg : "";
  if (!text) return undefined;
  const msMatch = /\bretry[\s_-]*(?:after|in)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*ms\b/i.exec(text);
  if (msMatch?.[1]) return Math.max(0, Math.floor(Number(msMatch[1])));
  const secMatch = /\bretry[\s_-]*(?:after|in)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds?)?\b/i.exec(text);
  if (secMatch?.[1]) return Math.max(0, Math.floor(Number(secMatch[1]) * 1000));
  return undefined;
}

export function buildTerminalAssistantMeta(params: {
  msg?: Partial<AssistantMessage> | null;
  provider: string;
  modelId: string;
  stopReason?: AssistantMessage["stopReason"];
  errorMessage?: string;
  retryAfterMs?: number;
}): ModelTerminalAssistantMeta {
  const usage = params.msg?.usage;
  return {
    stopReason: params.stopReason ?? params.msg?.stopReason ?? "error",
    ...(params.errorMessage ? { errorMessage: params.errorMessage } : {}),
    provider: params.provider,
    ...(params.msg?.api ? { api: params.msg.api } : {}),
    modelId: params.modelId,
    usage: {
      input: Number(usage?.input ?? 0),
      output: Number(usage?.output ?? 0),
      cacheRead: Number(usage?.cacheRead ?? 0),
      cacheWrite: Number(usage?.cacheWrite ?? 0),
      totalTokens: Number(usage?.totalTokens ?? 0),
    },
    ...(params.retryAfterMs !== undefined ? { retryAfterMs: params.retryAfterMs } : {}),
  };
}

export function makeModelTurnFailedError(params: {
  message: string;
  msg?: Partial<AssistantMessage> | null;
  provider: string;
  modelId: string;
  stopReason?: AssistantMessage["stopReason"];
  rawRetrySource?: unknown;
  status?: number;
  isSpendError?: boolean;
  cause?: unknown;
}): ModelTurnFailedError {
  const retryAfterMs = params.isSpendError ? undefined : extractRetryAfterMs(params.rawRetrySource);
  const meta = buildTerminalAssistantMeta({
    msg: params.msg,
    provider: params.provider,
    modelId: params.modelId,
    stopReason: params.stopReason,
    errorMessage: params.message,
    retryAfterMs,
  });
  const causeStatus =
    params.status !== undefined && Number.isInteger(params.status) && params.status >= 100 && params.status < 600
      ? params.status
      : params.cause &&
          typeof params.cause === "object" &&
          typeof (params.cause as { status?: unknown }).status === "number" &&
          (params.cause as { status: number }).status >= 100 &&
          (params.cause as { status: number }).status < 600
        ? (params.cause as { status: number }).status
        : undefined;
  return new ModelTurnFailedError(params.message, meta, {
    retryAfterMs,
    status: causeStatus,
    isSpendError: params.isSpendError,
    cause: params.cause,
  });
}

export interface ModelTurnResult {
  provider: string;
  modelId: string;
  text: string;
  thinking: string;
  thinkingSignature?: string;
  toolCalls: ToolCall[];
  stopReason: AssistantMessage["stopReason"];
  terminalAssistantMeta?: ModelTerminalAssistantMeta;
  turnWeight: TurnWeight;
  mountedToolNames: string[];
  estimatedToolSchemaTokens: number;
  contextWindow: ResolvedContextWindow;
  usage: ModelTurnUsageSummary;
  spendRecord: SpendRecord;
  latencyMs: number;
}

export interface ModelStreamHandle {
  readonly turnWeight: TurnWeight;
  readonly toolSelection: ToolSelectionResult;
  readonly contextWindow: ResolvedContextWindow;
  readonly events: AsyncIterable<ModelStreamEvent>;
  result(): Promise<ModelTurnResult>;
}

export interface ModelProbeResult {
  ok: boolean;
  provider: string;
  modelId: string;
  contextWindow: ResolvedContextWindow;
  latencyMs: number;
  text?: string;
  usage?: ModelTurnUsageSummary;
  error?: string;
}

export interface ModelPortOptions {
  /** Injectable pi-ai Models collection (pass fauxProvider in tests; defaults to builtinModels()). */
  models?: Models;
  /** Optional custom OpenAI-compatible gateway (e.g. NewAPI / OneAPI / vLLM); also honors SILAN_OPENAI_BASE_URL / OPENAI_BASE_URL. */
  openAiCompatible?: OpenAiCompatibleConfig;
  contextWindowOverrides?: Readonly<Record<string, number>>;
  /** Optional explicit working context overrides keyed by `"provider/modelId"` (preferred) or bare `"modelId"`. */
  workingContextWindowOverrides?: Readonly<Record<string, number>>;
  /** Optional structured exact `"provider/modelId"` metadata overrides (contextWindow, workingContextWindow, maxTokens, cost, pricingMode). */
  modelMetadataOverrides?: Readonly<Record<string, ModelMetadataOverride>>;
  budget?: SpendBudgetConfigInput;
  onSpendRecord?: (record: SpendRecord) => void | Promise<void>;
  /** Optional persisted spend records to hydrate budget state across restarts. */
  initialSpendRecords?: readonly SpendRecord[];
  /** Optional live persistent spend ledger backing daily/task budget guards across restarts. */
  spendStore?: SpendPersistenceStore;
  /** Optional runtime calibrator for exact-model usage/overflow calibration and same-task quality selection. */
  calibrator?: ModelProfileCalibrator;
  redactor?: OutputRedactor;
  nowMs?: () => number;
  defaultCacheRetention?: CacheRetention;
}
