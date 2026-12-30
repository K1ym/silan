import type { DatabaseSync } from "node:sqlite";
import type { VectorQuantKind } from "../../contracts/src/index.ts";
import { dequantizeInt8ToFloat32 } from "./embeddings.ts";
import { normalizeForMatch } from "./query.ts";

// Pure SQLite BLOB CJK Semantic Clustering Anti-Collapse Guardrails (zero sqlite-vec)
export const DEFAULT_CJK_MAX_CLUSTER_SIZE = 8;
export const DEFAULT_CJK_QUANTILE_THRESHOLD = 0.8;
export const DEFAULT_CJK_MIN_CENTERED_COSINE = 0.42;
export const DEFAULT_CJK_MIN_LEXICAL_OVERLAP = 0.18;
export const DEFAULT_CJK_MIN_RAW_COSINE_NO_CENTERING = 0.85;

const CJK_RUN_RX = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g;
const LATIN_TOKEN_RX = /[a-z0-9][a-z0-9_.-]{1,47}/g;
const WIKILINK_RX = /\[\[([^\]|#\r\n]+)(?:#[^\]|\r\n]+)?(?:\|[^\]\r\n]+)?\]\]/g;
const ENTITY_CODE_RX = /\b(?:[A-Z]{2,8}[-_][A-Z0-9-]{2,24}|ISBN[\s:-]*[0-9X-]{9,17}|#\d{2,10})\b/gi;

const SYSTEM_TAG_PREFIXES = [
  "src:", "daily:", "turn:", "consolidated:", "temporal:", "preference:", "trial:",
  "dimension:", "level:", "provenance:", "status:", "exception:", "feedback:",
  "override:", "valid_from:", "valid_until:", "target_ref:", "actor:", "revert:",
] as const;

const LEXICAL_STOPWORDS = new Set([
  "the", "and", "for", "that", "with", "this", "from", "into", "when", "then",
  "are", "was", "were", "will", "would", "could", "should", "have", "has", "been",
  "about", "over", "under", "very", "just", "only", "also", "more", "most",
  "我们", "你们", "他们", "这个", "那个", "这些", "那些", "一个", "一些", "什么",
  "因为", "所以", "但是", "然后", "以及", "或者", "关于", "进行", "已经", "可以",
  "需要", "应该", "一般", "通常", "目前", "当前", "记录", "内容", "情况", "问题",
]);

export interface CjkClusterItem {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly tags?: readonly string[];
  readonly vector?: readonly number[] | Float32Array;
  readonly vectorBlob?: Uint8Array;
  readonly quantKind?: VectorQuantKind;
  readonly normScale?: number;
  readonly dims?: number;
  readonly modelId?: string;
  readonly wikilinks?: readonly string[];
  readonly backlinkTargets?: readonly string[];
  readonly entities?: readonly string[];
}

export interface CjkClusteringGuardOptions {
  /** Guardrail #2: Hard max cluster size (default 8, minimum 2). */
  readonly maxClusterSize?: number;
  /** Guardrail #1: Within-batch empirical quantile threshold on centered cosine (default 0.80). */
  readonly quantileThreshold?: number;
  /** Guardrail #1: Minimum mean-centered cosine floor (default 0.42). */
  readonly minCenteredCosine?: number;
  /** Guardrail #3: Minimum CJK trigram/token overlap for lexical corroboration (default 0.18). */
  readonly minLexicalOverlap?: number;
  readonly minRawCosineWhenNoCentering?: number;
  readonly requireVectorWhenPresent?: boolean;
}

export interface CalibratedBatchVectors {
  readonly sampleSize: number;
  readonly unitVectors: ReadonlyMap<string, Float64Array>;
  readonly centeredVectors: ReadonlyMap<string, Float64Array>;
  readonly modelIds: ReadonlyMap<string, string>;
  readonly rawMeanCosine: number | null;
  readonly centeredQuantileThreshold: number | null;
  readonly effectiveCenteredThreshold: number;
  readonly anisotropyDetected: boolean;
  readonly centeringActive: boolean;
}

export interface CjkPairVerificationResult {
  readonly canCluster: boolean;
  readonly rawCosine: number | null;
  readonly centeredCosine: number | null;
  readonly calibratedThreshold: number | null;
  readonly passesVectorCalibration: boolean;
  readonly lexicalOverlap: number;
  readonly sharedTrigrams: string[];
  readonly sharedLinks: string[];
  readonly sharedEntities: string[];
  readonly passesCorroboration: boolean;
  readonly rejectReason?: string;
}

export interface CjkClusterGroup<T extends CjkClusterItem> {
  readonly clusterId: string;
  readonly anchorId: string;
  readonly members: T[];
  readonly splitFromOversized: boolean;
  readonly avgCenteredCosine: number | null;
  readonly avgLexicalOverlap: number;
}

export interface CjkClusterResult<T extends CjkClusterItem> {
  readonly clusters: CjkClusterGroup<T>[];
  readonly rejectedPairCount: number;
  readonly forcedSplitCount: number;
  readonly calibration: {
    readonly sampleSize: number;
    readonly rawMeanCosine: number | null;
    readonly centeredQuantileThreshold: number | null;
    readonly effectiveCenteredThreshold: number;
    readonly anisotropyDetected: boolean;
  };
}

export interface LoadedDbEntityVector {
  readonly entityId: string;
  readonly modelId: string;
  readonly dims: number;
  readonly quantKind: VectorQuantKind;
  readonly normScale: number;
  readonly vectorBlob: Uint8Array;
}

/** Loads pure SQLite BLOB embeddings (`Int8` / `Float32`) for a bounded ID list (zero `sqlite-vec`). */
export function loadMemoryVectorsForIds(
  db: DatabaseSync,
  entityKind: "memory" | "wiki_page" | "note_section",
  entityIds: readonly string[],
  modelId?: string,
): Map<string, LoadedDbEntityVector> {
  const out = new Map<string, LoadedDbEntityVector>();
  const uniqueIds = [...new Set(entityIds.filter(Boolean))];
  if (uniqueIds.length === 0) return out;
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memory_embeddings'`).get()) return out;

  for (let i = 0; i < uniqueIds.length; i += 400) {
    const chunk = uniqueIds.slice(i, i + 400);
    const ph = chunk.map(() => "?").join(", ");
    const modelClause = modelId ? ` AND model_id = ?` : "";
    const rows = db
      .prepare(
        `SELECT entity_id, model_id, dims, quant_kind, norm_scale, vector_blob
         FROM memory_embeddings WHERE entity_kind = ? AND entity_id IN (${ph})${modelClause}
         ORDER BY updated_at_ms DESC`,
      )
      .all(entityKind, ...chunk, ...(modelId ? [modelId] : [])) as Array<{
      entity_id: string; model_id: string; dims: number; quant_kind: VectorQuantKind; norm_scale: number; vector_blob: Uint8Array;
    }>;
    for (const r of rows) {
      if (out.has(r.entity_id)) continue;
      out.set(r.entity_id, {
        entityId: r.entity_id, modelId: r.model_id, dims: r.dims,
        quantKind: r.quant_kind, normScale: r.norm_scale, vectorBlob: r.vector_blob,
      });
    }
  }
  return out;
}

export function isSystemMemoryTag(tag: string): boolean {
  const lower = tag.trim().toLowerCase();
  if (!lower || lower === "wiki" || lower === "preference" || lower === "preference_sample") return true;
  return SYSTEM_TAG_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

/** Extracts CJK trigrams (plus bigrams for short CJK runs) and Latin tokens for lexical corroboration. */
export function extractCjkTrigramsAndTokens(text: string): Set<string> {
  const norm = normalizeForMatch(text);
  const out = new Set<string>();
  if (!norm) return out;

  for (const m of norm.matchAll(CJK_RUN_RX)) {
    const chars = Array.from(m[0]);
    if (chars.length === 2) {
      const bi = chars.join("");
      if (!LEXICAL_STOPWORDS.has(bi)) out.add(bi);
    } else if (chars.length >= 3) {
      for (let i = 0; i <= chars.length - 3; i++) out.add(chars.slice(i, i + 3).join(""));
      if (chars.length <= 6) {
        for (let i = 0; i <= chars.length - 2; i++) {
          const bi = chars.slice(i, i + 2).join("");
          if (!LEXICAL_STOPWORDS.has(bi)) out.add(bi);
        }
      }
    }
  }
  for (const m of norm.matchAll(LATIN_TOKEN_RX)) {
    if (!LEXICAL_STOPWORDS.has(m[0])) out.add(m[0]);
  }
  return out;
}

/** Extracts normalized `[[wikilinks]]` targets from raw text. */
export function extractExplicitWikilinks(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(WIKILINK_RX)) {
    const target = normalizeForMatch(m[1] ?? "");
    if (target.length >= 2) out.add(target);
  }
  return [...out].sort();
}

/** Extracts normalized non-system tags, explicit entities, and structured codes (`SKU-123`, `ISBN`, `#44`). */
export function extractSharedEntityTokens(
  item: Pick<CjkClusterItem, "title" | "content" | "tags" | "entities">,
): Set<string> {
  const out = new Set<string>();
  for (const tag of item.tags ?? []) {
    if (isSystemMemoryTag(tag)) continue;
    const norm = normalizeForMatch(tag);
    if (norm.length >= 2) out.add(norm);
  }
  for (const ent of item.entities ?? []) {
    const norm = normalizeForMatch(ent);
    if (norm.length >= 2) out.add(norm);
  }
  for (const m of `${item.title} ${item.content}`.matchAll(ENTITY_CODE_RX)) {
    const norm = normalizeForMatch(m[0]);
    if (norm.length >= 3) out.add(norm);
  }
  return out;
}

function toFloat64Vector(item: CjkClusterItem): Float64Array | null {
  if (item.vector && item.vector.length > 0) {
    const out = new Float64Array(item.vector.length);
    for (let i = 0; i < item.vector.length; i++) {
      if (!Number.isFinite(item.vector[i])) return null;
      out[i] = item.vector[i]!;
    }
    return out;
  }
  if (!item.vectorBlob || item.vectorBlob.byteLength === 0) return null;
  if ((item.quantKind ?? "int8") === "int8") {
    const deq = dequantizeInt8ToFloat32(item.vectorBlob, item.normScale && item.normScale > 0 ? item.normScale : 1);
    const out = new Float64Array(deq.length);
    for (let i = 0; i < deq.length; i++) out[i] = deq[i]!;
    return out;
  }
  const dims = item.dims ?? Math.floor(item.vectorBlob.byteLength / 4);
  if (dims <= 0 || item.vectorBlob.byteLength < dims * 4) return null;
  const view = new DataView(item.vectorBlob.buffer, item.vectorBlob.byteOffset, item.vectorBlob.byteLength);
  const out = new Float64Array(dims);
  for (let i = 0; i < dims; i++) {
    const v = view.getFloat32(i * 4, true);
    if (!Number.isFinite(v)) return null;
    out[i] = v;
  }
  return out;
}

function normalizeUnit(vec: Float64Array): Float64Array | null {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i]! * vec[i]!;
  if (!(sumSq > 1e-18)) return null;
  const inv = 1 / Math.sqrt(sumSq);
  const out = new Float64Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i]! * inv;
  return out;
}

function dotUnit(a: Float64Array, b: Float64Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  for (let i = 0; i < len; i++) dot += a[i]! * b[i]!;
  return dot > 1 ? 1 : dot < -1 ? -1 : dot;
}

function computeQuantile(sortedValues: readonly number[], q: number): number | null {
  if (sortedValues.length === 0) return null;
  const pos = (sortedValues.length - 1) * Math.min(1, Math.max(0, q));
  const low = Math.floor(pos);
  const high = Math.ceil(pos);
  return low === high ? sortedValues[low]! : sortedValues[low]! * (1 - (pos - low)) + sortedValues[high]! * (pos - low);
}

/**
 * Guardrail #1: Computes batch mean-centered vectors and model-relative empirical quantile calibration.
 * Neutralizes anisotropic embedding cones (e.g. `multilingual-e5-small` raw cosines 0.78-0.92 across unrelated CJK).
 */
export function calibrateBatchVectors(
  items: readonly CjkClusterItem[],
  opts?: CjkClusteringGuardOptions,
): CalibratedBatchVectors {
  const quantileThreshold = opts?.quantileThreshold ?? DEFAULT_CJK_QUANTILE_THRESHOLD;
  const minCenteredCosine = opts?.minCenteredCosine ?? DEFAULT_CJK_MIN_CENTERED_COSINE;
  const unitVectors = new Map<string, Float64Array>();
  const centeredVectors = new Map<string, Float64Array>();
  const modelIds = new Map<string, string>();
  const byModelAndDims = new Map<string, Array<{ id: string; unit: Float64Array }>>();

  for (const item of items) {
    const raw = toFloat64Vector(item);
    const unit = raw ? normalizeUnit(raw) : null;
    if (!unit) continue;
    const mKey = item.modelId ?? "__default__";
    unitVectors.set(item.id, unit);
    modelIds.set(item.id, mKey);
    const bucketKey = `${mKey}:${unit.length}`;
    const list = byModelAndDims.get(bucketKey) ?? [];
    list.push({ id: item.id, unit });
    byModelAndDims.set(bucketKey, list);
  }

  let centeringActive = false;
  const rawCosines: number[] = [];
  const centeredCosines: number[] = [];

  for (const bucket of byModelAndDims.values()) {
    if (bucket.length < 2) continue;
    const dims = bucket[0]!.unit.length;
    const canCenter = bucket.length >= 3;
    let bucketCentered = false;
    if (canCenter) {
      const mean = new Float64Array(dims);
      for (const entry of bucket) for (let d = 0; d < dims; d++) mean[d] += entry.unit[d]!;
      const invN = 1 / bucket.length;
      for (let d = 0; d < dims; d++) mean[d] *= invN;
      let residualNormSum = 0;
      const diffs: Array<{ id: string; diff: Float64Array; norm: number }> = [];
      for (const entry of bucket) {
        const diff = new Float64Array(dims);
        let sq = 0;
        for (let d = 0; d < dims; d++) {
          const v = entry.unit[d]! - mean[d]!;
          diff[d] = v;
          sq += v * v;
        }
        const norm = Math.sqrt(sq);
        residualNormSum += norm;
        diffs.push({ id: entry.id, diff, norm });
      }
      // Only center when the batch spans distinct semantic directions (mean residual >= 0.15, i.e. raw cos <= ~0.977).
      // Single-topic near-duplicate buckets have tiny residuals where centering would amplify quantization jitter.
      if (residualNormSum / bucket.length >= 0.15) {
        bucketCentered = true;
        centeringActive = true;
        for (const itemDiff of diffs) {
          const cUnit = normalizeUnit(itemDiff.diff);
          if (cUnit) centeredVectors.set(itemDiff.id, cUnit);
        }
      }
    }
    const sample = bucket.length <= 64 ? bucket : bucket.slice(0, 64);
    for (let i = 0; i < sample.length; i++) {
      for (let j = i + 1; j < sample.length; j++) {
        rawCosines.push(dotUnit(sample[i]!.unit, sample[j]!.unit));
        if (bucketCentered) {
          const ca = centeredVectors.get(sample[i]!.id);
          const cb = centeredVectors.get(sample[j]!.id);
          if (ca && cb) centeredCosines.push(dotUnit(ca, cb));
        }
      }
    }
  }

  const rawMeanCosine = rawCosines.length > 0
    ? Number((rawCosines.reduce((acc, v) => acc + v, 0) / rawCosines.length).toFixed(6))
    : null;
  centeredCosines.sort((a, b) => a - b);
  const rawQuantile = computeQuantile(centeredCosines, quantileThreshold);
  const centeredQuantileThreshold = rawQuantile !== null ? Number(rawQuantile.toFixed(6)) : null;
  const centeredMedian = computeQuantile(centeredCosines, 0.5);
  const anisotropyDetected =
    rawMeanCosine !== null && rawMeanCosine >= 0.65 && centeredMedian !== null && rawMeanCosine - centeredMedian >= 0.35;
  const effectiveCenteredThreshold =
    centeredQuantileThreshold !== null
      ? Math.min(0.82, Math.max(minCenteredCosine, centeredQuantileThreshold))
      : minCenteredCosine;

  return {
    sampleSize: unitVectors.size,
    unitVectors,
    centeredVectors,
    modelIds,
    rawMeanCosine,
    centeredQuantileThreshold,
    effectiveCenteredThreshold: Number(effectiveCenteredThreshold.toFixed(6)),
    anisotropyDetected,
    centeringActive,
  };
}

function collectNormalizedLinks(item: CjkClusterItem): Set<string> {
  const links = new Set<string>(extractExplicitWikilinks(`${item.title} ${item.content}`));
  for (const raw of [...(item.wikilinks ?? []), ...(item.backlinkTargets ?? [])]) {
    const n = normalizeForMatch(raw);
    if (n.length >= 2) links.add(n);
  }
  return links;
}

function computeSetOverlapDice(a: ReadonlySet<string>, b: ReadonlySet<string>): { overlap: number; shared: string[] } {
  if (a.size === 0 || b.size === 0) return { overlap: 0, shared: [] };
  const shared = [...a].filter((tok) => b.has(tok)).sort();
  return { overlap: Number(((2 * shared.length) / (a.size + b.size)).toFixed(6)), shared };
}

/** Evaluates Guardrails #1 (mean-centered quantile-calibrated vector score) and #3 (CJK Trigram + link/entity corroboration). */
export function verifyCjkClusterPair(
  a: CjkClusterItem,
  b: CjkClusterItem,
  calibration: CalibratedBatchVectors,
  opts?: CjkClusteringGuardOptions,
): CjkPairVerificationResult {
  const minLexicalOverlap = opts?.minLexicalOverlap ?? DEFAULT_CJK_MIN_LEXICAL_OVERLAP;
  const minRawNoCentering = opts?.minRawCosineWhenNoCentering ?? DEFAULT_CJK_MIN_RAW_COSINE_NO_CENTERING;
  const lex = computeSetOverlapDice(
    extractCjkTrigramsAndTokens(`${a.title} ${a.content}`),
    extractCjkTrigramsAndTokens(`${b.title} ${b.content}`),
  );
  const linksB = collectNormalizedLinks(b);
  const sharedLinks = [...collectNormalizedLinks(a)].filter((l) => linksB.has(l)).sort();
  const entsB = extractSharedEntityTokens(b);
  const sharedEntities = [...extractSharedEntityTokens(a)].filter((e) => entsB.has(e)).sort();
  const passesCorroboration =
    lex.overlap >= minLexicalOverlap || sharedLinks.length >= 1 || sharedEntities.length >= 1;

  const unitA = calibration.unitVectors.get(a.id);
  const unitB = calibration.unitVectors.get(b.id);
  const sameModel =
    unitA !== undefined && unitB !== undefined && unitA.length === unitB.length &&
    calibration.modelIds.get(a.id) === calibration.modelIds.get(b.id);

  let rawCosine: number | null = null;
  let centeredCosine: number | null = null;
  let calibratedThreshold: number | null = null;
  let passesVectorCalibration = false;

  if (sameModel) {
    rawCosine = Number(dotUnit(unitA, unitB).toFixed(6));
    const cA = calibration.centeredVectors.get(a.id);
    const cB = calibration.centeredVectors.get(b.id);
    if (calibration.centeringActive && cA && cB) {
      centeredCosine = Number(dotUnit(cA, cB).toFixed(6));
      calibratedThreshold = calibration.effectiveCenteredThreshold;
      passesVectorCalibration = centeredCosine >= calibratedThreshold;
    } else {
      calibratedThreshold = minRawNoCentering;
      passesVectorCalibration = rawCosine >= minRawNoCentering;
    }
  } else {
    passesVectorCalibration = !opts?.requireVectorWhenPresent || calibration.sampleSize === 0;
  }

  const canCluster = passesVectorCalibration && passesCorroboration;
  const rejectReason = !passesVectorCalibration
    ? centeredCosine !== null
      ? `CenteredCosineBelowCalibratedQuantile (${centeredCosine} < ${calibratedThreshold})`
      : "VectorCalibrationRejected"
    : !passesCorroboration
      ? `NoLexicalOrLinkEntityCorroboration (lexicalOverlap=${lex.overlap} < ${minLexicalOverlap})`
      : undefined;

  return {
    canCluster, rawCosine, centeredCosine, calibratedThreshold, passesVectorCalibration,
    lexicalOverlap: lex.overlap, sharedTrigrams: lex.shared.slice(0, 12), sharedLinks, sharedEntities,
    passesCorroboration, ...(rejectReason ? { rejectReason } : {}),
  };
}

/** Guardrail #2: Hard cluster size cap & deterministic farthest-first forced split guard (default <= 8). */
export function enforceClusterSizeCap<T extends CjkClusterItem>(
  members: readonly T[],
  maxClusterSize = DEFAULT_CJK_MAX_CLUSTER_SIZE,
): T[][] {
  const cap = Math.max(2, Math.floor(maxClusterSize));
  if (members.length <= cap) return members.length > 0 ? [[...members]] : [];

  const calibration = calibrateBatchVectors(members);
  const tokenCache = new Map<string, Set<string>>(
    members.map((m) => [m.id, extractCjkTrigramsAndTokens(`${m.title} ${m.content}`)]),
  );
  const pairAffinity = (a: T, b: T): number => {
    const ca = calibration.centeredVectors.get(a.id);
    const cb = calibration.centeredVectors.get(b.id);
    const lexSim = computeSetOverlapDice(tokenCache.get(a.id)!, tokenCache.get(b.id)!).overlap;
    return ca && cb ? 0.6 * ((dotUnit(ca, cb) + 1) / 2) + 0.4 * lexSim : lexSim;
  };

  const numPartitions = Math.ceil(members.length / cap);
  const medoids: T[] = [members[0]!];
  const chosenIds = new Set<string>([members[0]!.id]);
  while (medoids.length < numPartitions) {
    let farthest: T | null = null;
    let lowestMaxAff = Number.POSITIVE_INFINITY;
    for (const cand of members) {
      if (chosenIds.has(cand.id)) continue;
      let maxAff = -1;
      for (const med of medoids) maxAff = Math.max(maxAff, pairAffinity(cand, med));
      if (maxAff < lowestMaxAff) { lowestMaxAff = maxAff; farthest = cand; }
    }
    if (!farthest) break;
    medoids.push(farthest);
    chosenIds.add(farthest.id);
  }

  const buckets: T[][] = medoids.map((m) => [m]);
  for (const item of members) {
    if (chosenIds.has(item.id)) continue;
    let bestBucket = -1;
    let bestAff = Number.NEGATIVE_INFINITY;
    for (let b = 0; b < buckets.length; b++) {
      if (buckets[b]!.length >= cap) continue;
      const aff = pairAffinity(item, medoids[b]!);
      if (aff > bestAff) { bestAff = aff; bestBucket = b; }
    }
    if (bestBucket === -1) buckets.push([item]);
    else buckets[bestBucket]!.push(item);
  }
  return buckets.filter((b) => b.length > 0);
}

/** Full 3-guardrail CJK semantic clustering engine (mean-centered quantile + size cap + lexical/link double-check). */
export function clusterWithCjkAntiCollapseGuard<T extends CjkClusterItem>(
  items: readonly T[],
  opts?: CjkClusteringGuardOptions,
): CjkClusterResult<T> {
  const maxClusterSize = Math.max(2, Math.floor(opts?.maxClusterSize ?? DEFAULT_CJK_MAX_CLUSTER_SIZE));
  const calibration = calibrateBatchVectors(items, opts);
  const groups: Array<{
    anchor: T; members: T[]; centeredScores: number[]; lexicalScores: number[]; splitFromOversized: boolean;
  }> = [];
  let rejectedPairCount = 0;
  let forcedSplitCount = 0;

  for (const item of items) {
    let bestIdx = -1;
    let bestScore = Number.NEGATIVE_INFINITY;
    let bestVerdict: CjkPairVerificationResult | null = null;
    let hitFullEligibleCluster = false;

    for (let gi = 0; gi < groups.length; gi++) {
      const grp = groups[gi]!;
      const anchorVerdict = verifyCjkClusterPair(grp.anchor, item, calibration, opts);
      if (!anchorVerdict.canCluster) { rejectedPairCount += 1; continue; }
      const lastMember = grp.members[grp.members.length - 1]!;
      if (lastMember.id !== grp.anchor.id && !verifyCjkClusterPair(lastMember, item, calibration, opts).canCluster) {
        rejectedPairCount += 1;
        continue;
      }
      if (grp.members.length >= maxClusterSize) { hitFullEligibleCluster = true; continue; }
      const composite =
        (anchorVerdict.centeredCosine ?? anchorVerdict.rawCosine ?? 0) * 0.65 +
        anchorVerdict.lexicalOverlap * 0.35 +
        (anchorVerdict.sharedLinks.length > 0 ? 0.25 : 0) +
        (anchorVerdict.sharedEntities.length > 0 ? 0.15 : 0);
      if (composite > bestScore) { bestScore = composite; bestIdx = gi; bestVerdict = anchorVerdict; }
    }

    if (bestIdx >= 0 && bestVerdict) {
      const grp = groups[bestIdx]!;
      grp.members.push(item);
      if (bestVerdict.centeredCosine !== null) grp.centeredScores.push(bestVerdict.centeredCosine);
      grp.lexicalScores.push(bestVerdict.lexicalOverlap);
    } else {
      if (hitFullEligibleCluster) forcedSplitCount += 1;
      groups.push({ anchor: item, members: [item], centeredScores: [], lexicalScores: [], splitFromOversized: hitFullEligibleCluster });
    }
  }

  return {
    clusters: groups.map((g, idx) => ({
      clusterId: `cjk_cls_${idx + 1}`,
      anchorId: g.anchor.id,
      members: g.members,
      splitFromOversized: g.splitFromOversized,
      avgCenteredCosine: g.centeredScores.length > 0
        ? Number((g.centeredScores.reduce((a, b) => a + b, 0) / g.centeredScores.length).toFixed(6))
        : null,
      avgLexicalOverlap: g.lexicalScores.length > 0
        ? Number((g.lexicalScores.reduce((a, b) => a + b, 0) / g.lexicalScores.length).toFixed(6))
        : 0,
    })),
    rejectedPairCount,
    forcedSplitCount,
    calibration: {
      sampleSize: calibration.sampleSize,
      rawMeanCosine: calibration.rawMeanCosine,
      centeredQuantileThreshold: calibration.centeredQuantileThreshold,
      effectiveCenteredThreshold: calibration.effectiveCenteredThreshold,
      anisotropyDetected: calibration.anisotropyDetected,
    },
  };
}
