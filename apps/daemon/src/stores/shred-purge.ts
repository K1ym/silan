import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { DaemonEvent, DaemonEventType } from "../../../../packages/contracts/src/index.ts";
import { IdSchema } from "../../../../packages/contracts/src/index.ts";
import { runStrictWalTruncateAndVacuum } from "../../../../packages/memory/src/index.ts";
import { purgeBotCollaborationsInTx, purgeSpaceCollaborationsInTx } from "./collaborations.ts";
import { purgeSpaceConnectorsInTx } from "./connectors.ts";
import { purgeSpaceMcpAttachmentsInTx } from "./mcp.ts";
import { scrubSpaceFromMcpMemoryEventsInTx } from "./mcp-memory.ts";
import { purgeSpaceNodesInTx } from "./nodes.ts";
import { purgeTurnsFtsInTx } from "./turn-history-fts.ts";
import type { PendingShredCompartment } from "../types.ts";

export interface StoreTxHelpers {
  db: DatabaseSync;
  nowMs: () => number;
  runInTx: <T>(fn: () => { result: T; events: DaemonEvent[] }) => T;
  insertEventInTx: (params: {
    type: DaemonEventType;
    spaceId?: string | null;
    entityId?: string;
    authorityEpoch: number;
    payload?: Record<string, unknown>;
  }) => DaemonEvent;
}

export function isDaemonCompartmentShreddedInDb(db: DatabaseSync, compartmentId: string): boolean {
  const metaHit = db
    .prepare(`SELECT value FROM daemon_meta WHERE key = ?`)
    .get(`shredded_compartment:${compartmentId}`);
  if (metaHit !== undefined) return true;
  const pendingHit = db
    .prepare(`SELECT compartment_id FROM pending_shred_compartments WHERE compartment_id = ?`)
    .get(compartmentId);
  if (pendingHit !== undefined) return true;
  const tombstoned = db
    .prepare(`SELECT id FROM spaces WHERE compartment_id = ? AND status = 'dropped' AND name = '[shredded]'`)
    .get(compartmentId);
  return tombstoned !== undefined;
}

export interface ExcludedShredState {
  botIds: Set<string>;
  compartmentIds: Set<string>;
}

function hasSqliteTable(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(tableName) as { name: string } | undefined;
  return Boolean(row);
}

/** Collects shredded & Hold-gated pending-shred compartments and Bot IDs from daemon.sqlite (+ optional extra sets). */
export function collectDaemonExcludedState(
  db: DatabaseSync,
  extra?: { excludedBotIds?: Iterable<string>; excludedCompartmentIds?: Iterable<string> },
): ExcludedShredState {
  const botIds = new Set<string>(extra?.excludedBotIds ?? []);
  const compartmentIds = new Set<string>(extra?.excludedCompartmentIds ?? []);
  if (hasSqliteTable(db, "daemon_meta")) {
    const metaRows = db
      .prepare(`SELECT key FROM daemon_meta WHERE key LIKE 'shredded_compartment:%'`)
      .all() as Array<{ key: string }>;
    for (const r of metaRows) compartmentIds.add(r.key.slice("shredded_compartment:".length));
  }
  if (hasSqliteTable(db, "pending_shred_compartments")) {
    const pendingRows = db
      .prepare(`SELECT compartment_id FROM pending_shred_compartments`)
      .all() as Array<{ compartment_id: string }>;
    for (const r of pendingRows) compartmentIds.add(r.compartment_id);
  }
  if (hasSqliteTable(db, "bots")) {
    const botRows = db
      .prepare(`SELECT id, compartment_id, name, persona_prompt FROM bots`)
      .all() as Array<{ id: string; compartment_id: string; name: string; persona_prompt: string }>;
    for (const b of botRows) {
      if ((b.name === "[shredded]" && b.persona_prompt === "[shredded]") || compartmentIds.has(b.compartment_id)) {
        botIds.add(b.id);
        compartmentIds.add(b.compartment_id);
      }
    }
  }
  return { botIds, compartmentIds };
}

export function filterExcludedCitations<T extends { compartmentId?: string; botId?: string | null }>(
  citations: readonly T[],
  excluded: ExcludedShredState,
): T[] {
  if (citations.length === 0 || (excluded.botIds.size === 0 && excluded.compartmentIds.size === 0)) {
    return [...citations];
  }
  return citations.filter((c) => {
    if (c.compartmentId && excluded.compartmentIds.has(c.compartmentId)) return false;
    if (c.botId && excluded.botIds.has(c.botId)) return false;
    return true;
  });
}

function isIdWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_-]/.test(ch);
}

function containsBoundedId(text: string | null | undefined, id: string): boolean {
  if (!text || !id) return false;
  let pos = 0;
  while ((pos = text.indexOf(id, pos)) !== -1) {
    const before = pos > 0 ? text[pos - 1] : undefined;
    const after = pos + id.length < text.length ? text[pos + id.length] : undefined;
    if (!isIdWordChar(before) && !isIdWordChar(after)) return true;
    pos += id.length;
  }
  return false;
}

function scrubTableCitationsInDb(
  db: DatabaseSync,
  tableName: "chat_turns" | "bot_chat_turns",
  compartmentId: string,
  botId?: string,
): void {
  if (!hasSqliteTable(db, tableName)) return;
  const rows = db
    .prepare(`SELECT id, citations_json FROM ${tableName} WHERE citations_json IS NOT NULL AND citations_json != '[]'`)
    .all() as Array<{ id: string; citations_json: string }>;
  if (rows.length === 0) return;
  const updateStmt = db.prepare(`UPDATE ${tableName} SET citations_json = ? WHERE id = ?`);
  for (const row of rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.citations_json);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    const filtered = parsed.filter((item) => {
      if (!item || typeof item !== "object") return true;
      const rec = item as { compartmentId?: unknown; sourceCompartmentId?: unknown; botId?: unknown };
      if (typeof rec.compartmentId === "string" && rec.compartmentId === compartmentId) return false;
      if (typeof rec.sourceCompartmentId === "string" && rec.sourceCompartmentId === compartmentId) return false;
      if (botId && typeof rec.botId === "string" && rec.botId === botId) return false;
      return true;
    });
    if (filtered.length !== parsed.length) {
      updateStmt.run(JSON.stringify(filtered), row.id);
    }
  }
}

function purgeDerivedTurnsInDb(
  db: DatabaseSync,
  tableName: "chat_turns" | "bot_chat_turns",
  params: {
    compartmentId: string;
    spaceId?: string | null;
    botId?: string | null;
    derivedConversationIds?: ReadonlySet<string>;
    derivedSourceIds?: ReadonlySet<string>;
    derivedTurnIds?: ReadonlySet<string>;
    matchConversationAndCitations?: boolean;
  },
): { deletedCount: number; deletedTurnIds: string[] } {
  if (!hasSqliteTable(db, tableName)) return { deletedCount: 0, deletedTurnIds: [] };
  const rows = db
    .prepare(
      `SELECT id, conversation_id, user_prompt, assistant_reply, citations_json
       FROM ${tableName}
       WHERE compartment_id != ?`,
    )
    .all(params.compartmentId) as Array<{
    id: string;
    conversation_id: string;
    user_prompt: string;
    assistant_reply: string;
    citations_json: string | null;
  }>;
  if (rows.length === 0) return { deletedCount: 0, deletedTurnIds: [] };

  const deletedTurnIds: string[] = [];
  const delRowStmt = db.prepare(`DELETE FROM ${tableName} WHERE id = ?`);
  const hasFts = hasSqliteTable(db, "turns_fts");
  const sourceTable = tableName === "chat_turns" ? "space" : "bot";
  const delFtsStmt = hasFts
    ? db.prepare(`DELETE FROM turns_fts WHERE turn_id = ? AND source_table = ?`)
    : null;

  const textReferencesForgotten = (text: string | null | undefined): boolean => {
    if (!text) return false;
    if (containsBoundedId(text, params.compartmentId)) return true;
    if (params.spaceId && containsBoundedId(text, params.spaceId)) return true;
    if (params.derivedSourceIds) {
      for (const sid of params.derivedSourceIds) {
        if (containsBoundedId(text, sid)) return true;
      }
    }
    return false;
  };

  const matchConvAndCit = params.matchConversationAndCitations !== false;
  for (const row of rows) {
    let isDerived = matchConvAndCit && (
      Boolean(params.derivedTurnIds?.has(row.id)) ||
      Boolean(params.derivedConversationIds?.has(row.conversation_id))
    );

    if (matchConvAndCit && !isDerived && row.citations_json && row.citations_json !== "[]") {
      try {
        const parsed = JSON.parse(row.citations_json);
        if (Array.isArray(parsed)) {
          isDerived = parsed.some((item) => {
            if (!item || typeof item !== "object") return false;
            const rec = item as Record<string, unknown>;
            if (rec.compartmentId === params.compartmentId || rec.sourceCompartmentId === params.compartmentId) {
              return true;
            }
            if (params.spaceId && (rec.spaceId === params.spaceId || rec.sourceSpaceId === params.spaceId)) {
              return true;
            }
            if (params.botId && rec.botId === params.botId) return true;
            if (typeof rec.id === "string" && params.derivedSourceIds?.has(rec.id)) return true;
            return false;
          });
        }
      } catch {
        // ignore malformed JSON
      }
    }

    if (!isDerived) {
      isDerived = textReferencesForgotten(row.user_prompt) || textReferencesForgotten(row.assistant_reply);
    }

    if (isDerived) {
      const ch = Number(delRowStmt.run(row.id).changes);
      if (ch > 0) deletedTurnIds.push(row.id);
      delFtsStmt?.run(row.id, sourceTable);
    }
  }

  return { deletedCount: deletedTurnIds.length, deletedTurnIds };
}

