import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema, IdSchema } from "../../contracts/src/common.ts";
import {
  NoteBacklinkSummarySchema,
  type NoteBacklinkSummary,
  type NoteOwnershipMode,
  type NoteWikiLink,
  type WikiNoteStoragePort,
} from "../../contracts/src/v055-memory-wiki.ts";
import { extractBlockIndexText } from "./markdown.ts";
import { mapNoteWikiLinkRow, type NoteWikiLinkRow } from "./schema.ts";
import type { NoteStore } from "./store.ts";
import type { NoteBlock } from "./types.ts";

export interface ExtractedWikiLink {
  srcBlockId: string;
  rawTarget: string;
  normalizedTarget: string;
  targetHeading: string | null;
  displayAlias: string | null;
}

/** Normalizes a wiki title/slug/target into a deterministic lookup key (CJK + Latin safe, linear O(n)). */
export function normalizeWikiTarget(raw: string): string {
  const cleaned = raw
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^\p{L}\p{N}-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned || raw.normalize("NFKC").trim().toLowerCase();
}

/**
 * Bounded linear non-backtracking wiki-link scanner (<= 90 LOC, zero nested-quantifier ReDoS).
 * Skips `kind === "code"`, fenced code blocks, and inline code spans.
 */
export function extractWikiLinksFromBlocks(blocks: readonly Pick<NoteBlock, "id" | "kind" | "content">[]): ExtractedWikiLink[] {
  const out: ExtractedWikiLink[] = [];
  for (const blk of blocks) {
    if (blk.kind === "code") continue;
    const text = blk.kind === "surface" ? extractBlockIndexText(blk.kind, blk.content) : blk.content;
    const seen = new Set<string>();
    let fenceChar: string | null = null;
    let fenceLen = 0;

    for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
      const trimmed = line.trimStart();
      if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
        const ch = trimmed[0];
        let run = 0;
        while (run < trimmed.length && trimmed[run] === ch) run++;
        if (fenceChar === null) {
          fenceChar = ch;
          fenceLen = run;
          continue;
        }
        if (fenceChar === ch && run >= fenceLen && trimmed.slice(run).trim() === "") {
          fenceChar = null;
          fenceLen = 0;
          continue;
        }
      }
      if (fenceChar !== null) continue;

      let i = 0;
      let inCode = false;
      while (i < line.length) {
        const ch = line[i];
        if (ch === "`") {
          inCode = !inCode;
          i++;
          continue;
        }
        if (!inCode && ch === "[" && line[i + 1] === "[" && (i === 0 || line[i - 1] !== "\\")) {
          const close = line.indexOf("]]", i + 2);
          if (close === -1 || close - (i + 2) > 300) {
            i += 2;
            continue;
          }
          const inner = line.slice(i + 2, close);
          if (!inner.includes("[") && !inner.includes("]")) {
            const pipe = inner.indexOf("|");
            const left = (pipe === -1 ? inner : inner.slice(0, pipe)).trim();
            const aliasRaw = pipe === -1 ? "" : inner.slice(pipe + 1).trim();
            const hash = left.indexOf("#");
            const targetRaw = (hash === -1 ? left : left.slice(0, hash)).trim();
            const headingRaw = hash === -1 ? "" : left.slice(hash + 1).trim();
            const normalizedTarget = targetRaw ? normalizeWikiTarget(targetRaw) : "";
            const dedupKey = `${normalizedTarget}\u0000${headingRaw}\u0000${aliasRaw}`;
            if (targetRaw && normalizedTarget && !seen.has(dedupKey)) {
              seen.add(dedupKey);
              out.push({
                srcBlockId: blk.id,
                rawTarget: targetRaw.slice(0, 300),
                normalizedTarget: normalizedTarget.slice(0, 300),
                targetHeading: headingRaw ? headingRaw.slice(0, 200) : null,
                displayAlias: aliasRaw ? aliasRaw.slice(0, 200) : null,
              });
            }
          }
          i = close + 2;
          continue;
        }
        i++;
      }
    }
  }
  return out;
}

interface TargetCandidateRow {
  id: string;
  compartment_id: string;
  ownership_mode: NoteOwnershipMode;
  title: string;
  canonical_slug: string | null;
  aliases_json: string;
}

