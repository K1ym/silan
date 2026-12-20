import { useQueryClient } from "@tanstack/react-query";
import { DynamicNoteEditor } from "@/features/notes/DynamicNoteEditor";
import { queryKeys } from "@/lib/queryKeys";
import type { ActionOutcome, NoteBlock, SpaceNote } from "@/types/domain";

/**
 * Full-Width Dynamic Note Canvas powered by Tiptap v3 (`DynamicNoteEditor`).
 * Preserves full read/edit/save/version/export/delete parity and `409` conflict recovery.
 */
export function SpaceNoteView({
  spaceName,
  note,
  onSaveBlocks: _onSaveBlocks,
  onDeleteNote,
  onBack,
  onNotify,
}: {
  spaceName: string;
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
      spaceId={note.spaceId}
      spaceName={spaceName}
      note={note}
      onNoteSaved={() => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.spaceSnapshot(note.spaceId) });
      }}
      onDeleteNote={onDeleteNote}
      onBack={onBack}
      onNotify={onNotify}
    />
  );
}
