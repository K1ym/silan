import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { ScrubAccidentResult, Space } from "../../../packages/contracts/src/index.ts";
import { runStrictWalTruncateAndVacuum } from "../../../packages/memory/src/index.ts";
import { computeBlockContentHash, deriveNoteSections, type NoteBlock } from "../../../packages/notes/src/index.ts";
import { EncryptedPreimageStore } from "../../../packages/ports/src/fs/index.ts";
import { getPatternOnlyLeakFirewall, OutputRedactor, secureDeleteFile } from "../../../packages/secrets/src/index.ts";
import type { DaemonRouterDeps } from "./types.ts";

const ROTATION_WARNING =
  "Local copies scrubbed; rotate this credential upstream immediately because bytes already sent to remote services cannot be recalled.";
const ZERO_WIDTH_CLASS = "[\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u206F\\uFEFF]";
const ZERO_WIDTH_RX = new RegExp(ZERO_WIDTH_CLASS, "g");

function hasTable(db: DatabaseSync, table: string): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table));
}

function escapeRx(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildAccidentScrubber(literalText: string, stripped: string): (input: string) => string {
  const redactor = new OutputRedactor();
  redactor.register("ACCIDENT", literalText, "accident:raw");
  if (stripped !== literalText) {
    redactor.register("ACCIDENT", stripped, "accident:stripped");
  }
  const strippedBytes = Buffer.from(stripped, "utf8");
  if (strippedBytes.byteLength >= 4) {
    const hexLower = strippedBytes.toString("hex");
    redactor.register("ACCIDENT", hexLower, "accident:hex_lower");
    redactor.register("ACCIDENT", hexLower.toUpperCase(), "accident:hex_upper");
  }
  if (stripped !== literalText) {
    const rawBytes = Buffer.from(literalText, "utf8");
    if (rawBytes.byteLength >= 4) {
      const rawHex = rawBytes.toString("hex");
      redactor.register("ACCIDENT", rawHex, "accident:raw_hex_lower");
      redactor.register("ACCIDENT", rawHex.toUpperCase(), "accident:raw_hex_upper");
    }
  }
  // Strictly build zeroWidthRx from stripped (disjoint from ZERO_WIDTH_CLASS) to guarantee linear O(N) matching with 0 ReDoS.
  const zeroWidthRx =
    stripped.length >= 4 && stripped.length <= 256
      ? new RegExp([...stripped].map(escapeRx).join(`${ZERO_WIDTH_CLASS}*`), "g")
      : null;

  return (input: string): string => {
    if (!input) return input;
    let out = redactor.redactText(input);
    if (zeroWidthRx) {
      zeroWidthRx.lastIndex = 0;
      out = out.replace(zeroWidthRx, "[REDACTED:ACCIDENT]");
    }
    return out;
  };
}

function scrubRows(
  db: DatabaseSync,
  table: string,
  pkCol: string,
  cols: readonly string[],
  whereSql: string,
  whereParams: readonly (string | number)[],
  scrub: (s: string) => string,
): number {
  if (!hasTable(db, table)) return 0;
  const rows = db
    .prepare(`SELECT ${pkCol}, ${cols.join(", ")} FROM ${table} WHERE ${whereSql}`)
    .all(...whereParams) as Array<Record<string, unknown>>;
  if (rows.length === 0) return 0;
  const setSql = cols.map((c) => `${c} = ?`).join(", ");
  const updateStmt = db.prepare(`UPDATE ${table} SET ${setSql} WHERE ${pkCol} = ?`);
  let count = 0;
  for (const row of rows) {
    let changed = false;
    const nextVals: Array<string | null> = [];
    for (const col of cols) {
      const val = row[col];
      if (typeof val === "string") {
        const next = scrub(val);
        if (next !== val) changed = true;
        nextVals.push(next);
      } else {
        nextVals.push(null);
      }
    }
    if (changed) {
      updateStmt.run(...nextVals, row[pkCol] as string | number);
      count += 1;
    }
  }
  return count;
}

function scrubNotesInTx(db: DatabaseSync, compartmentId: string, scrub: (s: string) => string): number {
  if (!hasTable(db, "notes")) return 0;
  const noteRows = db
    .prepare(`SELECT id, space_id, compartment_id, title FROM notes WHERE compartment_id = ?`)
    .all(compartmentId) as Array<{ id: string; space_id: string; compartment_id: string; title: string }>;
  let scrubbedCount = 0;

  for (const note of noteRows) {
    let noteDirty = false;
    const nextTitle = scrub(note.title);
    if (nextTitle !== note.title) {
      db.prepare(`UPDATE notes SET title = ? WHERE id = ?`).run(nextTitle, note.id);
      noteDirty = true;
    }
    const blockRows = db
      .prepare(`SELECT * FROM note_blocks WHERE note_id = ? ORDER BY position ASC`)
      .all(note.id) as Array<{
      id: string;
      section_id: string | null;
      position: number;
      kind: NoteBlock["kind"];
      heading_level: number | null;
      content: string;
      content_hash: string;
      author: NoteBlock["author"];
      actor_id: string;
      source_ref: string | null;
      block_revision: number;
      created_at_ms: number;
      updated_at_ms: number;
    }>;

    const updatedBlocks: NoteBlock[] = [];
    for (const b of blockRows) {
      const nextContent = scrub(b.content);
      const nextHash = computeBlockContentHash(b.kind, b.heading_level, nextContent);
      if (nextContent !== b.content || nextHash !== b.content_hash) {
        db.prepare(`UPDATE note_blocks SET content = ?, content_hash = ? WHERE note_id = ? AND id = ?`).run(
          nextContent,
          nextHash,
          note.id,
          b.id,
        );
        noteDirty = true;
      }
      updatedBlocks.push({
        id: b.id,
        noteId: note.id,
        sectionId: b.section_id,
        position: b.position,
        kind: b.kind,
        headingLevel: b.heading_level,
        content: nextContent,
        contentHash: nextHash,
        author: b.author,
        attribution: {
          author: b.author,
          actorId: b.actor_id,
          createdAtMs: b.created_at_ms,
          updatedAtMs: b.updated_at_ms,
          revision: b.block_revision,
          ...(b.source_ref ? { sourceRef: b.source_ref } : {}),
        },
      });
    }

    // Check if existing note_sections contain the secret even if blocks didn't change
    const secRows = db
      .prepare(`SELECT id, title, summary FROM note_sections WHERE note_id = ?`)
      .all(note.id) as Array<{ id: string; title: string; summary: string }>;
    if (secRows.some((s) => scrub(s.title) !== s.title || scrub(s.summary) !== s.summary)) {
      noteDirty = true;
    }

    if (!noteDirty) continue;
    scrubbedCount += 1;

    const { sections, blocksWithSections } = deriveNoteSections(note.id, nextTitle, updatedBlocks);
    db.prepare(`DELETE FROM note_sections WHERE note_id = ?`).run(note.id);
    const insSec = db.prepare(
      `INSERT INTO note_sections(id, note_id, space_id, compartment_id, heading_block_id, title, level, position, summary, block_count, estimated_tokens)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const secTitleById = new Map<string, string>();
    for (const s of sections) {
      secTitleById.set(s.id, s.title);
      insSec.run(s.id, note.id, note.space_id, note.compartment_id, s.headingBlockId, s.title, s.level, s.position, s.summary, s.blockCount, s.estimatedTokens);
    }
    for (const blk of blocksWithSections) {
      db.prepare(`UPDATE note_blocks SET section_id = ? WHERE note_id = ? AND id = ?`).run(blk.sectionId, note.id, blk.id);
    }
    if (hasTable(db, "note_fts")) {
      db.prepare(`DELETE FROM note_fts WHERE note_id = ?`).run(note.id);
      const insFts = db.prepare(
        `INSERT INTO note_fts(note_id, block_id, section_id, space_id, compartment_id, title, section_title, content)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      if (blocksWithSections.length === 0) {
        insFts.run(note.id, "", sections[0]?.id ?? "", note.space_id, note.compartment_id, nextTitle, nextTitle, "");
      } else {
        for (const blk of blocksWithSections) {
          const secTitle = blk.sectionId ? (secTitleById.get(blk.sectionId) ?? nextTitle) : nextTitle;
          insFts.run(note.id, blk.id, blk.sectionId ?? "", note.space_id, note.compartment_id, nextTitle, secTitle, blk.content);
        }
      }
    }
  }

  if (scrubbedCount > 0 && hasTable(db, "note_fts")) {
    db.exec(`INSERT INTO note_fts(note_fts) VALUES('optimize')`);
  }
  return scrubbedCount;
}

function scrubValueRecursive(val: unknown, scrub: (s: string) => string, depth = 0): { value: unknown; changed: boolean } {
  if (depth > 32 || val === null || val === undefined) return { value: val, changed: false };
  if (typeof val === "string") {
    const next = scrub(val);
    return { value: next, changed: next !== val };
  }
  if (Array.isArray(val)) {
    let changed = false;
    const out = val.map((item) => {
      const res = scrubValueRecursive(item, scrub, depth + 1);
      if (res.changed) changed = true;
      return res.value;
    });
    return { value: out, changed };
  }
  if (typeof val === "object") {
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      const res = scrubValueRecursive(v, scrub, depth + 1);
      if (res.changed) changed = true;
      out[k] = res.value;
    }
    return { value: out, changed };
  }
  return { value: val, changed: false };
}