function canResolveBetween(
  srcCmp: string,
  srcMode: NoteOwnershipMode,
  dstCmp: string,
  dstMode: NoteOwnershipMode,
): boolean {
  if (srcCmp === dstCmp) return true;
  if (srcMode === "shared_snapshot") return false;
  return dstMode === "personal_mountable";
}

function parseAliasesSafe(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((a): a is string => typeof a === "string" && a.trim().length > 0) : [];
  } catch {
    return [];
  }
}

function collectCandidateKeys(row: Pick<TargetCandidateRow, "title" | "canonical_slug" | "aliases_json">): string[] {
  const keys = new Set<string>();
  if (row.canonical_slug) keys.add(normalizeWikiTarget(row.canonical_slug));
  keys.add(normalizeWikiTarget(row.title));
  for (const a of parseAliasesSafe(row.aliases_json)) keys.add(normalizeWikiTarget(a));
  keys.delete("");
  return [...keys];
}

function buildTargetLookupIndex(
  db: DatabaseSync,
  srcNoteId: string,
  srcCmp: string,
  srcMode: NoteOwnershipMode,
): Map<string, { noteId: string; compartmentId: string; priority: number }> {
  const sql =
    srcMode === "shared_snapshot"
      ? `SELECT id, compartment_id, ownership_mode, title, canonical_slug, aliases_json FROM notes WHERE compartment_id = ? AND id != ?`
      : `SELECT id, compartment_id, ownership_mode, title, canonical_slug, aliases_json FROM notes WHERE (compartment_id = ? OR ownership_mode = 'personal_mountable') AND id != ?`;
  const rows = db.prepare(sql).all(srcCmp, srcNoteId) as unknown as TargetCandidateRow[];
  const index = new Map<string, { noteId: string; compartmentId: string; priority: number }>();
  const put = (key: string, noteId: string, compartmentId: string, priority: number) => {
    if (!key) return;
    const prev = index.get(key);
    if (!prev || priority < prev.priority) index.set(key, { noteId, compartmentId, priority });
  };

  for (const r of rows) {
    if (!canResolveBetween(srcCmp, srcMode, r.compartment_id, r.ownership_mode)) continue;
    const base = r.compartment_id === srcCmp ? 0 : 10;
    if (r.canonical_slug) put(normalizeWikiTarget(r.canonical_slug), r.id, r.compartment_id, base + 1);
    put(normalizeWikiTarget(r.title), r.id, r.compartment_id, base + 2);
    for (const alias of parseAliasesSafe(r.aliases_json)) put(normalizeWikiTarget(alias), r.id, r.compartment_id, base + 3);
  }
  return index;
}

export function syncNoteWikiLinksInTx(
  db: DatabaseSync,
  params: {
    noteId: string;
    compartmentId: string;
    ownershipMode: NoteOwnershipMode;
    title: string;
    canonicalSlug?: string | null;
    aliases?: readonly string[];
    blocks: readonly Pick<NoteBlock, "id" | "kind" | "content">[];
    nowMs: number;
  },
): void {
  db.prepare(`DELETE FROM note_wiki_links WHERE src_note_id = ?`).run(params.noteId);
  const extracted = extractWikiLinksFromBlocks(params.blocks);
  if (extracted.length > 0) {
    const lookup = buildTargetLookupIndex(db, params.noteId, params.compartmentId, params.ownershipMode);
    const insertLink = db.prepare(
      `INSERT INTO note_wiki_links(id, src_note_id, src_block_id, src_compartment_id, raw_target, normalized_target, target_heading, display_alias, relation_kind, dst_note_id, dst_compartment_id, resolved, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'references', ?, ?, ?, ?)`,
    );
    extracted.forEach((lnk, idx) => {
      const match = lookup.get(lnk.normalizedTarget);
      const idDigest = crypto
        .createHash("sha256")
        .update(`${params.noteId}|${lnk.srcBlockId}|${lnk.normalizedTarget}|${lnk.targetHeading ?? ""}|${idx}`)
        .digest("hex")
        .slice(0, 16);
      insertLink.run(
        `wl_${idDigest}`, params.noteId, lnk.srcBlockId, params.compartmentId, lnk.rawTarget, lnk.normalizedTarget,
        lnk.targetHeading, lnk.displayAlias, match?.noteId ?? null, match?.compartmentId ?? null, match ? 1 : 0, params.nowMs,
      );
    });
  }

  const selfKeys = collectCandidateKeys({
    title: params.title,
    canonical_slug: params.canonicalSlug ?? null,
    aliases_json: JSON.stringify(params.aliases ?? []),
  });
  if (selfKeys.length === 0) return;

  const pending = db
    .prepare(
      `SELECT l.id, l.src_compartment_id, n.ownership_mode AS src_ownership_mode
       FROM note_wiki_links l JOIN notes n ON n.id = l.src_note_id
       WHERE l.resolved = 0 AND l.src_note_id != ? AND l.normalized_target IN (${selfKeys.map(() => "?").join(", ")})`,
    )
    .all(params.noteId, ...selfKeys) as unknown as Array<{ id: string; src_compartment_id: string; src_ownership_mode: NoteOwnershipMode }>;
  const resolveStmt = db.prepare(`UPDATE note_wiki_links SET dst_note_id = ?, dst_compartment_id = ?, resolved = 1, updated_at_ms = ? WHERE id = ?`);
  for (const row of pending) {
    if (canResolveBetween(row.src_compartment_id, row.src_ownership_mode, params.compartmentId, params.ownershipMode)) {
      resolveStmt.run(params.noteId, params.compartmentId, params.nowMs, row.id);
    }
  }
}

