import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import {
  Button, DropdownMenu, ErrorBanner, Icon, Toaster, TooltipProvider, toast,
  type CommandPaletteItem,
} from "@silan/ui/components";
import { SilanDock, type ApprovalGrantDecision, type SilanDockTurn } from "@silan/ui/ai";
import { useHostedConnection } from "./hooks/useHostedConnection.ts";
import { useIsMobileViewport } from "./hooks/useIsMobileViewport.ts";
import { usePaperEditor } from "./hooks/usePaperEditor.ts";
import { useSilanDock } from "./hooks/useSilanDock.ts";
import { useWorkspaceData, type CreateNotePreset } from "./hooks/useWorkspaceData.ts";
import { useWorkspaceRealtime } from "./hooks/useWorkspaceRealtime.ts";
import { buildCommandPaletteItems } from "./lib/command-palette.ts";
import { applyThemeChoice, buildDockContext, loadThemeChoice, normalizeApprovalDiffs } from "./lib/dock-context.ts";
import { useLabMode } from "./lib/lab-mode.ts";
import { silanApi, type GlobalSearchHit } from "./transport/api.ts";
import { AppShellOverlays } from "./views/AppShellOverlays.tsx";
import { AppSidebar, type PrimaryDestination } from "./views/AppSidebar.tsx";
import { AppStudioStage } from "./views/AppStudioStage.tsx";
import type { KnowledgeTab } from "./views/KnowledgeSpaceView.tsx";
import { MobileBottomNav } from "./views/MobileBottomNav.tsx";
import { MobileHomeView } from "./views/MobileHomeView.tsx";
import { RightRailHostProvider } from "./views/RightRailPortal.tsx";
import type { SettingsTab, ThemeChoice } from "./views/SettingsDialogView.tsx";
import type { SpaceDrawerKind } from "./views/SpaceGovernanceDrawers.tsx";
import { SpaceHomeView } from "./views/SpaceHomeView.tsx";
import type { TodayTab } from "./views/TodayView.tsx";

const LazyArtifactsLibraryView = lazy(() =>
  import("./views/ArtifactsLibraryView.tsx").then((m) => ({ default: m.ArtifactsLibraryView })),
);
const LazyBotsView = lazy(() =>
  import("./views/BotsView.tsx").then((m) => ({ default: m.BotsView })),
);
const LazyKnowledgeSpaceView = lazy(() =>
  import("./views/KnowledgeSpaceView.tsx").then((m) => ({ default: m.KnowledgeSpaceView })),
);
const LazySharedSpacesPanel = lazy(() =>
  import("./views/SharedSpacesPanel.tsx").then((m) => ({ default: m.SharedSpacesPanel })),
);
const LazyTodayView = lazy(() =>
  import("./views/TodayView.tsx").then((m) => ({ default: m.TodayView })),
);
const LazyWelcomeView = lazy(() =>
  import("./views/WelcomeView.tsx").then((m) => ({ default: m.WelcomeView })),
);
const LazyFirstSpaceOnboarding = lazy(() =>
  import("./views/WelcomeView.tsx").then((m) => ({ default: m.FirstSpaceOnboarding })),
);

