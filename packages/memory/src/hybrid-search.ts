import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import {
  HybridMemorySearchInputSchema,
  HybridMemorySearchResultSchema,
  type HybridMemorySearchHit,
  type HybridMemorySearchResult,
  type ProvenanceTierContract,
  type VectorQuantKind,
} from "../../contracts/src/index.ts";
import {
  cosineSimilarityFloat32Blob,
  cosineSimilarityInt8Prepared,
  prepareInt8Query,
} from "./embeddings.ts";
import { collectOneHopNeighbors } from "./provenance.ts";
import {
  buildVisibilityWhere,
  loadCompiledSuppressions,
  matchesCompiledSuppression,
  type CompiledSuppression,
  type NormalizedAccessContext,
} from "./query.ts";
import { mapMemoryEntryRow, type MemoryEntryRow } from "./schema.ts";
import { executeMemorySearch } from "./search.ts";
import type { ProjectedMemoryEntry } from "./types.ts";

export type HybridMemorySearchParams = z.input<typeof HybridMemorySearchInputSchema>;

export const PROVENANCE_BOOST: Readonly<Record<ProvenanceTierContract, number>> = {
  verified: 1.15,
  stated: 1.12,
  claimed: 1.0,
  inferred: 0.94,
  peer: 0.9,
};

const W_LEX = 1.0;
const W_VEC = 1.05;
const W_LINK = 0.45;
const RECENCY_HALF_LIFE_DAYS = 90;
const MS_PER_DAY = 86_400_000;
const MAX_LINK_SEEDS = 5;
const MAX_LINK_NEIGHBORS = 16;

interface VectorCandidateRow {
  entity_id: string;
  model_id: string;
  dims: number;
  quant_kind: VectorQuantKind;
  vector_blob: Uint8Array;
}

interface ScoredVectorCandidate {
  entityId: string;
  modelId: string;
  similarity: number;
}

interface CandidateAggregate {
  entry: ProjectedMemoryEntry;
  lexicalRank: number | null;
  vectorRank: number | null;
  vectorSimilarity: number | null;
  linkRank: number | null;
}

export function computeTemporalDecayFactor(
  entry: Pick<ProjectedMemoryEntry, "pinned" | "confidence" | "decayScore" | "recordedAtMs">,
  asOfMs: number,
): number {
  if (entry.pinned) return 1.0;
  const ageDays = Math.max(0, (asOfMs - entry.recordedAtMs) / MS_PER_DAY);
  const recencyDecay = Math.exp(-Math.LN2 * (ageDays / RECENCY_HALF_LIFE_DAYS));
  const raw = entry.confidence * entry.decayScore * recencyDecay;
  return 0.55 + 0.45 * Math.min(1, Math.max(0, raw));
}

function hydrateAuthorizedEntriesById(
  db: DatabaseSync,
  ids: readonly string[],
  whereSql: string,
  visParams: readonly (string | number)[],
  compiledSuppressions: readonly CompiledSuppression[],
  strictCmps: ReadonlySet<string>,
  entryCache: Map<string, ProjectedMemoryEntry>,
): Map<string, ProjectedMemoryEntry> {
  const result = new Map<string, ProjectedMemoryEntry>();
  const missing: string[] = [];

  for (const id of ids) {
    const cached = entryCache.get(id);
    if (cached) {
      result.set(id, cached);
    } else {
      missing.push(id);
    }
  }

  if (missing.length > 0) {
    const ph = missing.map(() => "?").join(", ");
    const rows = db
      .prepare(`SELECT e.* FROM memory_entries e WHERE e.id IN (${ph}) AND ${whereSql}`)
      .all(...missing, ...visParams) as unknown as MemoryEntryRow[];
    for (const row of rows) {
      const entry = mapMemoryEntryRow(row);
      if (matchesCompiledSuppression(compiledSuppressions, entry, strictCmps) !== null) continue;
      entryCache.set(entry.id, entry);
      result.set(entry.id, entry);
    }
  }

  return result;
}