export function recordBlockSourceCompartmentsInTx(db: DatabaseSync, noteId: string, blockId: string, sourceCompartmentIds: readonly string[]): void {
  const validNoteId = IdSchema.parse(noteId);
  const validBlockId = IdSchema.parse(blockId);
  if (sourceCompartmentIds.length === 0) return;
  const stmt = db.prepare(`INSERT OR IGNORE INTO note_block_source_compartments(note_id, block_id, source_compartment_id) VALUES (?, ?, ?)`);
  for (const rawCmp of sourceCompartmentIds) stmt.run(validNoteId, validBlockId, CompartmentIdSchema.parse(rawCmp));
}

export function listBlockSourceCompartments(db: DatabaseSync, noteId: string): Array<{ blockId: string; sourceCompartmentId: string }> {
  const rows = db
    .prepare(`SELECT block_id, source_compartment_id FROM note_block_source_compartments WHERE note_id = ? ORDER BY block_id ASC, source_compartment_id ASC`)
    .all(IdSchema.parse(noteId)) as unknown as Array<{ block_id: string; source_compartment_id: string }>;
  return rows.map((r) => ({ blockId: r.block_id, sourceCompartmentId: r.source_compartment_id }));
}

export function listNoteBacklinks(db: DatabaseSync, noteId: string, opts?: { excludedCompartmentIds?: readonly string[] }): NoteBacklinkSummary {
  const validNoteId = IdSchema.parse(noteId);
  const excluded = new Set(opts?.excludedCompartmentIds ?? []);
  const allow = (r: NoteWikiLinkRow) => !excluded.has(r.src_compartment_id) && !(r.dst_compartment_id && excluded.has(r.dst_compartment_id));
  const incoming = (db.prepare(`SELECT * FROM note_wiki_links WHERE dst_note_id = ? ORDER BY updated_at_ms DESC, id ASC`).all(validNoteId) as unknown as NoteWikiLinkRow[])
    .filter(allow)
    .map(mapNoteWikiLinkRow);
  const outgoing = (db.prepare(`SELECT * FROM note_wiki_links WHERE src_note_id = ? ORDER BY updated_at_ms DESC, id ASC`).all(validNoteId) as unknown as NoteWikiLinkRow[])
    .filter(allow)
    .map(mapNoteWikiLinkRow);
  return NoteBacklinkSummarySchema.parse({
    noteId: validNoteId,
    incoming,
    outgoing,
    unresolvedTargets: [...new Set(outgoing.filter((l) => !l.resolved).map((l) => l.rawTarget))],
  });
}

export function listAllWikiLinks(db: DatabaseSync, opts?: { compartmentId?: string; excludedCompartmentIds?: readonly string[] }): NoteWikiLink[] {
  const params: string[] = [];
  const clause = opts?.compartmentId ? (params.push(CompartmentIdSchema.parse(opts.compartmentId)), `WHERE src_compartment_id = ?`) : "";
  const excluded = new Set(opts?.excludedCompartmentIds ?? []);
  const rows = db.prepare(`SELECT * FROM note_wiki_links ${clause} ORDER BY updated_at_ms DESC, id ASC`).all(...params) as unknown as NoteWikiLinkRow[];
  return rows
    .filter((r) => !excluded.has(r.src_compartment_id) && !(r.dst_compartment_id && excluded.has(r.dst_compartment_id)))
    .map(mapNoteWikiLinkRow);
}

