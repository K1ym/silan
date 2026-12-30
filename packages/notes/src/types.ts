import type { DatabaseSync } from "node:sqlite";
import type {
  NoteRevisionActorKind,
  NoteRevisionSourceKind,
} from "../../contracts/src/v059-notes-canvas-policy.ts";
import type {
  NoteBlock,
  NoteBlockAttribution,
  NoteBlockAuthor,
  NoteBlockConflictDiff,
  NoteBlockKind,
  NoteDocument,
  NoteSection,
} from "../../contracts/src/v03-cognition.ts";
import type {
  DailyDateKey,
  DailyMonthKey,
  DailyNoteMonthDayIndex,
  MountRecommendation,
  NoteBacklinkSummary,
  NoteMountScope,
  NoteOwnershipMode,
  NotePageKind,
  NoteSpaceMount,
  NoteWikiLink,
  SurfaceBlockPayload,
  WikiNoteStoragePort,
  WikiPageStatus,
} from "../../contracts/src/v055-memory-wiki.ts";

export type {
  DailyDateKey,
  DailyMonthKey,
  DailyNoteMonthDayIndex,
  MountRecommendation,
  NoteBacklinkSummary,
  NoteBlock,
  NoteBlockAttribution,
  NoteBlockAuthor,
  NoteBlockConflictDiff,
  NoteBlockKind,
  NoteDocument,
  NoteMountScope,
  NoteOwnershipMode,
  NotePageKind,
  NoteSection,
  NoteSpaceMount,
  NoteWikiLink,
  SurfaceBlockPayload,
  WikiNoteStoragePort,
  WikiPageStatus,
};

export class NoteValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoteValidationError";
  }
}

export class NoteNotFoundError extends Error {
  readonly noteId: string;

  constructor(noteId: string) {
    super(`NoteNotFound: note '${noteId}' does not exist`);
    this.name = "NoteNotFoundError";
    this.noteId = noteId;
  }
}

export class NoteBlockNotFoundError extends Error {
  readonly noteId: string;
  readonly blockId: string;

  constructor(noteId: string, blockId: string) {
    super(`NoteBlockNotFound: block '${blockId}' does not exist in note '${noteId}'`);
    this.name = "NoteBlockNotFoundError";
    this.noteId = noteId;
    this.blockId = blockId;
  }
}

export class NoteRevisionNotFoundError extends Error {
  readonly noteId: string;
  readonly revision: number;

  constructor(noteId: string, revision: number) {
    super(`NoteRevisionNotFound: revision ${revision} does not exist for note '${noteId}'`);
    this.name = "NoteRevisionNotFoundError";
    this.noteId = noteId;
    this.revision = revision;
  }
}

export class NoteBoundaryError extends Error {
  readonly noteId: string;
  readonly expectedSpaceId: string;
  readonly actualSpaceId: string;

  constructor(noteId: string, expectedSpaceId: string, actualSpaceId: string) {
    super(
      `NoteBoundaryViolation: note '${noteId}' belongs to space '${actualSpaceId}', not '${expectedSpaceId}'`,
    );
    this.name = "NoteBoundaryError";
    this.noteId = noteId;
    this.expectedSpaceId = expectedSpaceId;
    this.actualSpaceId = actualSpaceId;
  }
}

export class RevisionConflictError extends Error {
  readonly noteId: string;
  readonly expectedRevision: number;
  readonly actualRevision: number;
  readonly conflicts: NoteBlockConflictDiff[];

  constructor(params: {
    noteId: string;
    expectedRevision: number;
    actualRevision: number;
    conflicts: NoteBlockConflictDiff[];
  }) {
    super(
      `RevisionConflictError: note '${params.noteId}' expected baseRevision ${params.expectedRevision}, actual revision is ${params.actualRevision} (${params.conflicts.length} conflict(s))`,
    );
    this.name = "RevisionConflictError";
    this.noteId = params.noteId;
    this.expectedRevision = params.expectedRevision;
    this.actualRevision = params.actualRevision;
    this.conflicts = params.conflicts;
  }
}

export class BlockRevisionConflictError extends RevisionConflictError {
  readonly blockId: string;
  readonly expectedBlockRevision?: number;
  readonly actualBlockRevision: number;
  readonly currentBlock: NoteBlock;

  constructor(params: {
    noteId: string;
    blockId: string;
    expectedRevision: number;
    actualRevision: number;
    expectedBlockRevision?: number;
    actualBlockRevision: number;
    currentBlock: NoteBlock;
    conflicts: NoteBlockConflictDiff[];
  }) {
    super({
      noteId: params.noteId,
      expectedRevision: params.expectedRevision,
      actualRevision: params.actualRevision,
      conflicts: params.conflicts,
    });
    this.name = "BlockRevisionConflictError";
    this.blockId = params.blockId;
    this.expectedBlockRevision = params.expectedBlockRevision;
    this.actualBlockRevision = params.actualBlockRevision;
    this.currentBlock = params.currentBlock;
  }
}

export class HumanBlockProtectedError extends Error {
  readonly noteId: string;
  readonly blockId: string;
  readonly attemptedBy: NoteBlockAuthor;
  readonly actualRevision: number;
  readonly conflicts: NoteBlockConflictDiff[];

