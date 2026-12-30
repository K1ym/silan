import type { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema } from "../../contracts/src/common.ts";
import {
  loadCompiledSuppressions,
  mapMemoryEntryRow,
  matchesCompiledSuppression,
  type MemoryEntryRow,
  type ProjectedMemoryEntry,
} from "../../memory/src/index.ts";

// ============================================================================
// Ring-1.5 Structured Derived-Artifact Provenance Graph
// Records zero-plaintext dependency edges from MemoryEntry / lineage to derived
// LivingSynthesis lines, PersonalWiki compiled blocks, Playbook proposals and
// published versions, and distilled proposed commitments.
// Supports both disjunctive independent corroboration (within a `group_id`)
// and conjunctive multi-step inheritance (across distinct `group_id`s).
// ============================================================================

export const DERIVED_ARTIFACT_KINDS = [
  "synthesis_line",
  "wiki_block",
  "playbook_proposal",
  "playbook_version",
  "proposed_commitment",
  "seams_proposal",
  "seams_revision",
] as const;

export type DerivedArtifactKind = (typeof DERIVED_ARTIFACT_KINDS)[number];

export interface DerivedMemorySupportRef {
  readonly id: string;
  readonly lineageId: string;
  readonly compartmentId: string;
}

interface SupportEdgeRow {
  artifact_kind: DerivedArtifactKind;
  artifact_id: string;
  artifact_space_id: string | null;
  artifact_compartment_id: string;
  group_id: string;
  src_memory_id: string;
  src_lineage_id: string;
  src_compartment_id: string;
  created_at_ms: number;
}

export interface EvaluatedArtifactSupport {
  readonly artifactId: string;
  readonly artifactSpaceId: string | null;
  readonly artifactCompartmentId: string;
  readonly totalEdges: number;
  readonly hadInactiveEdge: boolean;
  readonly hasBrokenGroup: boolean;
  readonly survivingMemories: ProjectedMemoryEntry[];
}

export function initDerivedArtifactProvenanceSchema(db: DatabaseSync): void {
  const existing = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'derived_artifact_support_edges'`)
    .get() as { sql?: string } | undefined;
  const needsUpgrade = Boolean(existing?.sql && !existing.sql.includes("'seams_revision'"));
  const createDdl = `
    CREATE TABLE IF NOT EXISTS derived_artifact_support_edges (
      artifact_kind TEXT NOT NULL CHECK (artifact_kind IN (
        'synthesis_line',
        'wiki_block',
        'playbook_proposal',
        'playbook_version',
        'proposed_commitment',
        'seams_proposal',
        'seams_revision'
      )),
      artifact_id TEXT NOT NULL,
      artifact_space_id TEXT,
      artifact_compartment_id TEXT NOT NULL,
      group_id TEXT NOT NULL DEFAULT 'default',
      src_memory_id TEXT NOT NULL,
      src_lineage_id TEXT NOT NULL,
      src_compartment_id TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      PRIMARY KEY (artifact_kind, artifact_id, group_id, src_memory_id)
    );
    CREATE INDEX IF NOT EXISTS idx_derived_support_mem
      ON derived_artifact_support_edges(src_memory_id);
    CREATE INDEX IF NOT EXISTS idx_derived_support_lineage
      ON derived_artifact_support_edges(src_lineage_id);
    CREATE INDEX IF NOT EXISTS idx_derived_support_space_kind
      ON derived_artifact_support_edges(artifact_space_id, artifact_kind);
    CREATE INDEX IF NOT EXISTS idx_derived_support_src_cmp
      ON derived_artifact_support_edges(src_compartment_id);
    CREATE INDEX IF NOT EXISTS idx_derived_support_art_cmp
      ON derived_artifact_support_edges(artifact_compartment_id);
  `;
  if (!needsUpgrade) {
    db.exec(createDdl);
    return;
  }
  db.exec("SAVEPOINT migrate_derived_support_edges_v2");
  try {
    db.exec(`ALTER TABLE derived_artifact_support_edges RENAME TO _derived_artifact_support_edges_legacy_v1;`);
    db.exec(createDdl);
    db.exec(`
      INSERT OR IGNORE INTO derived_artifact_support_edges
      SELECT * FROM _derived_artifact_support_edges_legacy_v1;
      DROP TABLE _derived_artifact_support_edges_legacy_v1;
    `);
    db.exec("RELEASE SAVEPOINT migrate_derived_support_edges_v2");
  } catch (err) {
    try {
      db.exec("ROLLBACK TO SAVEPOINT migrate_derived_support_edges_v2");
      db.exec("RELEASE SAVEPOINT migrate_derived_support_edges_v2");
    } catch { /* ignore */ }
    throw err;
  }
}

export function hasDerivedArtifactProvenanceTable(db: DatabaseSync): boolean {
  return Boolean(
    db
      .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'derived_artifact_support_edges'`)
      .get(),
  );
}

