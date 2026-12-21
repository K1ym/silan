import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  CompartmentIdSchema,
  IdSchema,
  MemoryEmbeddingMetaSchema,
  MemoryScopeSchema,
  ShortHashSchema,
  SpaceIdSchema,
  VectorEntityKindSchema,
  VectorQuantKindSchema,
  type MemoryEmbeddingMeta,
  type MemoryScope,
  type VectorEntityKind,
  type VectorQuantKind,
} from "../../contracts/src/index.ts";
import { isCompartmentShreddedInDb } from "./checkpoints.ts";
import { escapeSqlLike } from "./fts.ts";
import { CompartmentShreddedError, MemoryValidationError } from "./types.ts";

const MAX_VECTOR_DIMS = 4096;
const SQLITE_IN_CHUNK_SIZE = 400;

export interface QuantizedInt8Vector { blob: Uint8Array; dims: number; normScale: number; }

export interface UpsertVectorInput {
  entityKind: VectorEntityKind; entityId: string; compartmentId: string;
  spaceId?: string | null; scope?: MemoryScope; botId?: string | null; modelId: string;
  vector?: readonly number[] | Float32Array; targetDims?: number;
  vectorBlob?: Uint8Array; dims?: number; quantKind?: VectorQuantKind; normScale?: number;
  contentHash?: string; contentText?: string; updatedAtMs?: number;
}

export interface VectorSearchTopKParams {
  queryVector: readonly number[] | Float32Array;
  entityKind?: VectorEntityKind; modelId?: string;
  compartmentIds?: readonly string[]; spaceIds?: readonly string[];
  excludedCompartmentIds?: readonly string[]; allowedEntityIds?: ReadonlySet<string>;
  limit?: number; minSimilarity?: number;
}

export interface VectorTopKHit {
  entityKind: VectorEntityKind; entityId: string; compartmentId: string;
  spaceId: string | null; modelId: string; dims: number; similarity: number;
}

export interface VectorIndexPort {
  upsertVector(input: UpsertVectorInput): MemoryEmbeddingMeta;
  deleteByCompartment(compartmentId: string, opts?: { botId?: string | null; entryIds?: readonly string[] }): number;
  deleteByEntity(entityKind: VectorEntityKind, entityId: string, modelId?: string): number;
  deleteNoteEmbeddingsInTx(noteIds: readonly string[]): number;
  searchTopK(params: VectorSearchTopKParams): VectorTopKHit[];
  verifyZeroResidue(compartmentId: string): { remainingRows: number; clean: boolean };
}

interface EmbeddingScanRow {
  entity_kind: VectorEntityKind; entity_id: string; compartment_id: string;
  space_id: string | null; model_id: string; dims: number;
  quant_kind: VectorQuantKind; vector_blob: Uint8Array;
}

