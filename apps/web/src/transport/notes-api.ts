import type { NoteDocument } from "@silan/contracts";
import { defaultHttpClient, type SilanHttpClient } from "./http.ts";

export interface MoveNoteToSpaceResponse {
  readonly note: NoteDocument;
  readonly sourceSpaceId: string;
  readonly targetSpaceId: string;
}

export async function moveNoteToSpace(
  sourceSpaceId: string,
  noteId: string,
  targetSpaceId: string,
  http: SilanHttpClient = defaultHttpClient,
): Promise<MoveNoteToSpaceResponse> {
  const raw = await http.fetchJson<Record<string, unknown>>(
    `/api/spaces/${encodeURIComponent(sourceSpaceId)}/notes/${encodeURIComponent(noteId)}/move`,
    {
      method: "POST",
      body: JSON.stringify({ targetSpaceId }),
    },
  );

  const notePayload =
    raw.note && typeof raw.note === "object"
      ? (raw.note as NoteDocument)
      : (raw as unknown as NoteDocument);

  return {
    note: notePayload,
    sourceSpaceId:
      typeof raw.sourceSpaceId === "string" && raw.sourceSpaceId.trim()
        ? raw.sourceSpaceId
        : sourceSpaceId,
    targetSpaceId:
      typeof raw.targetSpaceId === "string" && raw.targetSpaceId.trim()
        ? raw.targetSpaceId
        : (notePayload?.spaceId ?? targetSpaceId),
  };
}

export function createNotesApi(http: SilanHttpClient = defaultHttpClient) {
  return {
    moveNoteToSpace: (sourceSpaceId: string, noteId: string, targetSpaceId: string) =>
      moveNoteToSpace(sourceSpaceId, noteId, targetSpaceId, http),
  };
}

export const notesApi = createNotesApi(defaultHttpClient);
