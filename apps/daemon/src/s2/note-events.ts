import type { NoteDocument } from "../../../../packages/notes/src/index.ts";
import { scrubSecretPatterns } from "../../../../packages/secrets/src/index.ts";
import type { RouteSafeDaemonDeps } from "../types.ts";

export type S2NoteUpdateSource = "note_patch_blocks" | "batch_apply" | "batch_restore";

export interface S2NoteEventEmitFailure {
  readonly source: S2NoteUpdateSource;
  readonly noteId: string;
  readonly spaceId: string;
  readonly revision: number;
  readonly error: unknown;
}

export interface EmitS2NoteUpdatedParams {
  readonly deps: Pick<RouteSafeDaemonDeps, "store" | "kernel">;
  readonly notes: readonly NoteDocument[];
  readonly source: S2NoteUpdateSource;
  readonly redactErrorMessage?: (text: string) => string;
  readonly onError?: (failure: S2NoteEventEmitFailure) => void;
}

export interface EmitS2NoteUpdatedResult {
  readonly emitted: number;
  readonly failures: S2NoteEventEmitFailure[];
}

function reportNoteUpdatedEmitFailure(
  failure: S2NoteEventEmitFailure,
  redactErrorMessage?: (text: string) => string,
): void {
  const rawMessage = failure.error instanceof Error ? failure.error.message : String(failure.error);
  const safeMessage = redactErrorMessage ? redactErrorMessage(rawMessage) : scrubSecretPatterns(rawMessage);
  console.error(
    `[silan:s2] post-commit note.updated emit failed (${failure.source}) note=${failure.noteId} space=${failure.spaceId} revision=${failure.revision}: ${safeMessage}`,
  );
}

/**
 * Emits `note.updated` daemon events matching the Living Notes HTTP route metadata contract
 * (`{ title, revision, blockCount }`) after note mutations or restores have already committed.
 * Failures during event emission are logged/reported and never rethrown so committed writes
 * are not misreported as uncommitted or re-executed.
 */
export function emitS2NoteUpdatedEvents(params: EmitS2NoteUpdatedParams): EmitS2NoteUpdatedResult {
  const { deps, notes, source, redactErrorMessage, onError } = params;
  if (notes.length === 0) return { emitted: 0, failures: [] };

  let emitted = 0;
  const failures: S2NoteEventEmitFailure[] = [];

  for (const note of notes) {
    try {
      const authorityEpoch = deps.kernel.getAuthorityEpoch();
      deps.store.emitEvent({
        type: "note.updated",
        spaceId: note.spaceId,
        entityId: note.id,
        authorityEpoch,
        payload: {
          title: note.title,
          revision: note.revision,
          blockCount: note.blocks.length,
        },
      });
      emitted += 1;
    } catch (error) {
      const failure: S2NoteEventEmitFailure = {
        source,
        noteId: note.id,
        spaceId: note.spaceId,
        revision: note.revision,
        error,
      };
      failures.push(failure);
      if (onError) onError(failure);
      else reportNoteUpdatedEmitFailure(failure, redactErrorMessage);
    }
  }

  return { emitted, failures };
}