  constructor(params: {
    noteId: string;
    blockId: string;
    attemptedBy: NoteBlockAuthor;
    actualRevision: number;
    conflicts: NoteBlockConflictDiff[];
  }) {
    super(
      `HumanBlockProtectedError: '${params.attemptedBy}' cannot silently modify or delete user-authored block '${params.blockId}' in note '${params.noteId}'`,
    );
    this.name = "HumanBlockProtectedError";
    this.noteId = params.noteId;
    this.blockId = params.blockId;
    this.attemptedBy = params.attemptedBy;
    this.actualRevision = params.actualRevision;
    this.conflicts = params.conflicts;
  }
}

export interface NoteStoreOptions {
  dbPath?: string;
  db?: DatabaseSync;
  nowMs?: () => number;
  maxRevisionsPerNote?: number;
}

export interface NoteBlockDraft {
  id?: string;
  kind: NoteBlockKind;
  headingLevel?: number | null;
  content: string;
  author?: NoteBlockAuthor;
  actorId?: string;
  sourceRef?: string;
}

export interface CreateNoteInput {
  id?: string;
  spaceId: string;
  compartmentId: string;
  title: string;
  author: NoteBlockAuthor;
  actorId: string;
  blocks?: readonly NoteBlockDraft[];
  markdown?: string;
  tags?: readonly string[];
  ownershipMode?: NoteOwnershipMode;
  pageKind?: NotePageKind;
  dailyDate?: DailyDateKey | null;
  canonicalSlug?: string | null;
  aliases?: readonly string[];
  wikiStatus?: WikiPageStatus;
  changeSummary?: string;
  nowMs?: number;
}

export type NoteEditOp =
  | {
      op: "insert";
      id?: string;
      /** null inserts at the start; undefined appends at the end; string inserts right after that blockId. */
      afterBlockId?: string | null;
      kind: NoteBlockKind;
      headingLevel?: number | null;
      content: string;
      sourceRef?: string;
    }
  | {
      op: "update";
      blockId: string;
      content: string;
      kind?: NoteBlockKind;
      headingLevel?: number | null;
      sourceRef?: string;
    }
  | {
      op: "delete";
      blockId: string;
    }
  | {
      op: "move";
      blockId: string;
      afterBlockId: string | null;
    };

export interface ApplyNoteEditsInput {
  baseRevision: number;
  author: NoteBlockAuthor;
  actorId: string;
  spaceId?: string;
  title?: string;
  tags?: readonly string[];
  aliases?: readonly string[];
  wikiStatus?: WikiPageStatus;
  canonicalSlug?: string | null;
  operations: readonly NoteEditOp[];
  sourceKind?: NoteRevisionSourceKind;
  actorKind?: NoteRevisionActorKind;
  changeSummary?: string;
  batchId?: string | null;
  nowMs?: number;
}

export interface ListNotesOptions {
  spaceId?: string;
  compartmentId?: string;
  pageKind?: NotePageKind;
  ownershipMode?: NoteOwnershipMode;
  wikiStatus?: WikiPageStatus;
  excludedCompartmentIds?: readonly string[];
  includeMounted?: boolean;
}

export interface ListNoteSummariesOptions extends ListNotesOptions {
  /** Exclude notes with `wiki_status = 'archived'` at the SQL layer (default false). */
  excludeArchivedWikiStatus?: boolean;
}

/** Storage-layer metadata-only note projection (never hydrates `note_blocks.content` or `note_sections.summary`). */
export interface NoteSummary {
  id: string;
  spaceId: string;
  compartmentId: string;
  title: string;
  revision: number;
  tags: string[];
  ownershipMode: NoteOwnershipMode;
  pageKind: NotePageKind;
  dailyDate: DailyDateKey | null;
  canonicalSlug: string | null;
  wikiStatus: WikiPageStatus;
  blockCount: number;
  sectionCount: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ImportMarkdownIntoNoteInput {
  baseRevision: number;
  markdown: string;
  author: NoteBlockAuthor;
  actorId: string;
  spaceId?: string;
  title?: string;
  tags?: readonly string[];
  changeSummary?: string;
  nowMs?: number;
}

export interface ExportMarkdownOptions {
  /** Include deterministic HTML comment block anchors for lossless round-tripping (default true). */
  includeAnchors?: boolean;
}

export interface ReadNoteSectionResult {
  noteId: string;
  spaceId: string;
  compartmentId: string;
  revision: number;
  section: NoteSection;
  blocks: NoteBlock[];
  markdown: string;
}

export interface SearchNotesParams {
  query: string;
  spaceId?: string;
  allowedSpaceIds?: readonly string[];
  compartmentId?: string;
  excludedCompartmentIds?: readonly string[];
  limit?: number;
}

export interface NoteSearchHit {
  noteId: string;
  blockId: string;
  sectionId: string | null;
  spaceId: string;
  compartmentId: string;
  title: string;
  sectionTitle: string;
  snippet: string;
  score: number;
  updatedAtMs: number;
  matchKind: "fts5" | "substring_fallback";
}

export interface PurgeCompartmentNotesResult {
  compartmentId: string;
  deletedNotes: number;
  deletedBlocks: number;
  deletedSections: number;
  deletedRevisions?: number;
  deletedFtsRows: number;
  unboundMounts: number;
  strippedCompiledBlocks: number;
  deletedWikiLinks: number;
  strippedNoteIds: string[];
  deletedCanvases?: number;
  deletedCanvasNodes?: number;
  deletedCanvasEdges?: number;
  deletedCanvasFtsRows?: number;
}
