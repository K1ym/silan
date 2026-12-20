import { useQueryClient } from "@tanstack/react-query";
import type { SpaceSnapshotResponse } from "@/api/silanClient";
import { DynamicNoteEditor } from "@/features/notes/DynamicNoteEditor";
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
      spaceId={space.id}
      spaceName={space.name}
      note={note}
      compact
      onNoteSaved={(updated) => {
        queryClient.setQueryData<SpaceSnapshotResponse>(queryKeys.spaceSnapshot(space.id), (prev) =>
          prev ? { ...prev, notes: prev.notes.map((n) => (n.id === updated.id ? updated : n)) } : prev,
        );
        void queryClient.invalidateQueries({ queryKey: queryKeys.spaceSnapshot(space.id), refetchType: "all" });
      }}
      onDeleteNote={onDeleteNote ? () => onDeleteNote(space.id, note.id) : undefined}
      onNotify={onNotify}
    />
  );
}
