import { lazy, Suspense, type ReactNode } from "react";
import type { CanvasDocument, NoteDocument } from "@silan/contracts";
import { Button, ErrorBanner } from "@silan/ui/components";
import type { useHostedConnection } from "../hooks/useHostedConnection.ts";
import type { usePaperEditor } from "../hooks/usePaperEditor.ts";
import type { CreateNotePreset, useWorkspaceData } from "../hooks/useWorkspaceData.ts";
import type { BotItem } from "../transport/api.ts";
import type { PrimaryDestination } from "./AppSidebar.tsx";
import { AppStudioStage } from "./AppStudioStage.tsx";
import type { ArtifactMutationBridge } from "./ArtifactContextMenuHelper.ts";
import type { KnowledgeTab } from "./KnowledgeSpaceView.tsx";
import { MobileHomeView } from "./MobileHomeView.tsx";
import type { SpaceDrawerKind } from "./SpaceGovernanceDrawers.tsx";
import { SpaceHomeView } from "./SpaceHomeView.tsx";
import type { TodayTab } from "./TodayView.tsx";

const LazyArtifactsLibraryView = lazy(() =>
  import("./ArtifactsLibraryView.tsx").then((m) => ({ default: m.ArtifactsLibraryView })),
);
const LazyBotsView = lazy(() =>
  import("./BotsView.tsx").then((m) => ({ default: m.BotsView })),
);
const LazyKnowledgeSpaceView = lazy(() =>
  import("./KnowledgeSpaceView.tsx").then((m) => ({ default: m.KnowledgeSpaceView })),
);
const LazySharedSpacesPanel = lazy(() =>
  import("./SharedSpacesPanel.tsx").then((m) => ({ default: m.SharedSpacesPanel })),
);
const LazyTodayView = lazy(() =>
  import("./TodayView.tsx").then((m) => ({ default: m.TodayView })),
);
const LazyFirstSpaceOnboarding = lazy(() =>
  import("./WelcomeView.tsx").then((m) => ({ default: m.FirstSpaceOnboarding })),
);

export interface AppWorkspaceStageProps {
  readonly isStudioMode: boolean;
  readonly isMobileViewport: boolean;
  readonly mobileSpaceDrilled: boolean;
  readonly destination: PrimaryDestination;
  readonly returnDest: PrimaryDestination;
  readonly todayInitialTab?: TodayTab;
  readonly knowledgeInitialTab?: KnowledgeTab;
  readonly artifactsSpaceId: string | null;
  readonly pendingCount: number;
  readonly labMode: boolean;
  readonly splitFromChatActive: boolean;
  readonly externalMountOpenTick: number;
  readonly externalInviteOpenTick: number;
  readonly activeDrawer: SpaceDrawerKind | null;
  readonly workspace: ReturnType<typeof useWorkspaceData>;
  readonly editor: ReturnType<typeof usePaperEditor>;
  readonly hosted: ReturnType<typeof useHostedConnection>;
  readonly mutationBridge: ArtifactMutationBridge;
  readonly fullPageChatElement: ReactNode;
  readonly onReturnToFullChat: () => void;
  readonly onSetDestination: (dest: PrimaryDestination) => void;
  readonly onSetReturnDest: (dest: PrimaryDestination) => void;
  readonly onSetArtifactsSpaceId: (spaceId: string | null) => void;
  readonly onSetMobileSpaceDrilled: (drilled: boolean) => void;
  readonly onSetMobileNavOpen: (open: boolean) => void;
  readonly onSetBotWorkbenchOpen: (open: boolean) => void;
  readonly onOpenNote: (note: NoteDocument) => Promise<void>;
  readonly onOpenNoteById: (noteId: string, spaceId?: string) => void;
  readonly onOpenCanvas: (canvas: CanvasDocument) => void;
  readonly onOpenCanvasById: (canvasId: string, spaceId?: string) => void;
  readonly onOpenMountedFile: (filePath: string) => Promise<void>;
  readonly onOpenSplitWithSilan: (kind: "note" | "canvas", id: string, spaceId: string) => void;
  readonly onSelectSpace: (spaceId: string) => void;
  readonly onCreateSpace: (name: string) => Promise<void>;
  readonly onCreateNote: (preset?: CreateNotePreset) => Promise<void>;
  readonly onCreateCanvas: (spaceId?: string) => Promise<void>;
  readonly onTogglePinNote: (
    spaceId: string,
    noteId: string,
    nextPinned?: boolean,
  ) => Promise<NoteDocument | null>;
  readonly onOpenSpaceDetails: () => void;
  readonly onOpenGovernanceDrawer: (drawer: SpaceDrawerKind) => void;
  readonly onOpenSearch: () => void;
  readonly onOpenSettings: () => void;
  readonly onSummonBot: (bot: BotItem) => void;
  readonly onAskSilan: (prompt: string) => void;
  readonly onEditorFocus: () => void;
  readonly onInspectApprovalOnSpace: () => void;
  readonly showToast: (msg: string) => void;
}

