import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  isSafeCanvasFilePath,
  isSafeCanvasLinkUrl,
  SurfaceSpecV1Schema,
  type ScrubAccidentResult,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import { runStrictWalTruncateAndVacuum } from "../../../../packages/memory/src/index.ts";
import {
  computeBlockContentHash,
  deriveNoteSections,
  extractBlockIndexText,
  mapCanvasDocument,
  rebuildCanvasFtsInTx,
  scrubNoteRevisionsInTx,
  type CanvasEdgeRow,
  type CanvasNodeRow,
  type CanvasRow,
  type NoteBlock,
} from "../../../../packages/notes/src/index.ts";
import { assertArtifactsDirIntegrity } from "../../../../packages/ports/src/effects/index.ts";
import { EncryptedPreimageStore } from "../../../../packages/ports/src/fs/index.ts";
import { getPatternOnlyLeakFirewall, OutputRedactor, secureDeleteFile } from "../../../../packages/secrets/src/index.ts";
import { isUnrestrictedHuman } from "../routes/helpers.ts";
import { optimizeTurnsFtsIfExists } from "../stores/turn-history-fts.ts";
import type { DaemonAuthContext, DaemonRouterDeps } from "../types.ts";

const SPACE_ARTIFACT_CATEGORIES = ["connectors", "evidence", "handoffs", "nodes", "sessions"] as const;

export function scrubValueRecursive(val: unknown, scrub: (s: string) => string, depth = 0): { value: unknown; changed: boolean } {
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
      const nextKey = scrub(k);
      if (nextKey !== k) changed = true;
      const res = scrubValueRecursive(v, scrub, depth + 1);
      if (res.changed) changed = true;
      Object.defineProperty(out, nextKey, { value: res.value, enumerable: true, writable: true, configurable: true });
    }
    return { value: out, changed };
  }
  return { value: val, changed: false };
}

function isSafeRegularArtifactFile(filePath: string): boolean {
  try {
    const st = fs.lstatSync(filePath);
    return st.isFile() && !st.isSymbolicLink() && st.nlink === 1;
  } catch {
    return false;
  }
}

function listSafeFiles(dirPath: string, suffix: string): string[] {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(dirPath);
  } catch {
    return [];
  }
  if (st.isSymbolicLink() || !st.isDirectory()) return [];
  const out: string[] = [];
  for (const name of fs.readdirSync(dirPath).sort()) {
    if (!name.endsWith(suffix)) continue;
    const full = path.join(dirPath, name);
    if (isSafeRegularArtifactFile(full)) out.push(name);
  }
  return out;
}

/**
 * Auth-bounded, anti-symlink/hardlink artifact sweeper (`D2-R2-NB2`):
 * - Sweeps all 5 `artifacts/<spaceCmp>/*` subdirs (`connectors`, `effects`, `evidence`, `nodes`, `sessions`)
 *   including decoded `mimeBase64` inside pending AND terminal `effects/*.envelope.json` envelopes.
 * - Sweeps mounted Bot `sessions/*.enc.json` strictly by authoritative decrypted `ownership`
 *   (`ownerBotId === bot.id && ownerSpaceId === space.id`); legacy ownerless sessions are skipped
 *   unless `isUnrestrictedHuman(auth) && includeLegacyBotSessions === true`.
 */