export function purgeDerivedArtifactSupportEdgesInTx(db: DatabaseSync, compartmentId: string): number {
  const valid = CompartmentIdSchema.parse(compartmentId);
  if (!hasDerivedArtifactProvenanceTable(db)) return 0;
  return Number(
    db
      .prepare(
        `DELETE FROM derived_artifact_support_edges
         WHERE src_compartment_id = ? OR artifact_compartment_id = ?`,
      )
      .run(valid, valid).changes,
  );
}

export function deleteArtifactMemorySupportEdgesInDb(
  db: DatabaseSync,
  artifactKind: DerivedArtifactKind,
  artifactId: string,
): number {
  if (!hasDerivedArtifactProvenanceTable(db)) return 0;
  return Number(
    db
      .prepare(`DELETE FROM derived_artifact_support_edges WHERE artifact_kind = ? AND artifact_id = ?`)
      .run(artifactKind, artifactId).changes,
  );
}

export function deleteArtifactMemorySupportEdgesByPrefixInDb(
  db: DatabaseSync,
  artifactKind: DerivedArtifactKind,
  artifactIdPrefix: string,
): number {
  if (!artifactIdPrefix || !hasDerivedArtifactProvenanceTable(db)) return 0;
  const escaped = artifactIdPrefix.replace(/[\\%_]/g, "\\$&");
  return Number(
    db
      .prepare(
        `DELETE FROM derived_artifact_support_edges
         WHERE artifact_kind = ? AND artifact_id LIKE ? ESCAPE '\\'`,
      )
      .run(artifactKind, `${escaped}%`).changes,
  );
}

export function pruneDeletedMemorySupportEdgesInDb(
  db: DatabaseSync,
  deletedMemoryIds: readonly string[],
  deletedLineageIds: readonly string[],
): number {
  if (!hasDerivedArtifactProvenanceTable(db)) return 0;
  let removed = 0;
  const memIds = [...new Set(deletedMemoryIds.filter(Boolean))];
  if (memIds.length > 0) {
    const ph = memIds.map(() => "?").join(", ");
    removed += Number(
      db.prepare(`DELETE FROM derived_artifact_support_edges WHERE src_memory_id IN (${ph})`).run(...memIds).changes,
    );
  }
  const linIds = [...new Set(deletedLineageIds.filter(Boolean))];
  if (linIds.length > 0) {
    const ph = linIds.map(() => "?").join(", ");
    removed += Number(
      db.prepare(`DELETE FROM derived_artifact_support_edges WHERE src_lineage_id IN (${ph})`).run(...linIds).changes,
    );
  }
  return removed;
}

export function resolveMemorySupportRefsByIdsInDb(
  db: DatabaseSync,
  memoryIds: readonly string[],
  scope?: { readonly spaceId?: string | null; readonly compartmentId?: string },
): DerivedMemorySupportRef[] {
  const orderedIds = [...new Set(memoryIds.map((id) => id.trim()).filter(Boolean))];
  if (orderedIds.length === 0) return [];
  const hasMemTable = db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memory_entries'`)
    .get();
  if (!hasMemTable) return [];
  const ph = orderedIds.map(() => "?").join(", ");
  const clauses = [`id IN (${ph})`];
  const args: Array<string | null> = [...orderedIds];
  if (scope?.compartmentId !== undefined) {
    clauses.push(`compartment_id = ?`);
    args.push(scope.compartmentId);
  }
  if (scope?.spaceId !== undefined) {
    if (scope.spaceId === null) clauses.push(`space_id IS NULL`);
    else {
      clauses.push(`space_id = ?`);
      args.push(scope.spaceId);
    }
  }
  const rows = db
    .prepare(`SELECT id, lineage_id, compartment_id FROM memory_entries WHERE ${clauses.join(" AND ")}`)
    .all(...args) as Array<{ id: string; lineage_id: string; compartment_id: string }>;
  const byId = new Map(
    rows.map((r) => [
      r.id,
      { id: r.id, lineageId: r.lineage_id, compartmentId: r.compartment_id } satisfies DerivedMemorySupportRef,
    ]),
  );
  return orderedIds.map((id) => byId.get(id)).filter((r): r is DerivedMemorySupportRef => r !== undefined);
}

