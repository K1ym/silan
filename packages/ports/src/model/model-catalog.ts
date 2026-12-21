import fs from "node:fs";
import {
  DetectEmbeddingsResultSchema,
  ModelCatalogDocumentSchema,
  type DetectedEmbeddingCandidate,
  type DetectEmbeddingsResult,
  type GatewayApiFormat,
  type ModelCapabilityType,
  type ModelCatalogDocument,
  type ModelCatalogEntry,
} from "../../../contracts/src/index.ts";
import type { NetDnsLookupFn } from "../net/ssrf-dispatcher.ts";
import { createGatewayEmbeddingPort } from "./embedding-port.ts";
import { fetchUpstreamGatewayModels } from "./model-catalog-fetch.ts";

const DEFAULT_CATALOG_URL = new URL("../../../../config/models/model-catalog.json", import.meta.url);

const RELAY_PREFIXES = [
  "openai/", "newapi/", "oneapi/", "one-api/", "new-api/", "google/", "models/", "siliconflow/",
  "pro/", "openrouter/", "dashscope/", "aliyun/", "azure/", "cohere/", "jina/", "jinaai/",
  "voyage/", "voyageai/", "ollama/", "local/", "anthropic/", "deepseek/",
] as const;

const NON_EMBEDDING_EXCLUSIONS = [
  "rerank", "reranker", "whisper", "tts", "asr", "transcribe", "speech", "moderation", "dall-e",
] as const;

const HEURISTIC_PREFIX_TOKENS = ["bge-", "gte-", "e5-"] as const;
const ZH_TIER_SCORE: Readonly<Record<string, number>> = { sota: 50, strong: 38, good: 26, basic: 14, unknown: 8 };
const MULTILINGUAL_SCORE: Readonly<Record<string, number>> = { sota: 8, strong: 5, good: 3, basic: 1 };
const MATCH_BONUS: Readonly<Record<DetectedEmbeddingCandidate["matchedBy"], number>> = {
  exact: 4, alias: 3, pattern: 2, heuristic: 0,
};
const ZH_TIER_LABEL: Readonly<Record<string, string>> = {
  sota: "中文检索 SOTA", strong: "中文检索优秀", good: "中文检索良好", basic: "基础检索可用",
};

let cachedBuiltinCatalog: ModelCatalogDocument | null = null;

/**
 * Loads and validates the built-in multi-category model capability catalog via runtime fs read
 * (never a static relative import outside `packages/`, preserving `BOUNDARY-3`).
 */
export function loadBuiltinModelCatalog(catalogPath?: string): ModelCatalogDocument {
  if (!catalogPath && cachedBuiltinCatalog) return cachedBuiltinCatalog;
  const raw = catalogPath ? fs.readFileSync(catalogPath, "utf8") : fs.readFileSync(DEFAULT_CATALOG_URL, "utf8");
  const parsed = ModelCatalogDocumentSchema.parse(JSON.parse(raw));
  if (!catalogPath) cachedBuiltinCatalog = parsed;
  return parsed;
}

/** Filters a validated model catalog document by optional capability category. */
export function filterModelCatalog(
  catalog: ModelCatalogDocument,
  modelType?: ModelCapabilityType,
): ModelCatalogDocument {
  return {
    ...catalog,
    entries: modelType ? catalog.entries.filter((e) => e.modelType === modelType) : [...catalog.entries],
  };
}

interface NormalizedModelId {
  rawLower: string;
  tagStripped: string;
  relayStripped: string;
  baseName: string;
}

function stripOllamaTag(idLower: string): string {
  const idx = idLower.lastIndexOf(":");
  if (idx <= 0) return idLower;
  const tag = idLower.slice(idx + 1);
  return tag === "latest" || /^v\d[a-z0-9._-]*$/.test(tag) ? idLower.slice(0, idx) : idLower;
}

function stripRelayPrefixes(idLower: string): string {
  let cur = idLower;
  for (let changed = true; changed;) {
    changed = false;
    for (const prefix of RELAY_PREFIXES) {
      if (cur.startsWith(prefix) && cur.length > prefix.length) {
        cur = cur.slice(prefix.length);
        changed = true;
        break;
      }
    }
  }
  return cur;
}