export function sweepCompartmentArtifactsForScrub(params: {
  deps: DaemonRouterDeps;
  daemonDb: DatabaseSync;
  space: Space;
  auth: DaemonAuthContext;
  includeLegacyBotSessions: boolean;
  scrub: (s: string) => string;
}): { connectorsScrubbed: number; artifactsSwept: number } {
  const { deps, daemonDb, space, auth, includeLegacyBotSessions, scrub } = params;
  let connectorsScrubbed = 0;
  let artifactsSwept = 0;

  assertArtifactsDirIntegrity(deps.dataDir, space.compartmentId);
  const cmpRoot = path.join(path.resolve(deps.dataDir), "artifacts", space.compartmentId);

  for (const category of SPACE_ARTIFACT_CATEGORIES) {
    const dir = path.join(cmpRoot, category);
    for (const fileName of listSafeFiles(dir, ".enc.json")) {
      const artId = fileName.slice(0, -".enc.json".length);
      if (!artId) continue;
      let loaded: unknown;
      try {
        loaded = deps.envelopeStore.loadCompartmentArtifact(space.compartmentId, category, artId);
      } catch {
        continue;
      }
      if (loaded === null) continue;
      const res = scrubValueRecursive(loaded, scrub);
      if (res.changed) {
        deps.envelopeStore.saveCompartmentArtifact(space.compartmentId, category, artId, res.value, deps.nowMs());
        artifactsSwept += 1;
        if (category === "connectors") connectorsScrubbed += 1;
      }
    }
  }

  const effectsDir = path.join(cmpRoot, "effects");
  const hasDraftsTable = Boolean(
    daemonDb.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'connector_drafts'`).get(),
  );
  for (const fileName of listSafeFiles(effectsDir, ".envelope.json")) {
    const effectId = fileName.slice(0, -".envelope.json".length);
    if (!effectId) continue;
    const fullPath = path.join(effectsDir, fileName);
    let env: ReturnType<DaemonRouterDeps["envelopeStore"]["loadEffectEnvelope"]>;
    try {
      env = deps.envelopeStore.loadEffectEnvelope(space.id, space.compartmentId, effectId);
    } catch {
      continue;
    }

    const nextSummaryRaw = scrub(env.summary);
    const nextSummary = (nextSummaryRaw.length > 1000 ? nextSummaryRaw.slice(0, 1000) : nextSummaryRaw) || "[REDACTED:ACCIDENT]";
    const payloadRes = scrubValueRecursive(env.payload, scrub);
    let nextPayload = payloadRes.value as typeof env.payload;
    let matched = nextSummaryRaw !== env.summary || payloadRes.changed;

    if (typeof env.payload.mimeBase64 === "string" && env.payload.mimeBase64) {
      const decodedMime = Buffer.from(env.payload.mimeBase64, "base64").toString("utf8");
      const scrubbedMime = scrub(decodedMime);
      if (scrubbedMime !== decodedMime) {
        matched = true;
        nextPayload = { ...nextPayload, mimeBase64: Buffer.from(scrubbedMime, "utf8").toString("base64") };
      }
    }

    if (!matched) continue;
    const nextEnv = { ...env, summary: nextSummary, payload: nextPayload };
    const eff = deps.kernel.getEffect(effectId);
    const isPendingCancelable =
      eff && (eff.state === "Prepared" || eff.state === "Authorized") && Number(eff.request_out ?? 0) === 0;
    if (!eff) {
      secureDeleteFile(fullPath);
    } else if (isPendingCancelable) {
      deps.kernel.cancelEffect(effectId);
      secureDeleteFile(fullPath);
      if (hasDraftsTable) {
        daemonDb
          .prepare(`UPDATE connector_drafts SET status = 'cancelled', updated_at_ms = ? WHERE kernel_effect_id = ?`)
          .run(deps.nowMs(), effectId);
      }
      connectorsScrubbed += 1;
    } else {
      deps.envelopeStore.saveEffectEnvelope(nextEnv);
    }
    artifactsSwept += 1;
  }

  const hasBotsTables = Boolean(
    daemonDb.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'space_bots'`).get(),
  );
  if (hasBotsTables) {
    const mountedBots = daemonDb
      .prepare(
        `SELECT b.id, b.compartment_id
         FROM space_bots sb
         JOIN bots b ON b.id = sb.bot_id
         WHERE sb.space_id = ?`,
      )
      .all(space.id) as Array<{ id: string; compartment_id: string }>;
    const allowLegacy = isUnrestrictedHuman(auth) && includeLegacyBotSessions;

    for (const bot of mountedBots) {
      try {
        assertArtifactsDirIntegrity(deps.dataDir, bot.compartment_id);
      } catch {
        continue;
      }
      const sessDir = path.join(path.resolve(deps.dataDir), "artifacts", bot.compartment_id, "sessions");
      for (const fileName of listSafeFiles(sessDir, ".enc.json")) {
        const artId = fileName.slice(0, -".enc.json".length);
        if (!artId) continue;
        let loaded: Record<string, unknown> | null;
        try {
          loaded = deps.envelopeStore.loadCompartmentArtifact<Record<string, unknown>>(
            bot.compartment_id,
            "sessions",
            artId,
          );
        } catch {
          continue;
        }
        if (!loaded || typeof loaded !== "object") continue;
        const own = loaded.ownership as { ownerSpaceId?: string | null; ownerBotId?: string; runId?: string | null } | undefined;
        if (own && typeof own === "object") {
          if (own.ownerBotId !== bot.id || own.ownerSpaceId !== space.id) continue;
        } else if (!allowLegacy) {
          continue;
        }
        const { ownership: _preservedOwn, ...bodyToScrub } = loaded;
        const res = scrubValueRecursive(bodyToScrub, scrub);
        if (res.changed) {
          const nextValue =
            own !== undefined ? { ...(res.value as Record<string, unknown>), ownership: own } : res.value;
          deps.envelopeStore.saveCompartmentArtifact(bot.compartment_id, "sessions", artId, nextValue, deps.nowMs());
          artifactsSwept += 1;
        }
      }
    }
  }

  return { connectorsScrubbed, artifactsSwept };
}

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
          insFts.run(
            note.id,
            blk.id,
            blk.sectionId ?? "",
            note.space_id,
            note.compartment_id,
            nextTitle,
            secTitle,
            extractBlockIndexText(blk.kind, blk.content),
          );
        }
      }
    }
  }

  if (scrubbedCount > 0 && hasTable(db, "note_fts")) {
    db.exec(`INSERT INTO note_fts(note_fts) VALUES('optimize')`);
  }
  return scrubbedCount;
}

