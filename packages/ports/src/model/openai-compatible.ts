import type { Api, Model, Models, Provider, ProviderStreams } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { googleGenerativeAIApi } from "@earendil-works/pi-ai/api/google-generative-ai.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { createProvider, type MutableModels } from "@earendil-works/pi-ai/models";
import type {
  GatewayApiFormat,
  GatewayModelCost,
  GatewayModelEntry,
  GatewayModelPricingMode,
} from "../../../contracts/src/index.ts";

export const DEFAULT_OPENAI_COMPATIBLE_PROVIDER = "openai-compatible";
export const DEFAULT_MAX_TOKENS = 8_192;

function stripModelRelayPrefix(rawModelId: string): string {
  const clean = rawModelId.trim().toLowerCase();
  const slash = clean.lastIndexOf("/");
  return slash >= 0 && slash + 1 < clean.length ? clean.slice(slash + 1) : clean;
}

/**
 * Resolves a safe default `maxTokens` ceiling for OpenAI-compatible models:
 * - Explicit caller/descriptor `maxTokens` always wins.
 * - `deepseek-reasoner` / `deepseek-r1` -> `65_536`.
 * - Known high-output families (`o1` / `o3` / `o4` / `claude-` / `gpt-4.1` / `gpt-5`) -> `16_384`.
 * - `deepseek-chat` and all other OpenAI-compatible relay models -> `8_192` (never exceeds 8k hard limits).
 */
export function resolveDefaultOpenAiCompatMaxTokens(modelId: string, explicitMaxTokens?: number): number {
  if (explicitMaxTokens !== undefined && Number.isFinite(explicitMaxTokens)) {
    return Math.max(16, Math.floor(explicitMaxTokens));
  }
  const base = stripModelRelayPrefix(modelId);
  if (base.startsWith("deepseek-reasoner") || base === "deepseek-r1" || base.startsWith("deepseek-r1-")) {
    return 65_536;
  }
  if (
    /^o[134](?:$|[-_])/.test(base) ||
    base.startsWith("claude-") ||
    base.startsWith("gpt-4.1") ||
    base.startsWith("gpt-5")
  ) {
    return 16_384;
  }
  return DEFAULT_MAX_TOKENS;
}

function isReasoningModelIdHint(modelId: string): boolean {
  const base = stripModelRelayPrefix(modelId);
  return (
    base.includes("reasoner") ||
    base === "deepseek-r1" ||
    base.startsWith("deepseek-r1-") ||
    base.includes("thinking") ||
    base.startsWith("qwq") ||
    /^o[134](?:$|[-_])/.test(base)
  );
}

function disablesOpenAiReasoningEffortParam(modelId: string, baseUrl: string): boolean {
  const base = stripModelRelayPrefix(modelId);
  const urlLower = baseUrl.toLowerCase();
  return (
    urlLower.includes("deepseek.com") ||
    urlLower.includes("moonshot.") ||
    base.startsWith("deepseek-") ||
    base.startsWith("kimi-") ||
    base.startsWith("moonshot-")
  );
}

