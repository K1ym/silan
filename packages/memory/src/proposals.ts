import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  CreateExternalMemoryProposalInputSchema,
  IdSchema,
  MemoryExternalProposalSchema,
  type CreateExternalMemoryProposalInput,
  type MemoryExternalProposal,
} from "../../contracts/src/index.ts";
import { isCompartmentShreddedInDb } from "./checkpoints.ts";
import { upsertMemoryEntryInTx } from "./mutations.ts";
import { findMatchingSuppression } from "./query.ts";
import { CompartmentShreddedError, MemorySuppressedError, type ProjectedMemoryEntry } from "./types.ts";

interface ProposalRow {
  id: string;
  space_id: string;
  compartment_id: string;
  client_id: string;
  title: string;
  content: string;
  evidence_quote: string;
  source_ref: string | null;
  tags_json: string;
  layer: "L0" | "L1" | "L2";
  status: "pending" | "approved" | "rejected";
  linked_conflict_ids_json: string;
  approved_memory_id: string | null;
  created_at_ms: number;
  resolved_at_ms: number | null;
  resolved_by: string | null;
}

function mapProposalRow(row: ProposalRow): MemoryExternalProposal {
  return MemoryExternalProposalSchema.parse({
    id: row.id,
    spaceId: row.space_id,
    compartmentId: row.compartment_id,
    clientId: row.client_id,
    title: row.title,
    content: row.content,
    evidenceQuote: row.evidence_quote,
    sourceRef: row.source_ref ?? null,
    tags: JSON.parse(row.tags_json) as string[],
    layer: row.layer,
    status: row.status,
    linkedConflictIds: JSON.parse(row.linked_conflict_ids_json) as string[],
    approvedMemoryId: row.approved_memory_id ?? null,
    createdAtMs: row.created_at_ms,
    resolvedAtMs: row.resolved_at_ms ?? null,
    resolvedBy: row.resolved_by ?? null,
  });
}

function tokenizeTopic(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/u)
    .filter((w) => w.length >= 2);
  return new Set(words);
}

/**
 * Stages an external MCP memory proposal strictly into `memory_external_proposals` inside `BEGIN IMMEDIATE`
 * (NEVER writing directly to `memory_entries`). Enforces compartment shred, `memory_suppressions`,
 * optional mid-TX client authorization re-check, and automatic conflict-candidate linking.
 */
