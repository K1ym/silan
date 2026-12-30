import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import {
  Button, CommandPalette, ErrorBanner, Icon, Toaster, TooltipProvider, toast,
  type CommandPaletteItem,
} from "@silan/ui/components";
import { SilanDock, type SilanDockTurn } from "@silan/ui/ai";
import { usePaperEditor } from "./hooks/usePaperEditor.ts";
import { useSilanDock } from "./hooks/useSilanDock.ts";
import { useWorkspaceData, type CreateNotePreset } from "./hooks/useWorkspaceData.ts";
import { useWorkspaceRealtime } from "./hooks/useWorkspaceRealtime.ts";
import { buildCommandPaletteItems } from "./lib/command-palette.ts";
import { applyThemeChoice, buildDockContext, loadThemeChoice, normalizeApprovalDiffs } from "./lib/dock-context.ts";
import { silanApi, type GlobalSearchHit } from "./transport/api.ts";
import { AppSidebar, type PrimaryDestination } from "./views/AppSidebar.tsx";
import { BotsView } from "./views/BotsView.tsx";
import { FilePreviewView } from "./views/FilePreviewView.tsx";
import { KnowledgeSpaceView, type KnowledgeTab } from "./views/KnowledgeSpaceView.tsx";
import { MobileBottomNav } from "./views/MobileBottomNav.tsx";
import { MobileHomeView } from "./views/MobileHomeView.tsx";
import { RightRailHostProvider } from "./views/RightRailPortal.tsx";
import { SettingsDialogView, type SettingsTab, type ThemeChoice } from "./views/SettingsDialogView.tsx";
import { SpaceGovernanceDrawers, type SpaceDrawerKind } from "./views/SpaceGovernanceDrawers.tsx";
import { SpaceHomeView } from "./views/SpaceHomeView.tsx";
import { TodayView, type TodayTab } from "./views/TodayView.tsx";
import { FirstSpaceOnboarding, WelcomeView } from "./views/WelcomeView.tsx";

const LazyPaperStudioView = lazy(() => import("./views/PaperStudioView.tsx").then((m) => ({ default: m.PaperStudioView })));
const LazyCanvasWorkspaceView = lazy(() => import("./views/CanvasWorkspaceView.tsx").then((m) => ({ default: m.CanvasWorkspaceView })));

function StageLoadingFallback({ label }: { readonly label: string }) {
  return <div className="h-full flex items-center justify-center text-sm text-ink-muted">{label}</div>;
}