function scrubCanvasTagsJson(tagsJson: string, scrub: (s: string) => string): { nextJson: string; changed: boolean } {
  try {
    const parsed = JSON.parse(tagsJson) as unknown;
    const res = scrubValueRecursive(parsed, scrub);
    if (!res.changed) return { nextJson: tagsJson, changed: false };
    const normalized = Array.isArray(res.value)
      ? [
          ...new Set(
            res.value
              .filter((v): v is string => typeof v === "string")
              .map((v) => v.trim().slice(0, 64))
              .filter((v) => v.length > 0),
          ),
        ].slice(0, 32)
      : [];
    return { nextJson: JSON.stringify(normalized), changed: true };
  } catch {
    const scrubbed = scrub(tagsJson);
    return { nextJson: scrubbed, changed: scrubbed !== tagsJson };
  }
}

function scrubSurfaceSpecJson(
  rawJson: string | null,
  scrub: (s: string) => string,
): { nextJson: string | null; changed: boolean } {
  if (rawJson === null) return { nextJson: null, changed: false };
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    const res = scrubValueRecursive(parsed, scrub);
    if (!res.changed) return { nextJson: rawJson, changed: false };
    const validated = SurfaceSpecV1Schema.safeParse(res.value);
    return {
      nextJson: validated.success ? JSON.stringify(validated.data) : null,
      changed: true,
    };
  } catch {
    const next = scrub(rawJson);
    if (next === rawJson) return { nextJson: rawJson, changed: false };
    return { nextJson: null, changed: true };
  }
}