/**
 * Strictly validates that every ID in `memoryIds` exists, is active & unsuppressed, and belongs
 * to `(spaceId, compartmentId)` (closing cross-space IDOR and silent missing-ID drops).
 */
export function validateSameSpaceSupportingMemoriesInDb(
  db: DatabaseSync,
  params: {
    readonly spaceId: string;
    readonly compartmentId: string;
    readonly memoryIds: readonly string[];
    readonly strictCompartmentIds?: ReadonlySet<string>;
  },
):
  | { readonly ok: true; readonly refs: readonly DerivedMemorySupportRef[]; readonly invalidMemoryIds: readonly [] }
  | { readonly ok: false; readonly refs: readonly []; readonly invalidMemoryIds: readonly string[] } {
  const orderedIds = [...new Set(params.memoryIds.map((id) => id.trim()).filter(Boolean))];
  if (orderedIds.length === 0) return { ok: true, refs: [], invalidMemoryIds: [] };
  const hasMemTable = db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memory_entries'`)
    .get();
  if (!hasMemTable) return { ok: false, refs: [], invalidMemoryIds: orderedIds };

  const ph = orderedIds.map(() => "?").join(", ");
  const rows = db
    .prepare(`SELECT * FROM memory_entries WHERE id IN (${ph}) AND space_id = ? AND compartment_id = ?`)
    .all(...orderedIds, params.spaceId, params.compartmentId) as unknown as MemoryEntryRow[];
  const compiledSups = loadCompiledSuppressions(db);
  const strictSet = params.strictCompartmentIds ?? new Set<string>();
  const validById = new Map<string, DerivedMemorySupportRef>();

  for (const row of rows) {
    const entry = mapMemoryEntryRow(row);
    if (entry.lifecycleState !== "active" || entry.supersededAtMs !== null) continue;
    if (compiledSups.length > 0 && matchesCompiledSuppression(compiledSups, entry, strictSet) !== null) continue;
    validById.set(entry.id, {
      id: entry.id,
      lineageId: entry.lineageId,
      compartmentId: entry.compartmentId,
    });
  }

  const invalidMemoryIds = orderedIds.filter((id) => !validById.has(id));
  if (invalidMemoryIds.length > 0) {
    return { ok: false, refs: [], invalidMemoryIds };
  }
  return {
    ok: true,
    refs: orderedIds.map((id) => validById.get(id)!),
    invalidMemoryIds: [],
  };
}

function collectResolvedSupportRefs(
  db: DatabaseSync,
  supportingEntries?: readonly DerivedMemorySupportRef[],
  supportingMemoryIds?: readonly string[],
): DerivedMemorySupportRef[] {
  const out: DerivedMemorySupportRef[] = [];
  const seen = new Set<string>();
  for (const e of supportingEntries ?? []) {
    if (!e.id || seen.has(e.id)) continue;
    seen.add(e.id);
    out.push({ id: e.id, lineageId: e.lineageId, compartmentId: e.compartmentId });
  }
  if (supportingMemoryIds && supportingMemoryIds.length > 0) {
    for (const r of resolveMemorySupportRefsByIdsInDb(db, supportingMemoryIds)) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      out.push(r);
    }
  }
  return out;
}

