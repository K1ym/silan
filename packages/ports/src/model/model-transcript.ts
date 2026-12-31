import type {
  Api,
  Context,
  ImageContent,
  Message,
  Model,
  SystemMessage,
  TextContent,
  ThinkingContent,
  Tool,
  ToolCall,
} from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
import type { ModelTurnMessage, ModelTurnRequest } from "./types.ts";
import {
  assertStaticPrefixCacheSafe,
  assertStaticSectionsCacheSafe,
  estimateTokens,
  estimateToolSchemaTokens,
  type ToolSelectionResult,
  type TurnToolDefinition,
} from "./turn-routing.ts";

function toPiTools(tools: readonly TurnToolDefinition[] | undefined): Tool[] | undefined {
  if (!tools || tools.length === 0) return undefined;
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));
}

function hasSystemSections(sections?: Readonly<Record<string, string>>): boolean {
  return Boolean(sections && Object.keys(sections).length > 0);
}

function hasSystemHistoryEntries(history?: readonly ModelTurnMessage[]): boolean {
  return Boolean(history && history.some((m) => m.role === "system"));
}

/**
 * Validates cache-safe system prompt inputs (either named `staticSystemSections` or flat `staticSystemPrefix`)
 * and resolves normalized prompt slots.
 */
export function prepareCacheSafePromptSlots(req: Pick<ModelTurnRequest, "staticSystemPrefix" | "staticSystemSections" | "dynamicContext">): {
  systemPrompt: string;
  staticSystemSections?: Record<string, string>;
  dynamicTurnContext?: string;
} {
  const dynamic = req.dynamicContext?.trim();
  const dynamicTurnContext = dynamic && dynamic.length > 0 ? dynamic : undefined;

  if (hasSystemSections(req.staticSystemSections)) {
    const sections = { ...req.staticSystemSections! };
    assertStaticSectionsCacheSafe(sections);
    return {
      systemPrompt: "",
      staticSystemSections: sections,
      dynamicTurnContext,
    };
  }
  assertStaticPrefixCacheSafe(req.staticSystemPrefix);
  return {
    systemPrompt: req.staticSystemPrefix,
    dynamicTurnContext,
  };
}

/**
 * Builds a `pi-ai` `Context` from Silan `ModelTurnRequest` fields.
 *
 * When `staticSystemSections` or mid-conversation `role: "system"` delta messages are active, places the
 * sole leading `SystemMessage` at `messages[0]` and leaves `Context.systemPrompt` and `Context.tools`
 * `undefined` so `pi-ai`'s `normalizeContext` never prepends a duplicate leading `SystemMessage`.
 */
export function buildTranscriptPiContext(params: {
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
  const { model, promptSlots, userText, images, history, toolSelection, nowMs } = params;
  const piTools = toPiTools(toolSelection.tools);
  const useTranscriptSystem =
    hasSystemSections(promptSlots.staticSystemSections) || hasSystemHistoryEntries(history);

  const messages: Message[] = [];
  if (useTranscriptSystem) {
    const leading: SystemMessage = {
      role: "system",
      content: hasSystemSections(promptSlots.staticSystemSections) ? "" : promptSlots.systemPrompt,
      ...(hasSystemSections(promptSlots.staticSystemSections)
        ? { sections: { ...promptSlots.staticSystemSections! } }
        : {}),
      ...(piTools ? { toolsAdded: piTools } : {}),
      timestamp: nowMs,
    };
    messages.push(leading);
  }

  for (const h of history ?? []) {
    if (h.role === "system") {
      const added = toPiTools(h.toolsAdded);
      const removed = h.toolsRemoved && h.toolsRemoved.length > 0 ? [...h.toolsRemoved] : undefined;
      const sysMsg: SystemMessage = {
        role: "system",
        content: h.content,
        ...(h.sections ? { sections: { ...h.sections } } : {}),
        ...(added ? { toolsAdded: added } : {}),
        ...(removed ? { toolsRemoved: removed } : {}),
        timestamp: h.timestampMs ?? nowMs,
      };
      messages.push(sysMsg);
    } else if (h.role === "user") {
      messages.push({ role: "user", content: h.content, timestamp: h.timestampMs ?? nowMs });
    } else if (h.role === "toolResult") {
      const blocks: Array<TextContent | ImageContent> =
        typeof h.content === "string" ? [{ type: "text", text: h.content }] : [...h.content];
      messages.push({
        role: "toolResult",
        toolCallId: h.toolCallId,
        toolName: h.toolName,
        content: blocks,
        isError: h.isError === true,
        timestamp: h.timestampMs ?? nowMs,
      });
    } else {
      const text =
        typeof h.content === "string"
          ? h.content
          : h.content
              .filter((b): b is TextContent => b.type === "text")
              .map((b) => b.text)
              .join("");
      const contentBlocks: Array<ThinkingContent | TextContent | ToolCall> = [];
      if (h.thinking !== undefined) {
        const rawSig =
          typeof h.thinkingSignature === "string" && h.thinkingSignature.length > 0
            ? h.thinkingSignature
            : undefined;
        const effectiveSig = rawSig
          ? model.api === "openai-responses" && !rawSig.trim().startsWith("{")
            ? undefined
            : rawSig
          : model.api === "openai-completions"
            ? "reasoning_content"
            : undefined;
        contentBlocks.push({
          type: "thinking",
          thinking: h.thinking,
          ...(effectiveSig ? { thinkingSignature: effectiveSig } : {}),
        });
      }
      if (text.length > 0 || !h.toolCalls || h.toolCalls.length === 0) {
        contentBlocks.push({ type: "text", text });
      }
      if (h.toolCalls && h.toolCalls.length > 0) {
        for (const tc of h.toolCalls) contentBlocks.push(tc);
      }
      messages.push({
        role: "assistant",
        content: contentBlocks,
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: h.toolCalls && h.toolCalls.length > 0 ? "toolUse" : "stop",
        timestamp: h.timestampMs ?? nowMs,
      });
    }
  }

  const userTextPayload = promptSlots.dynamicTurnContext
    ? `${promptSlots.dynamicTurnContext}\n\n${userText}`
    : userText;

  // Find last non-system message so trailing incremental `role: "system"` deltas (e.g. after `activate_tools`)
  // do not spuriously append an empty user message on tool-continuation turns.
  let lastNonSystemRole: string | undefined;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role !== "system") {
      lastNonSystemRole = messages[i].role;
      break;
    }
  }
  const isHistoryContinuationOnly =
    (lastNonSystemRole === "toolResult" || lastNonSystemRole === "user") &&
    userTextPayload.length === 0 &&
    (!images || images.length === 0);

  if (!isHistoryContinuationOnly) {
    const userContent: string | Array<TextContent | ImageContent> =
      images && images.length > 0 ? [{ type: "text", text: userTextPayload }, ...images] : userTextPayload;
    messages.push({ role: "user", content: userContent, timestamp: nowMs });
  }

  if (useTranscriptSystem) {
    return {
      systemPrompt: undefined,
      messages,
      tools: undefined,
    };
  }
  return {
    systemPrompt: promptSlots.systemPrompt,
    messages,
    tools: piTools,
  };
}