function normalizeGatewayModelId(rawId: string): NormalizedModelId {
  const rawLower = rawId.trim().toLowerCase();
  const tagStripped = stripOllamaTag(rawLower);
  const relayStripped = stripRelayPrefixes(tagStripped);
  const slash = relayStripped.lastIndexOf("/");
  const baseName = slash >= 0 && slash + 1 < relayStripped.length ? relayStripped.slice(slash + 1) : relayStripped;
  return { rawLower, tagStripped, relayStripped, baseName };
}

/** Iterative two-pointer glob matcher (`*` wildcard) with zero dynamic RegExp construction. */
function matchesWildcardPattern(text: string, pattern: string): boolean {
  const p = pattern.trim().toLowerCase();
  if (!p) return false;
  if (!p.includes("*")) return text === p || text.includes(p);
  let ti = 0;
  let pi = 0;
  let starIdx = -1;
  let matchIdx = 0;
  while (ti < text.length) {
    if (pi < p.length && p[pi] === text[ti]) {
      ti++;
      pi++;
    } else if (pi < p.length && p[pi] === "*") {
      starIdx = pi++;
      matchIdx = ti;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      ti = ++matchIdx;
    } else {
      return false;
    }
  }
  while (pi < p.length && p[pi] === "*") pi++;
  return pi === p.length;
}

function hasNonEmbeddingExclusion(idLower: string): boolean {
  return NON_EMBEDDING_EXCLUSIONS.some((token) => idLower.includes(token));
}

function hasPrefixToken(text: string, token: string): boolean {
  return text.startsWith(token) || text.includes(`/${token}`) || text.includes(`-${token}`) || text.includes(`_${token}`);
}

function isHeuristicEmbeddingModel(norm: NormalizedModelId): boolean {
  if (hasNonEmbeddingExclusion(norm.rawLower)) return false;
  return [norm.relayStripped, norm.baseName].some(
    (t) => t.includes("embed") || HEURISTIC_PREFIX_TOKENS.some((tok) => hasPrefixToken(t, tok)),
  );
}

function inferProviderFamily(rawId: string): string {
  const lower = rawId.trim().toLowerCase();
  const slash = lower.indexOf("/");
  if (slash > 0) {
    const first = lower.slice(0, slash).trim();
    if (first && !RELAY_PREFIXES.includes(`${first}/` as (typeof RELAY_PREFIXES)[number])) return first.slice(0, 64);
  }
  return "custom";
}

function matchEntryInSubset(
  norm: NormalizedModelId,
  entries: readonly ModelCatalogEntry[],
): { entry: ModelCatalogEntry; matchedBy: "exact" | "alias" | "pattern" } | null {
  const exactForms = [norm.rawLower, norm.tagStripped, norm.relayStripped];
  for (const entry of entries) {
    const idLower = entry.id.toLowerCase();
    const idNorm = stripRelayPrefixes(idLower);
    if (exactForms.some((c) => c === idLower || c === idNorm)) return { entry, matchedBy: "exact" };
  }
  const aliasForms = [norm.rawLower, norm.tagStripped, norm.relayStripped, norm.baseName];
  for (const entry of entries) {
    const idLower = entry.id.toLowerCase();
    const slash = idLower.lastIndexOf("/");
    const entryBase = slash >= 0 ? idLower.slice(slash + 1) : idLower;
    if (entryBase !== idLower && aliasForms.includes(entryBase)) return { entry, matchedBy: "alias" };
    if (entry.aliases.some((a) => aliasForms.includes(a.toLowerCase()))) return { entry, matchedBy: "alias" };
  }
  const patternForms = [norm.relayStripped, norm.tagStripped, norm.baseName];
  for (const entry of entries) {
    if (entry.matchPatterns.some((pat) => patternForms.some((t) => matchesWildcardPattern(t, pat)))) {
      return { entry, matchedBy: "pattern" };
    }
  }
  return null;
}

/** Looks up a single model ID against the catalog (optionally constrained by `modelType`). */
export function findCatalogModelEntry(
  modelId: string,
  catalog: ModelCatalogDocument = loadBuiltinModelCatalog(),
  modelType?: ModelCapabilityType,
): ModelCatalogEntry | null {
  const trimmed = modelId.trim();
  if (!trimmed) return null;
  const subset = modelType ? catalog.entries.filter((e) => e.modelType === modelType) : catalog.entries;
  return matchEntryInSubset(normalizeGatewayModelId(trimmed), subset)?.entry ?? null;
}