export function addArtifactMemorySupportEdgesInDb(
  db: DatabaseSync,
  params: {
    readonly artifactKind: DerivedArtifactKind;
    readonly artifactId: string;
    readonly artifactSpaceId: string | null;
    readonly artifactCompartmentId: string;
    readonly groupId?: string;
    readonly supportingEntries?: readonly DerivedMemorySupportRef[];
    readonly supportingMemoryIds?: readonly string[];
    readonly nowMs: number;
  },
): number {
  const refs = collectResolvedSupportRefs(db, params.supportingEntries, params.supportingMemoryIds);
  if (refs.length === 0) return 0;
  initDerivedArtifactProvenanceSchema(db);
  const groupId = params.groupId?.trim() || "default";
  const ins = db.prepare(
    `INSERT OR IGNORE INTO derived_artifact_support_edges(
       artifact_kind, artifact_id, artifact_space_id, artifact_compartment_id, group_id,
       src_memory_id, src_lineage_id, src_compartment_id, created_at_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let inserted = 0;
  for (const ref of refs) {
    inserted += Number(
      ins.run(
        params.artifactKind,
        params.artifactId,
        params.artifactSpaceId,
        params.artifactCompartmentId,
        groupId,
        ref.id,
        ref.lineageId,
        ref.compartmentId,
        params.nowMs,
      ).changes,
    );
  }
  return inserted;
}

export function replaceArtifactMemorySupportEdgesInDb(
  db: DatabaseSync,
  params: {
    readonly artifactKind: DerivedArtifactKind;
    readonly artifactId: string;
    readonly artifactSpaceId: string | null;
    readonly artifactCompartmentId: string;
    readonly groupId?: string;
    readonly supportingEntries?: readonly DerivedMemorySupportRef[];
    readonly supportingMemoryIds?: readonly string[];
    readonly nowMs: number;
  },
): number {
  initDerivedArtifactProvenanceSchema(db);
  deleteArtifactMemorySupportEdgesInDb(db, params.artifactKind, params.artifactId);
  return addArtifactMemorySupportEdgesInDb(db, params);
}

export function copyArtifactMemorySupportEdgesInDb(
  db: DatabaseSync,
  params: {
    readonly fromArtifactKind: DerivedArtifactKind;
    readonly fromArtifactId: string;
    readonly toArtifactKind: DerivedArtifactKind;
    readonly toArtifactId: string;
    readonly toSpaceId: string | null;
    readonly toCompartmentId: string;
    readonly overrideGroupId?: string;
    readonly nowMs: number;
  },
): number {
  if (!hasDerivedArtifactProvenanceTable(db)) return 0;
  const rows = db
    .prepare(
      `SELECT group_id, src_memory_id, src_lineage_id, src_compartment_id
       FROM derived_artifact_support_edges
       WHERE artifact_kind = ? AND artifact_id = ?
       ORDER BY created_at_ms ASC, rowid ASC`,
    )
    .all(params.fromArtifactKind, params.fromArtifactId) as Array<{
    group_id: string;
    src_memory_id: string;
    src_lineage_id: string;
    src_compartment_id: string;
  }>;
  if (rows.length === 0) return 0;
  const ins = db.prepare(
    `INSERT OR IGNORE INTO derived_artifact_support_edges(
       artifact_kind, artifact_id, artifact_space_id, artifact_compartment_id, group_id,
       src_memory_id, src_lineage_id, src_compartment_id, created_at_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  let copied = 0;
  for (const r of rows) {
    copied += Number(
      ins.run(
        params.toArtifactKind,
        params.toArtifactId,
        params.toSpaceId,
        params.toCompartmentId,
        params.overrideGroupId?.trim() || r.group_id,
        r.src_memory_id,
        r.src_lineage_id,
        r.src_compartment_id,
        params.nowMs,
      ).changes,
    );
  }
  return copied;
}

export function evaluateArtifactMemorySupportInDb(
  db: DatabaseSync,
  params: {
    readonly artifactKind: DerivedArtifactKind;
    readonly artifactIds?: readonly string[];
    readonly artifactSpaceId?: string | null;
    readonly artifactCompartmentIds?: readonly string[];
    readonly strictCompartmentIds?: ReadonlySet<string>;
  },
): Map<string, EvaluatedArtifactSupport> {
  const out = new Map<string, EvaluatedArtifactSupport>();
  if (!hasDerivedArtifactProvenanceTable(db)) return out;

  const clauses: string[] = ["artifact_kind = ?"];
  const args: Array<string | number> = [params.artifactKind];
  if (params.artifactIds !== undefined) {
    const ids = [...new Set(params.artifactIds.filter(Boolean))];
    if (ids.length === 0) return out;
    clauses.push(`artifact_id IN (${ids.map(() => "?").join(", ")})`);
    args.push(...ids);
  }
  if (params.artifactSpaceId !== undefined && params.artifactSpaceId !== null) {
    clauses.push(`artifact_space_id = ?`);
    args.push(params.artifactSpaceId);
  }
  if (params.artifactCompartmentIds !== undefined) {
    const cmps = [...new Set(params.artifactCompartmentIds.filter(Boolean))];
    if (cmps.length === 0) return out;
    const ph = cmps.map(() => "?").join(", ");
    clauses.push(`(artifact_compartment_id IN (${ph}) OR src_compartment_id IN (${ph}))`);
    args.push(...cmps, ...cmps);
  }

  const edgeRows = db
    .prepare(
      `SELECT * FROM derived_artifact_support_edges
       WHERE ${clauses.join(" AND ")}
       ORDER BY created_at_ms ASC, rowid ASC`,
    )
    .all(...args) as unknown as SupportEdgeRow[];
  if (edgeRows.length === 0) return out;

  const hasMemTable = db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memory_entries'`)
    .get();
  const activeById = new Map<string, ProjectedMemoryEntry>();
  const activeByLineage = new Map<string, ProjectedMemoryEntry>();

  if (hasMemTable) {
    const memIds = [...new Set(edgeRows.map((r) => r.src_memory_id))];
    const linIds = [...new Set(edgeRows.map((r) => r.src_lineage_id))];
    const memPh = memIds.map(() => "?").join(", ");
    const linPh = linIds.map(() => "?").join(", ");
    const memRows = db
      .prepare(
        `SELECT * FROM memory_entries
         WHERE (id IN (${memPh}) OR lineage_id IN (${linPh}))
           AND is_head = 1 AND superseded_at IS NULL AND lifecycle_state = 'active'`,
      )
      .all(...memIds, ...linIds) as unknown as MemoryEntryRow[];
    const suppressions = loadCompiledSuppressions(db);
    const strictCmps = params.strictCompartmentIds ?? new Set<string>();
    for (const row of memRows) {
      const entry = mapMemoryEntryRow(row);
      if (matchesCompiledSuppression(suppressions, entry, strictCmps) !== null) continue;
      activeById.set(entry.id, entry);
      activeByLineage.set(entry.lineageId, entry);
    }
  }

  const byArtifact = new Map<string, SupportEdgeRow[]>();
  for (const r of edgeRows) {
    const list = byArtifact.get(r.artifact_id) ?? [];
    list.push(r);
    byArtifact.set(r.artifact_id, list);
  }

  for (const [artifactId, rows] of byArtifact.entries()) {
    const first = rows[0]!;
    const groupSurvivingCount = new Map<string, number>();
    const survivingMemories: ProjectedMemoryEntry[] = [];
    const seenSurvivingIds = new Set<string>();
    let hadInactiveEdge = false;

    for (const edge of rows) {
      if (!groupSurvivingCount.has(edge.group_id)) {
        groupSurvivingCount.set(edge.group_id, 0);
      }
      const active = activeById.get(edge.src_memory_id) ?? activeByLineage.get(edge.src_lineage_id);
      if (active) {
        groupSurvivingCount.set(edge.group_id, (groupSurvivingCount.get(edge.group_id) ?? 0) + 1);
        if (!seenSurvivingIds.has(active.id)) {
          seenSurvivingIds.add(active.id);
          survivingMemories.push(active);
        }
      } else {
        hadInactiveEdge = true;
      }
    }

    const hasBrokenGroup = [...groupSurvivingCount.values()].some((cnt) => cnt === 0);
    out.set(artifactId, {
      artifactId,
      artifactSpaceId: first.artifact_space_id,
      artifactCompartmentId: first.artifact_compartment_id,
      totalEdges: rows.length,
      hadInactiveEdge,
      hasBrokenGroup,
      survivingMemories,
    });
  }

  return out;
}
