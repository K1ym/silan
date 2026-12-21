import { format } from "date-fns";
import { silanClient } from "@/api/silanClient";
import type { DaemonNote } from "@/api/silanTypes";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { SpaceItem, SpaceNote } from "@/types/domain";

export const DAILY_NOTE_TAG_PREFIX = "daily:";
export const DAILY_NOTE_COMMON_TAG = "today-daily";

const DAILY_TAG_RX = /^daily:(\d{4}-\d{2}-\d{2})$/;
const DAILY_TITLE_RX = /daily:(\d{4}-\d{2}-\d{2})/;

const inFlightByKey = new Map<string, Promise<DaemonNote>>();
const opChainByKey = new Map<string, Promise<unknown>>();

export function scrubDailyTextFixpoint(raw: string): { cleaned: string; redactedCount: number } {
  let cleaned = raw;
  let redactedCount = 0;
  for (let pass = 0; pass < 5; pass += 1) {
    const res = redactAllSecrets(cleaned);
    if (res.redactedCount === 0) break;
    cleaned = res.cleaned;
    redactedCount += res.redactedCount;
  }
  return { cleaned, redactedCount };
}

function serializeDailyNoteOp<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = opChainByKey.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  const cleanup = () => {
    if (opChainByKey.get(key) === tail) opChainByKey.delete(key);
  };
  const tail = next.then(cleanup, cleanup);
  opChainByKey.set(key, tail);
  return next;
}

export function formatDailyDateKey(date: Date): string {
  return format(date, "yyyy-MM-dd");
}

export function parseDailyDateKey(dateKey: string): Date {
  const parts = dateKey.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) {
    return new Date();
  }
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

export function dailyTagForDate(dateKey: string): string {
  return `${DAILY_NOTE_TAG_PREFIX}${dateKey}`;
}

export function formatDailyNoteTitle(dateKey: string): string {
  return `${dateKey} 随手记`;
}

/**
 * Strictly picks the default non-archived personal space.
 * NEVER returns an archived or Mode A shared space.
 */
export function selectDefaultPersonalSpace(spaces: readonly SpaceItem[]): SpaceItem | null {
  for (const s of spaces) {
    if (s.lifecycleState !== "archived" && s.spaceKind !== "shared") {
      return s;
    }
  }
  return null;
}

export function isDailyNoteForDate(
  note: Pick<SpaceNote, "tags" | "title">,
  dateKey: string,
): boolean {
  const tag = dailyTagForDate(dateKey);
  if (Array.isArray(note.tags) && note.tags.includes(tag)) return true;
  return typeof note.title === "string" && note.title.includes(tag);
}

/**
 * Searches ONLY non-archived personal spaces for a note tagged `daily:YYYY-MM-DD`.
 */
export function findDailyNoteForDate(
  notesBySpace: Record<string, SpaceNote[]>,
  spaces: readonly SpaceItem[],
  dateKey: string,
): { space: SpaceItem; note: SpaceNote } | null {
  for (const space of spaces) {
    if (space.lifecycleState === "archived" || space.spaceKind === "shared") continue;
    const list = notesBySpace[space.id];
    if (!Array.isArray(list)) continue;
    const found = list.find((n) => isDailyNoteForDate(n, dateKey));
    if (found) return { space, note: found };
  }
  return null;
}

/**
 * Extracts all `YYYY-MM-DD` date keys that have a daily note in non-archived personal spaces.
 */
export function extractNoteActivityDates(
  notesBySpace: Record<string, SpaceNote[]>,
  spaces: readonly SpaceItem[],
): Set<string> {
  const dates = new Set<string>();
  for (const space of spaces) {
    if (space.lifecycleState === "archived" || space.spaceKind === "shared") continue;
    const list = notesBySpace[space.id];
    if (!Array.isArray(list)) continue;
    for (const note of list) {
      if (Array.isArray(note.tags)) {
        for (const tag of note.tags) {
          const match = DAILY_TAG_RX.exec(tag);
          if (match) dates.add(match[1]);
        }
      }
      const titleMatch = DAILY_TITLE_RX.exec(note.title);
      if (titleMatch) dates.add(titleMatch[1]);
    }
  }
  return dates;
}

type DailyNoteClient = Pick<typeof silanClient, "listNotes" | "createNote"> &
  Partial<Pick<typeof silanClient, "getNote" | "editNote">>;

