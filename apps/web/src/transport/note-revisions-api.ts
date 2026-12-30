import type {
  BlockCanvasReference,
  GetNoteRevisionResponse,
  ListBlockCanvasReferencesResponse,
  ListNoteRevisionsResponse,
  NoteBlock,
  NoteRevisionActorKind,
  NoteRevisionDiff,
  NoteRevisionSnapshot,
  NoteRevisionSourceKind,
  NoteRevisionSummary,
  PatchNoteBlockBody,
  PatchNoteBlockResponse,
  RestoreNoteRevisionBody,
  RestoreNoteRevisionResponse,
} from "@silan/contracts";
import {
  SilanApiError,
  buildQueryString,
  clampInt,
  defaultHttpClient,
  type SilanHttpClient,
} from "./http.ts";

// ============================================================================
// Silan v0.5.9: Note Revisions Timeline & Live Block References / Write-Through
// (100% Real Daemon Routes, Zero Mock Data, Zero Client-Supplied Authorship)
// ============================================================================

export type {
  BlockCanvasReference,
  GetNoteRevisionResponse,
  ListBlockCanvasReferencesResponse,
  ListNoteRevisionsResponse,
  NoteRevisionActorKind,
  NoteRevisionDiff,
  NoteRevisionSnapshot,
  NoteRevisionSourceKind,
  NoteRevisionSummary,
  PatchNoteBlockBody,
  PatchNoteBlockResponse,
  RestoreNoteRevisionBody,
  RestoreNoteRevisionResponse,
};

export interface ListNoteRevisionsOptions {
  readonly limit?: number;
  readonly beforeRevision?: number;
}

export interface GetNoteRevisionOptions {
  readonly compareTo?: number | "current" | "none" | null;
}

export interface NoteRevisionConflictDetail {
  readonly code: string;
  readonly message: string;
  readonly noteId?: string;
  readonly expectedRevision?: number;
  readonly actualRevision?: number;
  readonly conflicts?: readonly unknown[];
}

export interface BlockRevisionConflictDetail extends NoteRevisionConflictDetail {
  readonly blockId?: string;
  readonly expectedBlockRevision?: number;
  readonly actualBlockRevision?: number;
  readonly currentBlock?: NoteBlock;
}

export interface HumanBlockProtectedDetail {
  readonly code: "human_block_protected";
  readonly message: string;
  readonly noteId?: string;
  readonly blockId?: string;
  readonly attemptedBy?: string;
  readonly actualRevision?: number;
}

const FORBIDDEN_NOTE_AUTHOR_KEYS = new Set(["author", "actorId", "attribution"]);

