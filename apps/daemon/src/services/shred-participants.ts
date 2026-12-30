import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  LIVING_SYNTHESIS_SECTIONS,
  S2PersistedTurnTrajectorySchema,
  S2PersistedVaultSnapshotSchema,
  S2ResumeSnapshotSchema,
  S2SuspendedFiberStateSchema,
  type LivingSynthesis,
  type SynthesisLine,
} from "../../../../packages/contracts/src/index.ts";
import type { Microkernel } from "../../../../packages/kernel/src/index.ts";
import {
  purgeConflictsAndBatchItemsForEntriesInTx,
  type MemoryProjectionStore,
} from "../../../../packages/memory/src/index.ts";
import {
  mapCanvasDocument,
  rebuildCanvasFtsInTx,
  type CanvasEdgeRow,
  type CanvasNodeRow,
  type CanvasRow,
} from "../../../../packages/notes/src/index.ts";
import {
  CompartmentEnvelopeStore,
  assertArtifactsDirIntegrity,
  assertSafeArtifactSegment,
} from "../../../../packages/ports/src/effects/index.ts";
import { secureDeleteFile } from "../../../../packages/secrets/src/index.ts";
import {
  buildResumeMetaArtifactId,
  isPersistedOriginExcluded,
  S2ResumePrivateMetaSchema,
  scrubAndRepairPersistedHistory,
} from "../s2/trajectory-store.ts";
import type { BackgroundCognitionBudgetStore } from "../stores/background-cognition-budget.ts";
import type { DaemonStore } from "../stores/daemon-store.ts";

export type ShredParticipantPhase = "pre_store_purge" | "post_store_purge";

export interface ShredSourceSnapshot {
  readonly sourceMemoryIds: ReadonlySet<string>;
  readonly sourceNoteIds: ReadonlySet<string>;
  readonly sourceCanvasIds: ReadonlySet<string>;
  readonly sourceNoteSnippets: readonly string[];
  readonly sourceEvidenceQuotes: readonly string[];
  readonly derivedConversationIds: ReadonlySet<string>;
  readonly derivedMemoryIds: ReadonlySet<string>;
  readonly derivedTurnIds: Set<string>;
}

export interface ShredParticipantContext {
  readonly compartmentId: string;
  readonly spaceId: string | null;
  readonly botId: string | null;
  readonly dataDir: string;
  readonly kernel: Microkernel;
  readonly store: DaemonStore;
  readonly memoryStore: MemoryProjectionStore;
  readonly sourceSnapshot: ShredSourceSnapshot;
  readonly extraEntityIds: Set<string>;
}

export interface ShredParticipantOutcome {
  readonly deletedRows?: number;
  readonly deletedFiles?: number;
  readonly scrubbedItems?: number;
  readonly extraEntityIds?: readonly string[];
  readonly detail?: Record<string, unknown>;
}

export interface ShredParticipant {
  readonly id: string;
  /** Lower number executes earlier (default 100). */
  readonly priority?: number;
  /** `pre_store_purge` runs before store purges (lineage/refs intact); `post_store_purge` runs before WAL VACUUM. */
  readonly phase?: ShredParticipantPhase;
  purge(ctx: ShredParticipantContext): ShredParticipantOutcome | void;
}

export interface ShredParticipantRunEntry {
  readonly participantId: string;
  readonly phase: ShredParticipantPhase;
  readonly priority: number;
  readonly ok: boolean;
  readonly deletedRows: number;
  readonly deletedFiles: number;
  readonly scrubbedItems: number;
  readonly detail?: Record<string, unknown>;
  readonly errorMessage?: string;
}

export interface ShredParticipantRunReport {
  readonly results: ShredParticipantRunEntry[];
  readonly errors: Array<{ readonly participantId: string; readonly error: unknown }>;
  readonly totalDeletedRows: number;
  readonly totalDeletedFiles: number;
  readonly totalScrubbedItems: number;
}

/** Priority-ordered, fault-tolerant, idempotent registry of compartment shred participants. */
export class ShredParticipantRegistry {
  private readonly entries = new Map<string, { readonly participant: ShredParticipant; readonly seq: number }>();
  private nextSeq = 0;

  register(participant: ShredParticipant, opts?: { replace?: boolean }): () => void {
    const id = participant.id.trim();
    if (!id) throw new Error("InvalidShredParticipant: id must be non-empty");
    if (this.entries.has(id) && !opts?.replace) {
      throw new Error(`DuplicateShredParticipant: '${id}' is already registered`);
    }
    const seq = this.nextSeq++;
    this.entries.set(id, { participant: { ...participant, id }, seq });
    return () => {
      const cur = this.entries.get(id);
      if (cur && cur.seq === seq) this.entries.delete(id);
    };
  }

  unregister(id: string): boolean { return this.entries.delete(id); }
  has(id: string): boolean { return this.entries.has(id); }

  list(phase?: ShredParticipantPhase): ShredParticipant[] {
    return [...this.entries.values()]
      .filter((e) => !phase || (e.participant.phase ?? "post_store_purge") === phase)
      .sort((a, b) => (a.participant.priority ?? 100) - (b.participant.priority ?? 100) || a.seq - b.seq)
      .map((e) => e.participant);
  }

  runAll(ctx: ShredParticipantContext, opts?: { phase?: ShredParticipantPhase }): ShredParticipantRunReport {
    const results: ShredParticipantRunEntry[] = [];
    const errors: Array<{ readonly participantId: string; readonly error: unknown }> = [];
    let totalDeletedRows = 0;
    let totalDeletedFiles = 0;
    let totalScrubbedItems = 0;

    for (const participant of this.list(opts?.phase)) {
      const phase: ShredParticipantPhase = participant.phase ?? "post_store_purge";
      const priority = participant.priority ?? 100;
      try {
        const out = participant.purge(ctx) ?? {};
        const deletedRows = Math.max(0, Math.floor(out.deletedRows ?? 0));
        const deletedFiles = Math.max(0, Math.floor(out.deletedFiles ?? 0));
        const scrubbedItems = Math.max(0, Math.floor(out.scrubbedItems ?? 0));
        for (const eid of out.extraEntityIds ?? []) if (eid) ctx.extraEntityIds.add(eid);
        totalDeletedRows += deletedRows;
        totalDeletedFiles += deletedFiles;
        totalScrubbedItems += scrubbedItems;
        results.push({ participantId: participant.id, phase, priority, ok: true, deletedRows, deletedFiles, scrubbedItems, ...(out.detail ? { detail: out.detail } : {}) });
      } catch (error) {
        errors.push({ participantId: participant.id, error });
        results.push({ participantId: participant.id, phase, priority, ok: false, deletedRows: 0, deletedFiles: 0, scrubbedItems: 0, errorMessage: error instanceof Error ? error.message : String(error) });
      }
    }
    return { results, errors, totalDeletedRows, totalDeletedFiles, totalScrubbedItems };
  }
}