export interface PurgeDaemonCompartmentOptions {
  extraEntityIds?: readonly string[];
  derivedConversationIds?: Iterable<string>;
  derivedSourceIds?: Iterable<string>;
  derivedTurnIds?: Iterable<string>;
}

export interface PurgeDaemonCompartmentResult {
  deletedMandates: number;
  deletedDeliberations: number;
  deletedCommitments: number;
  deletedChatTurns: number;
  deletedEvents: number;
}

/**
 * Atomically purges all daemon.sqlite plaintext records, cross-space derived turns/FTS5 entries,
 * and events associated with a shredded compartment (and its owning Space), followed by strict
 * WAL TRUNCATE + VACUUM so 0 plaintext bytes survive in daemon.sqlite or daemon.sqlite-wal.
 */
export function purgeDaemonCompartmentData(
  db: DatabaseSync,
  compartmentId: string,
  spaceId: string | null,
  opts?: PurgeDaemonCompartmentOptions,
): PurgeDaemonCompartmentResult {
  const validCompartment = IdSchema.parse(compartmentId);
  const derivedConversationIds = opts?.derivedConversationIds ? new Set(opts.derivedConversationIds) : undefined;
  const derivedSourceIds = opts?.derivedSourceIds ? new Set(opts.derivedSourceIds) : undefined;
  const derivedTurnIds = opts?.derivedTurnIds ? new Set(opts.derivedTurnIds) : undefined;
  let deletedMandates = 0;
  let deletedDeliberations = 0;
  let deletedCommitments = 0;
  let deletedChatTurns = 0;
  let deletedEvents = 0;
  const collabEntityIds: string[] = [];
  const derivedEntityIds: string[] = [];
  let purgedBotId: string | null = null;

  db.exec("PRAGMA secure_delete = ON;");
  db.exec("BEGIN IMMEDIATE");
  try {
    if (spaceId) {
      const spCollab = purgeSpaceCollaborationsInTx(db, validCompartment, spaceId);
      collabEntityIds.push(...spCollab.deletedRunIds, ...spCollab.deletedRoundIds);
      purgeSpaceMcpAttachmentsInTx(db, spaceId);
      purgeSpaceConnectorsInTx(db, validCompartment, spaceId);
      purgeSpaceNodesInTx(db, validCompartment, spaceId);
      deletedMandates = Number(db.prepare(`DELETE FROM mandates WHERE space_id = ?`).run(spaceId).changes);
      deletedDeliberations = Number(db.prepare(`DELETE FROM deliberations WHERE space_id = ?`).run(spaceId).changes);
      deletedCommitments = Number(db.prepare(`DELETE FROM commitments WHERE space_id = ?`).run(spaceId).changes);
      db.prepare(`DELETE FROM workstream_drift_alerts WHERE compartment_id = ? OR space_id = ?`).run(
        validCompartment,
        spaceId,
      );
      db.prepare(`DELETE FROM workstream_contract_digests WHERE compartment_id = ? OR space_id = ?`).run(
        validCompartment,
        spaceId,
      );
      db.prepare(`DELETE FROM workstream_bindings WHERE compartment_id = ? OR space_id = ?`).run(validCompartment, spaceId);
      db.prepare(`DELETE FROM space_bots WHERE space_id = ?`).run(spaceId);
      deletedChatTurns = Number(
        db
          .prepare(`DELETE FROM chat_turns WHERE compartment_id = ? OR space_id = ?`)
          .run(validCompartment, spaceId).changes,
      );
      const derivedSpaceTurns = purgeDerivedTurnsInDb(db, "chat_turns", {
        compartmentId: validCompartment,
        spaceId,
        derivedConversationIds,
        derivedSourceIds,
        derivedTurnIds,
      });
      const derivedBotTurns = purgeDerivedTurnsInDb(db, "bot_chat_turns", {
        compartmentId: validCompartment,
        spaceId,
        derivedConversationIds,
        derivedSourceIds,
        derivedTurnIds,
      });
      deletedChatTurns += derivedSpaceTurns.deletedCount;
      derivedEntityIds.push(...derivedSpaceTurns.deletedTurnIds, ...derivedBotTurns.deletedTurnIds);
      deletedEvents = Number(
        db
          .prepare(`DELETE FROM daemon_events WHERE space_id = ? OR entity_id = ? OR json_extract(payload_json, '$.compartmentId') = ?`)
          .run(spaceId, validCompartment, validCompartment).changes,
      ) + scrubSpaceFromMcpMemoryEventsInTx(db, spaceId);
      db.prepare(
        `UPDATE sealed_runs SET space_id = NULL, source_compartment_id = NULL WHERE space_id = ? OR source_compartment_id = ?`,
      ).run(spaceId, validCompartment);
      db.prepare(
        `UPDATE spaces
         SET name = '[shredded]', description = NULL, status = 'dropped', lifecycle_state = 'archived',
             archived_at_ms = COALESCE(archived_at_ms, ?), is_code_space = 0, capabilities_json = NULL, tags_json = '[]', mounted_folders_json = '[]'
         WHERE id = ?`,
      ).run(Date.now(), spaceId);
    } else {
      const botRow = db
        .prepare(`SELECT id, name, handle FROM bots WHERE compartment_id = ?`)
        .get(validCompartment) as { id: string; name: string; handle: string } | undefined;
      if (botRow) {
        purgedBotId = botRow.id;
        const botCollab = purgeBotCollaborationsInTx(db, validCompartment, botRow.id);
        collabEntityIds.push(...botCollab.touchedRunIds, ...botCollab.deletedRoundIds);
        db.prepare(`DELETE FROM space_bots WHERE bot_id = ?`).run(botRow.id);
        db.prepare(
          `DELETE FROM workstream_drift_alerts
           WHERE compartment_id = ?
              OR workstream_id IN (SELECT id FROM workstream_bindings WHERE compartment_id = ? OR bot_id = ?)`,
        ).run(validCompartment, validCompartment, botRow.id);
        db.prepare(`DELETE FROM workstream_contract_digests WHERE compartment_id = ?`).run(validCompartment);
        db.prepare(`DELETE FROM workstream_bindings WHERE compartment_id = ? OR bot_id = ?`).run(
          validCompartment,
          botRow.id,
        );
        db.prepare(`DELETE FROM bot_chat_turns WHERE compartment_id = ? OR bot_id = ?`).run(
          validCompartment,
          botRow.id,
        );
        deletedChatTurns = Number(
          db
            .prepare(
              `DELETE FROM chat_turns
               WHERE compartment_id = ?
                  OR (speaker_json IS NOT NULL AND json_valid(speaker_json) AND json_extract(speaker_json, '$.botId') = ?)`,
            )
            .run(validCompartment, botRow.id).changes,
        );
        scrubTableCitationsInDb(db, "chat_turns", validCompartment, botRow.id);
        scrubTableCitationsInDb(db, "bot_chat_turns", validCompartment, botRow.id);
        const derivedSpaceTurns = purgeDerivedTurnsInDb(db, "chat_turns", {
          compartmentId: validCompartment,
          botId: botRow.id,
          derivedSourceIds,
          matchConversationAndCitations: false,
        });
        const derivedBotTurns = purgeDerivedTurnsInDb(db, "bot_chat_turns", {
          compartmentId: validCompartment,
          botId: botRow.id,
          derivedSourceIds,
          matchConversationAndCitations: false,
        });
        deletedChatTurns += derivedSpaceTurns.deletedCount;
        derivedEntityIds.push(...derivedSpaceTurns.deletedTurnIds, ...derivedBotTurns.deletedTurnIds);
        deletedEvents = Number(
          db
            .prepare(
              `DELETE FROM daemon_events
               WHERE entity_id = ? OR entity_id = ?
                  OR json_extract(payload_json, '$.compartmentId') = ?
                  OR json_extract(payload_json, '$.botId') = ?
                  OR json_extract(payload_json, '$.directBotId') = ?
                  OR json_extract(payload_json, '$.speaker.botId') = ?`,
            )
            .run(validCompartment, botRow.id, validCompartment, botRow.id, botRow.id, botRow.id).changes,
        );
        const idDigest = crypto.createHash("sha256").update(botRow.id).digest("hex").slice(0, 24);
        const alreadyTombstoned = botRow.name === "[shredded]" && botRow.handle.startsWith(`shredded-${idDigest}-`);
        const shredHandle = alreadyTombstoned
          ? botRow.handle
          : `shredded-${idDigest}-${crypto.randomBytes(6).toString("hex")}`;
        db.prepare(
          `UPDATE bots
           SET name = '[shredded]', handle = ?, handle_lower = ?, description = NULL, discipline = NULL,
               persona_prompt = '[shredded]', lifecycle_state = 'archived',
               archived_at_ms = COALESCE(archived_at_ms, ?), default_provider = NULL, default_model = NULL,
               tool_whitelist_json = '[]', tags_json = '[]'
           WHERE id = ?`,
        ).run(shredHandle, shredHandle.toLowerCase(), Date.now(), botRow.id);
      } else {
        db.prepare(
          `UPDATE sealed_runs SET space_id = NULL, source_compartment_id = NULL WHERE source_compartment_id = ?`,
        ).run(validCompartment);
        db.prepare(`DELETE FROM workstream_drift_alerts WHERE compartment_id = ?`).run(validCompartment);
        db.prepare(`DELETE FROM workstream_contract_digests WHERE compartment_id = ?`).run(validCompartment);
        db.prepare(`DELETE FROM workstream_bindings WHERE compartment_id = ?`).run(validCompartment);
        db.prepare(`DELETE FROM bot_chat_turns WHERE compartment_id = ?`).run(validCompartment);
        deletedChatTurns = Number(
          db.prepare(`DELETE FROM chat_turns WHERE compartment_id = ?`).run(validCompartment).changes,
        );
        const derivedSpaceTurns = purgeDerivedTurnsInDb(db, "chat_turns", {
          compartmentId: validCompartment,
          derivedConversationIds,
          derivedSourceIds,
          derivedTurnIds,
        });
        const derivedBotTurns = purgeDerivedTurnsInDb(db, "bot_chat_turns", {
          compartmentId: validCompartment,
          derivedConversationIds,
          derivedSourceIds,
          derivedTurnIds,
        });
        deletedChatTurns += derivedSpaceTurns.deletedCount;
        derivedEntityIds.push(...derivedSpaceTurns.deletedTurnIds, ...derivedBotTurns.deletedTurnIds);
        deletedEvents = Number(
          db
            .prepare(
              `DELETE FROM daemon_events
               WHERE entity_id = ? OR json_extract(payload_json, '$.compartmentId') = ?`,
            )
            .run(validCompartment, validCompartment).changes,
        );
      }
    }
    const extraIds = [...new Set([...(opts?.extraEntityIds ?? []), ...collabEntityIds, ...derivedEntityIds].filter(Boolean))];
    for (let i = 0; i < extraIds.length; i += 400) {
      const chunk = extraIds.slice(i, i + 400);
      const ph = chunk.map(() => "?").join(", ");
      deletedEvents += Number(db.prepare(`DELETE FROM daemon_events WHERE entity_id IN (${ph})`).run(...chunk).changes);
    }
    // Belt-and-suspenders purge + FTS5 segment optimize so 0 raw bytes survive after WAL TRUNCATE + VACUUM.
    purgeTurnsFtsInTx(db, { compartmentId: validCompartment, spaceId, botId: purgedBotId });
    // Record durable shredded-compartment tombstone (zero new tables) to block post-shred chat_turns writes.
    db.prepare(`INSERT OR REPLACE INTO daemon_meta(key, value) VALUES (?, ?)`).run(
      `shredded_compartment:${validCompartment}`,
      String(Date.now()),
    );
    // Do NOT delete pending_shred_compartments here: caller clears it ONLY after runStrictWalTruncateAndVacuum & all stages succeed (R2-B1).
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  runStrictWalTruncateAndVacuum(db, `daemon:${validCompartment}`);
  return { deletedMandates, deletedDeliberations, deletedCommitments, deletedChatTurns, deletedEvents };
}

interface PendingShredRow {
  compartment_id: string;
  space_id: string | null;
  pending_record_ids_json: string;
  requested_at_ms: number;
  updated_at_ms: number;
}

function mapPendingShredRow(row: PendingShredRow): PendingShredCompartment {
  return {
    compartmentId: row.compartment_id,
    spaceId: row.space_id,
    pendingRecordIds: JSON.parse(row.pending_record_ids_json) as string[],
    requestedAtMs: row.requested_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

export function markPendingShredCompartmentInDb(
  db: DatabaseSync,
  compartmentId: string,
  spaceId: string | null,
  pendingRecordIds: readonly string[],
  nowMs: number,
): PendingShredCompartment {
  const valid = IdSchema.parse(compartmentId);
  const dedup = [...new Set(pendingRecordIds)].sort();
  db.prepare(
    `INSERT INTO pending_shred_compartments(compartment_id, space_id, pending_record_ids_json, requested_at_ms, updated_at_ms)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(compartment_id) DO UPDATE SET
       space_id = COALESCE(excluded.space_id, pending_shred_compartments.space_id),
       pending_record_ids_json = excluded.pending_record_ids_json,
       updated_at_ms = excluded.updated_at_ms`,
  ).run(valid, spaceId, JSON.stringify(dedup), nowMs, nowMs);
  const row = db
    .prepare(`SELECT * FROM pending_shred_compartments WHERE compartment_id = ?`)
    .get(valid) as unknown as PendingShredRow;
  return mapPendingShredRow(row);
}

export function clearPendingShredCompartmentInDb(db: DatabaseSync, compartmentId: string): boolean {
  const res = db.prepare(`DELETE FROM pending_shred_compartments WHERE compartment_id = ?`).run(compartmentId);
  return Number(res.changes) > 0;
}

export function getPendingShredCompartmentInDb(
  db: DatabaseSync,
  compartmentId: string,
): PendingShredCompartment | null {
  const row = db
    .prepare(`SELECT * FROM pending_shred_compartments WHERE compartment_id = ?`)
    .get(compartmentId) as PendingShredRow | undefined;
  return row ? mapPendingShredRow(row) : null;
}

export function listPendingShredCompartmentsInDb(db: DatabaseSync): PendingShredCompartment[] {
  const rows = db
    .prepare(`SELECT * FROM pending_shred_compartments ORDER BY requested_at_ms ASC`)
    .all() as unknown as PendingShredRow[];
  return rows.map(mapPendingShredRow);
}

export function listPendingShredCompartmentsForRecordInDb(db: DatabaseSync, recordId: string): PendingShredCompartment[] {
  return listPendingShredCompartmentsInDb(db).filter((p) => p.pendingRecordIds.includes(recordId));
}

export function truncateEventText(value: string, maxLen = 200): string {
  const compact = value.replace(/\s+/g, " ").trim();
  if (compact.length <= maxLen) return compact;
  return `${compact.slice(0, Math.max(0, maxLen - 3))}...`;
}

export function trackCompartmentRecordInDb(db: DatabaseSync, compartmentId: string, recordId: string, nowMs: number): void {
  db.prepare(`INSERT OR IGNORE INTO compartment_records(compartment_id, record_id, created_at_ms) VALUES (?, ?, ?)`).run(
    compartmentId,
    recordId,
    nowMs,
  );
}

export function listCompartmentRecordsInDb(db: DatabaseSync, compartmentId: string): string[] {
  return (
    db
      .prepare(`SELECT record_id FROM compartment_records WHERE compartment_id = ? ORDER BY created_at_ms ASC`)
      .all(compartmentId) as Array<{ record_id: string }>
  ).map((r) => r.record_id);
}

export function removeCompartmentRecordInDb(db: DatabaseSync, compartmentId: string, recordId: string): void {
  db.prepare(`DELETE FROM compartment_records WHERE compartment_id = ? AND record_id = ?`).run(compartmentId, recordId);
}

export function clearCompartmentRecordsInDb(db: DatabaseSync, compartmentId: string): void {
  db.prepare(`DELETE FROM compartment_records WHERE compartment_id = ?`).run(compartmentId);
}