export function App() {
  const [theme, setTheme] = useState<ThemeChoice>(loadThemeChoice);
  const [destination, setDestination] = useState<PrimaryDestination>("space");
  const [returnDest, setReturnDest] = useState<PrimaryDestination>("space");
  const [todayInitialTab, setTodayInitialTab] = useState<TodayTab | undefined>(undefined);
  const [knowledgeInitialTab, setKnowledgeInitialTab] = useState<KnowledgeTab | undefined>(undefined);
  const [mobileSpaceDrilled, setMobileSpaceDrilled] = useState(false);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [rightRailHost, setRightRailHost] = useState<HTMLDivElement | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [searchHits, setSearchHits] = useState<GlobalSearchHit[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | undefined>(undefined);
  const [activeDrawer, setActiveDrawer] = useState<SpaceDrawerKind | null>(null);

  const openSettings = useCallback((nextTab?: SettingsTab) => {
    setSettingsTab(nextTab);
    setSettingsOpen(true);
  }, []);
  const toggleDrawer = useCallback((drawer: SpaceDrawerKind) => {
    setActiveDrawer((cur) => (cur === drawer ? null : drawer));
  }, []);
  const showToast = useCallback((msg: string) => { toast(msg); }, []);

  const workspace = useWorkspaceData({ onToast: showToast });
  const editor = usePaperEditor({
    onNoteSaved: workspace.upsertNote,
    onNoteDeleted: workspace.removeNote,
    onToast: showToast,
  });

  useEffect(() => { applyThemeChoice(theme); }, [theme]);

  useWorkspaceRealtime({
    enabled: !workspace.booting && !workspace.needsAuth && !workspace.startupError,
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

  const handleCreateCanvas = useCallback(async () => {
    const created = await workspace.createCanvas();
    if (created) openCanvas(created);
  }, [openCanvas, workspace]);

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
        onCreateNote: () => void handleCreateNote(),
        onCreateCanvas: () => void handleCreateCanvas(),
        onSummonSilan: () => dock.setMode("sheet"),
        onOpenConversationHistory: () => setActiveDrawer("history"),
        onOpenSpaceCognition: () => setActiveDrawer("cognition"),
        onOpenSpaceAuthority: () => setActiveDrawer("authority"),
        onOpenSpaceAutomation: () => setActiveDrawer("automation"),
        onOpenConnectorsMcp: () => openSettings("connectors"),
        onOpenSharedSpaces: () => openSettings("shared"),
        onOpenSettings: () => openSettings("model"),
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
    [clearStudioViews, dock, handleCreateCanvas, handleCreateNote, handleSelectSpace, openCanvas, openNote, openNoteById, openSettings, searchHits, showToast, workspace.activeSpace, workspace.allCanvases, workspace.allNotes, workspace.spaces],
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
        <WelcomeView onSignedIn={workspace.handleSignedIn} />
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
    onApproveAndContinue: (id: string, note?: string) =>
      void dock.decideApproval(id, true, { reason: note, continueRun: true }),
    onUndoReceipt: (id: string) => void dock.undoReceipt(id),
    onOpenArtifact: (id: string) => openNoteById(id),
    onClearConversation: dock.clearConversation,
    onCopyMessage: handleCopySilanMessage,
  };

  const silanDockElement = (
    <SilanDock {...sharedDockProps} mode={dock.mode} hideMobileBar={!isStudioMode} />
  );

  return (
    <TooltipProvider>
      <Toaster position="top-right" />
      <RightRailHostProvider value={rightRailHost}>
        <div className="h-full w-full flex overflow-hidden text-ink bg-surface md:bg-studio">
          {/* Column 1: Unified 3-Axis Left Sidebar — Consistent Across ALL Pages (Never Jumps!) */}
          <AppSidebar
            spaces={workspace.spaces}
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
            theme={theme}
            collapsedDesktop={sidebarCollapsed}
            mobileOpen={mobileNavOpen}
            onMobileOpenChange={setMobileNavOpen}
            onToggleDesktopCollapse={() => setSidebarCollapsed((v) => !v)}
            onToggleTheme={() => setTheme((cur) => (cur === "dark" ? "light" : "dark"))}
            onSelectDestination={(dest) => {
              if (dest !== "chat") setReturnDest(dest);
              setDestination(dest);
              clearStudioViews();
            }}
            onSelectSpace={handleSelectSpace}
            onCreateSpace={handleCreateSpace}
            onCreateNote={(spaceId) => void handleCreateNote(spaceId ? { spaceId } : undefined)}
            onOpenNote={openNoteById}
            onOpenCanvas={openCanvasById}
            onOpenSearch={() => setPaletteOpen(true)}
            onOpenSettings={() => openSettings("model")}
          />

          {/* Main Work Column: Title-Free Mobile Bar + Center Work Stage + Non-Floating Mobile Silan Footer */}
          <div className="flex-1 min-w-0 h-full flex flex-col relative overflow-hidden">
            {/* Tablet-Only (768..1023px) Quiet Drawer Bar — Mobile (< 768px) Uses Muse Bottom Switcher with ZERO Top Bar! */}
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
                  {workspace.activeSpaceId ? (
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
                    onClick={() => openSettings("model")}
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
              {editor.note ? (
                <Suspense fallback={<StageLoadingFallback label="正在加载动态笔记…" />}>
                  <LazyPaperStudioView
                    note={editor.note}
                    spaceName={workspace.spaces.find((s) => s.id === editor.note?.spaceId)?.name}
                    spaces={workspace.spaces}
                    title={editor.title}
                    blocks={editor.blocks}
                    coverId={editor.coverId}
                    saveState={editor.saveState}
                    error={editor.error}
                    conflict={editor.conflict}
                    hideRightRail={dock.mode === "docked" || activeDrawer !== null}
                    onBack={editor.closeNote}
                    onTitleChange={editor.updateTitle}
                    onChangeBlock={editor.updateBlock}
                    onAddBlock={editor.addBlock}
                    onDeleteBlock={editor.deleteBlock}
                    onSaveNow={() => void editor.saveNow()}
                    onChangeCover={(coverId) => editor.note && editor.setCover(editor.note.id, coverId)}
                    onResolveConflict={(mode) => void editor.resolveConflict(mode)}
                    onReloadNote={(updated) => {
                      if (updated) workspace.upsertNote(updated);
                      void editor.refreshActive(updated ? [updated.id] : []);
                    }}
                    onOpenNoteId={openNoteById}
                    onInsertTextToNote={editor.appendTextBlock}
                    onAskSilanAboutBlock={(blk) => dock.askAboutSelection(`关于这一段：「${blk.content.slice(0, 60)}」，帮我`)}
                    onEditorFocus={() => { if (dock.mode === "sheet" && dock.status === "idle") dock.setMode("pill"); }}
                    onDeleteNote={() => void editor.deleteActiveNote()}
                    onToast={showToast}
                  />
                </Suspense>
              ) : workspace.activeCanvasId && workspace.activeCanvas ? (
                <Suspense fallback={<StageLoadingFallback label="正在加载无边画布…" />}>
                  <LazyCanvasWorkspaceView
                    spaceId={workspace.activeCanvas.spaceId}
                    spaceName={workspace.spaces.find((s) => s.id === workspace.activeCanvas?.spaceId)?.name}
                    canvas={workspace.activeCanvas}
                    notes={workspace.spaceNotes}
                    hideRightRail={dock.mode === "docked" || activeDrawer !== null}
                    onCanvasUpdated={workspace.upsertCanvas}
                    onCanvasDeleted={workspace.removeCanvas}
                    onOpenNote={openNoteById}
                    onBack={() => workspace.setActiveCanvasId(null)}
                    onToast={showToast}
                  />
                </Suspense>
              ) : workspace.activeFilePath ? (
                <FilePreviewView
                  file={workspace.fileView}
                  loading={workspace.fileLoading}
                  error={workspace.fileError}
                  spaceName={workspace.activeSpace?.name}
                  onBack={workspace.closeMountedFile}
                  onRetry={() => {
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
                  onAskSilanAboutFile={(f) => {
                    const name = f.path.split("/").pop() ?? f.path;
                    dock.askAboutSelection(`请结合这份原件「${name}」，帮我`);
                  }}
                />
              ) : destination === "chat" ? (
                <div className="h-full w-full flex flex-col overflow-hidden">
                  {workspace.activeSpace ? (
                    <div className="h-10 px-4 bg-surface md:bg-studio flex items-center justify-between gap-2 shrink-0 select-none">
                      <span className="text-micro text-ink-muted truncate">
                        当前空间：{workspace.activeSpace.name}
                      </span>
                      <Button
                        variant={activeDrawer === "history" ? "secondary" : "ghost"}
                        size="xs"
                        onClick={() => toggleDrawer("history")}
                      >
                        <Icon name="clock" size="sm" />
                        <span>对话历史</span>
                      </Button>
                    </div>
                  ) : null}
                  <div className="flex-1 min-h-0">
                    <SilanDock
                      {...sharedDockProps}
                      mode="page"
                      onMobileBack={() => setDestination(returnDest)}
                    />
                  </div>
                </div>
              ) : destination === "today" ? (
                <TodayView
                  activeSpaceId={workspace.activeSpaceId}
                  hideRightRail={dock.mode === "docked" || activeDrawer !== null}
                  initialTab={todayInitialTab}
                  commitments={workspace.commitments}
                  widgets={workspace.todayWidgets}
                  onCreateCommitment={workspace.createCommitment}
                  onToggleCommitment={workspace.toggleCommitment}
                  onOpenNoteById={openNoteById}
                  onToast={showToast}
                />
              ) : destination === "bots" ? (
                <BotsView
                  bots={workspace.bots}
                  onBotsRefresh={workspace.refreshBots}
                  onSummonBot={(bot) => {
                    dock.askAboutSelection(`@${bot.handle} `);
                  }}
                  onToast={showToast}
                />
              ) : destination === "knowledge" ? (
                <KnowledgeSpaceView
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
              ) : workspace.activeSpace ? (
                <>
                  <div className={mobileSpaceDrilled ? "h-full w-full" : "hidden md:block h-full w-full"}>
                    <SpaceHomeView
                      space={workspace.activeSpace}
                      contents={workspace.spaceContents}
                      activity={workspace.spaceActivity}
                      loading={workspace.loadingSpace}
                      error={workspace.spaceError}
                      onOpenNote={(n) => void openNote(n)}
                      onOpenCanvas={openCanvas}
                      onOpenFile={(path) => void openMountedFile(path)}
                      onCreateNote={() => void handleCreateNote()}
                      onCreateCanvas={() => void handleCreateCanvas()}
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
                        if (typeof window !== "undefined" && window.innerWidth < 768) {
                          setReturnDest("space");
                          setDestination("chat");
                        } else {
                          dock.setMode("sheet");
                        }
                      }}
                    />
                  </div>
                  {!mobileSpaceDrilled ? (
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
                      onOpenKnowledge={() => setDestination("knowledge")}
                      onOpenNote={(n) => void openNote(n)}
                      onOpenCanvas={openCanvas}
                      onCreateNote={() => void handleCreateNote()}
                      onCreateCanvas={() => void handleCreateCanvas()}
                      onOpenSearch={() => setPaletteOpen(true)}
                      onOpenSettings={() => openSettings("model")}
                      onOpenPending={() => {
                        setReturnDest("space");
                        setDestination("chat");
                      }}
                    />
                  ) : null}
                </>
              ) : workspace.startupError ? (
                <div className="h-full overflow-y-auto bg-surface md:bg-studio flex items-center justify-center p-6">
                  <div className="w-full max-w-[460px] rounded-card bg-surface p-6 md:shadow-[var(--shadow-paper)]">
                    <ErrorBanner
                      title="无法连接工作区"
                      message={workspace.startupError}
                      onRetry={workspace.retryBootstrap}
                      retryLabel="重新连接"
                    />
                  </div>
                </div>
              ) : (
                <FirstSpaceOnboarding onCreateSpace={handleCreateSpace} />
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
            {dock.mode !== "docked" && (isStudioMode || destination !== "chat") ? silanDockElement : null}
          </div>

          {/* Column 3: Desktop Detached Floating Right Companion Slot (Silan Docked OR Page FloatingSidePanel) */}
          {dock.mode === "docked" ? (
            silanDockElement
          ) : (
            <div ref={setRightRailHost} className="hidden lg:flex shrink-0 h-full" />
          )}

          <SpaceGovernanceDrawers
            activeDrawer={activeDrawer}
            onClose={() => setActiveDrawer(null)}
            space={workspace.activeSpace}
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
            onToast={showToast}
          />

          <CommandPalette
            open={paletteOpen}
            onOpenChange={setPaletteOpen}
            items={paletteItems}
            onQueryChange={handlePaletteQueryChange}
          />

          <SettingsDialogView
            open={settingsOpen}
            onOpenChange={setSettingsOpen}
            activeSpace={workspace.activeSpace}
            spaces={workspace.spaces}
            activeSpaceId={workspace.activeSpaceId}
            initialTab={settingsTab}
            theme={theme}
            onThemeChange={setTheme}
            onMountFolder={workspace.mountFolder}
            onForgetSpace={handleForgetSpace}
            onSettingsSaved={() => void workspace.refreshModelSummary()}
            onSpacesChanged={() => void workspace.bootstrapWorkspace(workspace.activeSpaceId ?? undefined)}
            onLogout={workspace.sessionAuthenticated ? handleLogout : undefined}
            onToast={showToast}
          />
        </div>
      </RightRailHostProvider>
    </TooltipProvider>
  );
}