export function createExternalMemoryProposal(
  db: DatabaseSync,
  params: {
    input: CreateExternalMemoryProposalInput;
    compartmentId: string;
    clientId: string;
    nowMs: number;
    strictCompartmentIds?: ReadonlySet<string>;
    assertClientStillAuthorized?: () => void;
  },
): MemoryExternalProposal {
  const parsed = CreateExternalMemoryProposalInputSchema.parse(params.input);
  const validClientId = IdSchema.parse(params.clientId);
  const id = `mprop_${crypto.randomBytes(8).toString("hex")}`;

  db.exec("BEGIN IMMEDIATE");
  try {
    params.assertClientStillAuthorized?.();
    if (isCompartmentShreddedInDb(db, params.compartmentId)) {
      throw new CompartmentShreddedError(params.compartmentId);
    }

    const matchedSup = findMatchingSuppression(
      db,
      {
        compartmentId: params.compartmentId,
        scope: "space",
        spaceId: parsed.spaceId,
        conversationId: null,
        botId: null,
        provenance: "peer",
        title: parsed.title,
        content: parsed.content,
        evidenceQuote: parsed.evidenceQuote,
        tags: parsed.tags,
      },
      params.strictCompartmentIds,
    );
    if (matchedSup) {
      throw new MemorySuppressedError(matchedSup.id, matchedSup.topicPattern);
    }

    const propTokens = tokenizeTopic(`${parsed.title} ${parsed.tags.join(" ")}`);
    const existingHeads = db
      .prepare(
        `SELECT id, title, content, tags_json FROM memory_entries
         WHERE compartment_id = ? AND space_id = ? AND is_head = 1 AND lifecycle_state = 'active'
         LIMIT 200`,
      )
      .all(params.compartmentId, parsed.spaceId) as Array<{
      id: string;
      title: string;
      content: string;
      tags_json: string;
    }>;

    const linkedConflictIds: string[] = [];
    for (const row of existingHeads) {
      const tags = JSON.parse(row.tags_json) as string[];
      const headTokens = tokenizeTopic(`${row.title} ${tags.join(" ")}`);
      let overlap = 0;
      for (const tok of propTokens) {
        if (headTokens.has(tok)) overlap += 1;
      }
      if (overlap >= 2 && row.content.trim() !== parsed.content.trim()) {
        const conflictId = `mconf_ext_${crypto.randomBytes(6).toString("hex")}`;
        const topicKey = [...propTokens].filter((t) => headTokens.has(t)).slice(0, 4).join("_") || "external_overlap";
        db.prepare(
          `INSERT INTO memory_conflict_candidates(
             id, compartment_id, space_id, entry_a_id, entry_b_id, topic_key, reason, status, created_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
        ).run(
          conflictId,
          params.compartmentId,
          parsed.spaceId,
          row.id,
          id,
          topicKey,
          `External MCP proposal '${id}' overlaps existing memory '${row.id}'`,
          params.nowMs,
        );
        linkedConflictIds.push(conflictId);
        if (linkedConflictIds.length >= 8) break;
      }
    }

    db.prepare(
      `INSERT INTO memory_external_proposals(
         id, space_id, compartment_id, client_id, title, content, evidence_quote, source_ref,
         tags_json, layer, status, linked_conflict_ids_json, created_at_ms
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    ).run(
      id,
      parsed.spaceId,
      params.compartmentId,
      validClientId,
      parsed.title,
      parsed.content,
      parsed.evidenceQuote,
      parsed.sourceRef ?? null,
      JSON.stringify(parsed.tags),
      parsed.layer,
      JSON.stringify(linkedConflictIds),
      params.nowMs,
    );

    const inserted = db
      .prepare(`SELECT * FROM memory_external_proposals WHERE id = ?`)
      .get(id) as unknown as ProposalRow;
    db.exec("COMMIT");
    return mapProposalRow(inserted);
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  }
}

export function listExternalMemoryProposals(
  db: DatabaseSync,
  opts?: { spaceId?: string; status?: "pending" | "approved" | "rejected"; limit?: number },
): MemoryExternalProposal[] {
  const where: string[] = [];
  const args: Array<string | number> = [];
  if (opts?.spaceId) {
    where.push(`space_id = ?`);
    args.push(opts.spaceId);
  }
  if (opts?.status) {
    where.push(`status = ?`);
    args.push(opts.status);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const limit = Math.min(500, Math.max(1, Math.floor(opts?.limit ?? 100)));
  const rows = db
    .prepare(`SELECT * FROM memory_external_proposals ${whereSql} ORDER BY created_at_ms DESC LIMIT ?`)
    .all(...args, limit) as unknown as ProposalRow[];
  return rows.map(mapProposalRow);
}

export function getExternalMemoryProposal(db: DatabaseSync, id: string): MemoryExternalProposal | null {
  const row = db
    .prepare(`SELECT * FROM memory_external_proposals WHERE id = ?`)
    .get(id) as unknown as ProposalRow | undefined;
  return row ? mapProposalRow(row) : null;
}

/** Resolves a pending external MCP proposal under explicit human 待确认 authority (`BEGIN IMMEDIATE` CAS). */
export function resolveExternalMemoryProposal(
  db: DatabaseSync,
  params: {
    proposalId: string;
    decision: "approve" | "reject";
    resolvedBy: string;
    nowMs: number;
    strictCompartmentIds?: ReadonlySet<string>;
  },
): { proposal: MemoryExternalProposal; createdMemory?: ProjectedMemoryEntry } {
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db
      .prepare(`SELECT * FROM memory_external_proposals WHERE id = ?`)
      .get(params.proposalId) as unknown as ProposalRow | undefined;
    if (!row) throw new Error(`ExternalProposalNotFound: '${params.proposalId}'`);
    if (isCompartmentShreddedInDb(db, row.compartment_id)) {
      throw new CompartmentShreddedError(row.compartment_id);
    }
    if (row.status !== "pending") {
      throw new Error(`ExternalProposalAlreadyResolved: '${params.proposalId}' is '${row.status}'`);
    }

    let createdMemory: ProjectedMemoryEntry | undefined;
    if (params.decision === "approve") {
      createdMemory = upsertMemoryEntryInTx(
        db,
        {
          compartmentId: row.compartment_id,
          scope: "space",
          spaceId: row.space_id,
          layer: row.layer,
          title: row.title,
          content: row.content,
          provenance: "peer",
          worldScope: "real",
          evidenceQuote: row.evidence_quote,
          sourceRef: row.source_ref ?? `mcp_memory:${row.client_id}`,
          confidence: 0.75,
          tags: JSON.parse(row.tags_json) as string[],
        },
        params.nowMs,
        params.strictCompartmentIds,
      );
    }

    const nextStatus = params.decision === "approve" ? "approved" : "rejected";
    db.prepare(
      `UPDATE memory_external_proposals
       SET status = ?, approved_memory_id = ?, resolved_at_ms = ?, resolved_by = ?
       WHERE id = ? AND status = 'pending'`,
    ).run(nextStatus, createdMemory?.id ?? null, params.nowMs, params.resolvedBy, row.id);

    const updated = db
      .prepare(`SELECT * FROM memory_external_proposals WHERE id = ?`)
      .get(row.id) as unknown as ProposalRow;
    db.exec("COMMIT");
    return { proposal: mapProposalRow(updated), ...(createdMemory ? { createdMemory } : {}) };
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  }
}