function runVectorRoute(
  db: DatabaseSync,
  queryVector: readonly number[],
  modelId: string | undefined,
  whereSql: string,
  visParams: readonly (string | number)[],
  compiledSuppressions: readonly CompiledSuppression[],
  strictCmps: ReadonlySet<string>,
  entryCache: Map<string, ProjectedMemoryEntry>,
  vecLimit: number,
): { hits: Array<{ entry: ProjectedMemoryEntry; similarity: number; modelId: string }>; resolvedModelId: string | null } {
  const modelClause = modelId ? ` AND m.model_id = ?` : "";
  const sql = `
    SELECT m.entity_id, m.model_id, m.dims, m.quant_kind, m.vector_blob
    FROM memory_embeddings m
    INNER JOIN memory_entries e ON e.id = m.entity_id
    WHERE m.entity_kind = 'memory' AND ${whereSql}${modelClause}
  `;
  let rows = db
    .prepare(sql)
    .all(...visParams, ...(modelId ? [modelId] : [])) as unknown as VectorCandidateRow[];

  if (rows.length === 0) {
    return { hits: [], resolvedModelId: null };
  }

  // Never mix cosine similarities across two distinct embedding model spaces when caller omits modelId.
  if (!modelId) {
    const distinctModels = new Set<string>();
    for (const r of rows) distinctModels.add(r.model_id);
    if (distinctModels.size > 1) {
      const exactDimModels = new Set<string>();
      for (const r of rows) {
        if (r.dims === queryVector.length) exactDimModels.add(r.model_id);
      }
      if (exactDimModels.size === 1) {
        const chosenModel = [...exactDimModels][0]!;
        rows = rows.filter((r) => r.model_id === chosenModel);
      } else {
        return { hits: [], resolvedModelId: null };
      }
    }
  }

  const preparedByDims = new Map<number, { int8: Int8Array; normSqrt: number }>();
  let lastDims = -1;
  let lastPrepared: { int8: Int8Array; normSqrt: number } | null = null;
  const qLen = queryVector.length;
  const keepCap = compiledSuppressions.length === 0 ? vecLimit : Number.POSITIVE_INFINITY;
  const topCandidates: ScoredVectorCandidate[] = [];
  let minAcceptedSim = 0;
  const bestByEntity = keepCap === Number.POSITIVE_INFINITY ? new Map<string, ScoredVectorCandidate>() : null;

  const findWorstCandIdx = (): number => {
    let worstIdx = 0;
    for (let j = 1; j < topCandidates.length; j++) {
      const a = topCandidates[j]!, b = topCandidates[worstIdx]!;
      if (a.similarity < b.similarity || (a.similarity === b.similarity && a.entityId.localeCompare(b.entityId) > 0)) worstIdx = j;
    }
    return worstIdx;
  };

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.dims > qLen) continue;

    let similarity: number;
    if (row.quant_kind === "int8") {
      let prepared: { int8: Int8Array; normSqrt: number } | null | undefined =
        row.dims === lastDims ? lastPrepared : preparedByDims.get(row.dims);
      if (!prepared) {
        prepared = prepareInt8Query(queryVector, row.dims);
        preparedByDims.set(row.dims, prepared);
      }
      lastDims = row.dims;
      lastPrepared = prepared;
      similarity = cosineSimilarityInt8Prepared(prepared.int8, prepared.normSqrt, row.vector_blob);
    } else {
      similarity = cosineSimilarityFloat32Blob(queryVector, row.dims, row.vector_blob);
    }

    if (!(similarity > 0) || similarity < minAcceptedSim) continue;

    if (bestByEntity) {
      const prev = bestByEntity.get(row.entity_id);
      if (!prev || similarity > prev.similarity) {
        bestByEntity.set(row.entity_id, { entityId: row.entity_id, modelId: row.model_id, similarity });
      }
      continue;
    }

    let existingIdx = -1;
    for (let j = 0; j < topCandidates.length; j++) {
      if (topCandidates[j]!.entityId === row.entity_id) { existingIdx = j; break; }
    }
    if (existingIdx >= 0) {
      if (similarity > topCandidates[existingIdx]!.similarity) {
        topCandidates[existingIdx] = { entityId: row.entity_id, modelId: row.model_id, similarity };
        if (topCandidates.length === keepCap) minAcceptedSim = topCandidates[findWorstCandIdx()]!.similarity;
      }
      continue;
    }
    if (topCandidates.length < keepCap) {
      topCandidates.push({ entityId: row.entity_id, modelId: row.model_id, similarity });
      if (topCandidates.length === keepCap) minAcceptedSim = topCandidates[findWorstCandIdx()]!.similarity;
    } else {
      const worstIdx = findWorstCandIdx();
      const worst = topCandidates[worstIdx]!;
      if (similarity > worst.similarity || (similarity === worst.similarity && row.entity_id.localeCompare(worst.entityId) < 0)) {
        topCandidates[worstIdx] = { entityId: row.entity_id, modelId: row.model_id, similarity };
        minAcceptedSim = topCandidates[findWorstCandIdx()]!.similarity;
      }
    }
  }

  const rawScored = bestByEntity ? [...bestByEntity.values()] : topCandidates;
  if (rawScored.length === 0) {
    return { hits: [], resolvedModelId: null };
  }

  const scored = rawScored.sort(
    (a, b) => b.similarity - a.similarity || a.entityId.localeCompare(b.entityId),
  );

  const hits: Array<{ entry: ProjectedMemoryEntry; similarity: number; modelId: string }> = [];
  const batchSize = Math.max(vecLimit * 2, 64);

  for (let offset = 0; offset < scored.length && hits.length < vecLimit; offset += batchSize) {
    const slice = scored.slice(offset, offset + batchSize);
    const hydrated = hydrateAuthorizedEntriesById(
      db,
      slice.map((s) => s.entityId),
      whereSql,
      visParams,
      compiledSuppressions,
      strictCmps,
      entryCache,
    );
    for (const item of slice) {
      if (hits.length >= vecLimit) break;
      const entry = hydrated.get(item.entityId);
      if (!entry) continue;
      hits.push({ entry, similarity: item.similarity, modelId: item.modelId });
    }
  }

  const resolvedModelId = hits.length > 0 ? (modelId ?? hits[0]!.modelId) : null;
  return { hits, resolvedModelId };
}

