import { lazy, Suspense } from "react";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import type { PaperBlockItem, PaperBlockKind, PaperConflictItem } from "@silan/ui/patterns";
import type { DocumentCoverId } from "../lib/covers.ts";
import type { ReadFileView } from "../transport/api.ts";
import { FilePreviewView } from "./FilePreviewView.tsx";
import { StudioErrorBoundary } from "./StudioErrorBoundary.tsx";

const LazyPaperStudioView = lazy(() =>
  import("./PaperStudioView.tsx").then((m) => ({ default: m.PaperStudioView })),
);
const LazyCanvasWorkspaceView = lazy(() =>
  import("./CanvasWorkspaceView.tsx").then((m) => ({ default: m.CanvasWorkspaceView })),
);

function StageLoadingFallback({ label }: { readonly label: string }) {
  return <div className="h-full flex items-center justify-center text-sm text-ink-muted">{label}</div>;
}

export interface StudioNoteController {
  readonly note: NoteDocument;
  readonly title: string;
  readonly blocks: readonly PaperBlockItem[];
  readonly coverId: DocumentCoverId;
  readonly saveState: "idle" | "saving" | "saved" | "error";
  readonly error: string | null;
  readonly conflict: PaperConflictItem | null;
  readonly onBack: () => void;
  readonly onTitleChange: (next: string) => void;
  readonly onChangeBlock: (blockId: string, content: string) => void;
  readonly onAddBlock: (kind: PaperBlockKind) => void;
  readonly onDeleteBlock: (blockId: string) => void;
  readonly onSaveNow: () => void;
  readonly onChangeCover: (coverId: DocumentCoverId) => void;
  readonly onResolveConflict: (mode: "keep_mine" | "accept_agent" | "merge_both") => void;
  readonly onReloadNote: (updated?: NoteDocument) => void;
  readonly onInsertTextToNote: (markdown: string) => void;
  readonly onDeleteNote: () => void;
  readonly onTogglePin: () => void;
}

export interface AppStudioStageProps {
  readonly spaces: readonly Space[];
  readonly activeSpaceName?: string;
  readonly spaceNotes: readonly NoteDocument[];
  readonly hideRightRail: boolean;
  readonly noteStudio: StudioNoteController | null;
  readonly activeCanvas: CanvasDocument | null;
  readonly activeFilePath: string | null;
  readonly fileView: ReadFileView | null;
  readonly fileLoading: boolean;
  readonly fileError: string | null;
  readonly onOpenNoteById: (noteId: string) => void;
  readonly onOpenCanvasById: (canvasId: string) => void;
  readonly onCanvasUpdated: (canvas: CanvasDocument) => void;
  readonly onCanvasDeleted: (canvasId: string) => void;
  readonly onCloseCanvas: () => void;
  readonly onCloseFile: () => void;
  readonly onRetryFile: () => void;
  readonly onCreateAnnotationNote: (file: ReadFileView) => void;
  readonly onAskSilan: (promptPrefix: string) => void;
  readonly onEditorFocus: () => void;
  readonly onToast: (msg: string) => void;
}

export function AppStudioStage({
  spaces,
  activeSpaceName,
  spaceNotes,
  hideRightRail,
  noteStudio,
  activeCanvas,
  activeFilePath,
  fileView,
  fileLoading,
  fileError,
  onOpenNoteById,
  onOpenCanvasById,
  onCanvasUpdated,
  onCanvasDeleted,
  onCloseCanvas,
  onCloseFile,
  onRetryFile,
  onCreateAnnotationNote,
  onAskSilan,
  onEditorFocus,
  onToast,
}: AppStudioStageProps) {
  if (noteStudio) {
    const { note } = noteStudio;
    return (
      <StudioErrorBoundary label="动态笔记" resetKey={note.id} onBack={noteStudio.onBack}>
        <Suspense fallback={<StageLoadingFallback label="正在加载动态笔记…" />}>
          <LazyPaperStudioView
            note={note}
            spaceName={spaces.find((s) => s.id === note.spaceId)?.name}
            spaces={spaces}
            title={noteStudio.title}
            blocks={noteStudio.blocks}
            coverId={noteStudio.coverId}
            pinned={Boolean(note.tags?.includes("pinned"))}
            saveState={noteStudio.saveState}
            error={noteStudio.error}
            conflict={noteStudio.conflict}
            hideRightRail={hideRightRail}
            onTogglePin={noteStudio.onTogglePin}
            onBack={noteStudio.onBack}
            onTitleChange={noteStudio.onTitleChange}
            onChangeBlock={noteStudio.onChangeBlock}
            onAddBlock={noteStudio.onAddBlock}
            onDeleteBlock={noteStudio.onDeleteBlock}
            onSaveNow={noteStudio.onSaveNow}
            onChangeCover={noteStudio.onChangeCover}
            onResolveConflict={noteStudio.onResolveConflict}
            onReloadNote={noteStudio.onReloadNote}
            onOpenNoteId={onOpenNoteById}
            onOpenCanvas={(_spaceId, canvasId) => onOpenCanvasById(canvasId)}
            onInsertTextToNote={noteStudio.onInsertTextToNote}
            onAskSilanAboutBlock={(blk) =>
              onAskSilan(`关于这一段：「${blk.content.slice(0, 60)}」，帮我`)
            }
            onEditorFocus={onEditorFocus}
            onDeleteNote={noteStudio.onDeleteNote}
            onToast={onToast}
          />
        </Suspense>
      </StudioErrorBoundary>
    );
  }

  if (activeCanvas) {
    return (
      <StudioErrorBoundary label="无边画布" resetKey={activeCanvas.id} onBack={onCloseCanvas}>
        <Suspense fallback={<StageLoadingFallback label="正在加载无边画布…" />}>
          <LazyCanvasWorkspaceView
            spaceId={activeCanvas.spaceId}
            spaceName={spaces.find((s) => s.id === activeCanvas.spaceId)?.name}
            canvas={activeCanvas}
            notes={spaceNotes}
            hideRightRail={hideRightRail}
            onCanvasUpdated={onCanvasUpdated}
            onCanvasDeleted={onCanvasDeleted}
            onOpenNote={onOpenNoteById}
            onBack={onCloseCanvas}
            onToast={onToast}
          />
        </Suspense>
      </StudioErrorBoundary>
    );
  }

  if (activeFilePath) {
    return (
      <FilePreviewView
        file={fileView}
        loading={fileLoading}
        error={fileError}
        spaceName={activeSpaceName}
        onBack={onCloseFile}
        onRetry={onRetryFile}
        onCreateAnnotationNote={onCreateAnnotationNote}
        onAskSilanAboutFile={(f) => {
          const name = f.path.split("/").pop() ?? f.path;
          onAskSilan(`请结合这份原件「${name}」，帮我`);
        }}
      />
    );
  }

  return null;
}