function stripForbiddenAuthorKeys(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (FORBIDDEN_NOTE_AUTHOR_KEYS.has(k)) continue;
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function extractNoteRevisionConflict(err: unknown): NoteRevisionConflictDetail | null {
  if (!(err instanceof SilanApiError) || err.status !== 409) return null;
  const rec = asRecord(err.body);
  return {
    code: typeof rec?.code === "string" ? rec.code : err.code ?? "revision_conflict",
    message: err.message,
    ...(typeof rec?.noteId === "string" ? { noteId: rec.noteId } : {}),
    ...(typeof rec?.expectedRevision === "number" ? { expectedRevision: rec.expectedRevision } : {}),
    ...(typeof rec?.actualRevision === "number" ? { actualRevision: rec.actualRevision } : {}),
    ...(Array.isArray(rec?.conflicts) ? { conflicts: rec.conflicts } : {}),
  };
}

export function extractBlockRevisionConflict(err: unknown): BlockRevisionConflictDetail | null {
  const base = extractNoteRevisionConflict(err);
  if (!base || !(err instanceof SilanApiError)) return null;
  const rec = asRecord(err.body);
  const currentBlockRec = asRecord(rec?.currentBlock);
  return {
    ...base,
    ...(typeof rec?.blockId === "string" ? { blockId: rec.blockId } : {}),
    ...(typeof rec?.expectedBlockRevision === "number"
      ? { expectedBlockRevision: rec.expectedBlockRevision }
      : {}),
    ...(typeof rec?.actualBlockRevision === "number"
      ? { actualBlockRevision: rec.actualBlockRevision }
      : {}),
    ...(currentBlockRec ? { currentBlock: currentBlockRec as unknown as NoteBlock } : {}),
  };
}

export function extractHumanBlockProtectedError(err: unknown): HumanBlockProtectedDetail | null {
  if (!(err instanceof SilanApiError) || err.status !== 403) return null;
  const rec = asRecord(err.body);
  const code = typeof rec?.code === "string" ? rec.code : err.code;
  if (code !== "human_block_protected" && !/HumanBlockProtected/i.test(err.message)) {
    return null;
  }
  return {
    code: "human_block_protected",
    message: err.message,
    ...(typeof rec?.noteId === "string" ? { noteId: rec.noteId } : {}),
    ...(typeof rec?.blockId === "string" ? { blockId: rec.blockId } : {}),
    ...(typeof rec?.attemptedBy === "string" ? { attemptedBy: rec.attemptedBy } : {}),
    ...(typeof rec?.actualRevision === "number" ? { actualRevision: rec.actualRevision } : {}),
  };
}

export function isHumanBlockProtectedError(err: unknown): boolean {
  return extractHumanBlockProtectedError(err) !== null;
}

export function createNoteRevisionsApi(http: SilanHttpClient) {
  return {
    listNoteRevisions(
      spaceId: string,
      noteId: string,
      opts?: ListNoteRevisionsOptions,
    ): Promise<ListNoteRevisionsResponse> {
      const qs = buildQueryString({
        limit: opts?.limit !== undefined ? clampInt(opts.limit, 1, 200) : undefined,
        beforeRevision:
          opts?.beforeRevision !== undefined && Number.isInteger(opts.beforeRevision) && opts.beforeRevision >= 1
            ? opts.beforeRevision
            : undefined,
      });
      return http.fetchJson<ListNoteRevisionsResponse>(
        `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}/revisions${qs}`,
      );
    },

    getNoteRevision(
      spaceId: string,
      noteId: string,
      revision: number,
      opts?: GetNoteRevisionOptions,
    ): Promise<GetNoteRevisionResponse> {
      const compareParam =
        opts?.compareTo === null
          ? "none"
          : opts?.compareTo === "current" || opts?.compareTo === "none"
            ? opts.compareTo
            : typeof opts?.compareTo === "number" && Number.isInteger(opts.compareTo) && opts.compareTo >= 1
              ? opts.compareTo
              : undefined;
      const qs = buildQueryString({ compareTo: compareParam });
      return http.fetchJson<GetNoteRevisionResponse>(
        `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}/revisions/${encodeURIComponent(String(revision))}${qs}`,
      );
    },

    restoreNoteRevision(
      spaceId: string,
      noteId: string,
      revision: number,
      body: RestoreNoteRevisionBody,
    ): Promise<RestoreNoteRevisionResponse> {
      const raw = stripForbiddenAuthorKeys(body as unknown as Record<string, unknown>);
      const trimmedSummary = typeof raw.changeSummary === "string" ? raw.changeSummary.trim() : "";
      const payload: RestoreNoteRevisionBody = {
        baseRevision: Number(raw.baseRevision),
        ...(trimmedSummary.length > 0 ? { changeSummary: trimmedSummary.slice(0, 300) } : {}),
      };
      return http.fetchJson<RestoreNoteRevisionResponse>(
        `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}/revisions/${encodeURIComponent(String(revision))}/restore`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );
    },

    listNoteBlockReferences(
      spaceId: string,
      noteId: string,
      blockId: string,
    ): Promise<ListBlockCanvasReferencesResponse> {
      return http.fetchJson<ListBlockCanvasReferencesResponse>(
        `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}/blocks/${encodeURIComponent(blockId)}/references`,
      );
    },

    patchNoteBlock(
      spaceId: string,
      noteId: string,
      blockId: string,
      body: PatchNoteBlockBody,
    ): Promise<PatchNoteBlockResponse> {
      if (body.baseBlockRevision === undefined && body.baseNoteRevision === undefined) {
        return Promise.reject(
          new SilanApiError(
            "Provide baseBlockRevision and/or baseNoteRevision for optimistic concurrency control",
            400,
            "missing_base_revision",
          ),
        );
      }
      const raw = stripForbiddenAuthorKeys(body as unknown as Record<string, unknown>);
      const payload: Record<string, unknown> = {
        content: typeof raw.content === "string" ? raw.content : "",
      };
      if (typeof raw.baseBlockRevision === "number") payload.baseBlockRevision = raw.baseBlockRevision;
      if (typeof raw.baseNoteRevision === "number") payload.baseNoteRevision = raw.baseNoteRevision;
      if (typeof raw.kind === "string") payload.kind = raw.kind;
      if (raw.headingLevel === null || typeof raw.headingLevel === "number") {
        payload.headingLevel = raw.headingLevel;
      }
      if (typeof raw.sourceRef === "string" && raw.sourceRef.trim().length > 0) {
        payload.sourceRef = raw.sourceRef.trim().slice(0, 512);
      }
      if (typeof raw.changeSummary === "string" && raw.changeSummary.trim().length > 0) {
        payload.changeSummary = raw.changeSummary.trim().slice(0, 300);
      }
      return http.fetchJson<PatchNoteBlockResponse>(
        `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}/blocks/${encodeURIComponent(blockId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(payload),
        },
      );
    },
  };
}

export const noteRevisionsApi = createNoteRevisionsApi(defaultHttpClient);

export const {
  listNoteRevisions,
  getNoteRevision,
  restoreNoteRevision,
  listNoteBlockReferences,
  patchNoteBlock,
} = noteRevisionsApi;