function hasNonZeroVectorMagnitude(vec: readonly number[] | undefined): boolean {
  if (!vec || vec.length === 0) return false;
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i]!;
    if (!Number.isFinite(v)) return false;
    sumSq += v * v;
  }
  return sumSq > 1e-18;
}

export interface HybridRetrievalAvailability {
  readonly retrievalMode: "hybrid" | "lexical_only";
  readonly modelId: string | null;
  readonly availableModelIds: string[];
  readonly vectorCount: number;
  readonly reason: string;
}

/**
 * Honestly inspects whether usable SQLite BLOB embeddings exist for the requested model/scope.
 * Never claims `"hybrid"` when no embeddings are indexed or configured (`retrievalMode: "lexical_only"`).
 */
export function inspectHybridRetrievalAvailability(
  db: DatabaseSync,
  opts?: { modelId?: string | null; compartmentIds?: readonly string[]; spaceId?: string | null },
): HybridRetrievalAvailability {
  const hasTable = db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memory_embeddings'`)
    .get();
  if (!hasTable) {
    return {
      retrievalMode: "lexical_only",
      modelId: null,
      availableModelIds: [],
      vectorCount: 0,
      reason: "memory_embeddings table not initialized; using lexical_only",
    };
  }
  const where: string[] = [`entity_kind = 'memory'`];
  const params: Array<string> = [];
  const requestedModel = opts?.modelId?.trim() || null;
  if (requestedModel) {
    where.push(`model_id = ?`);
    params.push(requestedModel);
  }
  if (opts?.spaceId) {
    where.push(`space_id = ?`);
    params.push(opts.spaceId);
  }
  if (opts?.compartmentIds && opts.compartmentIds.length > 0) {
    where.push(`compartment_id IN (${opts.compartmentIds.map(() => "?").join(", ")})`);
    params.push(...opts.compartmentIds);
  }
  const rows = db
    .prepare(
      `SELECT model_id, COUNT(*) AS cnt
       FROM memory_embeddings
       WHERE ${where.join(" AND ")}
       GROUP BY model_id
       ORDER BY cnt DESC, model_id ASC`,
    )
    .all(...params) as Array<{ model_id: string; cnt: number }>;

  if (rows.length === 0) {
    return {
      retrievalMode: "lexical_only",
      modelId: null,
      availableModelIds: [],
      vectorCount: 0,
      reason: requestedModel
        ? `No stored embeddings found for model '${requestedModel}'; falling back honestly to lexical_only`
        : "No stored embeddings found; falling back honestly to lexical_only",
    };
  }
  const total = rows.reduce((sum, r) => sum + Number(r.cnt), 0);
  const availableModelIds = rows.map((r) => r.model_id);
  const resolved = requestedModel ?? availableModelIds[0]!;
  return {
    retrievalMode: "hybrid",
    modelId: resolved,
    availableModelIds,
    vectorCount: total,
    reason: `Found ${total} SQLite BLOB embeddings for model '${resolved}'`,
  };
}