/**
 * Estimates total input tokens (including replayed `SystemMessage` sections and active transcript tools)
 * so pre-flight conservative spend reservation is never under-charged.
 */
export function estimateModelTurnInputTokens(params: {
  piContext: Context;
  promptSlots: { systemPrompt: string; dynamicTurnContext?: string };
  userText: string;
  imagesCount: number;
  history?: readonly ModelTurnMessage[];
  toolSelection: ToolSelectionResult;
}): number {
  const hasLeadingTranscriptSystem = params.piContext.messages[0]?.role === "system";
  const systemTokens = hasLeadingTranscriptSystem
    ? estimateTokens(getCurrentSystemPrompt(params.piContext.messages))
    : estimateTokens(params.promptSlots.systemPrompt);

  const toolTokens = hasLeadingTranscriptSystem
    ? estimateToolSchemaTokens(
        getCurrentTools(params.piContext.messages).map((t) => ({
          name: t.name,
          description: t.description,
          parameters: (t.parameters ?? {}) as Record<string, unknown>,
          tier: "core" as const,
        })),
      )
    : params.toolSelection.estimatedTokens;

  const historyTokens = (params.history ?? []).reduce((sum, h) => {
    if (h.role === "system") return sum;
    const tcTok = h.role === "assistant" && h.toolCalls?.length ? estimateTokens(JSON.stringify(h.toolCalls)) : 0;
    const thinkTok = h.role === "assistant" && h.thinking ? estimateTokens(h.thinking) : 0;
    if (typeof h.content === "string") return sum + estimateTokens(h.content) + tcTok + thinkTok;
    return sum + tcTok + thinkTok + h.content.reduce((s, b) => s + (b.type === "text" ? estimateTokens(b.text) : 1000), 0);
  }, 0);

  return (
    systemTokens +
    estimateTokens(params.promptSlots.dynamicTurnContext ?? "") +
    estimateTokens(params.userText) +
    toolTokens +
    historyTokens +
    params.imagesCount * 1000
  );
}

export interface CachedToolCallReasoning {
  readonly api: Api;
  readonly thinking: string;
  readonly thinkingSignature?: string;
}

const MAX_CACHED_TOOL_CALL_REASONING = 512;

/**
 * Bounded in-memory cache that rehydrates assistant `thinking` (`reasoning_content`) across
 * multi-step tool turns even when intermediate executor adapters omit `thinking` from history.
 */
export class ToolCallReasoningCache {
  private readonly entries = new Map<string, CachedToolCallReasoning>();

  remember(
    scopeKey: string,
    provider: string,
    modelId: string,
    toolCallIds: readonly string[],
    entry: CachedToolCallReasoning,
  ): void {
    const setBounded = (k: string) => {
      if (this.entries.has(k)) this.entries.delete(k);
      else if (this.entries.size >= MAX_CACHED_TOOL_CALL_REASONING) {
        const oldest = this.entries.keys().next().value;
        if (oldest !== undefined) this.entries.delete(oldest);
      }
      this.entries.set(k, entry);
    };
    for (const id of toolCallIds) {
      if (!id) continue;
      if (scopeKey) setBounded(`${provider}\0${modelId}\0${scopeKey}\0${id}`);
      setBounded(`${provider}\0${modelId}\0\0${id}`);
    }
  }

  rehydrateHistory(
    history: readonly ModelTurnMessage[] | undefined,
    provider: string,
    modelId: string,
    api: Api,
    scopeKey: string,
  ): readonly ModelTurnMessage[] | undefined {
    if (!history || history.length === 0 || this.entries.size === 0) return history;
    let changed = false;
    const out = history.map((m) => {
      if (m.role !== "assistant" || m.thinking !== undefined || !m.toolCalls || m.toolCalls.length === 0) return m;
      for (const tc of m.toolCalls) {
        const hit =
          (scopeKey ? this.entries.get(`${provider}\0${modelId}\0${scopeKey}\0${tc.id}`) : undefined) ??
          this.entries.get(`${provider}\0${modelId}\0\0${tc.id}`);
        if (hit && hit.api === api) {
          changed = true;
          return {
            ...m,
            thinking: hit.thinking,
            ...(hit.thinkingSignature ? { thinkingSignature: hit.thinkingSignature } : {}),
          };
        }
      }
      return m;
    });
    return changed ? out : history;
  }
}