function computeRecommendedScore(params: {
  zhRetrievalTier: DetectedEmbeddingCandidate["zhRetrievalTier"];
  multilingualTier?: "sota" | "strong" | "good" | "basic";
  supportsMrl: boolean;
  recommendedDims: number;
  pricePerMillionInputUsd: number | null;
  matchedBy: DetectedEmbeddingCandidate["matchedBy"];
}): number {
  const zhScore = ZH_TIER_SCORE[params.zhRetrievalTier] ?? 8;
  const multiScore = params.multilingualTier ? (MULTILINGUAL_SCORE[params.multilingualTier] ?? 0) : 0;
  const mrlScore = params.supportsMrl && params.recommendedDims <= 512 ? 18 : params.supportsMrl ? 12 : 0;
  const priceScore =
    params.pricePerMillionInputUsd === null
      ? 0
      : params.pricePerMillionInputUsd === 0
        ? 14
        : Math.max(0, 14 - Math.min(14, Math.log10(1 + params.pricePerMillionInputUsd * 50) * 10));
  return Math.round((zhScore + multiScore + mrlScore + priceScore + MATCH_BONUS[params.matchedBy]) * 100) / 100;
}

function buildCatalogReason(entry: ModelCatalogEntry, recommendedDims: number): string {
  const parts: string[] = [];
  if (entry.zhRetrievalTier && ZH_TIER_LABEL[entry.zhRetrievalTier]) parts.push(ZH_TIER_LABEL[entry.zhRetrievalTier]);
  if (entry.supportsMrl) parts.push(`支持 MRL ${recommendedDims} 维紧凑存储`);
  else if (entry.defaultDims) parts.push(`${entry.defaultDims} 维固定输出`);
  parts.push(entry.localOnly || entry.pricePerMillionInputUsd === 0 ? "本地零成本" : `约 $${entry.pricePerMillionInputUsd}/百万 tokens`);
  return parts.join("；").slice(0, 300);
}

/**
 * Matches gateway-reported model IDs against the built-in capability catalog, strictly excluding
 * rerank/chat/ASR models, ranking embedding candidates by Chinese retrieval quality, MRL support,
 * and cost efficiency.
 */
export function matchGatewayModelsAgainstCatalog(
  gatewayModels: readonly (string | { id: string; name?: string })[],
  catalog: ModelCatalogDocument = loadBuiltinModelCatalog(),
): DetectedEmbeddingCandidate[] {
  const embeddingEntries = catalog.entries.filter((e) => e.modelType === "embedding");
  const nonEmbeddingEntries = catalog.entries.filter((e) => e.modelType !== "embedding");
  const seenIds = new Set<string>();
  const rawCandidates: Array<Omit<DetectedEmbeddingCandidate, "recommendedRank">> = [];

  for (const item of gatewayModels) {
    const rawId = (typeof item === "string" ? item : item.id).trim();
    const rawName = typeof item === "string" ? undefined : item.name?.trim();
    if (!rawId || rawId.length > 160 || seenIds.has(rawId)) continue;
    seenIds.add(rawId);

    const norm = normalizeGatewayModelId(rawId);
    if (matchEntryInSubset(norm, nonEmbeddingEntries) !== null) continue;

    const matched = !hasNonEmbeddingExclusion(norm.rawLower) ? matchEntryInSubset(norm, embeddingEntries) : null;
    if (matched) {
      const { entry, matchedBy } = matched;
      const defaultDims = entry.defaultDims ?? null;
      const recommendedDims = entry.recommendedDims ?? (defaultDims !== null ? Math.min(4096, defaultDims) : 512);
      const zhTier = entry.zhRetrievalTier ?? "unknown";
      rawCandidates.push({
        gatewayModelId: rawId,
        matchedCatalogId: entry.id,
        matchedBy,
        displayName: entry.displayName,
        providerFamily: entry.providerFamily,
        defaultDims,
        recommendedDims,
        supportsMrl: entry.supportsMrl,
        pricePerMillionInputUsd: entry.pricePerMillionInputUsd,
        zhRetrievalTier: zhTier,
        recommendedScore: computeRecommendedScore({
          zhRetrievalTier: zhTier,
          multilingualTier: entry.multilingualTier,
          supportsMrl: entry.supportsMrl,
          recommendedDims,
          pricePerMillionInputUsd: entry.pricePerMillionInputUsd,
          matchedBy,
        }),
        reason: buildCatalogReason(entry, recommendedDims),
      });
      continue;
    }

    if (isHeuristicEmbeddingModel(norm)) {
      rawCandidates.push({
        gatewayModelId: rawId,
        matchedCatalogId: null,
        matchedBy: "heuristic",
        displayName: (rawName && rawName.length <= 160 ? rawName : rawId).slice(0, 160),
        providerFamily: inferProviderFamily(rawId),
        defaultDims: null,
        recommendedDims: 512,
        supportsMrl: false,
        pricePerMillionInputUsd: null,
        zhRetrievalTier: "unknown",
        recommendedScore: computeRecommendedScore({
          zhRetrievalTier: "unknown",
          supportsMrl: false,
          recommendedDims: 512,
          pricePerMillionInputUsd: null,
          matchedBy: "heuristic",
        }),
        reason: "按名称启发式识别为向量模型，维度与费用待实际调用确认",
      });
    }
  }

  rawCandidates.sort((a, b) => {
    if (b.recommendedScore !== a.recommendedScore) return b.recommendedScore - a.recommendedScore;
    const pa = a.pricePerMillionInputUsd ?? Number.POSITIVE_INFINITY;
    const pb = b.pricePerMillionInputUsd ?? Number.POSITIVE_INFINITY;
    return pa !== pb ? pa - pb : a.gatewayModelId.localeCompare(b.gatewayModelId);
  });

  return rawCandidates.map((cand, idx) => ({ ...cand, recommendedRank: idx + 1 }));
}