/**
 * Executes 4-Route Weighted RRF Hybrid Memory Search (Lexical + Semantic Vector + Temporal/Provenance + 1-Hop Links)
 * under fail-closed SQL visibility pre-filtering and NFKC suppression enforcement.
 * Returns both the validated contract result and matched `ProjectedMemoryEntry[]` for real-name audit logging.
 */
export function executeHybridMemorySearchWithEntries(
  db: DatabaseSync,
  params: HybridMemorySearchParams,
  ctx: NormalizedAccessContext,
  asOfMs: number,
): { result: HybridMemorySearchResult; entries: ProjectedMemoryEntry[] } {
  const startMs = performance.now();
  const parsed = HybridMemorySearchInputSchema.parse(params);
  const limit = parsed.limit;
  const rrfK = parsed.rrfK;
  const includeArchived = parsed.includeArchived || ctx.disclosure.includeArchived;
  const validAtMs = parsed.validAtMs ?? ctx.validAtMs ?? undefined;
  const routeLimit = Math.min(100, Math.max(limit * 3, 40));

  const { whereSql, params: visParams } = buildVisibilityWhere(ctx, asOfMs, {
    layers: parsed.layers,
    scopes: parsed.scopes,
    includeArchived,
    validAtMs,
    ...(parsed.targetRef !== undefined ? { targetRef: parsed.targetRef } : {}),
  });
  const compiledSuppressions = loadCompiledSuppressions(db);
  const strictCmps = ctx.strictCompartmentId ? new Set([ctx.strictCompartmentId]) : new Set<string>();
  const entryCache = new Map<string, ProjectedMemoryEntry>();
  const candidates = new Map<string, CandidateAggregate>();

  const ensureCandidate = (entry: ProjectedMemoryEntry): CandidateAggregate => {
    entryCache.set(entry.id, entry);
    let agg = candidates.get(entry.id);
    if (!agg) {
      agg = { entry, lexicalRank: null, vectorRank: null, vectorSimilarity: null, linkRank: null };
      candidates.set(entry.id, agg);
    }
    return agg;
  };

  // Route A: Lexical (CJK Trigram FTS5 + short-token LIKE)
  const lexicalHits = executeMemorySearch(
    db,
    {
      query: parsed.query,
      limit: routeLimit,
      layers: parsed.layers,
      scopes: parsed.scopes,
      includeArchived,
      validAtMs,
      ...(parsed.targetRef !== undefined ? { targetRef: parsed.targetRef } : {}),
    },
    ctx,
    asOfMs,
  );
  for (let i = 0; i < lexicalHits.length; i++) {
    const agg = ensureCandidate(lexicalHits[i]!.entry);
    agg.lexicalRank = i + 1;
  }

  // Route B: Semantic Vector (SQL visibility-prefiltered Int8/Float32 cosine Top-K)
  // Honestly stays `"lexical_only"` with `modelId: null` if queryVector is missing, degenerate zero-norm, or unmatched.
  let retrievalMode: "hybrid" | "lexical_only" = "lexical_only";
  let resolvedModelId: string | null = null;
  if (hasNonZeroVectorMagnitude(parsed.queryVector)) {
    const vecRoute = runVectorRoute(
      db,
      parsed.queryVector!,
      parsed.modelId,
      whereSql,
      visParams,
      compiledSuppressions,
      strictCmps,
      entryCache,
      routeLimit,
    );
    if (vecRoute.hits.length > 0 && vecRoute.resolvedModelId !== null) {
      retrievalMode = "hybrid";
      resolvedModelId = vecRoute.resolvedModelId;
      for (let i = 0; i < vecRoute.hits.length; i++) {
        const hit = vecRoute.hits[i]!;
        const agg = ensureCandidate(hit.entry);
        agg.vectorRank = i + 1;
        agg.vectorSimilarity = hit.similarity;
      }
    }
  }

  // Route D: Bounded 1-hop Provenance Link Expansion (top-5 seeds, <= 16 strictly visible neighbors)
  if (parsed.expandLinks && candidates.size > 0) {
    const seeds = [...candidates.values()]
      .map((c) => ({
        id: c.entry.id,
        compartmentId: c.entry.compartmentId,
        score:
          (c.lexicalRank !== null ? W_LEX / (rrfK + c.lexicalRank) : 0) +
          (c.vectorRank !== null ? W_VEC / (rrfK + c.vectorRank) : 0),
      }))
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
      .slice(0, MAX_LINK_SEEDS);

    const rawNeighbors = collectOneHopNeighbors(db, seeds, 32);
    if (rawNeighbors.length > 0) {
      const authorizedNeighbors = hydrateAuthorizedEntriesById(
        db,
        rawNeighbors.map((n) => n.neighborId),
        whereSql,
        visParams,
        compiledSuppressions,
        strictCmps,
        entryCache,
      );
      let linkRank = 0;
      for (const neighbor of rawNeighbors) {
        if (linkRank >= MAX_LINK_NEIGHBORS) break;
        const entry = authorizedNeighbors.get(neighbor.neighborId);
        if (!entry) continue;
        linkRank += 1;
        const agg = ensureCandidate(entry);
        if (agg.linkRank === null) {
          agg.linkRank = linkRank;
        }
      }
    }
  }

  // Route C (Temporal Decay + Pinned + Provenance) + 4-Route Weighted RRF Fusion
  const ranked: Array<{ entry: ProjectedMemoryEntry; hit: HybridMemorySearchHit }> = [];
  for (const agg of candidates.values()) {
    const matchSources: Array<"lexical" | "vector" | "link"> = [];
    let rrfBase = 0;
    if (agg.lexicalRank !== null) {
      rrfBase += W_LEX / (rrfK + agg.lexicalRank);
      matchSources.push("lexical");
    }
    if (agg.vectorRank !== null) {
      rrfBase += W_VEC / (rrfK + agg.vectorRank);
      matchSources.push("vector");
    }
    if (agg.linkRank !== null) {
      rrfBase += W_LINK / (rrfK + agg.linkRank);
      matchSources.push("link");
    }
    if (matchSources.length === 0) continue;

    const decayFactor = computeTemporalDecayFactor(agg.entry, asOfMs);
    const provenanceBoost = PROVENANCE_BOOST[agg.entry.provenance];
    const rrfScore = rrfBase * decayFactor * provenanceBoost;

    ranked.push({
      entry: agg.entry,
      hit: {
        memoryId: agg.entry.id,
        compartmentId: agg.entry.compartmentId,
        spaceId: agg.entry.spaceId ?? null,
        scope: agg.entry.scope,
        layer: agg.entry.layer,
        title: agg.entry.title,
        content: agg.entry.content,
        provenance: agg.entry.provenance,
        evidenceQuote: agg.entry.evidenceQuote,
        ...(agg.entry.sourceRef !== undefined ? { sourceRef: agg.entry.sourceRef } : {}),
        pinned: agg.entry.pinned,
        confidence: agg.entry.confidence,
        decayScore: agg.entry.decayScore,
        tags: agg.entry.tags,
        recordedAtMs: agg.entry.recordedAtMs,
        rrfScore: Number(rrfScore.toFixed(8)),
        lexicalRank: agg.lexicalRank,
        vectorRank: agg.vectorRank,
        vectorSimilarity: agg.vectorSimilarity !== null ? Number(agg.vectorSimilarity.toFixed(6)) : null,
        linkRank: agg.linkRank,
        decayFactor: Number(decayFactor.toFixed(6)),
        provenanceBoost,
        matchSources,
      },
    });
  }

  ranked.sort(
    (a, b) =>
      b.hit.rrfScore - a.hit.rrfScore ||
      Number(b.hit.pinned) - Number(a.hit.pinned) ||
      b.hit.recordedAtMs - a.hit.recordedAtMs ||
      a.hit.memoryId.localeCompare(b.hit.memoryId),
  );

  const sliced = ranked.slice(0, limit);
  const latencyMs = Number(Math.max(0, performance.now() - startMs).toFixed(3));
  const result = HybridMemorySearchResultSchema.parse({
    retrievalMode,
    rrfK,
    modelId: resolvedModelId,
    latencyMs,
    hits: sliced.map((s) => s.hit),
  });

  return { result, entries: sliced.map((s) => s.entry) };
}

export function executeHybridMemorySearch(
  db: DatabaseSync,
  params: HybridMemorySearchParams,
  ctx: NormalizedAccessContext,
  asOfMs: number,
): HybridMemorySearchResult {
  return executeHybridMemorySearchWithEntries(db, params, ctx, asOfMs).result;
}