/** Concrete Ring-1.5 SQLite implementation of `WikiNoteStoragePort` for M2-D personal Wiki compiler. */
export function createWikiNoteStoragePort(noteStore: NoteStore): WikiNoteStoragePort {
  const db = noteStore.getDatabase();
  return {
    findWikiPageBySlug(slug, opts) {
      const params: string[] = [normalizeWikiTarget(slug), slug.trim().toLowerCase()];
      const cmpFilter = opts?.compartmentId ? (params.push(CompartmentIdSchema.parse(opts.compartmentId)), `AND compartment_id = ?`) : "";
      const row = db
        .prepare(
          `SELECT id FROM notes WHERE page_kind = 'wiki' AND (canonical_slug = ? OR canonical_slug = ?) ${cmpFilter}
           ORDER BY updated_at_ms DESC LIMIT 1`,
        )
        .get(...params) as { id: string } | undefined;
      return row ? noteStore.getNote(row.id) : null;
    },
    listWikiPages(opts) {
      const docs = noteStore.listNotes({
        pageKind: "wiki",
        compartmentId: opts?.compartmentId,
        spaceId: opts?.spaceId,
        wikiStatus: opts?.status,
        excludedCompartmentIds: opts?.excludedCompartmentIds,
      });
      const q = opts?.query?.trim().toLowerCase();
      if (!q) return docs;
      return docs.filter(
        (d) =>
          d.title.toLowerCase().includes(q) ||
          (d.canonicalSlug?.toLowerCase().includes(q) ?? false) ||
          (d.aliases?.some((a) => a.toLowerCase().includes(q)) ?? false) ||
          d.tags.some((t) => t.toLowerCase().includes(q)) ||
          d.blocks.some((b) => extractBlockIndexText(b.kind, b.content).toLowerCase().includes(q)),
      );
    },
    createWikiPage(input) {
      return noteStore.createNote({
        title: input.title,
        spaceId: input.spaceId,
        compartmentId: input.compartmentId,
        ownershipMode: input.ownershipMode,
        pageKind: "wiki",
        canonicalSlug: normalizeWikiTarget(input.canonicalSlug) || input.canonicalSlug.trim().toLowerCase(),
        wikiStatus: input.wikiStatus,
        aliases: input.aliases,
        tags: input.tags,
        author: "silan",
        actorId: input.actorId,
        blocks: input.blocks.map((b) => ({ ...b, author: "silan", actorId: input.actorId })),
        nowMs: input.nowMs,
      });
    },
    registerBlockSourceCompartments: (noteId, blockId, cmps) => recordBlockSourceCompartmentsInTx(db, noteId, blockId, cmps),
    listBacklinks: (noteId, opts) => listNoteBacklinks(db, noteId, opts),
    listAllWikiLinks: (opts) => listAllWikiLinks(db, opts),
    deleteNoteIfUntouched(noteId, expectedRevision) {
      const validNoteId = IdSchema.parse(noteId);
      db.exec("BEGIN IMMEDIATE");
      try {
        const row = db.prepare(`SELECT revision FROM notes WHERE id = ?`).get(validNoteId) as { revision: number } | undefined;
        if (!row || row.revision !== expectedRevision) {
          db.exec("COMMIT");
          return false;
        }
        db.prepare(`UPDATE note_wiki_links SET dst_note_id = NULL, dst_compartment_id = NULL, resolved = 0 WHERE dst_note_id = ?`).run(validNoteId);
        db.prepare(`DELETE FROM note_fts WHERE note_id = ?`).run(validNoteId);
        db.exec(`INSERT INTO note_fts(note_fts) VALUES('optimize')`);
        db.prepare(`DELETE FROM note_blocks WHERE note_id = ?`).run(validNoteId);
        db.prepare(`DELETE FROM note_sections WHERE note_id = ?`).run(validNoteId);
        db.prepare(`DELETE FROM notes WHERE id = ?`).run(validNoteId);
        db.exec("COMMIT");
        return true;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
}
