import { useQueryClient } from "@tanstack/react-query";
import type { SpaceSnapshotResponse } from "@/api/silanClient";
import { DynamicNoteEditor } from "@/features/notes/DynamicNoteEditor";
import { mergeMonotonicNote } from "@/features/notes/noteSaveCoordinator";
import { queryKeys } from "@/lib/queryKeys";
import type { ActionOutcome, NoteBlock, SpaceNote } from "@/types/domain";

/**
 * Full-Width Dynamic Note Canvas powered by Tiptap v3 (`DynamicNoteEditor`).
 * Preserves full read/edit/save/version/export/delete parity and `409` conflict recovery.
 */
export function SpaceNoteView({
  spaceName,
  spaceKind,
  note,
  onSaveBlocks: _onSaveBlocks,
  onDeleteNote,
  onBack,
  onNotify,
}: {
  spaceName: string;
  spaceKind?: "personal" | "shared";
  note: SpaceNote;
  onSaveBlocks?: (
    blocks: NoteBlock[],
    expectedBaseRevision: number,
  ) => Promise<ActionOutcome<{ revision: number }>>;
  onDeleteNote?: () => Promise<ActionOutcome>;
  onBack: () => void;
  onNotify: (msg: string) => void;
}) {
  const queryClient = useQueryClient();

  return (
    <DynamicNoteEditor
      key={note.id}
      spaceId={note.spaceId}
      spaceName={spaceName}
      spaceKind={spaceKind}
      note={note}
      onNoteSaved={(updated) => {
        queryClient.setQueryData<SpaceSnapshotResponse>(queryKeys.spaceSnapshot(note.spaceId), (prev) =>
          prev ? { ...prev, notes: mergeMonotonicNote(prev.notes, updated) } : prev,
        );
      }}
      onDeleteNote={onDeleteNote}
      onBack={onBack}
      onNotify={onNotify}
    />
  );
}
