import { useQueryClient } from "@tanstack/react-query";
import type { SpaceSnapshotResponse } from "@/api/silanClient";
import { DynamicNoteEditor } from "@/features/notes/DynamicNoteEditor";
import { mergeMonotonicNote } from "@/features/notes/noteSaveCoordinator";
import { queryKeys } from "@/lib/queryKeys";
import type { ActionOutcome, NoteBlock, SpaceItem, SpaceNote } from "@/types/domain";

/**
 * Compact Workbench Dynamic Note Artifact Stage powered by Tiptap v3 (`DynamicNoteEditor`).
 */
export function NoteArtifactStage({
  space,
  note,
  onUpdateNoteBlocks: _onUpdateNoteBlocks,
  onDeleteNote,
  onNotify,
}: {
  space: SpaceItem;
  note: SpaceNote;
  onUpdateNoteBlocks?: (
    spaceId: string,
    noteId: string,
    blocks: NoteBlock[],
    expectedBaseRevision?: number,
  ) => Promise<ActionOutcome<{ revision: number }>>;
  onDeleteNote?: (spaceId: string, noteId: string) => Promise<ActionOutcome>;
  onNotify: (msg: string) => void;
}) {
  const queryClient = useQueryClient();

  return (
    <DynamicNoteEditor
      key={note.id}
      spaceId={space.id}
      spaceName={space.name}
      spaceKind={space.spaceKind}
      note={note}
      compact
      onNoteSaved={(updated) => {
        queryClient.setQueryData<SpaceSnapshotResponse>(queryKeys.spaceSnapshot(space.id), (prev) =>
          prev ? { ...prev, notes: mergeMonotonicNote(prev.notes, updated) } : prev,
        );
      }}
      onDeleteNote={onDeleteNote ? () => onDeleteNote(space.id, note.id) : undefined}
      onNotify={onNotify}
    />
  );
}
