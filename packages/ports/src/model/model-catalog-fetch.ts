import {
  ThinkingEffortSchema,
  type FetchedGatewayModelEntry,
  type FetchGatewayModelsResult,
  type GatewayApiFormat,
  type ThinkingEffort,
} from "../../../contracts/src/index.ts";
import { OutputRedactor, scrubSecretPatterns } from "../../../secrets/src/index.ts";
import { createSsrfSafeFetch, isStrictLoopbackHost, normalizeOriginTuple, type NetDnsLookupFn } from "../net/ssrf-dispatcher.ts";
import { GatewayUrlBlockedError, validateGatewayBaseUrl } from "./model-gateways.ts";

export const FETCH_MODELS_MAX_BYTES = 2 * 1024 * 1024;
export const FETCH_MODELS_TIMEOUT_MS = 10_000;

export class ModelCatalogFetchError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  constructor(code: string, message: string, httpStatus = 502) {
    super(message);
    this.name = "ModelCatalogFetchError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function parseThinkingEfforts(val: unknown): ThinkingEffort[] | undefined {
  if (!Array.isArray(val)) return undefined;
  const out: ThinkingEffort[] = [];
  const seen = new Set<ThinkingEffort>();
  for (const item of val) {
    const parsed = ThinkingEffortSchema.safeParse(item);
    if (!parsed.success || seen.has(parsed.data)) continue;
    seen.add(parsed.data);
    out.push(parsed.data);
    if (out.length >= 7) break;
  }
  return out.length > 0 ? out : undefined;
}

function toPosInt(val: unknown): number | undefined {
  if (typeof val !== "number" || !Number.isFinite(val) || val < 1) return undefined;
  return Math.floor(val);
}

function toNonNegFinite(val: unknown): number | undefined {
  if (typeof val !== "number" || !Number.isFinite(val) || val < 0) return undefined;
  return val;
}

function parseGatewayCost(raw: unknown): FetchedGatewayModelEntry["cost"] | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const input = toNonNegFinite(obj.input);
  const output = toNonNegFinite(obj.output);
  const cacheRead = toNonNegFinite(obj.cacheRead ?? obj.cache_read);
  const cacheWrite = toNonNegFinite(obj.cacheWrite ?? obj.cache_write);
  if (input === undefined && output === undefined && cacheRead === undefined && cacheWrite === undefined) {
    return undefined;
  }
  const cost = {
    input: input ?? 0,
    output: output ?? 0,
    cacheRead: cacheRead ?? 0,
    cacheWrite: cacheWrite ?? 0,
  };
  const hasPositive = cost.input > 0 || cost.output > 0 || cost.cacheRead > 0 || cost.cacheWrite > 0;
  return hasPositive ? cost : undefined;
}

async function readBoundedJson(res: Response, maxBytes: number): Promise<unknown> {
  const lenHdr = res.headers.get("content-length");
  if (lenHdr && /^\d+$/.test(lenHdr) && Number(lenHdr) > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new ModelCatalogFetchError("response_too_large", `Upstream model list exceeded ${maxBytes} bytes`, 413);
  }
  if (!res.body) return {};
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new ModelCatalogFetchError("response_too_large", `Upstream model list exceeded ${maxBytes} bytes`, 413);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const text = Buffer.concat(chunks, total).toString("utf8").trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ModelCatalogFetchError("invalid_json", "Upstream gateway returned invalid JSON for model list", 502);
  }
}