export interface DetectGatewayEmbeddingsParams {
  baseUrl: string;
  apiFormat?: GatewayApiFormat;
  apiKey?: string;
  probeUnknownDims?: boolean;
  daemonHost?: string;
  daemonPort?: number;
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
  dnsLookup?: NetDnsLookupFn;
  nowMs?: () => number;
  catalog?: ModelCatalogDocument;
}

/**
 * Discovers embedding-capable models on an upstream gateway using `fetchUpstreamGatewayModels`
 * (full SSRF / DNS-pinning / daemon self-loop / zero-key-leak protection) and optionally probes
 * at most one unknown heuristic candidate to determine its true embedding dimensionality.
 */
export async function detectGatewayEmbeddings(params: DetectGatewayEmbeddingsParams): Promise<DetectEmbeddingsResult> {
  const fetched = await fetchUpstreamGatewayModels({
    baseUrl: params.baseUrl,
    apiFormat: params.apiFormat,
    apiKey: params.apiKey,
    daemonHost: params.daemonHost,
    daemonPort: params.daemonPort,
    timeoutMs: params.timeoutMs,
    maxBytes: params.maxBytes,
    signal: params.signal,
    dnsLookup: params.dnsLookup,
    nowMs: params.nowMs,
  });

  const catalog = params.catalog ?? loadBuiltinModelCatalog();
  const candidates = matchGatewayModelsAgainstCatalog(fetched.models, catalog);

  if (params.probeUnknownDims === true && candidates.length > 0) {
    const probeIdx = candidates.findIndex((c) => c.matchedBy === "heuristic" && c.defaultDims === null);
    if (probeIdx !== -1) {
      const target = candidates[probeIdx];
      try {
        const probePort = createGatewayEmbeddingPort({
          baseUrl: params.baseUrl,
          apiFormat: params.apiFormat,
          apiKey: params.apiKey,
          modelId: target.gatewayModelId,
          supportsMrl: false,
          daemonHost: params.daemonHost,
          daemonPort: params.daemonPort,
          timeoutMs: Math.min(5_000, params.timeoutMs ?? 5_000),
          dnsLookup: params.dnsLookup,
          catalog,
        });
        const probeRes = await probePort.embedTexts({ texts: ["ping"], signal: params.signal });
        if (probeRes.dims >= 1 && probeRes.dims <= 8192) {
          candidates[probeIdx] = {
            ...target,
            defaultDims: probeRes.dims,
            recommendedDims: Math.min(4096, probeRes.dims),
            reason: `按名称启发式识别为向量模型；实测 ${probeRes.dims} 维输出`,
          };
        }
      } catch {
        // Probe failed gracefully; preserve heuristic metadata with zero key leakage.
      }
    }
  }

  return DetectEmbeddingsResultSchema.parse({
    retrievalMode: candidates.length === 0 ? "lexical_only" : "hybrid",
    recommended: candidates[0] ?? null,
    candidates,
    totalGatewayModels: fetched.models.length,
    fetchedAtMs: fetched.fetchedAtMs,
  });
}
