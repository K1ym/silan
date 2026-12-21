import type {
  AssistantMessage,
  CacheRetention,
  ImageContent,
  Models,
  TextContent,
  ToolCall,
} from "@earendil-works/pi-ai";
import type { SpendBudgetConfig, SpendRecord, ThinkingEffort, TurnWeight } from "../../../contracts/src/index.ts";
import type { OutputRedactor } from "../../../secrets/src/index.ts";
import type { OpenAiCompatibleConfig } from "./openai-compatible.ts";
import type { ResolvedContextWindow } from "./context-window.ts";
import type { SpendPersistenceStore } from "./spend-tracker.ts";
import type { ToolSelectionResult, TurnToolDefinition } from "./turn-routing.ts";

export type ModelTurnMessage =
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
    };

export interface ModelTurnRequest {
  provider: string;
  modelId: string;
  spaceId?: string | null;
  taskId?: string;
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
}

export interface ModelTurnResult {
  provider: string;
  modelId: string;
  text: string;
  thinking: string;
  toolCalls: ToolCall[];
  stopReason: AssistantMessage["stopReason"];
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
  budget?: Partial<SpendBudgetConfig>;
  onSpendRecord?: (record: SpendRecord) => void | Promise<void>;
  /** Optional persisted spend records to hydrate budget state across restarts. */
  initialSpendRecords?: readonly SpendRecord[];
  /** Optional live persistent spend ledger backing daily/task budget guards across restarts. */
  spendStore?: SpendPersistenceStore;
  redactor?: OutputRedactor;
  nowMs?: () => number;
  defaultCacheRetention?: CacheRetention;
}