export function App() {
  const isMobileViewport = useIsMobileViewport();
  const [labMode] = useLabMode();
  const [theme, setTheme] = useState<ThemeChoice>(loadThemeChoice);
  const [destination, setDestination] = useState<PrimaryDestination>("space");
  const [returnDest, setReturnDest] = useState<PrimaryDestination>("space");
  const [todayInitialTab, setTodayInitialTab] = useState<TodayTab | undefined>(undefined);
  const [knowledgeInitialTab, setKnowledgeInitialTab] = useState<KnowledgeTab | undefined>(undefined);
  const [artifactsSpaceId, setArtifactsSpaceId] = useState<string | null>(null);
  const [mobileSpaceDrilled, setMobileSpaceDrilled] = useState(false);
  const [botWorkbenchOpen, setBotWorkbenchOpen] = useState(false);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [rightRailHost, setRightRailHost] = useState<HTMLDivElement | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [searchHits, setSearchHits] = useState<GlobalSearchHit[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | undefined>(undefined);
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);
  const [activeDrawer, setActiveDrawer] = useState<SpaceDrawerKind | null>(null);

  const openSettings = useCallback((nextTab?: SettingsTab) => {
    setSettingsTab(nextTab);
    setSettingsOpen(true);
  }, []);
  const toggleDrawer = useCallback((drawer: SpaceDrawerKind) => {
    setActiveDrawer((cur) => (cur === drawer ? null : drawer));
  }, []);
  const showToast = useCallback((msg: string) => { toast(msg); }, []);

  const onHostedConnectedRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const onHostedDisconnectedRef = useRef<() => void>(() => {});
  const hosted = useHostedConnection({
    onConnected: () => onHostedConnectedRef.current(),
    onDisconnected: () => onHostedDisconnectedRef.current(),
    onToast: showToast,
  });

  const workspace = useWorkspaceData({
    onToast: showToast,
    deferAuthProbe: hosted.isHosted && !hosted.activeDevice,
  });
  const editor = usePaperEditor({
    onNoteSaved: workspace.upsertNote,
    onNoteDeleted: workspace.removeNote,
    onToast: showToast,
  });

  onHostedConnectedRef.current = workspace.handleSignedIn;
  onHostedDisconnectedRef.current = () => {
    editor.closeNote();
    setSettingsOpen(false);
    setActiveDrawer(null);
    workspace.lockWorkspace();
  };

  useEffect(() => { applyThemeChoice(theme); }, [theme]);

  useWorkspaceRealtime({
    enabled: !workspace.booting && !workspace.needsAuth && !workspace.startupError,
    endpointKey: hosted.activeEndpointKey,
    activeSpace: workspace.activeSpace,
    activeCanvas: workspace.activeCanvas,
    activeNoteId: editor.note?.id ?? null,
    onLockWorkspace: () => { editor.closeNote(); workspace.lockWorkspace(); },
    onActiveSpaceShredded: () => { editor.closeNote(); workspace.clearActiveItems(); },
    onRefreshWorkspace: workspace.bootstrapWorkspace,
    onRefreshSpace: workspace.loadSpaceData,
    onRefreshActiveNote: editor.refreshActive,
    onActiveNoteDeleted: editor.closeNote,
    onCanvasUpdated: workspace.upsertCanvas,
    onActiveCanvasDeleted: () => workspace.setActiveCanvasId(null),
    onToast: showToast,
  });

  const openNote = useCallback(async (note: NoteDocument) => {
    workspace.clearActiveItems();
    await editor.openNote(note);
  }, [editor, workspace]);

  const openNoteById = useCallback((noteId: string) => {
    const found = workspace.spaceNotes.find((n) => n.id === noteId) ?? workspace.allNotes.find((n) => n.id === noteId);
    if (found) {
      void openNote(found);
    } else if (workspace.activeSpaceId) {
      void silanApi.getNote(workspace.activeSpaceId, noteId).then((res) => void openNote(res.note)).catch(() => showToast("未找到该笔记"));
    }
  }, [openNote, showToast, workspace.activeSpaceId, workspace.allNotes, workspace.spaceNotes]);

  const openCanvas = useCallback((canvas: CanvasDocument) => {
    editor.closeNote();
    workspace.closeMountedFile();
    workspace.setActiveCanvasId(canvas.id);
  }, [editor, workspace]);

  const openCanvasById = useCallback((canvasId: string) => {
    const found = workspace.spaceCanvases.find((c) => c.id === canvasId) ?? workspace.allCanvases.find((c) => c.id === canvasId);
    if (found) openCanvas(found);
  }, [openCanvas, workspace.allCanvases, workspace.spaceCanvases]);

  const openMountedFile = useCallback(async (filePath: string) => {
    editor.closeNote();
    await workspace.openMountedFile(filePath);
  }, [editor, workspace]);

  const clearStudioViews = useCallback(() => {
    editor.closeNote();
    workspace.clearActiveItems();
  }, [editor, workspace]);

  const handleCreateSpace = useCallback(async (name: string) => {
    await workspace.createSpace(name);
    setDestination("space");
    editor.closeNote();
  }, [editor, workspace]);

  const handleSelectSpace = useCallback((spaceId: string) => {
    if (!workspace.selectSpace(spaceId)) return;
    editor.closeNote();
    setDestination("space");
  }, [editor, workspace]);

  const handleCreateNote = useCallback(async (preset?: CreateNotePreset) => {
    const created = await workspace.createNote(preset);
    if (created) await openNote(created);
  }, [openNote, workspace]);

  const handleCreateCanvas = useCallback(async (spaceId?: string) => {
    const created = await workspace.createCanvas(spaceId);
    if (created) openCanvas(created);
  }, [openCanvas, workspace]);

  const handleTogglePinNote = useCallback(
    async (spaceId: string, noteId: string, nextPinned?: boolean) => {
      const updated = await workspace.togglePinNote(spaceId, noteId, nextPinned);
      if (updated && editor.note?.id === updated.id) {
        await editor.refreshActive([updated.id]);
      }
      return updated;
    },
    [editor, workspace],
  );

  const handleForgetSpace = useCallback(async (spaceId: string) => {
    editor.closeNote();
    await workspace.forgetSpace(spaceId);
  }, [editor, workspace]);

  const handleLogout = useCallback(async () => {
    editor.closeNote();
    setSettingsOpen(false);
    setActiveDrawer(null);
    await workspace.handleLogout();
  }, [editor, workspace]);

  const handleSpaceLifecycleUpdated = useCallback((updated: Space) => {
    if (updated.lifecycleState === "archived") {
      clearStudioViews();
      setActiveDrawer(null);
      void workspace.bootstrapWorkspace();
    } else {
      void workspace.bootstrapWorkspace(updated.id);
    }
  }, [clearStudioViews, workspace]);

  const handleSpaceRecipeImported = useCallback((imported: Space) => {
    clearStudioViews();
    setDestination("space");
    void workspace.bootstrapWorkspace(imported.id);
  }, [clearStudioViews, workspace]);

  const dockContext = useMemo(
    () => buildDockContext({
      activeNote: editor.note, activeNoteTitle: editor.title,
      activeCanvasId: workspace.activeCanvasId, activeCanvas: workspace.activeCanvas,
      activeFilePath: workspace.activeFilePath, fileView: workspace.fileView,
      activeSpace: workspace.activeSpace, destination,
    }),
    [destination, editor.note, editor.title, workspace.activeCanvas, workspace.activeCanvasId, workspace.activeFilePath, workspace.activeSpace, workspace.fileView],
  );

  const handleArtifactsChanged = useCallback(async (modifiedNoteIds: readonly string[]) => {
    if (workspace.activeSpace) await workspace.loadSpaceData(workspace.activeSpace);
    await editor.refreshActive(modifiedNoteIds);
  }, [editor, workspace]);

  const dock = useSilanDock({
    activeSpaceId: workspace.activeSpaceId,
    contextLabel: dockContext.label ?? null,
    contextPromptPrefix: dockContext.prefix,
    resolveModelLabel: workspace.resolveModelLabel,
    onArtifactsChanged: handleArtifactsChanged,
    onToast: showToast,
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        dock.setMode(dock.mode === "pill" ? "sheet" : "pill");
      } else if ((e.metaKey || e.ctrlKey) && e.key === "\\") {
        e.preventDefault();
        setSidebarCollapsed((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dock]);

  const handlePaletteQueryChange = useCallback((q: string) => {
    setPaletteQuery(q);
    if (!q.trim()) {
      setSearchHits([]);
      return;
    }
    void silanApi
      .globalSearch(q, { allowCrossSpace: true, discloseCrossSpace: true })
      .then(setSearchHits)
      .catch(() => setSearchHits([]));
  }, []);

  const paletteItems = useMemo<CommandPaletteItem[]>(
    () =>
      buildCommandPaletteItems({
        activeSpace: workspace.activeSpace,
        spaces: workspace.spaces,
        allNotes: workspace.allNotes,
        allCanvases: workspace.allCanvases,
        searchHits,
        query: paletteQuery,
        labMode,
        onSelectSpace: handleSelectSpace,
        onCreateNote: () => void handleCreateNote(),
        onCreateCanvas: () => void handleCreateCanvas(),
        onOpenQuickCapture: () => setQuickCaptureOpen(true),
        onOpenArtifacts: () => { clearStudioViews(); setArtifactsSpaceId(null); setDestination("artifacts"); },
        onSummonSilan: () => dock.setMode("sheet"),
        onOpenConversationHistory: () => setActiveDrawer("history"),
        onOpenSpaceCognition: () => setActiveDrawer("cognition"),
        onOpenSpaceAuthority: () => setActiveDrawer("authority"),
        onOpenSpaceAutomation: () => setActiveDrawer("automation"),
        onOpenConnectorsMcp: () => openSettings("connectors"),
        onOpenSharedSpaces: () => { clearStudioViews(); setDestination("shared-spaces"); },
        onOpenSettings: () => openSettings("models"),
        onOpenNote: (n) => void openNote(n),
        onOpenNoteById: openNoteById,
        onOpenCanvas: openCanvas,
        onOpenToday: () => { clearStudioViews(); setTodayInitialTab("calendar"); setDestination("today"); },
        onOpenCommitment: () => { clearStudioViews(); setTodayInitialTab("followups"); setDestination("today"); },
        onOpenMemory: () => { clearStudioViews(); setKnowledgeInitialTab("memory"); setDestination("knowledge"); },
        onOpenDeliberation: (hit) => {
          clearStudioViews();
          if (hit.spaceId && workspace.spaces.some((s) => s.id === hit.spaceId)) {
            handleSelectSpace(hit.spaceId);
            showToast(`已定位决策推演「${hit.title}」所在空间`);
          } else {
            setKnowledgeInitialTab("memory");
            setDestination("knowledge");
          }
        },
        onOpenKnowledge: () => { clearStudioViews(); setKnowledgeInitialTab("wiki"); setDestination("knowledge"); },
      }),
    [clearStudioViews, dock, handleCreateCanvas, handleCreateNote, handleSelectSpace, labMode, openCanvas, openNote, openNoteById, openSettings, paletteQuery, searchHits, showToast, workspace.activeSpace, workspace.allCanvases, workspace.allNotes, workspace.spaces],
  );

  const normalizedDockTurns = useMemo<SilanDockTurn[]>(
    () =>
      dock.turns.map((turn) =>
        turn.approval
          ? { ...turn, approval: normalizeApprovalDiffs(turn.approval) ?? undefined }
          : turn,
      ),
    [dock.turns],
  );

  const normalizedActiveApproval = useMemo(
    () => normalizeApprovalDiffs(dock.activeApproval),
    [dock.activeApproval],
  );

  if (workspace.booting) {
    return (
      <TooltipProvider>
        <Toaster position="top-right" />
        <div className="h-full w-full bg-studio flex items-center justify-center text-sm text-ink-muted">
          正在载入工作区…
        </div>
      </TooltipProvider>
    );
  }

  if (workspace.needsAuth) {
    return (
      <TooltipProvider>
        <Toaster position="top-right" />
        <Suspense fallback={<div className="h-full w-full bg-studio" />}>
          <LazyWelcomeView
            onSignedIn={workspace.handleSignedIn}
            hosted={hosted.isHosted ? hosted : undefined}
          />
        </Suspense>
      </TooltipProvider>
    );
  }

  const pendingCount =
    (workspace.spaceActivity?.pendingApprovals.length ?? 0) + (dock.activeApproval ? 1 : 0);

  const handleCopySilanMessage = (content: string) => {
    void navigator.clipboard?.writeText(content);
    showToast("已复制回复内容");
  };

  const isStudioMode = Boolean(editor.note || workspace.activeCanvasId || workspace.activeFilePath);
  const showTabletHistoryButton =
    Boolean(workspace.activeSpaceId) && destination !== "space" && destination !== "chat";

  const sharedDockProps = {
    onModeChange: dock.setMode,
    status: dock.status,
    statusSummary: dock.statusSummary,
    contextLabel: dockContext.label,
    contextAttached: dock.contextAttached,
    onToggleContext: dock.toggleContext,
    draft: dock.draft,
    onDraftChange: dock.setDraft,
    modelLabel: workspace.modelLabel,
    thinkingEffort: dock.thinkingEffort,
    onThinkingEffortChange: dock.setThinkingEffort,
    turns: normalizedDockTurns,
    tasks: dock.tasks,
    activeApproval: normalizedActiveApproval,
    latestReceipt: dock.latestReceipt,
    busyAction: dock.busyAction,
    onSubmit: (p: string) => void dock.submitPrompt(p),
    onSteer: (instruction: string) => void dock.steer(instruction),
    onStop: dock.stop,
    onDecideApproval: (id: string, approve: boolean, note?: string) =>
      void dock.decideApproval(id, approve, note),
    onApproveWithGrant: (id: string, reason?: string, grantDecision?: ApprovalGrantDecision) =>
      void dock.approveWithGrant(id, reason, grantDecision),
    onApproveAndContinue: (id: string, note?: string) =>
      void dock.decideApproval(id, true, { reason: note, continueRun: true }),
    onUndoReceipt: (id: string) => void dock.undoReceipt(id),
    onOpenArtifact: (id: string) => openNoteById(id),
    onClearConversation: dock.clearConversation,
    onCopyMessage: handleCopySilanMessage,
  };

  const chatPageHeaderExtra = (
    <>
      {/* Mobile (< sm): Compact single-row icon controls so tabs never wrap on 390px */}
      <div className="flex sm:hidden items-center gap-1">
        {workspace.activeSpace ? (
          <Button
            variant={activeDrawer === "history" ? "secondary" : "ghost"}
            size="icon"
            aria-label="对话历史"
            title="对话历史"
            onClick={() => toggleDrawer("history")}
          >
            <Icon name="clock" size="sm" />
          </Button>
        ) : null}
        {workspace.spaces.length > 1 ? (
          <DropdownMenu
            align="end"
            trigger={
              <Button variant="ghost" size="icon" aria-label="更多对话操作" title="更多操作">
                <Icon name="more" size="sm" />
              </Button>
            }
            items={[
              {
                id: "quick-capture",
                label: "快速录入",
                icon: "sparkles",
                onSelect: () => setQuickCaptureOpen(true),
              },
              ...workspace.spaces.map((sp) => ({
                id: `space:${sp.id}`,
                label: `切换空间：${sp.name}`,
                icon: sp.id === workspace.activeSpaceId ? ("folderOpen" as const) : ("folder" as const),
                onSelect: () => { workspace.selectSpace(sp.id); },
              })),
            ]}
          />
        ) : (
          <Button
            variant="ghost"
            size="icon"
            aria-label="快速录入"
            title="快速录入"
            onClick={() => setQuickCaptureOpen(true)}
          >
            <Icon name="sparkles" size="sm" />
          </Button>
        )}
      </div>

      {/* Tablet & Desktop (sm+): Full labeled controls */}
      <div className="hidden sm:flex items-center gap-1">
        {workspace.spaces.length > 1 ? (
          <DropdownMenu
            align="end"
            trigger={
              <Button variant="ghost" size="xs" className="whitespace-nowrap">
                <Icon name="folder" size="sm" />
                <span>切换空间</span>
                <Icon name="chevronDown" size="sm" />
              </Button>
            }
            items={workspace.spaces.map((sp) => ({
              id: sp.id,
              label: sp.name,
              icon: sp.id === workspace.activeSpaceId ? ("folderOpen" as const) : ("folder" as const),
              onSelect: () => { workspace.selectSpace(sp.id); },
            }))}
          />
        ) : null}
        <Button variant="ghost" size="xs" onClick={() => setQuickCaptureOpen(true)} className="whitespace-nowrap">
          <Icon name="sparkles" size="sm" />
          <span>快速录入</span>
        </Button>
        {workspace.activeSpace ? (
          <Button
            variant={activeDrawer === "history" ? "secondary" : "ghost"}
            size="xs"
            onClick={() => toggleDrawer("history")}
            className="whitespace-nowrap"
          >
            <Icon name="clock" size="sm" />
            <span>对话历史</span>
          </Button>
        ) : null}
      </div>
    </>
  );

  const silanDockElement = (
    <SilanDock {...sharedDockProps} mode={dock.mode} hideMobileBar={!isStudioMode} />
  );

  const suppressBottomDock =
    dock.mode === "docked" ||
    (!isStudioMode && (destination === "chat" || (destination === "bots" && botWorkbenchOpen)));

  return (
    <TooltipProvider>
      <Toaster position="top-right" />
      <RightRailHostProvider value={rightRailHost}>
        <div className="h-full w-full flex overflow-hidden text-ink bg-surface md:bg-studio">
          {/* Column 1: Unified Left Sidebar */}
          <AppSidebar
            spaces={workspace.spaces}
            archivedSpaces={workspace.archivedSpaces}
            activeSpace={workspace.activeSpace}
            destination={destination}
            allNotes={workspace.allNotes}
            allCanvases={workspace.allCanvases}
            activeNoteId={editor.note?.id ?? null}
            activeCanvasId={workspace.activeCanvasId}
            botCount={workspace.bots.length}
            pendingCount={pendingCount}
            silanStatus={dock.status}
            modelLabel={workspace.modelLabel}
            modelConfigured={workspace.modelConfigured}
            theme={theme}
            collapsedDesktop={sidebarCollapsed}
            mobileOpen={mobileNavOpen}
            onMobileOpenChange={setMobileNavOpen}
            onToggleDesktopCollapse={() => setSidebarCollapsed((v) => !v)}
            onToggleTheme={() => setTheme((cur) => (cur === "dark" ? "light" : "dark"))}
            onSelectDestination={(dest) => {
              if (dest !== "chat") setReturnDest(dest);
              if (dest === "artifacts") setArtifactsSpaceId(null);
              setDestination(dest);
              clearStudioViews();
            }}
            onSelectSpace={handleSelectSpace}
            onCreateSpace={handleCreateSpace}
            onWakeSpace={workspace.wakeArchivedSpace}
            onCreateNote={(spaceId) => void handleCreateNote(spaceId ? { spaceId } : undefined)}
            onOpenNote={openNoteById}
            onOpenCanvas={openCanvasById}
            onViewAllSpaceArtifacts={(spaceId) => {
              setArtifactsSpaceId(spaceId);
              setDestination("artifacts");
              clearStudioViews();
            }}
            onOpenSearch={() => setPaletteOpen(true)}
            onOpenSettings={() => openSettings("models")}
            connectedDeviceLabel={hosted.activeDevice?.label ?? null}
            onSwitchDevice={hosted.isHosted ? hosted.switchDevice : undefined}
          />

          {/* Main Work Column */}
          <div className="flex-1 min-w-0 h-full flex flex-col relative overflow-hidden">
            {/* Tablet-Only (768..1023px) Quiet Drawer Bar */}
            {!isStudioMode ? (
              <header className="hidden md:flex lg:hidden h-12 px-3 bg-studio items-center justify-between shrink-0">
                <button
                  type="button"
                  aria-label="打开导航"
                  onClick={() => setMobileNavOpen(true)}
                  className="size-8 rounded-sm text-ink-secondary hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Icon name="menu" size="md" />
                </button>
                <div className="flex items-center gap-1 shrink-0">
                  {showTabletHistoryButton ? (
                    <button
                      type="button"
                      aria-label="对话历史"
                      onClick={() => toggleDrawer("history")}
                      className="size-8 rounded-sm text-ink-secondary hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
                    >
                      <Icon name="clock" size="md" />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    aria-label="搜索"
                    onClick={() => setPaletteOpen(true)}
                    className="size-8 rounded-sm text-ink-secondary hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <Icon name="search" size="md" />
                  </button>
                  <button
                    type="button"
                    aria-label="设置"
                    onClick={() => openSettings("models")}
                    className="size-8 rounded-sm text-ink-secondary hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <Icon name="settings" size="md" />
                  </button>
                </div>
              </header>
            ) : null}

            {workspace.startupError && workspace.spaces.length > 0 ? (
              <div className="px-4 pt-3 shrink-0">
                <ErrorBanner
                  title="无法连接工作区"
                  message={workspace.startupError}
                  onRetry={() => void workspace.bootstrapWorkspace(workspace.activeSpaceId ?? undefined)}
                  onDismiss={() => workspace.setStartupError(null)}
                />
              </div>
            ) : null}

            <main className="flex-1 min-h-0 overflow-hidden relative">
              {isStudioMode ? (
                <AppStudioStage
                  spaces={workspace.spaces}
                  activeSpaceName={workspace.activeSpace?.name}
                  spaceNotes={workspace.spaceNotes}
                  hideRightRail={dock.mode === "docked" || activeDrawer !== null}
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
                          onBack: editor.closeNote,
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
                            void handleTogglePinNote(target.spaceId, target.id)
                              .then((updated) => {
                                if (updated) {
                                  showToast(updated.tags?.includes("pinned") ? "已置顶该笔记" : "已取消置顶");
                                }
                              })
                              .catch((err) => showToast(err instanceof Error ? err.message : "更新置顶状态失败"));
                          },
                        }
                      : null
                  }
                  activeCanvas={workspace.activeCanvasId ? workspace.activeCanvas : null}
                  activeFilePath={workspace.activeFilePath}
                  fileView={workspace.fileView}
                  fileLoading={workspace.fileLoading}
                  fileError={workspace.fileError}
                  onOpenNoteById={openNoteById}
                  onOpenCanvasById={openCanvasById}
                  onCanvasUpdated={workspace.upsertCanvas}
                  onCanvasDeleted={workspace.removeCanvas}
                  onCloseCanvas={() => workspace.setActiveCanvasId(null)}
                  onCloseFile={workspace.closeMountedFile}
                  onRetryFile={() => {
                    if (workspace.activeFilePath) void openMountedFile(workspace.activeFilePath);
                  }}
                  onCreateAnnotationNote={(f) => {
                    const name = f.path.split("/").pop() ?? f.path;
                    void handleCreateNote({
                      title: `批注 · ${name}`,
                      blocks: [
                        { kind: "quote", content: `关联本机原件：${f.path}` },
                        { kind: "paragraph", content: "" },
                      ],
                    });
                  }}
                  onAskSilan={dock.askAboutSelection}
                  onEditorFocus={() => {
                    if (dock.mode === "sheet" && dock.status === "idle") dock.setMode("pill");
                  }}
                  onToast={showToast}
                />
              ) : destination === "chat" ? (
                <SilanDock
                  {...sharedDockProps}
                  mode="page"
                  pageHeaderSpaceLabel={workspace.activeSpace?.name}
                  pageHeaderExtra={chatPageHeaderExtra}
                  onMobileBack={() => setDestination(returnDest)}
                />
              ) : destination === "today" ? (
                <Suspense fallback={<div className="h-full w-full bg-studio" />}>
                  <LazyTodayView
                    activeSpaceId={workspace.activeSpaceId}
                    hideRightRail={dock.mode === "docked" || activeDrawer !== null}
                    initialTab={todayInitialTab}
                    commitments={workspace.commitments}
                    widgets={workspace.todayWidgets}
                    spaces={workspace.spaces}
                    notesBySpace={workspace.notesBySpace}
                    canvasesBySpace={workspace.canvasesBySpace}
                    onCreateCommitment={workspace.createCommitment}
                    onToggleCommitment={workspace.toggleCommitment}
                    onOpenNoteById={openNoteById}
                    onOpenCanvasById={(canvasId) => openCanvasById(canvasId)}
                    onToast={showToast}
                  />
                </Suspense>
              ) : destination === "artifacts" ? (
                <Suspense fallback={<div className="h-full w-full bg-studio" />}>
                  <LazyArtifactsLibraryView
                    spaces={workspace.spaces}
                    notesBySpace={workspace.notesBySpace}
                    canvasesBySpace={workspace.canvasesBySpace}
                    mountsBySpace={workspace.mountsBySpace}
                    initialSpaceId={artifactsSpaceId}
                    onOpenNote={(_spaceId, noteId) => openNoteById(noteId)}
                    onOpenCanvas={(_spaceId, canvasId) => openCanvasById(canvasId)}
                    onOpenSpace={handleSelectSpace}
                    onCreateNote={(spaceId) => void handleCreateNote({ spaceId })}
                    onCreateCanvas={(spaceId) => void handleCreateCanvas(spaceId)}
                    onTogglePinNote={async (spaceId, noteId, nextPinned) => {
                      await handleTogglePinNote(spaceId, noteId, nextPinned);
                    }}
                    onOpenMobileMenu={() => setMobileNavOpen(true)}
                    onToast={showToast}
                  />
                </Suspense>
              ) : destination === "bots" ? (
                <Suspense fallback={<div className="h-full w-full bg-studio" />}>
                  <LazyBotsView
                    bots={workspace.bots}
                    onBotsRefresh={workspace.refreshBots}
                    onSummonBot={(bot) => { dock.askAboutSelection(`@${bot.handle} `); }}
                    onWorkbenchOpenChange={setBotWorkbenchOpen}
                    onToast={showToast}
                  />
                </Suspense>
              ) : destination === "shared-spaces" ? (
                <Suspense fallback={<div className="h-full w-full bg-studio" />}>
                  <LazySharedSpacesPanel
                    standalone
                    open
                    personalSpaces={workspace.spaces}
                    activeSpaceId={workspace.activeSpaceId}
                    onOpenMobileMenu={() => setMobileNavOpen(true)}
                    onSharedSpacesChanged={() => void workspace.bootstrapWorkspace(workspace.activeSpaceId ?? undefined)}
                    onToast={showToast}
                  />
                </Suspense>
              ) : destination === "knowledge" ? (
                <Suspense fallback={<div className="h-full w-full bg-studio" />}>
                  <LazyKnowledgeSpaceView
                    allNotes={workspace.allNotes}
                    spaces={workspace.spaces}
                    activeSpaceId={workspace.activeSpaceId}
                    initialTab={knowledgeInitialTab}
                    onOpenNote={openNoteById}
                    onCreateWikiNote={() =>
                      void handleCreateNote({ title: "未命名 Wiki 词条", tags: ["wiki"] })
                    }
                    onToast={showToast}
                  />
                </Suspense>
              ) : workspace.activeSpace ? (
                isMobileViewport && !mobileSpaceDrilled ? (
                  <MobileHomeView
                    spaces={workspace.spaces}
                    allNotes={workspace.allNotes}
                    allCanvases={workspace.allCanvases}
                    pendingCount={pendingCount}
                    onSelectSpace={(spaceId) => {
                      handleSelectSpace(spaceId);
                      setMobileSpaceDrilled(true);
                    }}
                    onCreateSpace={handleCreateSpace}
                    onOpenArtifacts={() => {
                      setArtifactsSpaceId(null);
                      setDestination("artifacts");
                    }}
                    onOpenKnowledge={() => setDestination("knowledge")}
                    onOpenSharedSpaces={() => setDestination("shared-spaces")}
                    onOpenNote={(n) => void openNote(n)}
                    onOpenCanvas={openCanvas}
                    onCreateNote={() => void handleCreateNote()}
                    onCreateCanvas={() => void handleCreateCanvas()}
                    onOpenSearch={() => setPaletteOpen(true)}
                    onOpenSettings={() => openSettings("models")}
                    onOpenPending={() => {
                      setReturnDest("space");
                      setDestination("chat");
                    }}
                  />
                ) : (
                  <SpaceHomeView
                    space={workspace.activeSpace}
                    contents={workspace.spaceContents}
                    activity={workspace.spaceActivity}
                    loading={workspace.loadingSpace}
                    error={workspace.spaceError}
                    labMode={labMode}
                    onOpenNote={(n) => void openNote(n)}
                    onOpenCanvas={openCanvas}
                    onOpenFile={(path) => void openMountedFile(path)}
                    onCreateNote={() => void handleCreateNote()}
                    onCreateCanvas={() => void handleCreateCanvas()}
                    onOpenQuickCapture={() => setQuickCaptureOpen(true)}
                    onMountFolder={(folderPath) => {
                      if (workspace.activeSpace) {
                        return workspace.mountFolder(workspace.activeSpace.id, folderPath);
                      }
                      return Promise.resolve();
                    }}
                    onRefresh={() => {
                      if (workspace.activeSpace) void workspace.loadSpaceData(workspace.activeSpace);
                    }}
                    onMobileBackHome={() => setMobileSpaceDrilled(false)}
                    activeDrawer={activeDrawer}
                    onOpenDrawer={toggleDrawer}
                    onInspectApproval={() => {
                      if (isMobileViewport) {
                        setReturnDest("space");
                        setDestination("chat");
                      } else {
                        dock.setMode("sheet");
                      }
                    }}
                  />
                )
              ) : workspace.startupError ? (
                <div className="h-full overflow-y-auto bg-surface md:bg-studio flex items-center justify-center p-6">
                  <div className="w-full max-w-[460px] rounded-card bg-surface p-6 space-y-4 md:shadow-[var(--shadow-paper)]">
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
              ) : (
                <Suspense fallback={<div className="h-full w-full bg-studio" />}>
                  <LazyFirstSpaceOnboarding onCreateSpace={handleCreateSpace} />
                </Suspense>
              )}
            </main>

            {!isStudioMode && destination !== "chat" ? (
              <MobileBottomNav
                destination={destination}
                activeSpaceName={workspace.activeSpace?.name}
                pendingCount={pendingCount}
                silanStatus={dock.status}
                onSelectDestination={(dest) => {
                  if (dest !== "chat") setReturnDest(dest);
                  if (dest === "space") setMobileSpaceDrilled(false);
                  if (dest === "artifacts") setArtifactsSpaceId(null);
                  setDestination(dest);
                  clearStudioViews();
                }}
                onOpenSpacesDrawer={() => setMobileSpaceDrilled(false)}
                onOpenSilan={() => {
                  setReturnDest(destination);
                  setDestination("chat");
                  clearStudioViews();
                }}
              />
            ) : null}
            {!suppressBottomDock ? silanDockElement : null}
          </div>

          {/* Column 3: Desktop Detached Floating Right Companion Slot */}
          {dock.mode === "docked" ? (
            silanDockElement
          ) : (
            <div ref={setRightRailHost} className="hidden lg:flex shrink-0 h-full" />
          )}

          <AppShellOverlays
            activeSpace={workspace.activeSpace}
            activeSpaceId={workspace.activeSpaceId}
            spaces={workspace.spaces}
            labMode={labMode}
            activeDrawer={activeDrawer}
            onCloseDrawer={() => setActiveDrawer(null)}
            activeConversationId={dock.activeConversationId ?? null}
            onSelectConversation={(convId) => {
              void dock.selectConversation(convId);
              setActiveDrawer(null);
              if (destination !== "chat" && dock.mode === "pill") dock.setMode("sheet");
            }}
            onStartNewConversation={() => {
              dock.startNewConversation();
              setActiveDrawer(null);
              if (destination !== "chat" && dock.mode === "pill") dock.setMode("sheet");
            }}
            onDeletedConversation={(convId) => {
              if (dock.activeConversationId === convId) dock.startNewConversation();
              void dock.refreshConversations();
            }}
            onResumeRecovery={({ conversationId }) => {
              void dock.selectConversation(conversationId);
              setActiveDrawer(null);
              if (destination !== "chat") dock.setMode("sheet");
            }}
            onOpenNoteId={openNoteById}
            onApplyDelegationPrompt={(prompt) => dock.askAboutSelection(prompt)}
            onSpaceUpdated={handleSpaceLifecycleUpdated}
            onSpaceImported={handleSpaceRecipeImported}
            quickCaptureOpen={quickCaptureOpen}
            onQuickCaptureOpenChange={setQuickCaptureOpen}
            onSendCaptureToSilan={(text, spaceId) => {
              if (spaceId && spaceId !== workspace.activeSpaceId) handleSelectSpace(spaceId);
              setQuickCaptureOpen(false);
              dock.askAboutSelection(text);
            }}
            onCaptureComplete={(spaceId) => {
              const target = workspace.spaces.find((s) => s.id === spaceId);
              if (target) void workspace.loadSpaceData(target);
            }}
            paletteOpen={paletteOpen}
            onPaletteOpenChange={setPaletteOpen}
            paletteItems={paletteItems}
            onPaletteQueryChange={handlePaletteQueryChange}
            settingsOpen={settingsOpen}
            onSettingsOpenChange={setSettingsOpen}
            settingsTab={settingsTab}
            theme={theme}
            onThemeChange={setTheme}
            onMountFolder={workspace.mountFolder}
            onForgetSpace={handleForgetSpace}
            onSettingsSaved={() => void workspace.refreshModelSummary()}
            onSpacesChanged={() => void workspace.bootstrapWorkspace(workspace.activeSpaceId ?? undefined)}
            onLogout={workspace.sessionAuthenticated ? handleLogout : undefined}
            connectedDeviceLabel={hosted.activeDevice?.label ?? null}
            onSwitchDevice={hosted.isHosted ? hosted.switchDevice : undefined}
            onSignOutCloud={hosted.isHosted ? hosted.signOutCloud : undefined}
            onToast={showToast}
          />
        </div>
      </RightRailHostProvider>
    </TooltipProvider>
  );
}