function scrubConnectorArtifacts(
  deps: DaemonRouterDeps,
  daemonDb: DatabaseSync,
  space: Space,
  scrub: (s: string) => string,
): number {
  let scrubbed = 0;
  if (hasTable(daemonDb, "connector_items")) {
    const items = daemonDb
      .prepare(`SELECT id, body_artifact_rel FROM connector_items WHERE (space_id = ? OR compartment_id = ?) AND body_artifact_rel IS NOT NULL`)
      .all(space.id, space.compartmentId) as Array<{ id: string; body_artifact_rel: string }>;
    for (const item of items) {
      const artId = path.basename(item.body_artifact_rel).replace(/\.enc\.json$/, "");
      if (!artId) continue;
      try {
        const loaded = deps.envelopeStore.loadCompartmentArtifact(space.compartmentId, "connectors", artId);
        if (loaded === null) continue;
        const res = scrubValueRecursive(loaded, scrub);
        if (res.changed) {
          deps.envelopeStore.saveCompartmentArtifact(space.compartmentId, "connectors", artId, res.value, deps.nowMs());
          scrubbed += 1;
        }
      } catch {
        // Skip unreadable or already-shredded artifact
      }
    }
  }

  if (hasTable(daemonDb, "connector_drafts")) {
    const drafts = daemonDb
      .prepare(`SELECT id, status, envelope_rel_path, kernel_effect_id FROM connector_drafts WHERE space_id = ? OR compartment_id = ?`)
      .all(space.id, space.compartmentId) as Array<{
      id: string;
      status: string;
      envelope_rel_path: string;
      kernel_effect_id: string | null;
    }>;
    for (const draft of drafts) {
      if (draft.envelope_rel_path.includes("/connectors/") && draft.envelope_rel_path.endsWith(".enc.json")) {
        const artId = path.basename(draft.envelope_rel_path).replace(/\.enc\.json$/, "");
        if (artId) {
          try {
            const loaded = deps.envelopeStore.loadCompartmentArtifact(space.compartmentId, "connectors", artId);
            if (loaded !== null) {
              const res = scrubValueRecursive(loaded, scrub);
              if (res.changed) {
                deps.envelopeStore.saveCompartmentArtifact(space.compartmentId, "connectors", artId, res.value, deps.nowMs());
                scrubbed += 1;
              }
            }
          } catch {
            // Skip unreadable draft artifact
          }
        }
      }

      if (draft.kernel_effect_id) {
        const eff = deps.kernel.getEffect(draft.kernel_effect_id);
        const isPendingCancelable =
          eff && (eff.state === "Prepared" || eff.state === "Authorized") && Number(eff.request_out ?? 0) === 0;
        if (isPendingCancelable) {
          try {
            const env = deps.envelopeStore.loadEffectEnvelope(space.id, space.compartmentId, draft.kernel_effect_id);
            let matched = scrubValueRecursive(env, scrub).changed;
            if (!matched && typeof env.payload.mimeBase64 === "string" && env.payload.mimeBase64) {
              const decodedMime = Buffer.from(env.payload.mimeBase64, "base64").toString("utf8");
              if (scrub(decodedMime) !== decodedMime) matched = true;
            }
            if (matched) {
              deps.kernel.cancelEffect(draft.kernel_effect_id);
              const envPath = deps.envelopeStore.getEffectEnvelopePath(space.compartmentId, draft.kernel_effect_id);
              if (fs.existsSync(envPath)) secureDeleteFile(envPath);
              daemonDb
                .prepare(`UPDATE connector_drafts SET status = 'cancelled', updated_at_ms = ? WHERE id = ?`)
                .run(deps.nowMs(), draft.id);
              scrubbed += 1;
            }
          } catch {
            // Skip missing or already-deleted effect envelope
          }
        }
      }
    }
  }
  return scrubbed;
}

