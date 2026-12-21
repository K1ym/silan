import type { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema, IdSchema, SpaceIdSchema } from "../../contracts/src/common.ts";
import {
  DAILY_COMPARTMENT_ID,
  DailyDateKeySchema,
  DailyMonthKeySchema,
  DailyNoteMonthDayIndexSchema,
  PERSONAL_KNOWLEDGE_SPACE_ID,
  type DailyNoteMonthDayIndex,
} from "../../contracts/src/v055-memory-wiki.ts";
import type { NoteStore } from "./store.ts";
import { NoteValidationError, type NoteBlockDraft, type NoteDocument } from "./types.ts";

function parseDateKeyOrThrow(dateKey: string): string {
  const parsed = DailyDateKeySchema.safeParse(dateKey);
  if (!parsed.success) {
    throw new NoteValidationError(`Invalid daily date key '${dateKey}' (expected YYYY-MM-DD)`);
  }
  return parsed.data;
}

function parseMonthKeyOrThrow(month: string): string {
  const parsed = DailyMonthKeySchema.safeParse(month);
  if (!parsed.success) {
    throw new NoteValidationError(`Invalid daily month key '${month}' (expected YYYY-MM)`);
  }
  return parsed.data;
}

/** Finds an existing `Today` daily note by `page_kind = 'daily'` and `daily_date = dateKey`. */
export function getDailyNoteByDate(
  noteStore: NoteStore,
  dateKey: string,
  opts?: { compartmentId?: string },
): NoteDocument | null {
  const validDate = parseDateKeyOrThrow(dateKey);
  const db = noteStore.getDatabase();

  let row: { id: string } | undefined;
  if (opts?.compartmentId) {
    const validCmp = CompartmentIdSchema.parse(opts.compartmentId);
    row = db
      .prepare(
        `SELECT id FROM notes
         WHERE page_kind = 'daily' AND daily_date = ? AND compartment_id = ?
         ORDER BY updated_at_ms DESC LIMIT 1`,
      )
      .get(validDate, validCmp) as { id: string } | undefined;
  } else {
    row = db
      .prepare(
        `SELECT id FROM notes
         WHERE page_kind = 'daily' AND daily_date = ?
         ORDER BY CASE WHEN compartment_id = ? THEN 0 ELSE 1 END, updated_at_ms DESC
         LIMIT 1`,
      )
      .get(validDate, DAILY_COMPARTMENT_ID) as { id: string } | undefined;
  }

  return row ? noteStore.getNote(row.id) : null;
}

export interface GetOrCreateDailyNoteInput {
  dateKey: string;
  actorId: string;
  compartmentId?: string;
  spaceId?: string;
  title?: string;
  markdown?: string;
  blocks?: readonly NoteBlockDraft[];
  tags?: readonly string[];
  nowMs?: number;
}

/**
 * Lazily retrieves or creates the `Today` daily note for `dateKey` (`YYYY-MM-DD`).
 * Uses `ownershipMode: 'personal_mountable'`, `spaceId: 'personal'`, `compartmentId: 'cmp_daily'`,
 * and tags `["today-daily", "daily:<dateKey>"]`.
 */
export function getOrCreateDailyNote(noteStore: NoteStore, input: GetOrCreateDailyNoteInput): NoteDocument {
  const validDate = parseDateKeyOrThrow(input.dateKey);
  const validActorId = IdSchema.parse(input.actorId);
  const compartmentId = CompartmentIdSchema.parse(input.compartmentId ?? DAILY_COMPARTMENT_ID);
  const spaceId = SpaceIdSchema.parse(input.spaceId ?? PERSONAL_KNOWLEDGE_SPACE_ID);

  const existing = getDailyNoteByDate(noteStore, validDate, { compartmentId });
  if (existing) return existing;

  const tags = [...new Set(["today-daily", `daily:${validDate}`, ...(input.tags ?? [])])];
  const title = input.title?.trim() || `Today · ${validDate}`;

  return noteStore.createNote({
    spaceId,
    compartmentId,
    title,
    author: "user",
    actorId: validActorId,
    ownershipMode: "personal_mountable",
    pageKind: "daily",
    dailyDate: validDate,
    tags,
    ...(input.markdown !== undefined
      ? { markdown: input.markdown }
      : { blocks: input.blocks ?? [] }),
    nowMs: input.nowMs,
  });
}

/**
 * Strictly Rank-5 monthly density index for `Today` daily notes.
 * Queries ONLY `notes` + `note_blocks` via `idx_notes_daily_date` (zero cross-layer reads).
 * Returns `{ date, noteId, hasNote: true, blockCount }` sorted by `date ASC`.
 */
export function listDailyNoteMonthIndex(
  db: DatabaseSync,
  opts: {
    month: string;
    compartmentId?: string;
    excludedCompartmentIds?: readonly string[];
  },
): DailyNoteMonthDayIndex[] {
  const validMonth = parseMonthKeyOrThrow(opts.month);
  const monthStart = `${validMonth}-01`;
  const monthEnd = `${validMonth}-31`;

  const where: string[] = [`n.page_kind = 'daily'`, `n.daily_date >= ?`, `n.daily_date <= ?`];
  const params: string[] = [monthStart, monthEnd];

  if (opts.compartmentId) {
    where.push(`n.compartment_id = ?`);
    params.push(CompartmentIdSchema.parse(opts.compartmentId));
  }
  if (opts.excludedCompartmentIds && opts.excludedCompartmentIds.length > 0) {
    const validExcl = opts.excludedCompartmentIds.map((c) => CompartmentIdSchema.parse(c));
    const ph = validExcl.map(() => "?").join(", ");
    where.push(`n.compartment_id NOT IN (${ph})`);
    params.push(...validExcl);
  }

  const rows = db
    .prepare(
      `SELECT n.daily_date AS date, n.id AS note_id, n.compartment_id, COUNT(b.id) AS block_count
       FROM notes n
       LEFT JOIN note_blocks b ON b.note_id = n.id
       WHERE ${where.join(" AND ")}
       GROUP BY n.id
       ORDER BY n.daily_date ASC, CASE WHEN n.compartment_id = ? THEN 0 ELSE 1 END, n.updated_at_ms DESC`,
    )
    .all(...params, DAILY_COMPARTMENT_ID) as unknown as Array<{
    date: string;
    note_id: string;
    compartment_id: string;
    block_count: number;
  }>;

  const byDate = new Map<string, DailyNoteMonthDayIndex>();
  for (const r of rows) {
    if (byDate.has(r.date)) continue;
    byDate.set(
      r.date,
      DailyNoteMonthDayIndexSchema.parse({
        date: r.date,
        noteId: r.note_id,
        hasNote: true,
        blockCount: Number(r.block_count),
      }),
    );
  }

  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}
