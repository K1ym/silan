import type { Api, Model, Provider, ProviderStreams } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { googleGenerativeAIApi } from "@earendil-works/pi-ai/api/google-generative-ai.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { createProvider, type MutableModels } from "@earendil-works/pi-ai/models";
import type { GatewayApiFormat, GatewayModelCost, GatewayModelEntry } from "../../../contracts/src/index.ts";

export const DEFAULT_OPENAI_COMPATIBLE_PROVIDER = "openai-compatible";

export interface OpenAiCompatibleConfig {
  /** Logical provider id registered into pi-ai Models (default: "openai-compatible"). */
  providerId?: string;
  /** Display name for diagnostics/UI. */
  name?: string;
  /** Upstream gateway URL (e.g. https://gateway.example.com or https://gateway.example.com/v1). */
  baseUrl: string;
  /** Upstream wire protocol adapter (default: "openai-completions"). */
  apiFormat?: GatewayApiFormat;
  /** Optional default API key used when caller does not pass apiKey per turn (never logged). */
  apiKey?: string;
  /** Optional static model ids to pre-register; unknown ids can also be resolved dynamically. */
  modelIds?: readonly string[];
  /** Optional rich model definitions (contextWindow, maxTokens, reasoning, cost) to pre-register. */
  models?: readonly GatewayModelEntry[];
  /** Optional default context window (tokens) for dynamically synthesized models. */
  defaultContextWindow?: number;
  /** Optional default max output tokens for dynamically synthesized models. */
  defaultMaxTokens?: number;
  /** Optional extra HTTP headers forwarded to the gateway. */
  headers?: Record<string, string>;
  /** When true, NEVER fall back to ambient process.env OPENAI_API_KEY / SILAN_OPENAI_API_KEY. */
  isolateAuth?: boolean;
  /** When true alongside isolateAuth, permits keyless local servers (e.g. local Ollama with secretName: null). */
  allowKeyless?: boolean;
}

/**
 * Normalizes a gateway base URL for a given `apiFormat`: enforces http/https, blocks embedded
 * credentials, strips query/hash/trailing slashes, and applies protocol-specific default version
 * path when the caller supplied a bare host root.
 */