function scrubCanvasesInTx(cogDb: DatabaseSync, space: Space, scrub: (s: string) => string): number {
  if (!hasTable(cogDb, "canvases")) return 0;
  const hasNodes = hasTable(cogDb, "canvas_nodes");
  const hasEdges = hasTable(cogDb, "canvas_edges");
  const hasFts = hasTable(cogDb, "canvas_fts");

  const canvasRows = cogDb
    .prepare(`SELECT * FROM canvases WHERE compartment_id = ? OR space_id = ?`)
    .all(space.compartmentId, space.id) as unknown as CanvasRow[];
  let scrubbedCount = 0;

  for (const canvas of canvasRows) {
    let dirty = false;
    const rawNextTitle = scrub(canvas.title);
    const nextTitle = rawNextTitle.trim().slice(0, 300) || "[REDACTED:ACCIDENT]";
    const tagsRes = scrubCanvasTagsJson(canvas.tags_json, scrub);
    if (rawNextTitle !== canvas.title || tagsRes.changed) {
      cogDb
        .prepare(`UPDATE canvases SET title = ?, tags_json = ? WHERE id = ?`)
        .run(nextTitle, tagsRes.nextJson, canvas.id);
      dirty = true;
    }

    const updatedNodes: CanvasNodeRow[] = [];
    if (hasNodes) {
      const nodeRows = cogDb
        .prepare(`SELECT * FROM canvas_nodes WHERE canvas_id = ? ORDER BY z_index ASC, id ASC`)
        .all(canvas.id) as unknown as CanvasNodeRow[];

      for (const n of nodeRows) {
        let nodeChanged = false;
        let nextText = n.text_content;
        if (nextText !== null) {
          const scrubbed = scrub(nextText);
          if (scrubbed !== nextText) {
            nextText = scrubbed.slice(0, 64_000);
            nodeChanged = true;
          }
        }
        let nextGroupLabel = n.group_label;
        if (nextGroupLabel !== null) {
          const scrubbed = scrub(nextGroupLabel);
          if (scrubbed !== nextGroupLabel) {
            nextGroupLabel = scrubbed.slice(0, 500);
            nodeChanged = true;
          }
        }
        let nextSourceRef = n.source_ref;
        if (nextSourceRef !== null) {
          const scrubbed = scrub(nextSourceRef);
          if (scrubbed !== nextSourceRef) {
            nextSourceRef = scrubbed.trim().slice(0, 512) || null;
            nodeChanged = true;
          }
        }
        let nextFilePath = n.file_path;
        if (nextFilePath !== null) {
          const scrubbed = scrub(nextFilePath);
          if (scrubbed !== nextFilePath) {
            const candidate = scrubbed.replace(/[:\\]/g, "_").trim().slice(0, 1024);
            nextFilePath = isSafeCanvasFilePath(candidate) ? candidate : "redacted/accident.md";
            nodeChanged = true;
          }
        }
        let nextSubpath = n.subpath;
        if (nextSubpath !== null) {
          const scrubbed = scrub(nextSubpath);
          if (scrubbed !== nextSubpath) {
            const trimmed = scrubbed.trim();
            nextSubpath = (trimmed.startsWith("#") ? trimmed : `#${trimmed || "redacted"}`).slice(0, 256);
            nodeChanged = true;
          }
        }
        let nextLinkUrl = n.link_url;
        if (nextLinkUrl !== null) {
          const scrubbed = scrub(nextLinkUrl);
          if (scrubbed !== nextLinkUrl) {
            const candidate = scrubbed.trim().slice(0, 2048);
            nextLinkUrl = isSafeCanvasLinkUrl(candidate) ? candidate : "https://redacted.invalid/accident";
            nodeChanged = true;
          }
        }
        let nextBackground = n.background;
        if (nextBackground !== null) {
          const scrubbed = scrub(nextBackground);
          if (scrubbed !== nextBackground) {
            const candidate = scrubbed.replace(/[:\\]/g, "_").trim().slice(0, 1024);
            nextBackground = isSafeCanvasFilePath(candidate) ? candidate : null;
            nodeChanged = true;
          }
        }
        const surfaceRes = scrubSurfaceSpecJson(n.surface_spec_json, scrub);
        if (surfaceRes.changed) nodeChanged = true;

        const nextRow: CanvasNodeRow = {
          ...n,
          text_content: nextText,
          group_label: nextGroupLabel,
          source_ref: nextSourceRef,
          file_path: nextFilePath,
          subpath: nextSubpath,
          link_url: nextLinkUrl,
          background: nextBackground,
          surface_spec_json: surfaceRes.nextJson,
        };
        if (nodeChanged) {
          cogDb
            .prepare(
              `UPDATE canvas_nodes
               SET text_content = ?, group_label = ?, source_ref = ?, file_path = ?,
                   subpath = ?, link_url = ?, background = ?, surface_spec_json = ?
               WHERE canvas_id = ? AND id = ?`,
            )
            .run(
              nextRow.text_content,
              nextRow.group_label,
              nextRow.source_ref,
              nextRow.file_path,
              nextRow.subpath,
              nextRow.link_url,
              nextRow.background,
              nextRow.surface_spec_json,
              canvas.id,
              n.id,
            );
          dirty = true;
        }
        updatedNodes.push(nextRow);
      }
    }

    const updatedEdges: CanvasEdgeRow[] = [];
    if (hasEdges) {
      const edgeRows = cogDb
        .prepare(`SELECT * FROM canvas_edges WHERE canvas_id = ? ORDER BY id ASC`)
        .all(canvas.id) as unknown as CanvasEdgeRow[];

      for (const e of edgeRows) {
        let edgeChanged = false;
        let nextLabel = e.label;
        if (nextLabel !== null) {
          const scrubbed = scrub(nextLabel);
          if (scrubbed !== nextLabel) {
            nextLabel = scrubbed.slice(0, 500);
            edgeChanged = true;
          }
        }
        let nextRelKind = e.relation_kind;
        if (nextRelKind !== null) {
          const scrubbed = scrub(nextRelKind);
          if (scrubbed !== nextRelKind) {
            nextRelKind = scrubbed.trim().slice(0, 64) || null;
            edgeChanged = true;
          }
        }
        const nextRow: CanvasEdgeRow = { ...e, label: nextLabel, relation_kind: nextRelKind };
        if (edgeChanged) {
          cogDb
            .prepare(`UPDATE canvas_edges SET label = ?, relation_kind = ? WHERE canvas_id = ? AND id = ?`)
            .run(nextRow.label, nextRow.relation_kind, canvas.id, e.id);
          dirty = true;
        }
        updatedEdges.push(nextRow);
      }
    }

    if (!dirty && hasFts) {
      const ftsRows = cogDb
        .prepare(`SELECT title, label, content FROM canvas_fts WHERE canvas_id = ?`)
        .all(canvas.id) as Array<{ title: string; label: string; content: string }>;
      if (ftsRows.some((r) => scrub(r.title) !== r.title || scrub(r.label) !== r.label || scrub(r.content) !== r.content)) {
        dirty = true;
      }
    }

    if (!dirty) continue;
    scrubbedCount += 1;

    if (hasFts) {
      const nextCanvasRow: CanvasRow = { ...canvas, title: nextTitle, tags_json: tagsRes.nextJson };
      const nextDoc = mapCanvasDocument(nextCanvasRow, updatedNodes, updatedEdges);
      rebuildCanvasFtsInTx(cogDb, nextDoc);
    }
  }

  if (scrubbedCount > 0 && hasFts) {
    cogDb.exec(`INSERT INTO canvas_fts(canvas_fts) VALUES('optimize')`);
  }
  return scrubbedCount;
}

