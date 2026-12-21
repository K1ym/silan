import type { Models } from "@earendil-works/pi-ai";

export const DEFAULT_CONTEXT_WINDOW = 128_000;

export type ContextWindowSource = "override" | "pi-ai-catalog" | "builtin-table" | "fallback";

export interface ResolvedContextWindow {
  contextWindow: number;
  source: ContextWindowSource;
  matchedKey?: string;
  /** Resolved model catalog max output tokens when available (`RT-W2-B1` / `QA-W2-NB2`). */
  maxTokens?: number;
}

/**
 * Curated fallback table of real context windows for common frontier & open-source models,
 * used when a model ID is passed without an active pi-ai catalog entry.
 */
const BUILTIN_CONTEXT_WINDOWS: ReadonlyArray<readonly [prefix: string, windowTokens: number]> = [
  ["gemini-3", 1_048_576],
  ["gemini-2.5", 1_048_576],
  ["gemini-2.0", 1_048_576],
  ["gemini-1.5-pro", 2_097_152],
  ["gemini-1.5-flash", 1_048_576],
  ["gpt-4.1", 1_047_576],
  ["gpt-5", 400_000],
  ["o3", 200_000],
  ["o4-mini", 200_000],
  ["gpt-4o", 128_000],
  ["claude-opus-4", 200_000],
  ["claude-sonnet-4", 200_000],
  ["claude-haiku-4", 200_000],
  ["claude-3-7-sonnet", 200_000],
  ["claude-3.7-sonnet", 200_000],
  ["claude-3-5-sonnet", 200_000],
  ["claude-3.5-sonnet", 200_000],
  ["claude-3-5-haiku", 200_000],
  ["deepseek-chat", 128_000],
  ["deepseek-reasoner", 128_000],
  ["deepseek-v3", 128_000],
  ["deepseek-r1", 128_000],
  ["qwen3", 131_072],
  ["qwen-2.5", 131_072],
  ["qwen2.5", 131_072],
  ["llama-4", 1_048_576],
  ["llama-3.3", 131_072],
  ["mistral-large", 128_000],
];

function isValidWindow(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 1024;
}

function normalizeModelKey(modelId: string): string {
  return modelId
    .trim()
    .toLowerCase()
    .replace(/@latest$/, "")
    .replace(/-\d{8}$/, "");
}

/**
 * Resolves real context window W with strict precedence:
 * 1. Explicit user overrides (provider/model or model)
 * 2. pi-ai catalog model metadata
 * 3. Curated built-in model prefix table
 * 4. Safe 128k fallback
 */
function lookupCatalogMaxTokens(models: Models | undefined, provider: string | undefined, modelId: string): number | undefined {
  if (!models) return undefined;
  const pick = (n: unknown): number | undefined =>
    typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.ceil(n) : undefined;
  if (provider) {
    const direct = models.getModel(provider, modelId);
    const maxTok = pick(direct?.maxTokens);
    if (maxTok !== undefined) return maxTok;
  }
  for (const m of models.getModels()) {
    if (m.id === modelId) {
      const maxTok = pick(m.maxTokens);
      if (maxTok !== undefined) return maxTok;
    }
  }
  return undefined;
}

export function resolveContextWindow(params: {
  provider?: string;
  modelId: string;
  overrides?: Readonly<Record<string, number>>;
  models?: Models;
}): ResolvedContextWindow {
  const { provider, modelId, overrides, models } = params;
  const maxTokens = lookupCatalogMaxTokens(models, provider, modelId);
  const withMax = (res: ResolvedContextWindow): ResolvedContextWindow =>
    maxTokens !== undefined ? { ...res, maxTokens } : res;

  if (overrides) {
    if (provider) {
      const compositeKey = `${provider}/${modelId}`;
      if (isValidWindow(overrides[compositeKey])) {
        return withMax({ contextWindow: overrides[compositeKey], source: "override", matchedKey: compositeKey });
      }
    }
    if (isValidWindow(overrides[modelId])) {
      return withMax({ contextWindow: overrides[modelId], source: "override", matchedKey: modelId });
    }
  }

  if (models) {
    if (provider) {
      const direct = models.getModel(provider, modelId);
      if (direct && isValidWindow(direct.contextWindow)) {
        return withMax({
          contextWindow: direct.contextWindow,
          source: "pi-ai-catalog",
          matchedKey: `${provider}/${direct.id}`,
        });
      }
    }
    for (const m of models.getModels()) {
      if (m.id === modelId && isValidWindow(m.contextWindow)) {
        return withMax({
          contextWindow: m.contextWindow,
          source: "pi-ai-catalog",
          matchedKey: `${m.provider}/${m.id}`,
        });
      }
    }
  }

  const normalized = normalizeModelKey(modelId);
  for (const [prefix, win] of BUILTIN_CONTEXT_WINDOWS) {
    if (normalized === prefix || normalized.startsWith(`${prefix}-`) || normalized.startsWith(`${prefix}.`)) {
      return withMax({ contextWindow: win, source: "builtin-table", matchedKey: prefix });
    }
  }

  return withMax({ contextWindow: DEFAULT_CONTEXT_WINDOW, source: "fallback" });
}