export function normalizeGatewayBaseUrl(rawUrl: string, apiFormat: GatewayApiFormat = "openai-completions"): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`InvalidOpenAiCompatibleBaseUrl: '${trimmed}' is not a valid URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`InvalidOpenAiCompatibleBaseUrl: protocol '${parsed.protocol}' must be http: or https:`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("InvalidOpenAiCompatibleBaseUrl: embedded credentials in URL are forbidden");
  }
  parsed.hash = "";
  parsed.search = "";
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  if (apiFormat === "anthropic-messages") {
    // @anthropic-ai/sdk appends /v1/messages to baseURL, so strip bare /v1 while keeping custom prefixes.
    parsed.pathname = cleanPath === "/v1" ? "" : cleanPath;
  } else if (apiFormat === "google-generative-ai") {
    // pi-ai sets apiVersion="" when baseUrl is provided, so bare host root defaults to /v1beta.
    parsed.pathname = cleanPath === "" || cleanPath === "/" ? "/v1beta" : cleanPath;
  } else {
    parsed.pathname = cleanPath === "" || cleanPath === "/" ? "/v1" : cleanPath;
  }
  return parsed.toString().replace(/\/+$/, "");
}

export function normalizeOpenAiCompatibleBaseUrl(rawUrl: string): string {
  return normalizeGatewayBaseUrl(rawUrl, "openai-completions");
}

function resolvePiApiAdapter(apiFormat: GatewayApiFormat): ProviderStreams {
  switch (apiFormat) {
    case "openai-responses":
      return openAIResponsesApi();
    case "anthropic-messages":
      return anthropicMessagesApi();
    case "google-generative-ai":
      return googleGenerativeAIApi();
    case "openai-completions":
    default:
      return openAICompletionsApi();
  }
}

/**
 * Builds a clean pi-ai `Model<Api>` descriptor for any model exposed by a custom gateway
 * across all 4 supported `apiFormat` wire protocols.
 */
export function buildOpenAiCompatibleModel(params: {
  providerId: string;
  modelId: string;
  name?: string;
  baseUrl: string;
  apiFormat?: GatewayApiFormat;
  contextWindow?: number;
  maxTokens?: number;
  reasoning?: boolean;
  cost?: Partial<GatewayModelCost>;
  headers?: Record<string, string>;
}): Model<Api> {
  const modelId = params.modelId.trim();
  if (!modelId) {
    throw new Error("InvalidModelId: modelId must be non-empty");
  }
  const apiFormat: GatewayApiFormat = params.apiFormat ?? "openai-completions";
  const supportsReasoning = params.reasoning === true;
  const cost = {
    input: params.cost?.input ?? 0,
    output: params.cost?.output ?? 0,
    cacheRead: params.cost?.cacheRead ?? 0,
    cacheWrite: params.cost?.cacheWrite ?? 0,
  };
  const base = {
    id: modelId,
    name: params.name?.trim() || modelId,
    api: apiFormat,
    provider: params.providerId,
    baseUrl: normalizeGatewayBaseUrl(params.baseUrl, apiFormat),
    reasoning: supportsReasoning,
    input: ["text", "image"] as Array<"text" | "image">,
    cost,
    contextWindow: Math.max(1_000, Math.floor(params.contextWindow ?? 128_000)),
    maxTokens: Math.max(16, Math.floor(params.maxTokens ?? 16_384)),
    ...(params.headers ? { headers: { ...params.headers } } : {}),
  };
  if (apiFormat === "openai-completions") {
    return {
      ...base,
      api: "openai-completions",
      compat: {
        supportsStore: false,
        supportsDeveloperRole: false,
        supportsReasoningEffort: supportsReasoning,
        maxTokensField: "max_tokens",
      },
    };
  }
  if (apiFormat === "openai-responses") {
    return {
      ...base,
      api: "openai-responses",
      compat: {
        supportsMaxOutputTokens: true,
      },
    };
  }
  return base as Model<Api>;
}

export interface OpenAiCompatibleProviderHandle {
  readonly providerId: string;
  readonly baseUrl: string;
  readonly apiFormat: GatewayApiFormat;
  readonly provider: Provider<Api>;
  ensureModel(modelId: string, opts?: { contextWindow?: number; maxTokens?: number; reasoning?: boolean }): Model<Api>;
}

/**
 * Creates a mutable gateway pi-ai Provider that can dynamically register model IDs
 * served by the user's configured gateway across all 4 `apiFormat` protocols.
 */
export function createOpenAiCompatibleProvider(cfg: OpenAiCompatibleConfig): OpenAiCompatibleProviderHandle {
  const providerId = (cfg.providerId ?? DEFAULT_OPENAI_COMPATIBLE_PROVIDER).trim() || DEFAULT_OPENAI_COMPATIBLE_PROVIDER;
  const apiFormat: GatewayApiFormat = cfg.apiFormat ?? "openai-completions";
  const baseUrl = normalizeGatewayBaseUrl(cfg.baseUrl, apiFormat);
  const catalog = new Map<string, Model<Api>>();

  const ensureModel = (
    modelId: string,
    opts?: { contextWindow?: number; maxTokens?: number; reasoning?: boolean },
  ): Model<Api> => {
    const cleanId = modelId.trim();
    const existing = catalog.get(cleanId);
    if (existing) return existing;
    const created = buildOpenAiCompatibleModel({
      providerId,
      modelId: cleanId,
      baseUrl,
      apiFormat,
      contextWindow: opts?.contextWindow ?? cfg.defaultContextWindow,
      maxTokens: opts?.maxTokens ?? cfg.defaultMaxTokens,
      reasoning: opts?.reasoning,
      headers: cfg.headers,
    });
    catalog.set(cleanId, created);
    return created;
  };

  for (const m of cfg.models ?? []) {
    const cleanId = m.id.trim();
    if (!cleanId) continue;
    catalog.set(
      cleanId,
      buildOpenAiCompatibleModel({
        providerId,
        modelId: cleanId,
        name: m.name,
        baseUrl,
        apiFormat,
        contextWindow: m.contextWindow ?? cfg.defaultContextWindow,
        maxTokens: m.maxTokens ?? cfg.defaultMaxTokens,
        reasoning: m.reasoning || Boolean(m.thinkingEfforts?.some((e) => e !== "off")),
        cost: m.cost,
        headers: cfg.headers,
      }),
    );
  }
  for (const id of cfg.modelIds ?? []) {
    if (id.trim()) ensureModel(id);
  }

  const baseProvider = createProvider<Api>({
    id: providerId,
    name: cfg.name ?? `Custom Gateway (${new URL(baseUrl).host})`,
    baseUrl,
    headers: cfg.headers,
    auth: {
      apiKey: {
        name: `${providerId} API key`,
        resolve: async ({ credential }) => {
          const overrideKey =
            credential?.type === "api_key" && typeof credential.key === "string" ? credential.key.trim() : "";
          const key = cfg.isolateAuth
            ? (overrideKey || cfg.apiKey?.trim() || (cfg.allowKeyless ? "silan-local-keyless" : ""))
            : (overrideKey ||
                cfg.apiKey?.trim() ||
                process.env.SILAN_OPENAI_API_KEY?.trim() ||
                process.env.OPENAI_API_KEY?.trim());
          return key ? { auth: { apiKey: key, baseUrl }, source: overrideKey ? "override" : "env" } : undefined;
        },
      },
    },
    models: [],
    api: resolvePiApiAdapter(apiFormat),
  });

  const dynamicProvider: Provider<Api> = {
    ...baseProvider,
    getModels: () => [...catalog.values()],
    getAllModels: () => [...catalog.values()],
  };

  return { providerId, baseUrl, apiFormat, provider: dynamicProvider, ensureModel };
}

/**
 * Registers an OpenAI-compatible provider into a MutableModels collection and returns its handle.
 */
export function registerOpenAiCompatibleProvider(
  models: MutableModels,
  cfg: OpenAiCompatibleConfig,
): OpenAiCompatibleProviderHandle {
  const handle = createOpenAiCompatibleProvider(cfg);
  models.setProvider(handle.provider as Provider<Api>);
  return handle;
}

/**
 * Resolves an ambient OpenAI-compatible base URL configuration from env if explicitly set.
 * Returns null when no custom base URL is configured (zero hardcoded endpoints).
 */
export function resolveOpenAiCompatibleEnvConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): OpenAiCompatibleConfig | null {
  const rawUrl = (env.SILAN_OPENAI_BASE_URL ?? env.OPENAI_BASE_URL ?? "").trim();
  if (!rawUrl) return null;
  const apiKey = (env.SILAN_OPENAI_API_KEY ?? env.OPENAI_API_KEY ?? "").trim() || undefined;
  const providerId = (env.SILAN_OPENAI_PROVIDER_ID ?? DEFAULT_OPENAI_COMPATIBLE_PROVIDER).trim() || DEFAULT_OPENAI_COMPATIBLE_PROVIDER;
  return {
    providerId,
    baseUrl: normalizeOpenAiCompatibleBaseUrl(rawUrl),
    ...(apiKey ? { apiKey } : {}),
  };
}
