import type { SilanW3aClient } from "../../transport/w3a-client.ts";
import type { NoteEditOperationInput } from "../../transport/types.ts";
import type {
  ConnectionMode,
  WorkbenchNoteItem,
  WorkbenchSpaceItem,
} from "../../workbench/types.ts";
import { AllDocsGallerySection } from "./AllDocsGallerySection.tsx";

export interface WikiMemoryViewProps {
  readonly connectionMode: ConnectionMode;
  readonly w3aClient?: SilanW3aClient;
  readonly activeSpace: WorkbenchSpaceItem | null;
  readonly spaces: readonly WorkbenchSpaceItem[];
  readonly notes?: Readonly<Record<string, WorkbenchNoteItem>>;
  readonly onOpenNoteById?: (noteId: string) => void;
  readonly onSaveNoteOperations?: (
    noteId: string,
    operations: readonly NoteEditOperationInput[],
    baseRevision?: number,
  ) => void;
  readonly onCreateQuickNote?: (title: string, spaceId?: string) => Promise<string | null>;
  readonly onNotify: (message: string) => void;
}

/**
 * Tab 3 · 文档（1:1 Craft All Docs — 极简纸页画廊 + 宽幅无框阅读器）:
 * - Zero sub-tabs, zero subtitles, zero engineering badges, zero permanent search forms.
 * - Memory lives cleanly inside Settings → 记忆与习惯 (ChatGPT / Claude pattern).
 */
export function WikiMemoryView({
  activeSpace,
  spaces,
  notes = {},
  onOpenNoteById,
  onSaveNoteOperations,
  onCreateQuickNote,
  onNotify,
}: WikiMemoryViewProps) {
  return (
    <div
      data-secondary-view="memory"
      className="flex flex-1 min-h-0 flex-col overflow-y-auto bg-card-tray"
    >
      <div className="mx-auto flex w-full max-w-5xl flex-col px-4 py-6 sm:px-7 sm:py-8">
        <AllDocsGallerySection
          notes={notes}
          spaces={spaces}
          activeSpace={activeSpace}
          onOpenNoteInSidepane={onOpenNoteById}
          onSaveNoteOperations={onSaveNoteOperations}
          onCreateQuickNote={onCreateQuickNote}
          onNotify={onNotify}
        />
      </div>
    </div>
  );
}