function parseOpenAiOrOllamaModels(raw: unknown): FetchedGatewayModelEntry[] {
  const out: FetchedGatewayModelEntry[] = [];
  const seen = new Set<string>();
  const add = (entry: FetchedGatewayModelEntry) => {
    const id = entry.id.trim().slice(0, 128);
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push({ ...entry, id });
  };
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const list = Array.isArray(obj.data) ? obj.data : Array.isArray(obj.models) ? obj.models : Array.isArray(raw) ? raw : [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    const rawId = typeof m.id === "string" ? m.id : typeof m.model === "string" ? m.model : typeof m.name === "string" ? m.name : "";
    if (!rawId.trim()) continue;
    const id = rawId.trim().replace(/^models\//, "");
    const name =
      typeof m.display_name === "string" ? m.display_name.trim()
      : typeof m.displayName === "string" ? m.displayName.trim()
      : typeof m.name === "string" && m.name.trim() !== id ? m.name.trim()
      : undefined;
    const ctx = toPosInt(m.context_window ?? m.contextWindow ?? m.context_length ?? m.inputTokenLimit);
    const clampedCtx = ctx !== undefined && ctx >= 1_000 ? Math.min(10_000_000, ctx) : undefined;
    const rawWorkingCtx = toPosInt(m.working_context_window ?? m.workingContextWindow);
    const clampedWorkingCtx =
      rawWorkingCtx !== undefined &&
      rawWorkingCtx >= 1_000 &&
      rawWorkingCtx <= (clampedCtx ?? 128_000)
        ? Math.min(10_000_000, rawWorkingCtx)
        : undefined;
    const maxTok = toPosInt(m.max_tokens ?? m.maxTokens ?? m.max_output_tokens ?? m.outputTokenLimit);
    const reasoning = typeof m.reasoning === "boolean" ? m.reasoning : typeof m.thinking === "boolean" ? m.thinking : undefined;
    const thinkingEfforts = parseThinkingEfforts(m.thinkingEfforts ?? m.thinking_efforts);
    const parsedCost = parseGatewayCost(m.cost);
    const pricingMode =
      parsedCost !== undefined
        ? ("known" as const)
        : m.free === true
          ? ("free" as const)
          : undefined;
    add({
      id,
      ...(name ? { name: name.slice(0, 160) } : {}),
      ...(clampedCtx !== undefined ? { contextWindow: clampedCtx } : {}),
      ...(clampedWorkingCtx !== undefined ? { workingContextWindow: clampedWorkingCtx } : {}),
      ...(maxTok !== undefined && maxTok >= 16 ? { maxTokens: Math.min(200_000, maxTok) } : {}),
      ...(reasoning !== undefined ? { reasoning } : {}),
      ...(thinkingEfforts ? { thinkingEfforts } : {}),
      ...(parsedCost ? { cost: parsedCost } : {}),
      ...(pricingMode ? { pricingMode } : {}),
    });
    if (out.length >= 2048) break;
  }
  return out;
}

function buildProbeUrls(baseUrl: string, apiFormat: GatewayApiFormat): { primary: string; fallback?: string } {
  const clean = baseUrl.replace(/\/+$/, "");
  const parsed = new URL(clean);
  if (apiFormat === "anthropic-messages") {
    const root = parsed.pathname.replace(/\/+$/, "").endsWith("/v1")
      ? `${parsed.origin}${parsed.pathname.replace(/\/v1\/?$/, "")}`
      : clean;
    return { primary: `${root.replace(/\/+$/, "")}/v1/models` };
  }
  if (apiFormat === "google-generative-ai") {
    const pathNoSlash = parsed.pathname.replace(/\/+$/, "");
    const geminiBase = !pathNoSlash || pathNoSlash === "/" ? `${parsed.origin}/v1beta` : clean;
    return { primary: `${geminiBase}/models` };
  }
  const ollamaRoot = clean.replace(/\/v1$/i, "");
  return { primary: `${clean}/models`, fallback: `${ollamaRoot}/api/tags` };
}

function buildAuthHeaders(apiFormat: GatewayApiFormat, apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json" };
  const key = apiKey?.trim();
  if (apiFormat === "anthropic-messages") {
    headers["anthropic-version"] = "2023-06-01";
    if (key) headers["x-api-key"] = key;
  } else if (apiFormat === "google-generative-ai") {
    if (key) headers["x-goog-api-key"] = key;
  } else if (key) {
    headers.authorization = `Bearer ${key}`;
  }
  return headers;
}

/**
 * Fetches upstream model metadata (`E0-M1`) through `validateGatewayBaseUrl` + DNS-pinned
 * `createSsrfSafeFetch` (`maxRedirects: 0`, `<= 2 MiB`, `<= 10s`), permanently blocking Silan's
 * own `daemonPort` & cloud IMDS while scrubbing any transient API key from all errors.
 */
export async function fetchUpstreamGatewayModels(params: {
  baseUrl: string;
  apiFormat?: GatewayApiFormat;
  apiKey?: string;
  daemonHost?: string;
  daemonPort?: number;
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
  dnsLookup?: NetDnsLookupFn;
  nowMs?: () => number;
}): Promise<FetchGatewayModelsResult> {
  const apiFormat = params.apiFormat ?? "openai-completions";
  const nowMs = params.nowMs ?? (() => Date.now());
  const timeoutMs = Math.min(FETCH_MODELS_TIMEOUT_MS, Math.max(200, Math.floor(params.timeoutMs ?? FETCH_MODELS_TIMEOUT_MS)));
  const maxBytes = Math.min(FETCH_MODELS_MAX_BYTES, Math.max(1024, Math.floor(params.maxBytes ?? FETCH_MODELS_MAX_BYTES)));

  const redactor = new OutputRedactor();
  if (params.apiKey && params.apiKey.length >= 4) redactor.register("fetch_api_key", params.apiKey);
  const scrub = (s: string) => scrubSecretPatterns(redactor.redactText(s));

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    // Normalize without forcing `/v1` onto Anthropic/Gemini paths while applying full gateway URL validation.
    const validatedForSsrf = validateGatewayBaseUrl(params.baseUrl, {
      daemonHost: params.daemonHost,
      daemonPort: params.daemonPort,
    });
    const rawParsed = new URL(params.baseUrl.trim());
    rawParsed.hash = "";
    rawParsed.search = "";
    const effectiveBase =
      apiFormat === "openai-completions" || apiFormat === "openai-responses"
        ? validatedForSsrf
        : rawParsed.toString().replace(/\/+$/, "");

    const originNorm = normalizeOriginTuple(effectiveBase);
    const localAllowlist = originNorm && isStrictLoopbackHost(originNorm.hostname) ? [originNorm.origin] : undefined;
    const ssrfFetch = createSsrfSafeFetch({
      daemonHost: params.daemonHost,
      daemonPort: params.daemonPort,
      allowPrivateLan: true,
      allowGatewayCgnat: true,
      localAllowlist,
      maxRedirects: 0,
      dnsLookup: params.dnsLookup,
    });

    timer = setTimeout(() => controller.abort(new Error("FetchModelsTimeout")), timeoutMs);
    timer.unref?.();
    const signal = params.signal ? AbortSignal.any([params.signal, controller.signal]) : controller.signal;

    const { primary, fallback } = buildProbeUrls(effectiveBase, apiFormat);
    const headers = buildAuthHeaders(apiFormat, params.apiKey);

    const attempt = async (url: string): Promise<{ ok: boolean; status: number; data?: unknown }> => {
      const res = await ssrfFetch(url, { method: "GET", headers, signal });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return { ok: false, status: res.status };
      }
      return { ok: true, status: res.status, data: await readBoundedJson(res, maxBytes) };
    };

    let first = await attempt(primary);
    if (!first.ok && fallback && (first.status === 404 || first.status === 405)) {
      const second = await attempt(fallback);
      if (second.ok) first = second;
    }
    if (!first.ok) {
      const httpStatus = first.status === 401 || first.status === 403 ? first.status : 502;
      throw new ModelCatalogFetchError("upstream_http_error", `Upstream gateway returned HTTP ${first.status}`, httpStatus);
    }

    return { models: parseOpenAiOrOllamaModels(first.data), fetchedAtMs: Math.max(0, Math.floor(nowMs())) };
  } catch (err) {
    if (err instanceof GatewayUrlBlockedError) {
      throw new GatewayUrlBlockedError(err.code, scrub(err.url), scrub(err.reason));
    }
    if (err instanceof ModelCatalogFetchError) {
      throw new ModelCatalogFetchError(err.code, scrub(err.message), err.httpStatus);
    }
    const msg = scrub(err instanceof Error ? err.message : String(err));
    if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "SsrfBlocked") {
      throw new ModelCatalogFetchError("ssrf_blocked", msg, 403);
    }
    if (controller.signal.aborted && !params.signal?.aborted) {
      throw new ModelCatalogFetchError("timeout", `Upstream model list timed out after ${timeoutMs}ms`, 504);
    }
    throw new ModelCatalogFetchError("fetch_failed", msg, 502);
  } finally {
    if (timer) clearTimeout(timer);
    redactor.clear();
  }
}