function scrubCommitmentsAndDeliberationsInTx(
  cogDb: DatabaseSync,
  space: Space,
  scrub: (s: string) => string,
): number {
  let count = 0;
  if (hasTable(cogDb, "commitment_ledger")) {
    const rows = cogDb
      .prepare(`SELECT id, space_id, compartment_id, title, counterparty, description FROM commitment_ledger WHERE compartment_id = ? OR space_id = ?`)
      .all(space.compartmentId, space.id) as Array<{
      id: string; space_id: string; compartment_id: string; title: string; counterparty: string | null; description: string | null;
    }>;
    let dirty = 0;
    for (const r of rows) {
      const nt = scrub(r.title);
      const nc = r.counterparty !== null ? scrub(r.counterparty) : null;
      const nd = r.description !== null ? scrub(r.description) : null;
      if (nt !== r.title || nc !== r.counterparty || nd !== r.description) {
        cogDb.prepare(`UPDATE commitment_ledger SET title = ?, counterparty = ?, description = ? WHERE id = ?`).run(nt, nc, nd, r.id);
        if (hasTable(cogDb, "commitment_fts")) {
          cogDb.prepare(`DELETE FROM commitment_fts WHERE commitment_id = ?`).run(r.id);
          cogDb
            .prepare(`INSERT INTO commitment_fts(commitment_id, space_id, compartment_id, title, counterparty, description) VALUES (?, ?, ?, ?, ?, ?)`)
            .run(r.id, r.space_id, r.compartment_id, nt, nc ?? "", nd ?? "");
        }
        dirty += 1;
      }
    }
    if (dirty > 0 && hasTable(cogDb, "commitment_fts")) cogDb.exec(`INSERT INTO commitment_fts(commitment_fts) VALUES('optimize')`);
    count += dirty;
  }

  if (hasTable(cogDb, "deliberation_search_docs")) {
    const rows = cogDb
      .prepare(`SELECT id, space_id, compartment_id, question, chosen_option, rationale FROM deliberation_search_docs WHERE compartment_id = ? OR space_id = ?`)
      .all(space.compartmentId, space.id) as Array<{
      id: string; space_id: string; compartment_id: string; question: string; chosen_option: string; rationale: string;
    }>;
    let dirty = 0;
    const hasFts = hasTable(cogDb, "deliberation_fts");
    for (const r of rows) {
      const nq = scrub(r.question);
      const nco = scrub(r.chosen_option);
      const nr = scrub(r.rationale);
      let oldAssumptions = "";
      if (hasFts) {
        const ftsRow = cogDb.prepare(`SELECT assumptions FROM deliberation_fts WHERE deliberation_id = ?`).get(r.id) as { assumptions?: string } | undefined;
        oldAssumptions = ftsRow?.assumptions ?? "";
      }
      const nextAssumptions = scrub(oldAssumptions);
      if (nq !== r.question || nco !== r.chosen_option || nr !== r.rationale || nextAssumptions !== oldAssumptions) {
        cogDb.prepare(`UPDATE deliberation_search_docs SET question = ?, chosen_option = ?, rationale = ? WHERE id = ?`).run(nq, nco, nr, r.id);
        if (hasFts) {
          cogDb.prepare(`DELETE FROM deliberation_fts WHERE deliberation_id = ?`).run(r.id);
          cogDb
            .prepare(`INSERT INTO deliberation_fts(deliberation_id, space_id, compartment_id, question, chosen_option, rationale, assumptions) VALUES (?, ?, ?, ?, ?, ?, ?)`)
            .run(r.id, r.space_id, r.compartment_id, nq, nco, nr, nextAssumptions);
        }
        dirty += 1;
      }
    }
    if (dirty > 0 && hasFts) cogDb.exec(`INSERT INTO deliberation_fts(deliberation_fts) VALUES('optimize')`);
    count += dirty;
  }
  return count;
}