const DEFAULT_SHRED_PARTICIPANT_REGISTRY = new ShredParticipantRegistry();

/** Returns the process-wide default `ShredParticipantRegistry` for controller hook wiring. */
export function getDefaultShredParticipantRegistry(): ShredParticipantRegistry {
  return DEFAULT_SHRED_PARTICIPANT_REGISTRY;
}

/** Registers a shred participant onto the default registry (e.g. `outbox-delivery`, `brain-executor-sessions`, `active-work-store`). */
export function registerShredParticipant(participant: ShredParticipant, opts?: { replace?: boolean }): () => void {
  return DEFAULT_SHRED_PARTICIPANT_REGISTRY.register(participant, opts);
}

/** Unregisters a shred participant from the default registry. */
export function unregisterShredParticipant(id: string): boolean {
  return DEFAULT_SHRED_PARTICIPANT_REGISTRY.unregister(id);
}

function hasSqliteTable(db: DatabaseSync, tableName: string): boolean {
  return db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(tableName) !== undefined;
}

function withSecureTx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("PRAGMA secure_delete = ON;");
  db.exec("BEGIN IMMEDIATE");
  try {
    const res = fn();
    db.exec("COMMIT");
    return res;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

const isIdWordChar = (ch: string | undefined): boolean => ch !== undefined && /[A-Za-z0-9_-]/.test(ch);

export function containsBoundedIdentifier(text: string, id: string): boolean {
  if (!text || !id) return false;
  for (let pos = 0; (pos = text.indexOf(id, pos)) !== -1; pos += id.length) {
    if (!isIdWordChar(pos > 0 ? text[pos - 1] : undefined) && !isIdWordChar(text[pos + id.length])) return true;
  }
  return false;
}

function collectForgottenIdSet(
  compartmentId: string,
  spaceId: string | null,
  snap: Pick<ShredSourceSnapshot, "sourceNoteIds" | "sourceMemoryIds" | "derivedMemoryIds">,
): Set<string> {
  const ids = new Set<string>([compartmentId, ...snap.sourceNoteIds, ...snap.sourceMemoryIds, ...snap.derivedMemoryIds]);
  if (spaceId) ids.add(spaceId);
  return ids;
}

function matchesForgottenIds(text: string | null | undefined, ids: ReadonlySet<string>): boolean {
  if (!text) return false;
  for (const id of ids) if (containsBoundedIdentifier(text, id)) return true;
  return false;
}

const containsAnySnippet = (text: string | null | undefined, snippets: readonly string[]): boolean =>
  Boolean(text && snippets.length > 0 && snippets.some((s) => s.length >= 6 && text.includes(s)));

function addSnippet(set: Set<string>, raw: string | null | undefined): void {
  const trimmed = raw?.trim();
  if (trimmed && trimmed.length >= 6) set.add(trimmed);
}

/** Captures source IDs, transitive `derived_from` descendants, touched conversations, and source snippets BEFORE purge. */
export function collectPrePurgeSourceSnapshot(params: {
  cognitionDb: DatabaseSync;
  daemonDb: DatabaseSync;
  compartmentId: string;
  spaceId: string | null;
  botId: string | null;
}): ShredSourceSnapshot {
  const { cognitionDb, daemonDb, compartmentId, spaceId, botId } = params;
  const sourceMemoryIds = new Set<string>();
  const sourceNoteIds = new Set<string>();
  const sourceCanvasIds = new Set<string>();
  const sourceNoteSnippets = new Set<string>();
  const sourceEvidenceQuotes = new Set<string>();
  const derivedConversationIds = new Set<string>();
  const derivedMemoryIds = new Set<string>();
  const derivedTurnIds = new Set<string>();

  if (hasSqliteTable(cognitionDb, "memory_entries")) {
    const rows = (botId
      ? cognitionDb.prepare(`SELECT id, title, evidence_quote FROM memory_entries WHERE compartment_id = ? OR bot_id = ?`).all(compartmentId, botId)
      : cognitionDb.prepare(`SELECT id, title, evidence_quote FROM memory_entries WHERE compartment_id = ?`).all(compartmentId)) as Array<{ id: string; title: string; evidence_quote: string }>;
    for (const r of rows) {
      sourceMemoryIds.add(r.id);
      addSnippet(sourceEvidenceQuotes, r.evidence_quote);
      addSnippet(sourceEvidenceQuotes, r.title);
    }
  }

  if (hasSqliteTable(cognitionDb, "notes")) {
    const noteRows = (spaceId
      ? cognitionDb.prepare(`SELECT id, title FROM notes WHERE compartment_id = ? OR space_id = ?`).all(compartmentId, spaceId)
      : cognitionDb.prepare(`SELECT id, title FROM notes WHERE compartment_id = ?`).all(compartmentId)) as Array<{ id: string; title: string }>;
    for (const n of noteRows) {
      sourceNoteIds.add(n.id);
      addSnippet(sourceNoteSnippets, n.title);
    }
    if (hasSqliteTable(cognitionDb, "note_blocks")) {
      for (const b of cognitionDb.prepare(`SELECT content FROM note_blocks WHERE compartment_id = ?`).all(compartmentId) as Array<{ content: string }>) {
        addSnippet(sourceNoteSnippets, b.content);
      }
    }
  }

  if (hasSqliteTable(cognitionDb, "canvases")) {
    const canvasRows = (spaceId
      ? cognitionDb.prepare(`SELECT id FROM canvases WHERE compartment_id = ? OR space_id = ?`).all(compartmentId, spaceId)
      : cognitionDb.prepare(`SELECT id FROM canvases WHERE compartment_id = ?`).all(compartmentId)) as Array<{ id: string }>;
    for (const c of canvasRows) sourceCanvasIds.add(c.id);
  }

  if (hasSqliteTable(cognitionDb, "checkpoint_compartments")) {
    for (const r of cognitionDb.prepare(`SELECT DISTINCT conversation_id FROM checkpoint_compartments WHERE compartment_id = ?`).all(compartmentId) as Array<{ conversation_id: string }>) {
      derivedConversationIds.add(r.conversation_id);
    }
  }
  if (hasSqliteTable(cognitionDb, "memory_access_log")) {
    for (const r of cognitionDb.prepare(`SELECT DISTINCT caller_conversation_id FROM memory_access_log WHERE target_compartment_id = ? AND allowed = 1 AND caller_conversation_id IS NOT NULL`).all(compartmentId) as Array<{ caller_conversation_id: string }>) {
      derivedConversationIds.add(r.caller_conversation_id);
    }
  }

  if (hasSqliteTable(cognitionDb, "entity_provenance_edges") && hasSqliteTable(cognitionDb, "memory_entries")) {
    const derivedLineages = new Set<string>();
    const queue = [...sourceMemoryIds];
    const visited = new Set<string>(sourceMemoryIds);
    const directRows = cognitionDb
      .prepare(`SELECT DISTINCT src_id, src_lineage_id FROM entity_provenance_edges WHERE relation = 'derived_from' AND dst_compartment_id = ? AND compartment_id != ?`)
      .all(compartmentId, compartmentId) as Array<{ src_id: string; src_lineage_id: string }>;
    for (const r of directRows) {
      if (visited.has(r.src_id)) continue;
      visited.add(r.src_id);
      derivedMemoryIds.add(r.src_id);
      derivedLineages.add(r.src_lineage_id);
      queue.push(r.src_id);
    }
    const stepStmt = cognitionDb.prepare(`SELECT DISTINCT src_id, src_lineage_id, compartment_id FROM entity_provenance_edges WHERE relation = 'derived_from' AND dst_id = ?`);
    for (let steps = 0; queue.length > 0 && steps < 10_000; steps += 1) {
      for (const ch of stepStmt.all(queue.shift()!) as Array<{ src_id: string; src_lineage_id: string; compartment_id: string }>) {
        if (visited.has(ch.src_id)) continue;
        visited.add(ch.src_id);
        if (ch.compartment_id !== compartmentId) {
          derivedMemoryIds.add(ch.src_id);
          derivedLineages.add(ch.src_lineage_id);
        }
        queue.push(ch.src_id);
      }
    }
    const revStmt = cognitionDb.prepare(`SELECT id, title, evidence_quote FROM memory_entries WHERE lineage_id = ? AND compartment_id != ?`);
    for (const linId of derivedLineages) {
      for (const rev of revStmt.all(linId, compartmentId) as Array<{ id: string; title: string; evidence_quote: string }>) {
        derivedMemoryIds.add(rev.id);
        addSnippet(sourceEvidenceQuotes, rev.evidence_quote);
        addSnippet(sourceEvidenceQuotes, rev.title);
      }
    }
  }

  const allForgottenIds = collectForgottenIdSet(compartmentId, spaceId, { sourceNoteIds, sourceMemoryIds, derivedMemoryIds });
  for (const table of ["chat_turns", "bot_chat_turns"] as const) {
    if (!hasSqliteTable(daemonDb, table)) continue;
    const rows = daemonDb
      .prepare(`SELECT id, conversation_id, user_prompt, assistant_reply, citations_json FROM ${table} WHERE compartment_id != ?`)
      .all(compartmentId) as Array<{ id: string; conversation_id: string; user_prompt: string; assistant_reply: string; citations_json: string | null }>;
    for (const row of rows) {
      let tainted = derivedConversationIds.has(row.conversation_id);
      if (!tainted && row.citations_json && row.citations_json !== "[]") {
        try {
          const parsed = JSON.parse(row.citations_json);
          if (Array.isArray(parsed)) {
            tainted = parsed.some((item) => {
              if (!item || typeof item !== "object") return false;
              const rec = item as Record<string, unknown>;
              return (
                rec.compartmentId === compartmentId ||
                rec.sourceCompartmentId === compartmentId ||
                (spaceId !== null && (rec.spaceId === spaceId || rec.sourceSpaceId === spaceId)) ||
                (botId !== null && rec.botId === botId) ||
                (typeof rec.id === "string" && (sourceMemoryIds.has(rec.id) || derivedMemoryIds.has(rec.id)))
              );
            });
          }
        } catch {
          // ignore malformed JSON
        }
      }
      if (!tainted) tainted = matchesForgottenIds(row.user_prompt, allForgottenIds) || matchesForgottenIds(row.assistant_reply, allForgottenIds);
      if (tainted) derivedTurnIds.add(row.id);
    }
  }

  return {
    sourceMemoryIds,
    sourceNoteIds,
    sourceCanvasIds,
    sourceNoteSnippets: [...sourceNoteSnippets],
    sourceEvidenceQuotes: [...sourceEvidenceQuotes],
    derivedConversationIds,
    derivedMemoryIds,
    derivedTurnIds,
  };
}

function purgeCrossSpaceDerivedMemoryParticipant(): ShredParticipant {
  return {
    id: "builtin:cross-space-derived-memory",
    priority: 10,
    phase: "pre_store_purge",
    purge(ctx) {
      const db = ctx.memoryStore.getDatabase();
      const { derivedMemoryIds, sourceEvidenceQuotes } = ctx.sourceSnapshot;
      const forgottenIds = collectForgottenIdSet(ctx.compartmentId, ctx.spaceId, ctx.sourceSnapshot);
      const now = Date.now();
      let deletedRows = 0;
      let scrubbedItems = 0;

      withSecureTx(db, () => {
        if (derivedMemoryIds.size > 0 && hasSqliteTable(db, "memory_entries")) {
          const ids = [...derivedMemoryIds];
          for (let i = 0; i < ids.length; i += 400) {
            const chunk = ids.slice(i, i + 400);
            const ph = chunk.map(() => "?").join(", ");
            if (hasSqliteTable(db, "memory_embeddings")) {
              deletedRows += Number(db.prepare(`DELETE FROM memory_embeddings WHERE entity_kind = 'memory' AND entity_id IN (${ph})`).run(...chunk).changes);
            }
            if (hasSqliteTable(db, "memory_fts")) {
              deletedRows += Number(db.prepare(`DELETE FROM memory_fts WHERE entry_id IN (${ph})`).run(...chunk).changes);
            }
            const metaRows = db.prepare(`SELECT id, lineage_id, truth_verified FROM memory_entries WHERE id IN (${ph}) AND compartment_id != ?`).all(...chunk, ctx.compartmentId) as Array<{ id: string; lineage_id: string; truth_verified: number }>;
            const unverifiedIds: string[] = [];
            const verifiedIds: string[] = [];
            const affectedIds: string[] = [];
            const affectedLineageIds: string[] = [];
            for (const row of metaRows) {
              (row.truth_verified === 1 ? verifiedIds : unverifiedIds).push(row.id);
              affectedIds.push(row.id);
              if (row.lineage_id) affectedLineageIds.push(row.lineage_id);
              ctx.extraEntityIds.add(row.id);
            }
            if (affectedIds.length > 0 && hasSqliteTable(db, "memory_consolidation_batch_items")) {
              const cPurge = purgeConflictsAndBatchItemsForEntriesInTx(db, affectedIds, affectedLineageIds);
              deletedRows += cPurge.deletedConflicts + cPurge.deletedBatchItems + cPurge.deletedUtilityPrunes;
            }
            if (unverifiedIds.length > 0) {
              const uPh = unverifiedIds.map(() => "?").join(", ");
              deletedRows += Number(db.prepare(`DELETE FROM memory_entries WHERE id IN (${uPh})`).run(...unverifiedIds).changes);
            }
            if (verifiedIds.length > 0) {
              const vStmt = db.prepare(`UPDATE memory_entries SET title='[shredded]', content='[shredded]', evidence_quote='[shredded]', source_ref=NULL, tags_json='[]', pinned=0, decay_score=0, expires_at=CASE WHEN expires_at IS NULL OR expires_at > ? THEN ? ELSE expires_at END WHERE id = ?`);
              for (const vid of verifiedIds) scrubbedItems += Number(vStmt.run(now, now, vid).changes);
            }
          }
          if (hasSqliteTable(db, "memory_fts")) db.exec(`INSERT INTO memory_fts(memory_fts) VALUES('optimize')`);
        }

        if (hasSqliteTable(db, "living_synthesis")) {
          const synthRows = db.prepare(`SELECT space_id, revision, payload_json FROM living_synthesis WHERE compartment_id != ?`).all(ctx.compartmentId) as Array<{ space_id: string; revision: number; payload_json: string }>;
          const updateSynth = db.prepare(`UPDATE living_synthesis SET payload_json = ?, updated_at_ms = ? WHERE space_id = ? AND revision = ?`);
          for (const sRow of synthRows) {
            let parsed: LivingSynthesis;
            try { parsed = JSON.parse(sRow.payload_json) as LivingSynthesis; } catch { continue; }
            let changed = false;
            const updated: LivingSynthesis = { ...parsed, updatedAtMs: now };
            for (const key of LIVING_SYNTHESIS_SECTIONS) {
              const lines: readonly SynthesisLine[] = parsed[key] ?? [];
              updated[key] = lines.filter((line) => {
                const hit =
                  matchesForgottenIds(line.text, forgottenIds) ||
                  matchesForgottenIds(line.evidenceQuote, forgottenIds) ||
                  containsAnySnippet(line.text, sourceEvidenceQuotes) ||
                  containsAnySnippet(line.evidenceQuote, sourceEvidenceQuotes);
                if (hit) { changed = true; scrubbedItems += 1; }
                return !hit;
              });
            }
            if (changed) updateSynth.run(JSON.stringify(updated), now, sRow.space_id, sRow.revision);
          }
        }
      });
      return { deletedRows, scrubbedItems };
    },
  };
}

function purgeCrossSpaceCanvasDerivedTextParticipant(): ShredParticipant {
  return {
    id: "builtin:cross-space-canvas-derived-text",
    priority: 20,
    phase: "pre_store_purge",
    purge(ctx) {
      const db = ctx.memoryStore.getDatabase();
      if (!hasSqliteTable(db, "canvas_nodes") || !hasSqliteTable(db, "canvases")) return { deletedRows: 0, scrubbedItems: 0 };
      const { sourceNoteIds, sourceNoteSnippets } = ctx.sourceSnapshot;
      const forgottenIds = collectForgottenIdSet(ctx.compartmentId, ctx.spaceId, ctx.sourceSnapshot);
      const now = Date.now();
      let scrubbedItems = 0;

      withSecureTx(db, () => {
        const survivingNodes = db.prepare(`SELECT * FROM canvas_nodes WHERE compartment_id != ?`).all(ctx.compartmentId) as unknown as CanvasNodeRow[];
        const touchedCanvasIds = new Set<string>();
        const wipeStmt = db.prepare(`UPDATE canvas_nodes SET text_content=CASE WHEN type='text' THEN '' ELSE NULL END, file_path=CASE WHEN type='file' THEN '' ELSE NULL END, subpath=NULL, link_url=CASE WHEN type='link' THEN '' ELSE NULL END, group_label=NULL, ref_note_id=NULL, ref_block_id=NULL, ref_surface_id=NULL, ref_space_id=NULL, source_ref=NULL, surface_spec_json=NULL, updated_at_ms=? WHERE canvas_id=? AND id=?`);
        const clearRefStmt = db.prepare(`UPDATE canvas_nodes SET ref_note_id=NULL, ref_block_id=NULL, ref_space_id=NULL, updated_at_ms=? WHERE canvas_id=? AND id=?`);

        for (const node of survivingNodes) {
          const matchesRefNote = Boolean(node.ref_note_id && sourceNoteIds.has(node.ref_note_id));
          const matchesRefSpace = Boolean(ctx.spaceId && node.ref_space_id === ctx.spaceId);
          const matchesSourceRef = matchesForgottenIds(node.source_ref, forgottenIds);
          const matchesSurfaceSpec = matchesForgottenIds(node.surface_spec_json, forgottenIds);
          if (!matchesRefNote && !matchesRefSpace && !matchesSourceRef && !matchesSurfaceSpec) continue;
          const hasCopiedText =
            node.author !== "user" || matchesRefSpace || matchesSourceRef || matchesSurfaceSpec ||
            matchesForgottenIds(node.text_content, forgottenIds) || containsAnySnippet(node.text_content, sourceNoteSnippets);
          (hasCopiedText ? wipeStmt : clearRefStmt).run(now, node.canvas_id, node.id);
          touchedCanvasIds.add(node.canvas_id);
          scrubbedItems += 1;
        }

        if (touchedCanvasIds.size > 0 && hasSqliteTable(db, "canvas_fts")) {
          for (const canvasId of touchedCanvasIds) {
            const cRow = db.prepare(`SELECT * FROM canvases WHERE id = ?`).get(canvasId) as CanvasRow | undefined;
            if (!cRow) continue;
            const nodes = db.prepare(`SELECT * FROM canvas_nodes WHERE canvas_id = ? ORDER BY z_index ASC, id ASC`).all(canvasId) as unknown as CanvasNodeRow[];
            const edges = db.prepare(`SELECT * FROM canvas_edges WHERE canvas_id = ? ORDER BY id ASC`).all(canvasId) as unknown as CanvasEdgeRow[];
            rebuildCanvasFtsInTx(db, mapCanvasDocument(cRow, nodes, edges));
          }
          db.exec(`INSERT INTO canvas_fts(canvas_fts) VALUES('optimize')`);
        }
      });
      return { scrubbedItems };
    },
  };
}

function secureDeleteSessionFile(dataDir: string, compartmentId: string, artifactId: string): boolean {
  assertSafeArtifactSegment(compartmentId, "CompartmentId");
  assertSafeArtifactSegment(artifactId, "ArtifactId");
  assertArtifactsDirIntegrity(dataDir, compartmentId);
  const filePath = path.join(path.resolve(dataDir), "artifacts", compartmentId, "sessions", `${artifactId}.enc.json`);
  let st: fs.Stats;
  try { st = fs.lstatSync(filePath); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
  if (!st.isSymbolicLink() && st.isFile() && st.nlink === 1) {
    if (process.platform !== "win32" && (st.mode & 0o777) !== 0o600) fs.chmodSync(filePath, 0o600);
    secureDeleteFile(filePath);
    return true;
  }
  if (st.isSymbolicLink() || st.isFile()) { fs.unlinkSync(filePath); return true; }
  return false;
}

function purgeCrossSpaceS2ArtifactsParticipant(): ShredParticipant {
  return {
    id: "builtin:cross-space-s2-artifacts",
    priority: 30,
    phase: "post_store_purge",
    purge(ctx) {
      const { sourceNoteSnippets, sourceEvidenceQuotes, derivedConversationIds, derivedTurnIds } = ctx.sourceSnapshot;
      const forgottenIds = collectForgottenIdSet(ctx.compartmentId, ctx.spaceId, ctx.sourceSnapshot);
      const excludedBotSet = ctx.botId ? new Set([ctx.botId]) : undefined;
      const excludedCmpSet = new Set([ctx.compartmentId]);
      const envStore = new CompartmentEnvelopeStore({ dataDir: ctx.dataDir, kernel: ctx.kernel });
      const allSnippets = [...sourceNoteSnippets, ...sourceEvidenceQuotes];
      let deletedFiles = 0;
      let scrubbedItems = 0;

      const textIsTainted = (text: string | null | undefined): boolean =>
        matchesForgottenIds(text, forgottenIds) || containsAnySnippet(text, allSnippets);
      const isMsgTainted = (m: Record<string, unknown>): boolean =>
        isPersistedOriginExcluded(m as Parameters<typeof isPersistedOriginExcluded>[0], excludedBotSet, excludedCmpSet) || textIsTainted(JSON.stringify(m));
      const isVaultEntryTainted = (e: { rawContent: string; inlineContent: string; producerBotId?: string | null; producerCompartmentId?: string | null }): boolean =>
        isPersistedOriginExcluded(e, excludedBotSet, excludedCmpSet) || textIsTainted(e.rawContent) || textIsTainted(e.inlineContent);

      for (const space of ctx.store.listSpaces({ includeArchived: true })) {
        const cmp = space.compartmentId;
        if (cmp === ctx.compartmentId || ctx.store.isCompartmentShredded(cmp)) continue;
        try { assertArtifactsDirIntegrity(ctx.dataDir, cmp); } catch { continue; }
        const safeLoad = <T>(id: string): T | null => {
          try { return envStore.loadCompartmentArtifact<T>(cmp, "sessions", id); } catch { return null; }
        };

        for (const id of envStore.listCompartmentArtifactIds(cmp, "sessions", "s2_trace_")) {
          const parsed = S2PersistedTurnTrajectorySchema.safeParse(safeLoad(id));
          if (!parsed.success) continue;
          const traj = parsed.data;
          const dropWhole =
            (ctx.botId === null && (derivedTurnIds.has(traj.turnId) || derivedConversationIds.has(traj.conversationId))) ||
            traj.botCompartmentId === ctx.compartmentId ||
            (ctx.botId !== null && traj.botId === ctx.botId);
          if (dropWhole) { if (secureDeleteSessionFile(ctx.dataDir, cmp, id)) deletedFiles += 1; continue; }
          if (!traj.messages.some((m) => isMsgTainted(m as unknown as Record<string, unknown>))) continue;
          const kept = traj.messages.filter((m) => !isMsgTainted(m as unknown as Record<string, unknown>));
          const repaired = scrubAndRepairPersistedHistory(kept, excludedBotSet, excludedCmpSet).messages;
          if (secureDeleteSessionFile(ctx.dataDir, cmp, id)) deletedFiles += 1;
          if (repaired.some((m) => m.role === "user" || m.role === "assistant")) {
            envStore.saveCompartmentArtifact(cmp, "sessions", id, S2PersistedTurnTrajectorySchema.parse({ ...traj, messages: repaired }), traj.createdAtMs);
          }
          scrubbedItems += 1;
        }

        for (const id of envStore.listCompartmentArtifactIds(cmp, "sessions", "s2_resume_")) {
          const rawResume = safeLoad(id);
          if (id.startsWith("s2_resume_meta_")) {
            const parsedMeta = S2ResumePrivateMetaSchema.safeParse(rawResume);
            if (!parsedMeta.success) continue;
            const meta = parsedMeta.data;
            const dropMeta =
              (ctx.botId === null && (derivedTurnIds.has(meta.turnId) || derivedConversationIds.has(meta.conversationId))) ||
              meta.botCompartmentId === ctx.compartmentId ||
              (ctx.botId !== null && meta.botId === ctx.botId);
            if (dropMeta) {
              if (secureDeleteSessionFile(ctx.dataDir, cmp, id)) deletedFiles += 1;
              scrubbedItems += 1;
            }
            continue;
          }
          const parsed = S2ResumeSnapshotSchema.safeParse(rawResume);
          if (!parsed.success) continue;
          const snap = parsed.data;
          const dropWhole =
            (ctx.botId === null && (derivedTurnIds.has(snap.turnId) || derivedConversationIds.has(snap.conversationId))) ||
            snap.botCompartmentId === ctx.compartmentId ||
            (ctx.botId !== null && snap.botId === ctx.botId) ||
            textIsTainted(snap.dynamicContext);
          const hasTaintedMsg = snap.history.some((m) => isMsgTainted(m as unknown as Record<string, unknown>));
          const hasTaintedVault = snap.vaultSnapshot.some(isVaultEntryTainted);
          if (!dropWhole && !hasTaintedMsg && !hasTaintedVault) continue;
          if (secureDeleteSessionFile(ctx.dataDir, cmp, id)) deletedFiles += 1;
          if (dropWhole) {
            if (secureDeleteSessionFile(ctx.dataDir, cmp, buildResumeMetaArtifactId(snap.fiberId))) deletedFiles += 1;
            ctx.extraEntityIds.add(snap.fiberId);
            const fiberKey = `s2_fiber_${snap.fiberId}`;
            const fp = S2SuspendedFiberStateSchema.safeParse(safeLoad(fiberKey));
            if (fp.success && fp.data.hasResumeSnapshot === true) {
              const nowMs = Date.now();
              envStore.saveCompartmentArtifact(cmp, "sessions", fiberKey, { ...fp.data, hasResumeSnapshot: false, updatedAtMs: nowMs }, nowMs);
            }
          } else {
            const repaired = scrubAndRepairPersistedHistory(snap.history.filter((m) => !isMsgTainted(m as unknown as Record<string, unknown>)), excludedBotSet, excludedCmpSet);
            envStore.saveCompartmentArtifact(cmp, "sessions", id, S2ResumeSnapshotSchema.parse({ ...snap, history: repaired.messages, turnHistoryStartIndex: repaired.turnHistoryStartIndex, vaultSnapshot: snap.vaultSnapshot.filter((e) => !isVaultEntryTainted(e)) }), snap.createdAtMs);
          }
          scrubbedItems += 1;
        }

        for (const id of envStore.listCompartmentArtifactIds(cmp, "sessions", "s2_vault_")) {
          const parsed = S2PersistedVaultSnapshotSchema.safeParse(safeLoad(id));
          if (!parsed.success) continue;
          const snap = parsed.data;
          const dropWhole =
            (ctx.botId === null && derivedConversationIds.has(snap.conversationId)) ||
            (ctx.botId !== null && snap.botId === ctx.botId);
          if (!dropWhole && !snap.entries.some(isVaultEntryTainted)) continue;
          if (secureDeleteSessionFile(ctx.dataDir, cmp, id)) deletedFiles += 1;
          if (!dropWhole) {
            const surviving = snap.entries.filter((e) => !isVaultEntryTainted(e));
            if (surviving.length > 0) {
              const nowMs = Date.now();
              envStore.saveCompartmentArtifact(cmp, "sessions", id, S2PersistedVaultSnapshotSchema.parse({ ...snap, updatedAtMs: nowMs, entries: surviving }), nowMs);
            }
          }
          scrubbedItems += 1;
        }

        for (const id of envStore.listCompartmentArtifactIds(cmp, "sessions", "s2_ckpt_")) {
          const rawCkpt = safeLoad(id);
          if (!rawCkpt || typeof rawCkpt !== "object") continue;
          const ckpt = rawCkpt as Record<string, unknown>;
          const contribBots = Array.isArray(ckpt.contributingBotIds) ? (ckpt.contributingBotIds as string[]) : [];
          const contribCmps = Array.isArray(ckpt.contributingCompartmentIds) ? (ckpt.contributingCompartmentIds as string[]) : [];
          const coveredTurns = Array.isArray(ckpt.coveredPriorTurnIds) ? (ckpt.coveredPriorTurnIds as string[]) : [];
          const dropCkpt =
            (ctx.botId !== null && ckpt.botId === ctx.botId) ||
            ckpt.botCompartmentId === ctx.compartmentId ||
            isPersistedOriginExcluded({ contributingBotIds: contribBots, contributingCompartmentIds: contribCmps }, excludedBotSet, excludedCmpSet) ||
            (ctx.botId === null && (
              (typeof ckpt.conversationId === "string" && derivedConversationIds.has(ckpt.conversationId)) ||
              (typeof ckpt.sourceTurnId === "string" && derivedTurnIds.has(ckpt.sourceTurnId)) ||
              coveredTurns.some((tid) => derivedTurnIds.has(tid))
            )) ||
            (typeof ckpt.summaryBody === "string" && textIsTainted(ckpt.summaryBody));
          if (!dropCkpt) continue;
          if (secureDeleteSessionFile(ctx.dataDir, cmp, id)) deletedFiles += 1;
          scrubbedItems += 1;
        }
      }
      return { deletedFiles, scrubbedItems };
    },
  };
}

const budgetStoreByDaemonStore = new WeakMap<DaemonStore, BackgroundCognitionBudgetStore>();
const preferenceRecorderByDaemonStore = new WeakMap<DaemonStore, { purgeSpace(spaceId: string): number }>();
const nodeHubByDaemonStore = new WeakMap<
  DaemonStore,
  { purgeStandbyInboxForSpace(spaceId: string | null, opts?: { compartmentId?: string; forgottenIds?: ReadonlySet<string> }): number }
>();

/** Attaches a daemon's shared `BackgroundCognitionBudgetStore` for compartment shred abort + identifier scrubbing. */
export function attachBackgroundCognitionBudgetStoreForShred(
  store: DaemonStore,
  budgetStore: BackgroundCognitionBudgetStore,
): () => void {
  budgetStoreByDaemonStore.set(store, budgetStore);
  return () => {
    if (budgetStoreByDaemonStore.get(store) === budgetStore) {
      budgetStoreByDaemonStore.delete(store);
    }
  };
}

/** Attaches a daemon's `PreferenceRecorder` so compartment shred evicts in-memory `trialCounts`. */
export function attachPreferenceRecorderForShred(
  store: DaemonStore,
  recorder: { purgeSpace(spaceId: string): number },
): () => void {
  preferenceRecorderByDaemonStore.set(store, recorder);
  return () => {
    if (preferenceRecorderByDaemonStore.get(store) === recorder) {
      preferenceRecorderByDaemonStore.delete(store);
    }
  };
}

/** Attaches a daemon's `PrimaryNodeHub` so compartment shred evicts cached `standbyInbox` entries. */
export function attachNodeHubForShred(
  store: DaemonStore,
  nodeHub: { purgeStandbyInboxForSpace(spaceId: string | null, opts?: { compartmentId?: string; forgottenIds?: ReadonlySet<string> }): number },
): () => void {
  nodeHubByDaemonStore.set(store, nodeHub);
  return () => {
    if (nodeHubByDaemonStore.get(store) === nodeHub) {
      nodeHubByDaemonStore.delete(store);
    }
  };
}

function purgeBackgroundCognitionBudgetParticipant(): ShredParticipant {
  return {
    id: "builtin:background-cognition-budget",
    priority: 35,
    phase: "post_store_purge",
    purge(ctx) {
      const extraIds = new Set<string>([
        ...ctx.extraEntityIds,
        ...ctx.sourceSnapshot.sourceMemoryIds,
        ...ctx.sourceSnapshot.sourceNoteIds,
        ...ctx.sourceSnapshot.derivedMemoryIds,
      ]);
      const attached = budgetStoreByDaemonStore.get(ctx.store);
      if (attached) {
        const res = attached.purgeCompartment(ctx.compartmentId, {
          spaceId: ctx.spaceId,
          extraRequestIds: extraIds,
        });
        return {
          scrubbedItems: res.scrubbedLedgerRows + res.abortedTasks,
          detail: { abortedTasks: res.abortedTasks, scrubbedLedgerRows: res.scrubbedLedgerRows },
        };
      }
      // Fallback when executeCompartmentShred runs directly without bootstrap attachment: scrub daemon.sqlite directly.
      const db = ctx.store.getDatabase();
      if (!hasSqliteTable(db, "background_cognition_spend_ledger")) return { scrubbedItems: 0 };
      let scrubbedItems = 0;
      withSecureTx(db, () => {
        const cols = new Set(
          (db.prepare(`PRAGMA table_info(background_cognition_spend_ledger)`).all() as Array<{ name: string }>).map(
            (c) => c.name,
          ),
        );
        if (cols.has("compartment_id") && cols.has("space_id")) {
          const r = ctx.spaceId
            ? db
                .prepare(
                  `UPDATE background_cognition_spend_ledger
                   SET compartment_id = NULL, space_id = NULL, request_id = NULL
                   WHERE compartment_id = ? OR space_id = ?`,
                )
                .run(ctx.compartmentId, ctx.spaceId)
            : db
                .prepare(
                  `UPDATE background_cognition_spend_ledger
                   SET compartment_id = NULL, space_id = NULL, request_id = NULL
                   WHERE compartment_id = ?`,
                )
                .run(ctx.compartmentId);
          scrubbedItems += Number(r.changes);
        }
        const rows = db
          .prepare(`SELECT id, request_id FROM background_cognition_spend_ledger WHERE request_id IS NOT NULL`)
          .all() as Array<{ id: number; request_id: string }>;
        const scrubStmt = db.prepare(`UPDATE background_cognition_spend_ledger SET request_id = NULL WHERE id = ?`);
        for (const row of rows) {
          if (
            containsBoundedIdentifier(row.request_id, ctx.compartmentId) ||
            (ctx.spaceId && containsBoundedIdentifier(row.request_id, ctx.spaceId)) ||
            extraIds.has(row.request_id)
          ) {
            scrubbedItems += Number(scrubStmt.run(row.id).changes);
          }
        }
      });
      return { scrubbedItems };
    },
  };
}

function purgePreferenceTrialCacheParticipant(): ShredParticipant {
  return {
    id: "builtin:preference-trial-cache",
    priority: 36,
    phase: "post_store_purge",
    purge(ctx) {
      if (!ctx.spaceId) return { scrubbedItems: 0 };
      const attached = preferenceRecorderByDaemonStore.get(ctx.store);
      if (!attached) return { scrubbedItems: 0 };
      const evicted = attached.purgeSpace(ctx.spaceId);
      return { scrubbedItems: evicted, detail: { evictedTrialKeys: evicted } };
    },
  };
}

const matchesBotActorId = (actor: string | null | undefined, botId: string | null): boolean =>
  Boolean(actor && botId && (actor === botId || containsBoundedIdentifier(actor, botId)));

function purgePersonalSoftwareTablesParticipant(): ShredParticipant {
  return {
    id: "builtin:personal-software-tables",
    priority: 25,
    phase: "pre_store_purge",
    purge(ctx) {
      const db = ctx.memoryStore.getDatabase();
      let deletedRows = 0;
      const extraEntityIds: string[] = [];
      withSecureTx(db, () => {
        if (hasSqliteTable(db, "surface_app_records")) {
          const r = ctx.spaceId
            ? db.prepare(`DELETE FROM surface_app_records WHERE compartment_id = ? OR space_id = ?`).run(ctx.compartmentId, ctx.spaceId)
            : db.prepare(`DELETE FROM surface_app_records WHERE compartment_id = ?`).run(ctx.compartmentId);
          deletedRows += Number(r.changes);
          if (ctx.botId) {
            const botRecs = (db.prepare(`SELECT record_id, saved_by_actor_id FROM surface_app_records`).all() as Array<{ record_id: string; saved_by_actor_id: string }>)
              .filter((row) => matchesBotActorId(row.saved_by_actor_id, ctx.botId));
            for (let i = 0; i < botRecs.length; i += 400) {
              const chunk = botRecs.slice(i, i + 400).map((row) => row.record_id);
              const ph = chunk.map(() => "?").join(", ");
              deletedRows += Number(db.prepare(`DELETE FROM surface_app_records WHERE record_id IN (${ph})`).run(...chunk).changes);
              extraEntityIds.push(...chunk);
            }
          }
        }
        if (hasSqliteTable(db, "surface_app_meta")) {
          const r = ctx.spaceId
            ? db.prepare(`DELETE FROM surface_app_meta WHERE compartment_id = ? OR space_id = ?`).run(ctx.compartmentId, ctx.spaceId)
            : db.prepare(`DELETE FROM surface_app_meta WHERE compartment_id = ?`).run(ctx.compartmentId);
          deletedRows += Number(r.changes);
          if (ctx.botId) {
            const metaRows = db
              .prepare(`SELECT canvas_id, node_id, locked_by_actor_id FROM surface_app_meta WHERE locked_by_actor_id IS NOT NULL`)
              .all() as Array<{ canvas_id: string; node_id: string; locked_by_actor_id: string }>;
            const scrubStmt = db.prepare(`UPDATE surface_app_meta SET locked_by_actor_id = NULL WHERE canvas_id = ? AND node_id = ?`);
            for (const m of metaRows) {
              if (matchesBotActorId(m.locked_by_actor_id, ctx.botId)) {
                scrubStmt.run(m.canvas_id, m.node_id);
              }
            }
          }
        }
        if (hasSqliteTable(db, "today_pinned_widgets")) {
          const r = ctx.spaceId
            ? db
                .prepare(`DELETE FROM today_pinned_widgets WHERE compartment_id = ? OR source_compartment_id = ? OR space_id = ?`)
                .run(ctx.compartmentId, ctx.compartmentId, ctx.spaceId)
            : db
                .prepare(`DELETE FROM today_pinned_widgets WHERE compartment_id = ? OR source_compartment_id = ?`)
                .run(ctx.compartmentId, ctx.compartmentId);
          deletedRows += Number(r.changes);
          if (ctx.sourceSnapshot.sourceNoteIds.size > 0) {
            const noteIds = [...ctx.sourceSnapshot.sourceNoteIds];
            for (let i = 0; i < noteIds.length; i += 400) {
              const chunk = noteIds.slice(i, i + 400);
              const ph = chunk.map(() => "?").join(", ");
              deletedRows += Number(db.prepare(`DELETE FROM today_pinned_widgets WHERE note_id IN (${ph})`).run(...chunk).changes);
            }
          }
          if (ctx.sourceSnapshot.sourceCanvasIds.size > 0) {
            const canvasIds = [...ctx.sourceSnapshot.sourceCanvasIds];
            for (let i = 0; i < canvasIds.length; i += 400) {
              const chunk = canvasIds.slice(i, i + 400);
              const ph = chunk.map(() => "?").join(", ");
              deletedRows += Number(db.prepare(`DELETE FROM today_pinned_widgets WHERE canvas_id IN (${ph})`).run(...chunk).changes);
            }
          }
          if (ctx.botId) {
            const widgetRows = db
              .prepare(`SELECT id, pinned_by_actor_id FROM today_pinned_widgets WHERE pinned_by_actor_id IS NOT NULL`)
              .all() as Array<{ id: string; pinned_by_actor_id: string }>;
            const botWidgetIds = widgetRows.filter((w) => matchesBotActorId(w.pinned_by_actor_id, ctx.botId)).map((w) => w.id);
            for (let i = 0; i < botWidgetIds.length; i += 400) {
              const chunk = botWidgetIds.slice(i, i + 400);
              const ph = chunk.map(() => "?").join(", ");
              deletedRows += Number(db.prepare(`DELETE FROM today_pinned_widgets WHERE id IN (${ph})`).run(...chunk).changes);
            }
          }
        }
      });
      return { deletedRows, ...(extraEntityIds.length > 0 ? { extraEntityIds } : {}) };
    },
  };
}

function purgePaymentApprovalRequestsParticipant(): ShredParticipant {
  return {
    id: "builtin:payment-approval-requests",
    priority: 42,
    phase: "post_store_purge",
    purge(ctx) {
      const db = ctx.store.getDatabase();
      if (!hasSqliteTable(db, "payment_approval_requests")) return { deletedRows: 0 };
      const matched = new Map<string, { id: string; kernel_effect_id: string }>();
      const cmpRows = (ctx.spaceId
        ? db.prepare(`SELECT id, kernel_effect_id FROM payment_approval_requests WHERE compartment_id = ? OR space_id = ?`).all(ctx.compartmentId, ctx.spaceId)
        : db.prepare(`SELECT id, kernel_effect_id FROM payment_approval_requests WHERE compartment_id = ?`).all(ctx.compartmentId)) as Array<{ id: string; kernel_effect_id: string }>;
      for (const row of cmpRows) matched.set(row.id, row);
      if (ctx.botId) {
        const allRows = db
          .prepare(`SELECT id, kernel_effect_id, proposed_by FROM payment_approval_requests`)
          .all() as Array<{ id: string; kernel_effect_id: string; proposed_by: string }>;
        for (const row of allRows) {
          if (matchesBotActorId(row.proposed_by, ctx.botId)) {
            matched.set(row.id, { id: row.id, kernel_effect_id: row.kernel_effect_id });
          }
        }
      }
      const rows = [...matched.values()];
      // Cancel all undispatched Ring-0 Prepared/Authorized payment 2PC effects BEFORE deleting rows.
      for (const row of rows) {
        try {
          const eff = ctx.kernel.getEffect(row.kernel_effect_id);
          if (eff && (eff.state === "Prepared" || eff.state === "Authorized") && Number(eff.request_out ?? 0) === 0) {
            ctx.kernel.cancelEffect(row.kernel_effect_id);
          }
        } catch { /* ignore */ }
      }
      let deletedRows = 0;
      withSecureTx(db, () => {
        const ids = rows.map((r) => r.id);
        for (let i = 0; i < ids.length; i += 400) {
          const chunk = ids.slice(i, i + 400);
          const ph = chunk.map(() => "?").join(", ");
          deletedRows += Number(db.prepare(`DELETE FROM payment_approval_requests WHERE id IN (${ph})`).run(...chunk).changes);
        }
        if (ctx.spaceId && hasSqliteTable(db, "payment_budget_limits")) {
          deletedRows += Number(db.prepare(`DELETE FROM payment_budget_limits WHERE scope_key = ?`).run(`space:${ctx.spaceId}`).changes);
        }
      });
      return {
        deletedRows,
        extraEntityIds: [...rows.map((r) => r.id), ...rows.map((r) => r.kernel_effect_id)],
      };
    },
  };
}

function purgeNodeStandbyInboxParticipant(): ShredParticipant {
  return {
    id: "builtin:node-standby-inbox",
    priority: 37,
    phase: "post_store_purge",
    purge(ctx) {
      const attached = nodeHubByDaemonStore.get(ctx.store);
      if (!attached) return { scrubbedItems: 0 };
      const forgottenIds = collectForgottenIdSet(ctx.compartmentId, ctx.spaceId, ctx.sourceSnapshot);
      const evicted = attached.purgeStandbyInboxForSpace(ctx.spaceId, {
        compartmentId: ctx.compartmentId,
        forgottenIds,
      });
      return { scrubbedItems: evicted, detail: { evictedStandbyInboxItems: evicted } };
    },
  };
}

/** Returns built-in cross-space derived erasure participants executed automatically by `executeCompartmentShred`. */
export function createBuiltinCrossSpaceShredParticipants(): ShredParticipant[] {
  return [
    purgeCrossSpaceDerivedMemoryParticipant(),
    purgeCrossSpaceCanvasDerivedTextParticipant(),
    purgePersonalSoftwareTablesParticipant(),
    purgeCrossSpaceS2ArtifactsParticipant(),
    purgeBackgroundCognitionBudgetParticipant(),
    purgePreferenceTrialCacheParticipant(),
    purgeNodeStandbyInboxParticipant(),
    purgePaymentApprovalRequestsParticipant(),
  ];
}