/**
 * Atomic post-send local secret scrub (`F-08.03`):
 * Never logs or persists `literalText`; scrubs raw/encoded/zero-width occurrences across
 * `daemon.sqlite`, `cognition.sqlite` (including FTS5, `note_sections`, `content_hash`,
 * `conversation_checkpoints`, `living_synthesis`, `margin_notes`, `plan_*`), and encrypted
 * pre-images (recomputing `preHash`), followed by strict `WAL TRUNCATE + VACUUM`.
 */
export function executePostSendSecretScrub(params: {
  deps: DaemonRouterDeps;
  space: Space;
  literalText: string;
  detectedKinds?: readonly string[];
}): ScrubAccidentResult {
  const { deps, space, literalText } = params;
  const stripped = literalText.replace(ZERO_WIDTH_RX, "");
  if (stripped.length < 4) {
    throw new Error("InvalidScrubLiteral: literalText must contain at least 4 non-zero-width characters");
  }
  const fingerprintSha256 = crypto.createHash("sha256").update(stripped, "utf8").digest("hex");
  const patternCheck = getPatternOnlyLeakFirewall().inspect(stripped);
  const detectedKinds = [...new Set([...(params.detectedKinds ?? []), ...patternCheck.findings.map((f) => f.kind)])];
  const scrub = buildAccidentScrubber(literalText, stripped);

  const counts: Record<string, number> = {
    daemon_chat_turns: 0,
    daemon_bot_chat_turns: 0,
    daemon_events: 0,
    daemon_connectors: 0,
    cognition_memory: 0,
    cognition_notes: 0,
    cognition_checkpoints: 0,
    cognition_batch_items: 0,
    cognition_synthesis: 0,
    cognition_margin_notes: 0,
    cognition_plans: 0,
    preimages: 0,
  };

  // 1. Atomic sweep across daemon.sqlite
  const daemonDb = deps.store.getDatabase();
  daemonDb.exec("BEGIN IMMEDIATE");
  try {
    counts.daemon_chat_turns = scrubRows(
      daemonDb, "chat_turns", "id", ["user_prompt", "assistant_reply", "citations_json"],
      "space_id = ? OR compartment_id = ?", [space.id, space.compartmentId], scrub,
    );
    counts.daemon_bot_chat_turns = scrubRows(
      daemonDb, "bot_chat_turns", "id", ["user_prompt", "assistant_reply", "citations_json"],
      "compartment_id = ? OR bot_id IN (SELECT bot_id FROM space_bots WHERE space_id = ?)",
      [space.compartmentId, space.id], scrub,
    );
    counts.daemon_events = scrubRows(
      daemonDb, "daemon_events", "cursor", ["payload_json"],
      "space_id = ? OR entity_id = ? OR json_extract(payload_json, '$.compartmentId') = ?",
      [space.id, space.compartmentId, space.compartmentId], scrub,
    );
    counts.daemon_connectors += scrubRows(
      daemonDb, "connector_items", "id", ["summary_text"],
      "space_id = ? OR compartment_id = ?", [space.id, space.compartmentId], scrub,
    );
    counts.daemon_connectors += scrubRows(
      daemonDb, "connector_drafts", "id", ["target_etag"],
      "space_id = ? OR compartment_id = ?", [space.id, space.compartmentId], scrub,
    );
    counts.daemon_connectors += scrubRows(
      daemonDb, "connector_accounts", "id", ["label"],
      "space_id = ? OR compartment_id = ?", [space.id, space.compartmentId], scrub,
    );
    daemonDb.exec("COMMIT");
  } catch (err) {
    daemonDb.exec("ROLLBACK");
    throw err;
  }

  // 2. Atomic sweep across cognition.sqlite
  const cogDb = deps.memoryStore.getDatabase();
  cogDb.exec("BEGIN IMMEDIATE");
  try {
    const memRows = cogDb
      .prepare(`SELECT id, compartment_id, title, content, tags_json, evidence_quote FROM memory_entries WHERE compartment_id = ? OR space_id = ?`)
      .all(space.compartmentId, space.id) as Array<{
      id: string; compartment_id: string; title: string; content: string; tags_json: string; evidence_quote: string;
    }>;
    for (const r of memRows) {
      const nt = scrub(r.title);
      const nc = scrub(r.content);
      const ntg = scrub(r.tags_json);
      const neq = scrub(r.evidence_quote);
      if (nt !== r.title || nc !== r.content || ntg !== r.tags_json || neq !== r.evidence_quote) {
        cogDb
          .prepare(`UPDATE memory_entries SET title = ?, content = ?, tags_json = ?, evidence_quote = ? WHERE id = ?`)
          .run(nt, nc, ntg, neq, r.id);
        cogDb.prepare(`DELETE FROM memory_fts WHERE entry_id = ?`).run(r.id);
        const tagsStr = (() => { try { return (JSON.parse(ntg) as string[]).join(" "); } catch { return ""; } })();
        cogDb
          .prepare(`INSERT INTO memory_fts(entry_id, compartment_id, title, content, tags, evidence_quote) VALUES (?, ?, ?, ?, ?, ?)`)
          .run(r.id, r.compartment_id, nt, nc, tagsStr, neq);
        counts.cognition_memory += 1;
      }
    }
    if (counts.cognition_memory > 0) cogDb.exec(`INSERT INTO memory_fts(memory_fts) VALUES('optimize')`);

    counts.cognition_notes = scrubNotesInTx(cogDb, space.compartmentId, scrub);
    counts.cognition_checkpoints = scrubRows(
      cogDb, "conversation_checkpoints", "conversation_id", ["summary_text", "snapshot_json"],
      "space_id = ? OR conversation_id IN (SELECT conversation_id FROM checkpoint_compartments WHERE compartment_id = ?)",
      [space.id, space.compartmentId], scrub,
    );
    counts.cognition_batch_items = scrubRows(
      cogDb, "memory_consolidation_batch_items", "id", ["before_rows_json"],
      "compartment_id = ?", [space.compartmentId], scrub,
    );
    counts.cognition_synthesis = scrubRows(
      cogDb, "living_synthesis", "rowid", ["payload_json"],
      "compartment_id = ?", [space.compartmentId], scrub,
    );
    counts.cognition_margin_notes = scrubRows(
      cogDb, "margin_notes", "id", ["title", "body", "evidence_quote"],
      "compartment_id = ?", [space.compartmentId], scrub,
    );
    counts.cognition_plans += scrubRows(cogDb, "plan_runs", "id", ["goal"], "compartment_id = ?", [space.compartmentId], scrub);
    counts.cognition_plans += scrubRows(cogDb, "plan_steps", "rowid", ["title", "output_ref_json", "undo_ref_json"], "compartment_id = ?", [space.compartmentId], scrub);
    counts.cognition_plans += scrubRows(cogDb, "plan_assumptions", "rowid", ["statement", "falsified_reason"], "compartment_id = ?", [space.compartmentId], scrub);
    cogDb.exec("COMMIT");
  } catch (err) {
    cogDb.exec("ROLLBACK");
    throw err;
  }

  // 3. Re-encrypt matching Space pre-images with recomputed `preHash` & scrub Space-KEK connector artifacts/staged envelopes
  const preimageDir = path.join(deps.dataDir, "preimages");
  const preStore = new EncryptedPreimageStore({
    kernel: deps.kernel,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    dir: preimageDir,
  });
  for (const meta of preStore.listSnapshots()) {
    if (preStore.scrubSnapshotContent(meta.effectId, scrub)) {
      counts.preimages += 1;
    }
  }
  counts.daemon_connectors += scrubConnectorArtifacts(deps, daemonDb, space, scrub);

  // 4. Strict WAL TRUNCATE + VACUUM on both DBs to ensure 0 raw bytes survive on disk
  runStrictWalTruncateAndVacuum(cogDb, `scrub:cognition:${space.compartmentId}`);
  runStrictWalTruncateAndVacuum(daemonDb, `scrub:daemon:${space.compartmentId}`);

  return {
    scrubbedCountByStore: counts,
    fingerprintSha256,
    detectedKinds,
    rotationWarning: ROTATION_WARNING,
  };
}