async function insertParagraphOnDaemonNote(
  client: Pick<typeof silanClient, "getNote" | "editNote">,
  spaceId: string,
  noteId: string,
  text: string,
): Promise<DaemonNote> {
  const fetched = await client.getNote(spaceId, noteId);
  const target = fetched.note;
  if (target.blocks.some((b) => b.content.includes(text))) return target;
  const lastBlockId = target.blocks.length > 0 ? target.blocks[target.blocks.length - 1].id : null;
  const updated = await client.editNote(spaceId, target.id, {
    baseRevision: target.revision,
    operations: [{ op: "insert", afterBlockId: lastBlockId, kind: "paragraph", content: text }],
  });
  return updated.note;
}

async function ensureDailyNoteUnlocked(opts: {
  spaceId: string;
  dateKey: string;
  initialText?: string;
  client: DailyNoteClient;
}): Promise<DaemonNote> {
  const { spaceId, dateKey, initialText, client } = opts;
  const trimmed = initialText?.trim() ?? "";
  const listed = await client.listNotes(spaceId);
  const liveMatch = listed.notes.find((n) => isDailyNoteForDate(n, dateKey));
  if (liveMatch) {
    if (trimmed && typeof client.getNote === "function" && typeof client.editNote === "function") {
      return insertParagraphOnDaemonNote(
        client as Pick<typeof silanClient, "getNote" | "editNote">,
        spaceId,
        liveMatch.id,
        trimmed,
      );
    }
    return liveMatch;
  }

  const created = await client.createNote(spaceId, {
    title: formatDailyNoteTitle(dateKey),
    tags: [DAILY_NOTE_COMMON_TAG, dailyTagForDate(dateKey)],
    blocks: [{ kind: "paragraph", content: trimmed }],
  });
  return created.note;
}

/**
 * Deduped & mutex-serialized daily note creator:
 * 1. Shares a single in-flight promise per `${spaceId}:${dateKey}` for identical create triggers.
 * 2. Calls live `listNotes(spaceId)` first; if a server note already exists and non-empty `initialText`
 *    was supplied, appends it via `getNote` + `editNote` so user input is never silently dropped.
 * 3. Creates the real DaemonNote tagged `["today-daily", "daily:YYYY-MM-DD"]` only when absent.
 */
export function ensureDailyNoteForDate(opts: {
  spaceId: string;
  dateKey: string;
  initialText?: string;
  client?: DailyNoteClient;
}): Promise<DaemonNote> {
  const { spaceId, dateKey, initialText, client = silanClient } = opts;
  const key = `${spaceId}:${dateKey}`;
  const existingPromise = inFlightByKey.get(key);
  if (existingPromise && (!initialText?.trim() || typeof client.editNote !== "function")) {
    return existingPromise;
  }

  const task = serializeDailyNoteOp(key, () =>
    ensureDailyNoteUnlocked({ spaceId, dateKey, initialText, client }),
  ).finally(() => {
    if (inFlightByKey.get(key) === task) inFlightByKey.delete(key);
  });

  inFlightByKey.set(key, task);
  return task;
}

/**
 * Serialized & secret-scrubbed line appender for daily notes (e.g. CalDAV schedule items).
 * Prevents concurrent HTTP 409 races by chaining operations per `${spaceId}:${dateKey}`.
 */
export function appendLineToDailyNote(opts: {
  spaceId: string;
  dateKey: string;
  line: string;
  existingNote?: SpaceNote | null;
  client?: Pick<typeof silanClient, "listNotes" | "createNote" | "getNote" | "editNote">;
}): Promise<DaemonNote> {
  const { spaceId, dateKey, line, existingNote, client = silanClient } = opts;
  const { cleaned, redactedCount } = scrubDailyTextFixpoint(line.trim());
  const scrubbed = cleaned.trim();
  if (!scrubbed) {
    return Promise.reject(new Error(redactedCount > 0 ? "检测到疑似明文凭据，已阻止写入随手记" : "内容为空"));
  }
  const key = `${spaceId}:${dateKey}`;
  return serializeDailyNoteOp(key, async () => {
    if (existingNote) {
      return insertParagraphOnDaemonNote(client, spaceId, existingNote.id, scrubbed);
    }
    const ensured = await ensureDailyNoteUnlocked({ spaceId, dateKey, initialText: scrubbed, client });
    if (ensured.blocks.some((b) => b.content.includes(scrubbed))) return ensured;
    return insertParagraphOnDaemonNote(client, spaceId, ensured.id, scrubbed);
  });
}

export function resetDailyNoteMutexForTest(): void {
  inFlightByKey.clear();
  opChainByKey.clear();
}