export function initMemoryEmbeddingsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_embeddings (
      entity_kind TEXT NOT NULL CHECK(entity_kind IN ('memory', 'note_section', 'wiki_page', 'clip', 'deliberation')),
      entity_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      space_id TEXT,
      scope TEXT NOT NULL DEFAULT 'space',
      bot_id TEXT,
      model_id TEXT NOT NULL,
      dims INTEGER NOT NULL CHECK(dims >= 1 AND dims <= 4096),
      quant_kind TEXT NOT NULL DEFAULT 'int8' CHECK(quant_kind IN ('int8', 'float32')),
      vector_blob BLOB NOT NULL,
      norm_scale REAL NOT NULL,
      content_hash TEXT NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (entity_kind, entity_id, model_id)
    );
    CREATE INDEX IF NOT EXISTS idx_memory_embeddings_compartment ON memory_embeddings(compartment_id);
    CREATE INDEX IF NOT EXISTS idx_memory_embeddings_kind_space_model ON memory_embeddings(entity_kind, space_id, model_id);
    CREATE INDEX IF NOT EXISTS idx_memory_embeddings_bot ON memory_embeddings(bot_id);
  `);

  const hasEntries = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memory_entries'`).get();
  if (hasEntries !== undefined) {
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_memory_entries_delete_embeddings
      AFTER DELETE ON memory_entries
      BEGIN
        DELETE FROM memory_embeddings WHERE entity_kind = 'memory' AND entity_id = OLD.id;
      END;
    `);
  }
}

export function computeEmbeddingContentHash(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);
}

/** Validates finite values, applies optional MRL prefix truncation, L2-normalizes, and quantizes symmetrically to Int8. */
export function quantizeFloat32ToInt8(vec: readonly number[] | Float32Array, targetDims?: number): QuantizedInt8Vector {
  if (!vec || vec.length === 0) throw new MemoryValidationError("Vector must contain at least 1 finite number");
  if (targetDims !== undefined && (!Number.isInteger(targetDims) || targetDims < 1 || targetDims > MAX_VECTOR_DIMS)) {
    throw new MemoryValidationError(`targetDims must be an integer in [1, ${MAX_VECTOR_DIMS}]`);
  }
  for (let i = 0; i < vec.length; i++) {
    if (!Number.isFinite(vec[i])) throw new MemoryValidationError(`Vector contains non-finite value at index ${i}`);
  }
  const dims = targetDims !== undefined ? Math.min(vec.length, targetDims) : vec.length;
  if (dims < 1 || dims > MAX_VECTOR_DIMS) {
    throw new MemoryValidationError(`Vector dimensions must be in [1, ${MAX_VECTOR_DIMS}], got ${dims}`);
  }

  let sumSq = 0;
  for (let i = 0; i < dims; i++) sumSq += vec[i]! * vec[i]!;
  if (sumSq === 0) return { blob: new Uint8Array(dims), dims, normScale: 0 };

  const invNorm = 1 / Math.sqrt(sumSq);
  const normalized = new Float64Array(dims);
  let maxAbs = 0;
  for (let i = 0; i < dims; i++) {
    const n = vec[i]! * invNorm;
    normalized[i] = n;
    const abs = n < 0 ? -n : n;
    if (abs > maxAbs) maxAbs = abs;
  }
  if (maxAbs === 0) return { blob: new Uint8Array(dims), dims, normScale: 0 };

  const normScale = maxAbs / 127;
  const invScale = 127 / maxAbs;
  const q = new Int8Array(dims);
  for (let i = 0; i < dims; i++) {
    const rounded = Math.round(normalized[i]! * invScale);
    q[i] = rounded > 127 ? 127 : rounded < -127 ? -127 : rounded;
  }
  return { blob: new Uint8Array(q.buffer, q.byteOffset, q.byteLength), dims, normScale };
}

export function dequantizeInt8ToFloat32(blob: Uint8Array, normScale: number): Float32Array {
  if (!Number.isFinite(normScale) || normScale < 0) {
    throw new MemoryValidationError("normScale must be a finite non-negative number");
  }
  const int8 = new Int8Array(blob.buffer, blob.byteOffset, blob.byteLength);
  const out = new Float32Array(int8.length);
  for (let i = 0; i < int8.length; i++) out[i] = int8[i]! * normScale;
  return out;
}

export function dotProductInt8(a: Uint8Array, b: Uint8Array): number {
  if (a.byteLength !== b.byteLength) throw new MemoryValidationError(`Int8 vector length mismatch: ${a.byteLength} vs ${b.byteLength}`);
  const len = a.byteLength;
  if (len === 0) return 0;
  const ia = new Int8Array(a.buffer, a.byteOffset, len);
  const ib = new Int8Array(b.buffer, b.byteOffset, len);
  let dot = 0;
  for (let i = 0; i < len; i++) dot += ia[i]! * ib[i]!;
  return dot;
}

export function cosineSimilarityInt8(a: Uint8Array, b: Uint8Array): number {
  if (a.byteLength !== b.byteLength) throw new MemoryValidationError(`Int8 vector length mismatch: ${a.byteLength} vs ${b.byteLength}`);
  const len = a.byteLength;
  if (len === 0) return 0;
  const ia = new Int8Array(a.buffer, a.byteOffset, len);
  const ib = new Int8Array(b.buffer, b.byteOffset, len);
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < len; i++) {
    const va = ia[i]!, vb = ib[i]!;
    dot += va * vb; normA += va * va; normB += vb * vb;
  }
  if (normA === 0 || normB === 0) return 0;
  const sim = dot / Math.sqrt(normA * normB);
  return sim > 1 ? 1 : sim < -1 ? -1 : sim;
}

/** Fast 4x-unrolled inner-loop cosine similarity with precomputed query Int8Array and L2 norm. */
export function cosineSimilarityInt8Prepared(queryInt8: Int8Array, queryNormSqrt: number, candidateBlob: Uint8Array): number {
  const len = queryInt8.length;
  if (queryNormSqrt === 0 || candidateBlob.byteLength !== len) return 0;
  const cand = new Int8Array(candidateBlob.buffer, candidateBlob.byteOffset, len);
  let dot = 0, normCand = 0;
  const limit4 = len - 3;
  let i = 0;
  for (; i < limit4; i += 4) {
    const c0 = cand[i]!, c1 = cand[i + 1]!, c2 = cand[i + 2]!, c3 = cand[i + 3]!;
    dot += queryInt8[i]! * c0 + queryInt8[i + 1]! * c1 + queryInt8[i + 2]! * c2 + queryInt8[i + 3]! * c3;
    normCand += c0 * c0 + c1 * c1 + c2 * c2 + c3 * c3;
  }
  for (; i < len; i++) { const c = cand[i]!; dot += queryInt8[i]! * c; normCand += c * c; }
  if (normCand === 0) return 0;
  const sim = dot / (queryNormSqrt * Math.sqrt(normCand));
  return sim > 1 ? 1 : sim < -1 ? -1 : sim;
}

export function cosineSimilarityFloat32Blob(queryVec: readonly number[] | Float32Array, dims: number, candidateBlob: Uint8Array): number {
  if (queryVec.length < dims || candidateBlob.byteLength !== dims * 4) return 0;
  const view = new DataView(candidateBlob.buffer, candidateBlob.byteOffset, candidateBlob.byteLength);
  let dot = 0, normQ = 0, normC = 0;
  for (let i = 0; i < dims; i++) {
    const q = queryVec[i]!, c = view.getFloat32(i * 4, true);
    dot += q * c; normQ += q * q; normC += c * c;
  }
  if (normQ === 0 || normC === 0) return 0;
  const sim = dot / Math.sqrt(normQ * normC);
  return sim > 1 ? 1 : sim < -1 ? -1 : sim;
}

export function prepareInt8Query(
  queryVector: readonly number[] | Float32Array,
  dims: number,
): { int8: Int8Array; normSqrt: number } {
  const { blob } = quantizeFloat32ToInt8(queryVector, dims);
  const int8 = new Int8Array(blob.buffer, blob.byteOffset, blob.byteLength);
  let sumSq = 0;
  for (let i = 0; i < int8.length; i++) sumSq += int8[i]! * int8[i]!;
  return { int8, normSqrt: Math.sqrt(sumSq) };
}

/**
 * Deletes both page-level (`wiki_page`) and section-level (`note_section`: `<noteId>` and `<noteId>:*`)
 * embeddings without touching sibling prefix IDs (e.g. `note_10:sec_1`).
 */
export function deleteNoteEmbeddingsInTx(db: DatabaseSync, noteIds: readonly string[]): number {
  if (noteIds.length === 0) return 0;
  const uniqueIds = [...new Set(noteIds.map((id) => IdSchema.parse(id)))];
  const delStmt = db.prepare(
    `DELETE FROM memory_embeddings
     WHERE (entity_kind = 'wiki_page' AND entity_id = ?)
        OR (entity_kind = 'note_section' AND (entity_id = ? OR entity_id LIKE ? ESCAPE '\\'))`,
  );
  let deleted = 0;
  for (const noteId of uniqueIds) {
    deleted += Number(delStmt.run(noteId, noteId, `${escapeSqlLike(noteId)}:%`).changes);
  }
  return deleted;
}

/** Purges all embedding rows for `compartmentId` (and optionally `botId` / `entryIds`) inside a shred transaction. */
export function purgeCompartmentEmbeddingsInTx(
  db: DatabaseSync,
  compartmentId: string,
  opts?: { botId?: string | null; entryIds?: readonly string[] },
): number {
  const validCmp = CompartmentIdSchema.parse(compartmentId);
  let deleted = Number(db.prepare(`DELETE FROM memory_embeddings WHERE compartment_id = ?`).run(validCmp).changes);
  if (opts?.botId) {
    const validBotId = IdSchema.parse(opts.botId);
    deleted += Number(db.prepare(`DELETE FROM memory_embeddings WHERE bot_id = ?`).run(validBotId).changes);
  }
  if (opts?.entryIds && opts.entryIds.length > 0) {
    for (let i = 0; i < opts.entryIds.length; i += SQLITE_IN_CHUNK_SIZE) {
      const chunk = opts.entryIds.slice(i, i + SQLITE_IN_CHUNK_SIZE);
      const ph = chunk.map(() => "?").join(", ");
      deleted += Number(
        db.prepare(`DELETE FROM memory_embeddings WHERE entity_kind = 'memory' AND entity_id IN (${ph})`).run(...chunk).changes,
      );
    }
  }
  return deleted;
}

export class SqliteBlobVectorIndex implements VectorIndexPort {
  private readonly db: DatabaseSync;
  private readonly nowMs: () => number;

  constructor(db: DatabaseSync, nowMs: () => number = () => Date.now()) {
    this.db = db;
    this.nowMs = nowMs;
  }

  upsertVector(input: UpsertVectorInput): MemoryEmbeddingMeta {
    const entityKind = VectorEntityKindSchema.parse(input.entityKind);
    const entityId = IdSchema.parse(input.entityId);
    const compartmentId = CompartmentIdSchema.parse(input.compartmentId);
    if (isCompartmentShreddedInDb(this.db, compartmentId)) {
      throw new CompartmentShreddedError(compartmentId, "embedding_upsert");
    }
    const spaceId = SpaceIdSchema.nullable().parse(input.spaceId ?? null);
    const scope = MemoryScopeSchema.parse(input.scope ?? "space");
    const botId = IdSchema.nullable().parse(input.botId ?? null);
    const modelId = input.modelId?.trim();
    if (!modelId || modelId.length > 160) {
      throw new MemoryValidationError("modelId must be a non-empty string (<= 160 chars)");
    }

    let vectorBlob: Uint8Array;
    let dims: number;
    let quantKind: VectorQuantKind;
    let normScale: number;

    if (input.vector !== undefined) {
      const q = quantizeFloat32ToInt8(input.vector, input.targetDims);
      ({ blob: vectorBlob, dims, normScale } = q);
      quantKind = "int8";
    } else if (input.vectorBlob !== undefined) {
      quantKind = VectorQuantKindSchema.parse(input.quantKind ?? "int8");
      dims = input.dims ?? (quantKind === "int8" ? input.vectorBlob.byteLength : Math.floor(input.vectorBlob.byteLength / 4));
      if (!Number.isInteger(dims) || dims < 1 || dims > MAX_VECTOR_DIMS) {
        throw new MemoryValidationError(`Invalid vector dims: ${dims}`);
      }
      const expectedBytes = quantKind === "int8" ? dims : dims * 4;
      if (input.vectorBlob.byteLength !== expectedBytes) {
        throw new MemoryValidationError(`vectorBlob length (${input.vectorBlob.byteLength}) must equal ${expectedBytes}`);
      }
      normScale = input.normScale ?? 1;
      if (!Number.isFinite(normScale) || normScale < 0) {
        throw new MemoryValidationError("normScale must be a finite non-negative number");
      }
      vectorBlob = input.vectorBlob;
    } else {
      throw new MemoryValidationError("Either 'vector' or 'vectorBlob' must be provided");
    }

    const contentHash =
      input.contentHash !== undefined
        ? ShortHashSchema.parse(input.contentHash)
        : input.contentText !== undefined
          ? computeEmbeddingContentHash(input.contentText)
          : crypto.createHash("sha256").update(vectorBlob).digest("hex").slice(0, 16);
    const updatedAtMs = input.updatedAtMs ?? this.nowMs();

    this.db
      .prepare(
        `INSERT INTO memory_embeddings(
           entity_kind, entity_id, compartment_id, space_id, scope, bot_id,
           model_id, dims, quant_kind, vector_blob, norm_scale, content_hash, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(entity_kind, entity_id, model_id) DO UPDATE SET
           compartment_id = excluded.compartment_id, space_id = excluded.space_id, scope = excluded.scope,
           bot_id = excluded.bot_id, dims = excluded.dims, quant_kind = excluded.quant_kind,
           vector_blob = excluded.vector_blob, norm_scale = excluded.norm_scale,
           content_hash = excluded.content_hash, updated_at_ms = excluded.updated_at_ms`,
      )
      .run(entityKind, entityId, compartmentId, spaceId, scope, botId, modelId, dims, quantKind, vectorBlob, normScale, contentHash, updatedAtMs);

    return MemoryEmbeddingMetaSchema.parse({
      entityKind, entityId, compartmentId, spaceId, scope, botId, modelId, dims, quantKind, normScale, contentHash, updatedAtMs,
    });
  }

  deleteByCompartment(compartmentId: string, opts?: { botId?: string | null; entryIds?: readonly string[] }): number {
    return purgeCompartmentEmbeddingsInTx(this.db, compartmentId, opts);
  }

  deleteByEntity(entityKind: VectorEntityKind, entityId: string, modelId?: string): number {
    const validKind = VectorEntityKindSchema.parse(entityKind);
    const validId = IdSchema.parse(entityId);
    if (modelId !== undefined) {
      return Number(
        this.db.prepare(`DELETE FROM memory_embeddings WHERE entity_kind = ? AND entity_id = ? AND model_id = ?`).run(validKind, validId, modelId).changes,
      );
    }
    return Number(
      this.db.prepare(`DELETE FROM memory_embeddings WHERE entity_kind = ? AND entity_id = ?`).run(validKind, validId).changes,
    );
  }

  deleteNoteEmbeddingsInTx(noteIds: readonly string[]): number {
    return deleteNoteEmbeddingsInTx(this.db, noteIds);
  }

  searchTopK(params: VectorSearchTopKParams): VectorTopKHit[] {
    if (!params.queryVector || params.queryVector.length === 0) return [];
    const limit = Math.min(200, Math.max(1, Math.floor(params.limit ?? 20)));
    const minSim = params.minSimilarity ?? Number.NEGATIVE_INFINITY;
    const where: string[] = [];
    const sqlParams: Array<string | number> = [];

    if (params.entityKind) { where.push(`entity_kind = ?`); sqlParams.push(VectorEntityKindSchema.parse(params.entityKind)); }
    if (params.modelId) { where.push(`model_id = ?`); sqlParams.push(params.modelId); }
    if (params.compartmentIds?.length) { where.push(`compartment_id IN (${params.compartmentIds.map(() => "?").join(", ")})`); sqlParams.push(...params.compartmentIds); }
    if (params.spaceIds?.length) { where.push(`space_id IN (${params.spaceIds.map(() => "?").join(", ")})`); sqlParams.push(...params.spaceIds); }
    if (params.excludedCompartmentIds?.length) { where.push(`compartment_id NOT IN (${params.excludedCompartmentIds.map(() => "?").join(", ")})`); sqlParams.push(...params.excludedCompartmentIds); }

    const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT entity_kind, entity_id, compartment_id, space_id, model_id, dims, quant_kind, vector_blob FROM memory_embeddings ${whereClause}`)
      .all(...sqlParams) as unknown as EmbeddingScanRow[];

    const preparedByDims = new Map<number, { int8: Int8Array; normSqrt: number }>();
    let lastDims = -1;
    let lastPrepared: { int8: Int8Array; normSqrt: number } | null = null;
    const topK: VectorTopKHit[] = [];
    let minAcceptedSim = minSim;
    const qLen = params.queryVector.length;
    const allowedIds = params.allowedEntityIds;

    const findWorstIdx = (): number => {
      let worstIdx = 0;
      for (let j = 1; j < topK.length; j++) {
        const a = topK[j]!, b = topK[worstIdx]!;
        if (a.similarity < b.similarity || (a.similarity === b.similarity && a.entityId.localeCompare(b.entityId) > 0)) {
          worstIdx = j;
        }
      }
      return worstIdx;
    };

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      if (allowedIds && !allowedIds.has(row.entity_id)) continue;
      if (row.dims > qLen) continue;

      let similarity: number;
      if (row.quant_kind === "int8") {
        let prepared: { int8: Int8Array; normSqrt: number } | null | undefined =
          row.dims === lastDims ? lastPrepared : preparedByDims.get(row.dims);
        if (!prepared) {
          prepared = prepareInt8Query(params.queryVector, row.dims);
          preparedByDims.set(row.dims, prepared);
        }
        lastDims = row.dims;
        lastPrepared = prepared;
        similarity = cosineSimilarityInt8Prepared(prepared.int8, prepared.normSqrt, row.vector_blob);
      } else {
        similarity = cosineSimilarityFloat32Blob(params.queryVector, row.dims, row.vector_blob);
      }
      if (similarity < minAcceptedSim) continue;

      let existingIdx = -1;
      for (let j = 0; j < topK.length; j++) {
        const cur = topK[j]!;
        if (cur.entityKind === row.entity_kind && cur.entityId === row.entity_id) {
          existingIdx = j;
          break;
        }
      }
      if (existingIdx >= 0) {
        if (similarity > topK[existingIdx]!.similarity) {
          topK[existingIdx] = {
            entityKind: row.entity_kind, entityId: row.entity_id, compartmentId: row.compartment_id,
            spaceId: row.space_id, modelId: row.model_id, dims: row.dims, similarity,
          };
          if (topK.length === limit) minAcceptedSim = Math.max(minSim, topK[findWorstIdx()]!.similarity);
        }
        continue;
      }

      const hit: VectorTopKHit = {
        entityKind: row.entity_kind, entityId: row.entity_id, compartmentId: row.compartment_id,
        spaceId: row.space_id, modelId: row.model_id, dims: row.dims, similarity,
      };
      if (topK.length < limit) {
        topK.push(hit);
        if (topK.length === limit) minAcceptedSim = Math.max(minSim, topK[findWorstIdx()]!.similarity);
      } else {
        const worstIdx = findWorstIdx();
        const worst = topK[worstIdx]!;
        if (similarity > worst.similarity || (similarity === worst.similarity && row.entity_id.localeCompare(worst.entityId) < 0)) {
          topK[worstIdx] = hit;
          minAcceptedSim = Math.max(minSim, topK[findWorstIdx()]!.similarity);
        }
      }
    }

    return topK.sort((a, b) => b.similarity - a.similarity || a.entityId.localeCompare(b.entityId));
  }

  verifyZeroResidue(compartmentId: string): { remainingRows: number; clean: boolean } {
    const row = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM memory_embeddings WHERE compartment_id = ?`)
      .get(CompartmentIdSchema.parse(compartmentId)) as { cnt: number };
    const remainingRows = Number(row.cnt);
    return { remainingRows, clean: remainingRows === 0 };
  }
}