/**
 * Atomic post-send local secret scrub (`F-08.03`, `D2-R2-NB2`):
 * Never logs or persists `literalText`; scrubs raw/encoded/zero-width occurrences across
 * `daemon.sqlite`, `cognition.sqlite` (including FTS5), pre-images, and all 5 Space artifact dirs
 * + ownership-verified mounted Bot sessions, followed by strict `WAL TRUNCATE + VACUUM`.
 */
export function executePostSendSecretScrub(params: {
  deps: DaemonRouterDeps;
  space: Space;
  auth?: DaemonAuthContext;
  literalText: string;
  detectedKinds?: readonly string[];
  includeMountedBotPrivateHistory?: boolean;
  includeLegacyBotSessions?: boolean;
}): ScrubAccidentResult {
  const { deps, space, literalText } = params;
  const auth: DaemonAuthContext = params.auth ?? { ok: true, principal: "local-human", isHuman: true, spaceId: null };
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
    daemon_collaborations: 0,
    daemon_mandates_deliberations: 0,
    cognition_memory: 0,
    cognition_notes: 0,
    cognition_canvases: 0,
    cognition_checkpoints: 0,
    cognition_batch_items: 0,
    cognition_synthesis: 0,
    cognition_margin_notes: 0,
    cognition_plans: 0,
    cognition_commitments_deliberations: 0,
    cognition_tensions: 0,
    preimages: 0,
    artifacts_swept: 0,
  };

  // 1. Atomic sweep across daemon.sqlite
  const daemonDb = deps.store.getDatabase();
  const allowMountedBotPrivate = isUnrestrictedHuman(auth) && params.includeMountedBotPrivateHistory === true;
  daemonDb.exec("PRAGMA secure_delete = ON;");
  daemonDb.exec("BEGIN IMMEDIATE");
  try {
    counts.daemon_chat_turns = scrubRows(
      daemonDb, "chat_turns", "id", ["user_prompt", "assistant_reply", "citations_json"],
      "space_id = ? OR compartment_id = ?", [space.id, space.compartmentId], scrub,
    );
    counts.daemon_bot_chat_turns = allowMountedBotPrivate
      ? scrubRows(
          daemonDb, "bot_chat_turns", "id", ["user_prompt", "assistant_reply", "citations_json"],
          "compartment_id = ? OR bot_id IN (SELECT bot_id FROM space_bots WHERE space_id = ?)",
          [space.compartmentId, space.id], scrub,
        )
      : scrubRows(
          daemonDb, "bot_chat_turns", "id", ["user_prompt", "assistant_reply", "citations_json"],
          "compartment_id = ?", [space.compartmentId], scrub,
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
    counts.daemon_collaborations += scrubRows(
      daemonDb, "collaboration_runs", "id", ["goal", "consensus_summary", "disagreements_json", "run_basis_json"],
      "space_id = ? OR compartment_id = ?", [space.id, space.compartmentId], scrub,
    );
    counts.daemon_collaborations += scrubRows(
      daemonDb, "collaboration_rounds", "id", ["summary", "claims_json", "evidence_bundle_json"],
      "run_id IN (SELECT id FROM collaboration_runs WHERE space_id = ? OR compartment_id = ?)",
      [space.id, space.compartmentId], scrub,
    );
    counts.daemon_mandates_deliberations += scrubRows(
      daemonDb, "mandates", "id", ["title", "statement", "constraints_json", "flipped_reason"],
      "space_id = ?", [space.id], scrub,
    );
    counts.daemon_mandates_deliberations += scrubRows(
      daemonDb, "deliberations", "id",
      ["question", "chosen_option", "rationale", "rejected_options_json", "assumptions_json", "flip_conditions_json", "evidence_quotes_json"],
      "space_id = ?", [space.id], scrub,
    );
    counts.daemon_mandates_deliberations += scrubRows(
      daemonDb, "commitments", "id", ["title", "counterparty", "description"],
      "space_id = ?", [space.id], scrub,
    );
    counts.daemon_mandates_deliberations += scrubRows(
      daemonDb, "workstream_drift_alerts", "rowid", ["alert_json"],
      "space_id = ? OR compartment_id = ?", [space.id, space.compartmentId], scrub,
    );
    counts.daemon_mandates_deliberations += scrubRows(
      daemonDb, "preference_sample_sets", "id", ["payload_json"],
      "space_id = ? OR compartment_id = ?", [space.id, space.compartmentId], scrub,
    );
    if (counts.daemon_chat_turns > 0 || counts.daemon_bot_chat_turns > 0) {
      optimizeTurnsFtsIfExists(daemonDb);
    }
    daemonDb.exec("COMMIT");
  } catch (err) {
    daemonDb.exec("ROLLBACK");
    throw err;
  }

  // 2. Atomic sweep across cognition.sqlite
  const cogDb = deps.memoryStore.getDatabase();
  cogDb.exec("PRAGMA secure_delete = ON;");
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

    counts.cognition_notes =
      scrubNotesInTx(cogDb, space.compartmentId, scrub) +
      scrubNoteRevisionsInTx(cogDb, space.compartmentId, space.id, scrub);
    counts.cognition_canvases = scrubCanvasesInTx(cogDb, space, scrub);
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
    counts.cognition_commitments_deliberations = scrubCommitmentsAndDeliberationsInTx(cogDb, space, scrub);
    counts.cognition_tensions = scrubRows(
      cogDb, "tension_cards", "id", ["predicate", "de_nouned_skeleton", "anchor", "evidence_quote"],
      "compartment_id = ? OR space_id = ?", [space.compartmentId, space.id], scrub,
    );
    counts.cognition_commitments_deliberations += scrubRows(
      cogDb, "preference_sample_sets", "id", ["payload_json"],
      "compartment_id = ? OR space_id = ?", [space.compartmentId, space.id], scrub,
    );
    cogDb.exec("COMMIT");
  } catch (err) {
    cogDb.exec("ROLLBACK");
    throw err;
  }

  // 3. Re-encrypt matching Space pre-images with recomputed `preHash` & sweep Space + owned Bot artifacts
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
  const artRes = sweepCompartmentArtifactsForScrub({
    deps,
    daemonDb,
    space,
    auth,
    includeLegacyBotSessions: params.includeLegacyBotSessions === true,
    scrub,
  });
  counts.daemon_connectors += artRes.connectorsScrubbed;
  counts.artifacts_swept = artRes.artifactsSwept;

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