export function AppWorkspaceStage({
  isStudioMode,
  isMobileViewport,
  mobileSpaceDrilled,
  destination,
  todayInitialTab,
  knowledgeInitialTab,
  artifactsSpaceId,
  pendingCount,
  labMode,
  splitFromChatActive,
  externalMountOpenTick,
  externalInviteOpenTick,
  activeDrawer,
  workspace,
  editor,
  hosted,
  mutationBridge,
  fullPageChatElement,
  onReturnToFullChat,
  onSetDestination,
  onSetReturnDest,
  onSetArtifactsSpaceId,
  onSetMobileSpaceDrilled,
  onSetMobileNavOpen,
  onSetBotWorkbenchOpen,
  onOpenNote,
  onOpenNoteById,
  onOpenCanvas,
  onOpenCanvasById,
  onOpenMountedFile,
  onOpenSplitWithSilan,
  onSelectSpace,
  onCreateSpace,
  onCreateNote,
  onCreateCanvas,
  onTogglePinNote,
  onOpenSpaceDetails,
  onOpenGovernanceDrawer,
  onOpenSearch,
  onOpenSettings,
  onSummonBot,
  onAskSilan,
  onEditorFocus,
  onInspectApprovalOnSpace,
  showToast,
}: AppWorkspaceStageProps) {
  if (isStudioMode) {
    return (
      <AppStudioStage
        spaces={workspace.spaces}
        activeSpaceName={workspace.activeSpace?.name}
        spaceNotes={workspace.spaceNotes}
        hideRightRail={false}
        noteStudio={
          editor.note
            ? {
                note: editor.note,
                title: editor.title,
                blocks: editor.blocks,
                coverId: editor.coverId,
                saveState: editor.saveState,
                error: editor.error,
                conflict: editor.conflict,
                onBack: splitFromChatActive ? onReturnToFullChat : editor.closeNote,
                onTitleChange: editor.updateTitle,
                onChangeBlock: editor.updateBlock,
                onAddBlock: editor.addBlock,
                onDeleteBlock: editor.deleteBlock,
                onSaveNow: () => void editor.saveNow(),
                onChangeCover: (coverId) => editor.note && editor.setCover(editor.note.id, coverId),
                onResolveConflict: (mode) => void editor.resolveConflict(mode),
                onReloadNote: (updated) => {
                  if (updated) workspace.upsertNote(updated);
                  void editor.refreshActive(updated ? [updated.id] : []);
                },
                onInsertTextToNote: editor.appendTextBlock,
                onDeleteNote: () => void editor.deleteActiveNote(),
                onTogglePin: () => {
                  const target = editor.note;
                  if (!target) return;
                  void onTogglePinNote(target.spaceId, target.id)
                    .then((updated) => {
                      if (updated) {
                        showToast(
                          updated.tags?.includes("pinned") ? "已置顶该笔记" : "已取消置顶",
                        );
                      }
                    })
                    .catch((err) =>
                      showToast(err instanceof Error ? err.message : "更新置顶状态失败"),
                    );
                },
              }
            : null
        }
        activeCanvas={workspace.activeCanvasId ? workspace.activeCanvas : null}
        activeFilePath={workspace.activeFilePath}
        fileView={workspace.fileView}
        fileLoading={workspace.fileLoading}
        fileError={workspace.fileError}
        onOpenNoteById={onOpenNoteById}
        onOpenCanvasById={onOpenCanvasById}
        onCanvasUpdated={workspace.upsertCanvas}
        onCanvasDeleted={workspace.removeCanvas}
        onCloseCanvas={() => {
          if (splitFromChatActive) onReturnToFullChat();
          else workspace.setActiveCanvasId(null);
        }}
        onCloseFile={workspace.closeMountedFile}
        onRetryFile={() => {
          if (workspace.activeFilePath) void onOpenMountedFile(workspace.activeFilePath);
        }}
        onCreateAnnotationNote={(f) => {
          const name = f.path.split("/").pop() ?? f.path;
          void onCreateNote({
            title: `批注 · ${name}`,
            blocks: [
              { kind: "quote", content: `关联本机原件：${f.path}` },
              { kind: "paragraph", content: "" },
            ],
          });
        }}
        onAskSilan={onAskSilan}
        onEditorFocus={onEditorFocus}
        onToast={showToast}
      />
    );
  }

  if (destination === "chat") {
    return <>{fullPageChatElement}</>;
  }

  if (destination === "today") {
    return (
      <Suspense fallback={<div className="h-full w-full bg-surface" />}>
        <LazyTodayView
          activeSpaceId={workspace.activeSpaceId}
          hideRightRail={false}
          initialTab={todayInitialTab}
          commitments={workspace.commitments}
          widgets={workspace.todayWidgets}
          spaces={workspace.spaces}
          notesBySpace={workspace.notesBySpace}
          canvasesBySpace={workspace.canvasesBySpace}
          onCreateCommitment={workspace.createCommitment}
          onToggleCommitment={workspace.toggleCommitment}
          onOpenNoteById={onOpenNoteById}
          onOpenCanvasById={(canvasId) => onOpenCanvasById(canvasId)}
          onToast={showToast}
        />
      </Suspense>
    );
  }

  if (destination === "artifacts") {
    return (
      <Suspense fallback={<div className="h-full w-full bg-surface" />}>
        <LazyArtifactsLibraryView
          spaces={workspace.spaces}
          notesBySpace={workspace.notesBySpace}
          canvasesBySpace={workspace.canvasesBySpace}
          mountsBySpace={workspace.mountsBySpace}
          initialSpaceId={artifactsSpaceId}
          onOpenNote={(spaceId, noteId) => onOpenNoteById(noteId, spaceId)}
          onOpenCanvas={(spaceId, canvasId) => onOpenCanvasById(canvasId, spaceId)}
          onOpenSpace={onSelectSpace}
          onCreateNote={(spaceId) => void onCreateNote({ spaceId })}
          onCreateCanvas={(spaceId) => void onCreateCanvas(spaceId)}
          onTogglePinNote={async (spaceId, noteId, nextPinned) => {
            await onTogglePinNote(spaceId, noteId, nextPinned);
          }}
          onOpenMobileMenu={() => onSetMobileNavOpen(true)}
          onToast={showToast}
        />
      </Suspense>
    );
  }

  if (destination === "bots") {
    return (
      <Suspense fallback={<div className="h-full w-full bg-surface" />}>
        <LazyBotsView
          bots={workspace.bots}
          onBotsRefresh={workspace.refreshBots}
          onSummonBot={onSummonBot}
          onWorkbenchOpenChange={onSetBotWorkbenchOpen}
          onToast={showToast}
        />
      </Suspense>
    );
  }

  if (destination === "shared-spaces") {
    return (
      <Suspense fallback={<div className="h-full w-full bg-surface" />}>
        <LazySharedSpacesPanel
          standalone
          open
          personalSpaces={workspace.spaces}
          activeSpaceId={workspace.activeSpaceId}
          onOpenMobileMenu={() => onSetMobileNavOpen(true)}
          onSharedSpacesChanged={() =>
            void workspace.bootstrapWorkspace(workspace.activeSpaceId ?? undefined)
          }
          onToast={showToast}
        />
      </Suspense>
    );
  }

  if (destination === "knowledge") {
    return (
      <Suspense fallback={<div className="h-full w-full bg-surface" />}>
        <LazyKnowledgeSpaceView
          allNotes={workspace.allNotes}
          spaces={workspace.spaces}
          activeSpaceId={workspace.activeSpaceId}
          initialTab={knowledgeInitialTab}
          onOpenNote={onOpenNoteById}
          onCreateWikiNote={() =>
            void onCreateNote({ title: "未命名 Wiki 词条", tags: ["wiki"] })
          }
          onToast={showToast}
        />
      </Suspense>
    );
  }

  if (workspace.activeSpace) {
    if (isMobileViewport && !mobileSpaceDrilled) {
      return (
        <MobileHomeView
          spaces={workspace.spaces}
          allNotes={workspace.allNotes}
          allCanvases={workspace.allCanvases}
          pendingCount={pendingCount}
          onSelectSpace={(spaceId) => {
            onSelectSpace(spaceId);
            onSetMobileSpaceDrilled(true);
          }}
          onCreateSpace={onCreateSpace}
          onOpenArtifacts={() => {
            onSetArtifactsSpaceId(null);
            onSetDestination("artifacts");
          }}
          onOpenKnowledge={() => onSetDestination("knowledge")}
          onOpenSharedSpaces={() => onSetDestination("shared-spaces")}
          onOpenNote={(n) => void onOpenNote(n)}
          onOpenCanvas={onOpenCanvas}
          onCreateNote={() => void onCreateNote()}
          onCreateCanvas={() => void onCreateCanvas()}
          onOpenSearch={onOpenSearch}
          onOpenSettings={onOpenSettings}
          onOpenPending={() => {
            onSetReturnDest("space");
            onSetDestination("chat");
          }}
        />
      );
    }

    return (
      <SpaceHomeView
        space={workspace.activeSpace}
        contents={workspace.spaceContents}
        activity={workspace.spaceActivity}
        loading={workspace.loadingSpace}
        error={workspace.spaceError}
        labMode={labMode}
        mutationBridge={mutationBridge}
        externalMountOpenTick={externalMountOpenTick}
        externalInviteOpenTick={externalInviteOpenTick}
        onOpenNote={(n) => void onOpenNote(n)}
        onOpenCanvas={onOpenCanvas}
        onOpenSplitWithSilan={onOpenSplitWithSilan}
        onOpenFile={(path) => void onOpenMountedFile(path)}
        onCreateNote={() => void onCreateNote()}
        onCreateCanvas={() => void onCreateCanvas()}
        onRenameSpace={async (spId, nextName) => {
          await workspace.renameSpace(spId, nextName);
        }}
        onNoteImported={workspace.upsertNote}
        onMountFolder={(folderPath) =>
          workspace.activeSpace
            ? workspace.mountFolder(workspace.activeSpace.id, folderPath)
            : Promise.resolve()
        }
        onRefresh={() => {
          if (workspace.activeSpace) void workspace.loadSpaceData(workspace.activeSpace);
        }}
        onSpaceUpgraded={(sharedSpaceId) => {
          void workspace.bootstrapWorkspace(sharedSpaceId ?? workspace.activeSpaceId ?? undefined);
        }}
        onOpenSpaceDetails={onOpenSpaceDetails}
        onToast={showToast}
        onMobileBackHome={() => onSetMobileSpaceDrilled(false)}
        activeDrawer={activeDrawer}
        onOpenDrawer={onOpenGovernanceDrawer}
        onInspectApproval={onInspectApprovalOnSpace}
      />
    );
  }

  if (workspace.startupError) {
    return (
      <div className="h-full overflow-y-auto bg-surface flex items-center justify-center p-6">
        <div className="w-full max-w-[460px] rounded-card border border-hairline bg-surface p-6 space-y-4">
          <ErrorBanner
            title="无法连接工作区"
            message={workspace.startupError}
            onRetry={workspace.retryBootstrap}
            retryLabel="重新连接"
          />
          {hosted.isHosted ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={hosted.switchDevice}>
                切换其他设备
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void hosted.signOutCloud()}>
                退出账号
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <Suspense fallback={<div className="h-full w-full bg-surface" />}>
      <LazyFirstSpaceOnboarding
        onCreateSpace={onCreateSpace}
        modelConfigured={workspace.modelConfigured}
        onModelConnected={() => workspace.refreshModelSummary()}
        onOpenModelSettings={onOpenSettings}
        onToast={showToast}
      />
    </Suspense>
  );
}
