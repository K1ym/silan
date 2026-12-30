import { MemoryValidationError } from "./types.ts";

export const MEMORY_TARGET_REF_TAG_PREFIX = "target_ref:";
export const MAX_MEMORY_TARGET_REF_CHARS = 48;

const FORBIDDEN_TARGET_REF_CONTROL_RX = /[\r\n\u0000-\u001f\u007f]/;
const HAS_TARGET_LETTER_OR_DIGIT_RX = /[\p{L}\p{N}]/u;

/**
 * Normalizes a concrete target/object identifier for item-scoped memory isolation.
 * Returns `null` when missing, control-tainted, punctuation-only, or out of `2..48` bounds.
 */
export function normalizeMemoryTargetRef(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  if (FORBIDDEN_TARGET_REF_CONTROL_RX.test(raw)) return null;
  const normalized = raw.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (normalized.length < 2 || normalized.length > MAX_MEMORY_TARGET_REF_CHARS) return null;
  if (!HAS_TARGET_LETTER_OR_DIGIT_RX.test(normalized)) return null;
  return normalized;
}

export function normalizeMemoryTargetRefKey(raw: string | null | undefined): string | null {
  const normalized = normalizeMemoryTargetRef(raw);
  return normalized ? normalized.toLowerCase() : null;
}

export function buildMemoryTargetRefTag(targetRef: string): string {
  const normalized = normalizeMemoryTargetRef(targetRef);
  if (!normalized) {
    throw new MemoryValidationError(
      `Invalid targetRef: expected single-line 2..${MAX_MEMORY_TARGET_REF_CHARS} char concrete identifier`,
    );
  }
  return `${MEMORY_TARGET_REF_TAG_PREFIX}${normalized}`;
}

export function isMemoryTargetRefTag(tag: string): boolean {
  return tag.trim().toLowerCase().startsWith(MEMORY_TARGET_REF_TAG_PREFIX);
}

/**
 * Canonicalizes any `target_ref:*` tags on write and fails closed with `MemoryValidationError`
 * if a `target_ref:*` tag has an empty or malformed identifier payload.
 */
export function canonicalizeMemoryTagsWithTargetRefs(tags: readonly string[] | undefined): string[] {
  if (!tags || tags.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const rawTag of tags) {
    const trimmed = rawTag.trim();
    if (!trimmed) continue;
    if (isMemoryTargetRefTag(trimmed)) {
      const payload = trimmed.slice(MEMORY_TARGET_REF_TAG_PREFIX.length);
      const canonical = buildMemoryTargetRefTag(payload);
      const key = canonical.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        // SQLite lower() only folds ASCII. Store the same Unicode key used by
        // direct reads so the SQL catalog and search agree with openMemory.
        out.push(key);
      }
      continue;
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

export function extractMemoryTargetRefs(tags: readonly string[] | null | undefined): string[] {
  if (!tags || tags.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const rawTag of tags) {
    const trimmed = rawTag.trim();
    if (!isMemoryTargetRefTag(trimmed)) continue;
    const norm = normalizeMemoryTargetRef(trimmed.slice(MEMORY_TARGET_REF_TAG_PREFIX.length));
    if (!norm) continue;
    const key = norm.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(norm);
    }
  }
  return out;
}

export function extractMemoryTargetRefKeys(tags: readonly string[] | null | undefined): string[] {
  return extractMemoryTargetRefs(tags).map((r) => r.toLowerCase());
}

/**
 * Item-scoped visibility predicate:
 * - Untargeted entries (no `target_ref:*` tag) are visible across the Space/context.
 * - Target-bound entries (any `target_ref:*` tag) are visible ONLY when `requestedTargetRef`
 *   normalizes to one of the entry's canonical target keys (never leaking into unscoped
 *   space-wide reads or into queries for a different object).
 */
export function isEntryVisibleForTargetRef(
  tags: readonly string[] | null | undefined,
  requestedTargetRef: string | null | undefined,
): boolean {
  if (!tags || tags.length === 0) return true;
  let hasTargetTag = false;
  for (const t of tags) {
    if (isMemoryTargetRefTag(t)) {
      hasTargetTag = true;
      break;
    }
  }
  if (!hasTargetTag) return true;
  const reqKey = normalizeMemoryTargetRefKey(requestedTargetRef);
  if (!reqKey) return false;
  return extractMemoryTargetRefKeys(tags).includes(reqKey);
}

/**
 * SQL predicate enforcing `isEntryVisibleForTargetRef` directly inside `buildVisibilityWhere`
 * so budget scans, FTS5/hybrid search `LIMIT`, pagination `COUNT(*)`, and basis fingerprints stay exact.
 */
export function buildTargetRefVisibilitySql(
  tableAlias: string,
  requestedTargetRefKey: string | null,
): { clause: string; params: string[] } {
  const col = `${tableAlias}.tags_json`;
  const untargetedSql = `(instr(lower(${col}), 'target_ref:') = 0 OR NOT EXISTS (SELECT 1 FROM json_each(${col}) jt WHERE lower(trim(jt.value)) GLOB 'target_ref:*'))`;
  if (!requestedTargetRefKey) {
    return { clause: untargetedSql, params: [] };
  }
  return {
    clause: `(${untargetedSql} OR EXISTS (SELECT 1 FROM json_each(${col}) jt WHERE lower(trim(jt.value)) = ?))`,
    params: [`${MEMORY_TARGET_REF_TAG_PREFIX}${requestedTargetRefKey}`],
  };
}
