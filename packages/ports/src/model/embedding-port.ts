import {
  EmbeddingBatchResultSchema,
  type EmbeddingBatchResult,
  type GatewayApiFormat,
  type ModelCatalogDocument,
} from "../../../contracts/src/index.ts";
import { OutputRedactor, scrubSecretPatterns } from "../../../secrets/src/index.ts";
import {
  createSsrfSafeFetch,
  isStrictLoopbackHost,
  normalizeOriginTuple,
  type NetDnsLookupFn,
} from "../net/ssrf-dispatcher.ts";
import { findCatalogModelEntry } from "./model-catalog.ts";
import { GatewayUrlBlockedError, validateGatewayBaseUrl } from "./model-gateways.ts";

export const EMBED_MAX_BYTES = 8 * 1024 * 1024;
export const EMBED_TIMEOUT_MS = 15_000;
const ERROR_SNIPPET_MAX_BYTES = 1024;

export interface EmbedTextsInput {
  texts: readonly string[];
  targetDims?: number;
  signal?: AbortSignal;
}

export interface EmbeddingPort {
  readonly mode: "remote" | "lexical_only";
  readonly modelId?: string | null;
  embedTexts(input: EmbedTextsInput): Promise<EmbeddingBatchResult>;
}

export interface QuantizedEmbeddingVector {
  int8: Int8Array;
  dims: number;
  normScale: number;
  int8Base64: string;
}

export class EmbeddingPortError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  constructor(code: string, message: string, httpStatus = 502) {
    super(message);
    this.name = "EmbeddingPortError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

/**
 * Applies optional MRL prefix truncation, L2 renormalization, and symmetric Int8 quantization
 * (`int8[i] = clamp(-127..127, round(u[i] / normScale))`, where `normScale = maxAbs / 127`).
 */
export function quantizeEmbeddingVector(vec: readonly number[], targetDims?: number): QuantizedEmbeddingVector {
  if (!Array.isArray(vec) || vec.length === 0) {
    throw new EmbeddingPortError("empty_vector", "Cannot quantize an empty embedding vector", 502);
  }
  const dims = targetDims !== undefined ? Math.min(vec.length, Math.max(1, Math.floor(targetDims))) : vec.length;

  let sumSq = 0;
  for (let i = 0; i < dims; i++) {
    const v = vec[i];
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new EmbeddingPortError("invalid_vector_value", `Embedding coordinate ${i} is not a finite number`, 502);
    }
    sumSq += v * v;
  }

  const l2Norm = Math.sqrt(sumSq);
  const unit = new Float64Array(dims);
  let maxAbs = 0;
  if (l2Norm > 0) {
    for (let i = 0; i < dims; i++) {
      const u = vec[i] / l2Norm;
      unit[i] = u;
      const a = Math.abs(u);
      if (a > maxAbs) maxAbs = a;
    }
  }

  const int8 = new Int8Array(dims);
  const normScale = maxAbs > 0 ? maxAbs / 127 : 0;
  if (normScale > 0) {
    for (let i = 0; i < dims; i++) {
      const q = Math.round(unit[i] / normScale);
      int8[i] = q > 127 ? 127 : q < -127 ? -127 : q;
    }
  }

  const int8Base64 = Buffer.from(int8.buffer, int8.byteOffset, int8.byteLength).toString("base64");
  return { int8, dims, normScale, int8Base64 };
}

/** Honest lexical-only fallback port used when no embedding model or gateway is configured. */
export function createLexicalOnlyEmbeddingPort(reason = "embedding_not_configured"): EmbeddingPort {
  const cleanReason = reason.trim().slice(0, 240) || "embedding_not_configured";
  return {
    mode: "lexical_only",
    modelId: null,
    async embedTexts(): Promise<EmbeddingBatchResult> {
      return EmbeddingBatchResultSchema.parse({
        retrievalMode: "lexical_only",
        modelId: null,
        dims: 0,
        quantKind: "int8",
        vectors: [],
        usageTokens: 0,
        estimatedCostUsd: 0,
        reason: cleanReason,
      });
    },
  };
}