export interface GatewayModelMetadataRecord {
  readonly providerId: string;
  readonly modelId: string;
  /** True when explicitly listed in gateway `models[]`; false when dynamically synthesized or bare `modelIds`. */
  readonly configured: boolean;
  readonly contextWindow?: number;
  readonly contextWindowConfigured: boolean;
  readonly workingContextWindow?: number;
  readonly maxTokens?: number;
  readonly maxTokensConfigured: boolean;
  readonly cost?: GatewayModelCost;
  readonly pricingMode?: GatewayModelPricingMode;
}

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
  /** Optional rich model definitions (contextWindow, workingContextWindow, maxTokens, reasoning, cost, pricingMode) to pre-register. */
  models?: readonly GatewayModelEntry[];
  /** Optional default context window (tokens) for dynamically synthesized models. */
  defaultContextWindow?: number;
  /** Optional default working context window (tokens) for gateway models without per-model override. */
  defaultWorkingContextWindow?: number;
  /** Optional default max output tokens for dynamically synthesized models. */
  defaultMaxTokens?: number;
  /** Optional default per-1M pricing for dynamically synthesized models (never defaulted to free unless explicitly set). */
  defaultCost?: GatewayModelCost;
  /** Optional explicit pricing mode for dynamically synthesized models ("known" | "free" | "unknown"). */
  defaultPricingMode?: GatewayModelPricingMode;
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
  const supportsReasoning = params.reasoning === true || (params.reasoning === undefined && isReasoningModelIdHint(modelId));
  const normalizedBaseUrl = normalizeGatewayBaseUrl(params.baseUrl, apiFormat);
  const tiers = params.cost?.tiers?.length
    ? params.cost.tiers
        .filter(
          (t) =>
            Number.isFinite(t.inputTokensAbove) &&
            t.inputTokensAbove >= 0 &&
            Number.isFinite(t.input) &&
            t.input >= 0 &&
            Number.isFinite(t.output) &&
            t.output >= 0 &&
            Number.isFinite(t.cacheRead) &&
            t.cacheRead >= 0 &&
            Number.isFinite(t.cacheWrite) &&
            t.cacheWrite >= 0,
        )
        .map((t) => ({
          inputTokensAbove: Math.floor(t.inputTokensAbove),
          input: t.input,
          output: t.output,
          cacheRead: t.cacheRead,
          cacheWrite: t.cacheWrite,
        }))
    : undefined;
  const cost = {
    input: params.cost?.input ?? 0,
    output: params.cost?.output ?? 0,
    cacheRead: params.cost?.cacheRead ?? 0,
    cacheWrite: params.cost?.cacheWrite ?? 0,
    ...(tiers && tiers.length > 0 ? { tiers } : {}),
  };
  const base = {
    id: modelId,
    name: params.name?.trim() || modelId,
    api: apiFormat,
    provider: params.providerId,
    baseUrl: normalizedBaseUrl,
    reasoning: supportsReasoning,
    input: ["text", "image"] as Array<"text" | "image">,
    cost,
    contextWindow: Math.max(1_000, Math.floor(params.contextWindow ?? 128_000)),
    maxTokens: resolveDefaultOpenAiCompatMaxTokens(modelId, params.maxTokens),
    ...(params.headers ? { headers: { ...params.headers } } : {}),
  };
  if (apiFormat === "openai-completions") {
    const noEffortParam = disablesOpenAiReasoningEffortParam(modelId, normalizedBaseUrl);
    return {
      ...base,
      api: "openai-completions",
      compat: {
        supportsStore: false,
        supportsDeveloperRole: false,
        supportsReasoningEffort: supportsReasoning && !noEffortParam,
        maxTokensField: "max_tokens",
        ...(supportsReasoning ? { requiresReasoningContentOnAssistantMessages: true } : {}),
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
  ensureModel(
    modelId: string,
    opts?: {
      contextWindow?: number;
      workingContextWindow?: number;
      maxTokens?: number;
      reasoning?: boolean;
      cost?: GatewayModelCost;
      pricingMode?: GatewayModelPricingMode;
    },
  ): Model<Api>;
  getModelMetadata(modelId: string): GatewayModelMetadataRecord;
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
  const metadataCatalog = new Map<string, GatewayModelMetadataRecord>();

  const buildDefaultUnconfiguredMeta = (cleanId: string): GatewayModelMetadataRecord => ({
    providerId,
    modelId: cleanId,
    configured: false,
    ...(cfg.defaultContextWindow !== undefined ? { contextWindow: cfg.defaultContextWindow } : {}),
    contextWindowConfigured: cfg.defaultContextWindow !== undefined,
    ...(cfg.defaultWorkingContextWindow !== undefined
      ? { workingContextWindow: cfg.defaultWorkingContextWindow }
      : {}),
    ...(cfg.defaultMaxTokens !== undefined ? { maxTokens: cfg.defaultMaxTokens } : {}),
    maxTokensConfigured: cfg.defaultMaxTokens !== undefined,
    ...(cfg.defaultCost ? { cost: cfg.defaultCost } : {}),
    ...(cfg.defaultPricingMode ? { pricingMode: cfg.defaultPricingMode } : {}),
  });

  const ensureModel = (
    modelId: string,
    opts?: {
      contextWindow?: number;
      workingContextWindow?: number;
      maxTokens?: number;
      reasoning?: boolean;
      cost?: GatewayModelCost;
      pricingMode?: GatewayModelPricingMode;
    },
  ): Model<Api> => {
    const cleanId = modelId.trim();
    const existing = catalog.get(cleanId);
    if (existing) return existing;
    const ctxVal = opts?.contextWindow ?? cfg.defaultContextWindow;
    const maxTokVal = opts?.maxTokens ?? cfg.defaultMaxTokens;
    const workingVal = opts?.workingContextWindow ?? cfg.defaultWorkingContextWindow;
    const costVal = opts?.cost ?? cfg.defaultCost;
    const pricingModeVal = opts?.pricingMode ?? cfg.defaultPricingMode;
    const created = buildOpenAiCompatibleModel({
      providerId,
      modelId: cleanId,
      baseUrl,
      apiFormat,
      contextWindow: ctxVal,
      maxTokens: maxTokVal,
      reasoning: opts?.reasoning,
      cost: costVal,
      headers: cfg.headers,
    });
    catalog.set(cleanId, created);
    metadataCatalog.set(cleanId, {
      providerId,
      modelId: cleanId,
      configured: false,
      ...(ctxVal !== undefined ? { contextWindow: ctxVal } : {}),
      contextWindowConfigured: ctxVal !== undefined,
      ...(workingVal !== undefined ? { workingContextWindow: workingVal } : {}),
      ...(maxTokVal !== undefined ? { maxTokens: maxTokVal } : {}),
      maxTokensConfigured: maxTokVal !== undefined,
      ...(costVal ? { cost: costVal } : {}),
      ...(pricingModeVal ? { pricingMode: pricingModeVal } : {}),
    });
    return created;
  };

  for (const m of cfg.models ?? []) {
    const cleanId = m.id.trim();
    if (!cleanId) continue;
    const ctxVal = m.contextWindow ?? cfg.defaultContextWindow;
    const maxTokVal = m.maxTokens ?? cfg.defaultMaxTokens;
    const workingVal = m.workingContextWindow ?? cfg.defaultWorkingContextWindow;
    const pricingModeVal = m.pricingMode ?? cfg.defaultPricingMode;
    catalog.set(
      cleanId,
      buildOpenAiCompatibleModel({
        providerId,
        modelId: cleanId,
        name: m.name,
        baseUrl,
        apiFormat,
        contextWindow: ctxVal,
        maxTokens: maxTokVal,
        reasoning: m.reasoning || Boolean(m.thinkingEfforts?.some((e) => e !== "off")),
        cost: m.cost,
        headers: cfg.headers,
      }),
    );
    metadataCatalog.set(cleanId, {
      providerId,
      modelId: cleanId,
      configured: true,
      ...(ctxVal !== undefined ? { contextWindow: ctxVal } : {}),
      contextWindowConfigured: ctxVal !== undefined,
      ...(workingVal !== undefined ? { workingContextWindow: workingVal } : {}),
      ...(maxTokVal !== undefined ? { maxTokens: maxTokVal } : {}),
      maxTokensConfigured: maxTokVal !== undefined,
      ...(m.cost ? { cost: m.cost } : {}),
      ...(pricingModeVal ? { pricingMode: pricingModeVal } : {}),
    });
  }
  for (const id of cfg.modelIds ?? []) {
    if (id.trim()) ensureModel(id);
  }

  const getModelMetadata = (modelId: string): GatewayModelMetadataRecord => {
    const cleanId = modelId.trim();
    return metadataCatalog.get(cleanId) ?? buildDefaultUnconfiguredMeta(cleanId);
  };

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

  return { providerId, baseUrl, apiFormat, provider: dynamicProvider, ensureModel, getModelMetadata };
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

function parseOptionalPositiveIntEnv(raw: string | undefined, min: number, max: number): number | undefined {
  if (!raw || !/^\d+$/.test(raw.trim())) return undefined;
  const n = Number(raw.trim());
  if (!Number.isSafeInteger(n) || n < min || n > max) return undefined;
  return n;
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
  const defaultContextWindow = parseOptionalPositiveIntEnv(env.SILAN_OPENAI_CONTEXT_WINDOW, 1_000, 10_000_000);
  const defaultWorkingContextWindow = parseOptionalPositiveIntEnv(
    env.SILAN_OPENAI_WORKING_CONTEXT_WINDOW,
    1_000,
    defaultContextWindow ?? 10_000_000,
  );
  const defaultMaxTokens = parseOptionalPositiveIntEnv(env.SILAN_OPENAI_MAX_TOKENS, 16, 200_000);
  return {
    providerId,
    baseUrl: normalizeOpenAiCompatibleBaseUrl(rawUrl),
    ...(apiKey ? { apiKey } : {}),
    ...(defaultContextWindow !== undefined ? { defaultContextWindow } : {}),
    ...(defaultWorkingContextWindow !== undefined ? { defaultWorkingContextWindow } : {}),
    ...(defaultMaxTokens !== undefined ? { defaultMaxTokens } : {}),
  };
}

function isMutableModelsCollection(models: Models): models is MutableModels {
  return (
    typeof (models as Partial<MutableModels>).setProvider === "function" &&
    typeof (models as Partial<MutableModels>).deleteProvider === "function"
  );
}

const CANONICAL_DEEPSEEK_BASE_URL = "https://api.deepseek.com/v1";

function buildCanonicalDeepSeekModels(baseUrl = CANONICAL_DEEPSEEK_BASE_URL): Model<"openai-completions">[] {
  return [
    {
      id: "deepseek-chat",
      name: "DeepSeek Chat",
      api: "openai-completions",
      provider: "deepseek",
      baseUrl,
      reasoning: false,
      input: ["text"],
      cost: { input: 0.27, output: 1.1, cacheRead: 0.07, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 8_192,
      compat: {
        supportsStore: false,
        supportsDeveloperRole: false,
        supportsReasoningEffort: false,
        maxTokensField: "max_tokens",
      },
    },
    {
      id: "deepseek-reasoner",
      name: "DeepSeek Reasoner",
      api: "openai-completions",
      provider: "deepseek",
      baseUrl,
      reasoning: true,
      input: ["text"],
      cost: { input: 0.55, output: 2.19, cacheRead: 0.14, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 65_536,
      compat: {
        supportsStore: false,
        supportsDeveloperRole: false,
        supportsReasoningEffort: false,
        maxTokensField: "max_tokens",
        requiresReasoningContentOnAssistantMessages: true,
        thinkingFormat: "openai",
      },
    },
  ];
}

const augmentedProviders = new WeakMap<Models, Map<string, Map<string, Model<Api>>>>();

function getDynamicCatalogForBuiltin(models: Models, providerId: string): Map<string, Model<Api>> | undefined {
  return augmentedProviders.get(models)?.get(providerId);
}

function wrapBuiltinProviderWithCatalog(
  models: MutableModels,
  baseProvider: Provider<Api>,
  seedModels: readonly Model<Api>[],
): Map<string, Model<Api>> {
  let byProvider = augmentedProviders.get(models);
  if (!byProvider) {
    byProvider = new Map();
    augmentedProviders.set(models, byProvider);
  }
  const existingMap = byProvider.get(baseProvider.id);
  if (existingMap) return existingMap;

  const extraMap = new Map<string, Model<Api>>();
  const baseIds = new Set(baseProvider.getModels().map((m) => m.id));
  for (const m of seedModels) {
    if (!baseIds.has(m.id)) extraMap.set(m.id, m);
  }
  const mergeList = (orig: readonly Model<Api>[]): Model<Api>[] => {
    const seen = new Set(orig.map((m) => m.id));
    const out = [...orig];
    for (const [id, m] of extraMap.entries()) {
      if (!seen.has(id)) {
        seen.add(id);
        out.push(m);
      }
    }
    return out;
  };
  const wrapped: Provider<Api> = {
    ...baseProvider,
    getModels: () => mergeList(baseProvider.getModels()),
    getAllModels: () => mergeList((baseProvider.getAllModels?.() ?? baseProvider.getModels()) as Model<Api>[]),
  };
  models.setProvider(wrapped);
  byProvider.set(baseProvider.id, extraMap);
  return extraMap;
}

/**
 * Pre-registers canonical `deepseek-chat` and `deepseek-reasoner` onto `deepseek` (while preserving
 * `deepseek-flash` / `deepseek-v4-pro`) and ensures `qwen` and `ollama` providers exist on default `builtinModels()`.
 */
export function attachCanonicalBuiltinOpenAiCompatModels(models: Models, isDefaultBuiltin: boolean): void {
  if (!isMutableModelsCollection(models)) return;
  const ds = models.getProvider("deepseek");
  if (ds) {
    const dsUrl = ds.baseUrl ? normalizeOpenAiCompatibleBaseUrl(ds.baseUrl) : CANONICAL_DEEPSEEK_BASE_URL;
    wrapBuiltinProviderWithCatalog(models, ds, buildCanonicalDeepSeekModels(dsUrl));
  }
  const oa = models.getProvider("openai");
  if (oa) {
    wrapBuiltinProviderWithCatalog(models, oa, []);
  }
  if (!isDefaultBuiltin) return;

  if (!models.getProvider("qwen")) {
    const qwenBaseUrl = "https://dashscope.aliyuncs.com/compatible-mode/v1";
    const qwenProvider = createProvider<Api>({
      id: "qwen",
      name: "Qwen (DashScope)",
      baseUrl: qwenBaseUrl,
      auth: {
        apiKey: {
          name: "Qwen DashScope API key",
          resolve: async ({ credential }) => {
            const key =
              (credential?.type === "api_key" && typeof credential.key === "string" ? credential.key.trim() : "") ||
              process.env.DASHSCOPE_API_KEY?.trim() ||
              process.env.QWEN_API_KEY?.trim() ||
              "";
            return key ? { auth: { apiKey: key }, source: credential?.key ? "override" : "env" } : undefined;
          },
        },
      },
      models: [
        buildOpenAiCompatibleModel({
          providerId: "qwen",
          modelId: "qwen3-32b",
          name: "Qwen3 32B",
          baseUrl: qwenBaseUrl,
          contextWindow: 131_072,
          maxTokens: 8_192,
          cost: { input: 0.08, output: 0.24, cacheRead: 0, cacheWrite: 0 },
        }),
      ],
      api: openAICompletionsApi(),
    });
    wrapBuiltinProviderWithCatalog(models, qwenProvider, []);
  }

  if (!models.getProvider("ollama")) {
    const ollamaBaseUrl = normalizeOpenAiCompatibleBaseUrl(process.env.OLLAMA_HOST?.trim() || "http://127.0.0.1:11434/v1");
    const ollamaProvider = createProvider<Api>({
      id: "ollama",
      name: "Ollama (Local)",
      baseUrl: ollamaBaseUrl,
      auth: {
        apiKey: {
          name: "Ollama local endpoint",
          resolve: async ({ credential }) => {
            const key =
              (credential?.type === "api_key" && typeof credential.key === "string" ? credential.key.trim() : "") ||
              process.env.OLLAMA_API_KEY?.trim() ||
              "ollama-local";
            return { auth: { apiKey: key }, source: credential?.key ? "override" : "env" };
          },
        },
      },
      models: [
        buildOpenAiCompatibleModel({
          providerId: "ollama",
          modelId: "llama3.2",
          name: "Llama 3.2 (Ollama)",
          baseUrl: ollamaBaseUrl,
          contextWindow: 131_072,
          maxTokens: 8_192,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        }),
      ],
      api: openAICompletionsApi(),
    });
    wrapBuiltinProviderWithCatalog(models, ollamaProvider, []);
  }
}

const NEGATIVE_SENTINEL_MODEL_RX = /^(?:does-not-exist|missing-model|nonexistent[-_])/i;
const OPENAI_SYNTHESIZABLE_FAMILY_RX = /^(?:gpt-|chatgpt-|o[1-9](?:$|[-_])|ft:(?:gpt-|o[1-9])|codex-)/i;

/**
 * Synthesizes a safe fallback `Model<Api>` descriptor when a caller requests an unlisted `modelId`
 * on a built-in OpenAI-compatible provider (`deepseek`, `openai`, `qwen`, `ollama`).
 */
export function synthesizeBuiltinOpenAiCompatModel(
  models: Models,
  provider: string,
  modelId: string,
): Model<Api> | undefined {
  const cleanProvider = provider.trim().toLowerCase();
  const cleanModelId = modelId.trim();
  if (!cleanModelId || NEGATIVE_SENTINEL_MODEL_RX.test(cleanModelId)) return undefined;
  if (cleanProvider !== "deepseek" && cleanProvider !== "openai" && cleanProvider !== "qwen" && cleanProvider !== "ollama") {
    return undefined;
  }
  if (cleanProvider === "openai" && !OPENAI_SYNTHESIZABLE_FAMILY_RX.test(cleanModelId)) {
    return undefined;
  }
  const prov = models.getProvider(cleanProvider);
  if (!prov) return undefined;
  const extraMap = getDynamicCatalogForBuiltin(models, cleanProvider);
  const existing = extraMap?.get(cleanModelId);
  if (existing) return existing;

  const defaultBase =
    cleanProvider === "deepseek"
      ? CANONICAL_DEEPSEEK_BASE_URL
      : cleanProvider === "qwen"
        ? "https://dashscope.aliyuncs.com/compatible-mode/v1"
        : cleanProvider === "ollama"
          ? "http://127.0.0.1:11434/v1"
          : "https://api.openai.com/v1";
  const baseUrl = prov.baseUrl ? normalizeOpenAiCompatibleBaseUrl(prov.baseUrl) : defaultBase;
  const isReasoning = isReasoningModelIdHint(cleanModelId);
  const created: Model<Api> =
    cleanProvider === "deepseek"
      ? {
          id: cleanModelId,
          name: cleanModelId,
          api: "openai-completions",
          provider: "deepseek",
          baseUrl,
          reasoning: isReasoning,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 128_000,
          maxTokens: resolveDefaultOpenAiCompatMaxTokens(cleanModelId),
          compat: {
            supportsStore: false,
            supportsDeveloperRole: false,
            supportsReasoningEffort: false,
            maxTokensField: "max_tokens",
            ...(isReasoning ? { requiresReasoningContentOnAssistantMessages: true, thinkingFormat: "openai" as const } : {}),
          },
        }
      : buildOpenAiCompatibleModel({
          providerId: cleanProvider,
          modelId: cleanModelId,
          baseUrl,
          apiFormat: "openai-completions",
          reasoning: isReasoning,
        });
  extraMap?.set(cleanModelId, created);
  return created;
}