export interface CreateGatewayEmbeddingPortOptions {
  baseUrl: string;
  modelId: string;
  apiFormat?: GatewayApiFormat;
  apiKey?: string;
  supportsMrl?: boolean;
  targetDims?: number;
  pricePerMillionInputUsd?: number;
  localOnly?: boolean;
  daemonHost?: string;
  daemonPort?: number;
  timeoutMs?: number;
  maxBytes?: number;
  dnsLookup?: NetDnsLookupFn;
  catalog?: ModelCatalogDocument;
}

async function readBoundedBytes(res: Response, maxBytes: number, truncate: boolean): Promise<string> {
  if (!truncate) {
    const lenHdr = res.headers.get("content-length");
    if (lenHdr && /^\d+$/.test(lenHdr) && Number(lenHdr) > maxBytes) {
      await res.body?.cancel().catch(() => {});
      throw new EmbeddingPortError("response_too_large", `Upstream embedding response exceeded ${maxBytes} bytes`, 413);
    }
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        if (truncate) {
          if (remaining > 0) chunks.push(value.subarray(0, remaining));
          total = maxBytes;
          await reader.cancel().catch(() => {});
          break;
        }
        await reader.cancel().catch(() => {});
        throw new EmbeddingPortError("response_too_large", `Upstream embedding response exceeded ${maxBytes} bytes`, 413);
      }
      chunks.push(value);
      total += value.byteLength;
      if (truncate && total >= maxBytes) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } catch (err) {
    if (!truncate) throw err;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

function parseJsonOrThrow(rawText: string, label: string): unknown {
  try {
    return JSON.parse(rawText);
  } catch {
    throw new EmbeddingPortError("invalid_json", `Upstream ${label} returned invalid JSON`, 502);
  }
}

function parseOpenAiPayload(
  raw: unknown,
  expectedCount: number,
): { vectors: Array<{ textIndex: number; values: number[] }>; usageTokens: number } {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  if (!obj || !Array.isArray(obj.data) || obj.data.length === 0) {
    throw new EmbeddingPortError("invalid_payload", "Upstream OpenAI embedding response missing data array", 502);
  }
  const items: Array<{ textIndex: number; values: number[] }> = [];
  for (let i = 0; i < obj.data.length; i++) {
    const rec = obj.data[i] && typeof obj.data[i] === "object" ? (obj.data[i] as Record<string, unknown>) : null;
    if (!rec || !Array.isArray(rec.embedding)) continue;
    const idx = typeof rec.index === "number" && Number.isInteger(rec.index) && rec.index >= 0 ? rec.index : i;
    items.push({ textIndex: idx, values: rec.embedding as number[] });
  }
  if (items.length !== expectedCount) {
    throw new EmbeddingPortError("vector_count_mismatch", `Expected ${expectedCount} vectors, received ${items.length}`, 502);
  }
  items.sort((a, b) => a.textIndex - b.textIndex);
  const usage = obj.usage && typeof obj.usage === "object" ? (obj.usage as Record<string, unknown>) : null;
  const rawTok = usage?.total_tokens ?? usage?.prompt_tokens ?? 0;
  const usageTokens = typeof rawTok === "number" && Number.isFinite(rawTok) && rawTok >= 0 ? Math.floor(rawTok) : 0;
  return { vectors: items, usageTokens };
}

function parseOllamaPayload(
  raw: unknown,
  expectedCount: number,
): { vectors: Array<{ textIndex: number; values: number[] }>; usageTokens: number } {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  const list = obj && Array.isArray(obj.embeddings)
    ? obj.embeddings
    : obj && Array.isArray(obj.embedding) && expectedCount === 1
      ? [obj.embedding]
      : null;
  if (!list || list.length !== expectedCount) {
    throw new EmbeddingPortError("vector_count_mismatch", `Expected ${expectedCount} Ollama embedding vectors`, 502);
  }
  const vectors = list.map((v, i) => {
    if (!Array.isArray(v)) throw new EmbeddingPortError("invalid_payload", `Ollama vector ${i} is not an array`, 502);
    return { textIndex: i, values: v as number[] };
  });
  const rawTok = obj?.prompt_eval_count ?? 0;
  const usageTokens = typeof rawTok === "number" && Number.isFinite(rawTok) && rawTok >= 0 ? Math.floor(rawTok) : 0;
  return { vectors, usageTokens };
}

async function buildUpstreamHttpError(res: Response, scrub: (s: string) => string): Promise<EmbeddingPortError> {
  const snippet = scrub((await readBoundedBytes(res, ERROR_SNIPPET_MAX_BYTES, true)).replace(/\s+/g, " ").trim());
  const status = res.status === 401 || res.status === 403 ? res.status : 502;
  const msg = snippet
    ? `Upstream embedding gateway returned HTTP ${res.status}: ${snippet}`
    : `Upstream embedding gateway returned HTTP ${res.status}`;
  return new EmbeddingPortError("upstream_http_error", msg, status);
}

function buildEmbedHeaders(apiFormat: GatewayApiFormat, apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json", "content-type": "application/json" };
  const key = apiKey?.trim();
  if (!key) return headers;
  if (apiFormat === "google-generative-ai") headers["x-goog-api-key"] = key;
  else if (apiFormat === "anthropic-messages") headers["x-api-key"] = key;
  else headers.authorization = `Bearer ${key}`;
  return headers;
}

/**
 * Creates an SSRF-protected remote gateway `EmbeddingPort` supporting OpenAI-compatible
 * `POST {baseUrl}/embeddings` (with MRL `dimensions`) and graceful Ollama `POST {root}/api/embed`
 * fallback on 404/405, plus client-side MRL truncation, L2 renormalization, Int8 quantization,
 * catalog cost estimation, and zero-key-leak error scrubbing.
 */
export function createGatewayEmbeddingPort(opts: CreateGatewayEmbeddingPortOptions): EmbeddingPort {
  const modelId = opts.modelId.trim();
  if (!modelId) throw new EmbeddingPortError("invalid_model_id", "Embedding modelId must be non-empty", 400);
  const apiFormat = opts.apiFormat ?? "openai-completions";
  const timeoutMs = Math.min(60_000, Math.max(200, Math.floor(opts.timeoutMs ?? EMBED_TIMEOUT_MS)));
  const maxBytes = Math.min(32 * 1024 * 1024, Math.max(1024, Math.floor(opts.maxBytes ?? EMBED_MAX_BYTES)));

  const validatedBaseUrl = validateGatewayBaseUrl(opts.baseUrl, {
    daemonHost: opts.daemonHost,
    daemonPort: opts.daemonPort,
    apiFormat,
  });

  const catalogEntry = findCatalogModelEntry(modelId, opts.catalog, "embedding");
  const supportsMrl = opts.supportsMrl ?? catalogEntry?.supportsMrl ?? false;
  const localOnly = opts.localOnly ?? catalogEntry?.localOnly ?? false;
  const pricePerMillion = localOnly ? 0 : (opts.pricePerMillionInputUsd ?? catalogEntry?.pricePerMillionInputUsd ?? 0);
  const defaultTargetDims = opts.targetDims ?? (supportsMrl ? catalogEntry?.recommendedDims : undefined);

  const originNorm = normalizeOriginTuple(validatedBaseUrl);
  const localAllowlist = originNorm && isStrictLoopbackHost(originNorm.hostname) ? [originNorm.origin] : undefined;
  const ssrfFetch = createSsrfSafeFetch({
    daemonHost: opts.daemonHost,
    daemonPort: opts.daemonPort,
    allowPrivateLan: true,
    allowGatewayCgnat: true,
    localAllowlist,
    maxRedirects: 0,
    dnsLookup: opts.dnsLookup,
  });

  const cleanBase = validatedBaseUrl.replace(/\/+$/, "");
  const openAiUrl = `${cleanBase}/embeddings`;
  const ollamaUrl = `${cleanBase.replace(/\/v1$/i, "")}/api/embed`;

  return {
    mode: "remote",
    modelId,
    async embedTexts(input: EmbedTextsInput): Promise<EmbeddingBatchResult> {
      if (input.texts.length === 0) {
        return EmbeddingBatchResultSchema.parse({
          retrievalMode: "hybrid", modelId, dims: 0, quantKind: "int8", vectors: [], usageTokens: 0, estimatedCostUsd: 0,
        });
      }

      const redactor = new OutputRedactor();
      const trimmedKey = opts.apiKey?.trim();
      if (trimmedKey && trimmedKey.length >= 4) redactor.register("embedding_api_key", trimmedKey);
      const scrub = (s: string) => scrubSecretPatterns(redactor.redactText(s));

      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | null = null;

      try {
        timer = setTimeout(() => controller.abort(new Error("EmbeddingTimeout")), timeoutMs);
        timer.unref?.();
        const signal = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal;
        const headers = buildEmbedHeaders(apiFormat, trimmedKey);
        const requestedDims = input.targetDims ?? defaultTargetDims;

        const openAiBody: Record<string, unknown> = { model: modelId, input: [...input.texts] };
        if (supportsMrl && requestedDims !== undefined) openAiBody.dimensions = Math.max(1, Math.floor(requestedDims));

        const primaryRes = await ssrfFetch(openAiUrl, { method: "POST", headers, body: JSON.stringify(openAiBody), signal });
        let parsedBatch: { vectors: Array<{ textIndex: number; values: number[] }>; usageTokens: number };

        if (primaryRes.ok) {
          const text = await readBoundedBytes(primaryRes, maxBytes, false);
          parsedBatch = parseOpenAiPayload(parseJsonOrThrow(text, "gateway"), input.texts.length);
        } else if (primaryRes.status === 404 || primaryRes.status === 405) {
          await primaryRes.body?.cancel().catch(() => {});
          const ollamaRes = await ssrfFetch(ollamaUrl, {
            method: "POST",
            headers,
            body: JSON.stringify({ model: modelId, input: [...input.texts] }),
            signal,
          });
          if (!ollamaRes.ok) throw await buildUpstreamHttpError(ollamaRes, scrub);
          const text = await readBoundedBytes(ollamaRes, maxBytes, false);
          parsedBatch = parseOllamaPayload(parseJsonOrThrow(text, "Ollama /api/embed"), input.texts.length);
        } else {
          throw await buildUpstreamHttpError(primaryRes, scrub);
        }

        const quantized = parsedBatch.vectors.map((item) => {
          const truncateDims =
            supportsMrl && requestedDims !== undefined && item.values.length > requestedDims
              ? Math.max(1, Math.floor(requestedDims))
              : undefined;
          const q = quantizeEmbeddingVector(item.values, truncateDims);
          return { textIndex: item.textIndex, dims: q.dims, normScale: q.normScale, int8Base64: q.int8Base64 };
        });

        const estimatedCostUsd =
          localOnly || pricePerMillion <= 0 || parsedBatch.usageTokens <= 0
            ? 0
            : Number(((parsedBatch.usageTokens / 1_000_000) * pricePerMillion).toFixed(10));

        return EmbeddingBatchResultSchema.parse({
          retrievalMode: "hybrid",
          modelId,
          dims: quantized[0]?.dims ?? 0,
          quantKind: "int8",
          vectors: quantized,
          usageTokens: parsedBatch.usageTokens,
          estimatedCostUsd,
        });
      } catch (err) {
        if (err instanceof GatewayUrlBlockedError) throw new GatewayUrlBlockedError(err.code, scrub(err.url), scrub(err.reason));
        if (err instanceof EmbeddingPortError) throw new EmbeddingPortError(err.code, scrub(err.message), err.httpStatus);
        const msg = scrub(err instanceof Error ? err.message : String(err));
        if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "SsrfBlocked") {
          throw new EmbeddingPortError("ssrf_blocked", msg, 403);
        }
        if (controller.signal.aborted && !input.signal?.aborted) {
          throw new EmbeddingPortError("timeout", `Upstream embedding request timed out after ${timeoutMs}ms`, 504);
        }
        throw new EmbeddingPortError("embed_failed", msg, 502);
      } finally {
        if (timer) clearTimeout(timer);
        redactor.clear();
      }
    },
  };
}
