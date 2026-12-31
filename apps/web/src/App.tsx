import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import {
  Button, ErrorBanner, Icon, Toaster, TooltipProvider, toast, type CommandPaletteItem,
} from "@silan/ui/components";
import { SilanDock, type ApprovalGrantDecision, type SilanDockTurn } from "@silan/ui/ai";
import { useHostedConnection } from "./hooks/useHostedConnection.ts";
import { useIsMobileViewport } from "./hooks/useIsMobileViewport.ts";
import { usePaperEditor } from "./hooks/usePaperEditor.ts";
import { useSilanDock } from "./hooks/useSilanDock.ts";
import { useWorkspaceData, type CreateNotePreset } from "./hooks/useWorkspaceData.ts";
import { useWorkspaceRealtime } from "./hooks/useWorkspaceRealtime.ts";
import { buildCommandPaletteItems } from "./lib/command-palette.ts";
import { installDiagnosticsCollector, setDiagnosticsRouteTag } from "./lib/diagnostics-collector.ts";
import { applyThemeChoice, buildDockContext, loadThemeChoice, normalizeApprovalDiffs } from "./lib/dock-context.ts";
import { useLabMode } from "./lib/lab-mode.ts";
import { silanApi, type GlobalSearchHit } from "./transport/api.ts";
import { AppShellOverlays } from "./views/AppShellOverlays.tsx";
import { AppSidebar, type PrimaryDestination } from "./views/AppSidebar.tsx";
import { AppStudioStage } from "./views/AppStudioStage.tsx";
import { DesktopWindowControls } from "./views/DesktopWindowControls.tsx";
import type { KnowledgeTab } from "./views/KnowledgeSpaceView.tsx";
import { MobileBottomNav } from "./views/MobileBottomNav.tsx";
import { MobileHomeView } from "./views/MobileHomeView.tsx";
import { RightRailHostProvider } from "./views/RightRailPortal.tsx";
import type { SettingsTab, ThemeChoice } from "./views/SettingsDialogView.tsx";
import { SpaceGovernanceDrawers, type SpaceDrawerKind } from "./views/SpaceGovernanceDrawers.tsx";
import { SpaceHomeView } from "./views/SpaceHomeView.tsx";
import type { TodayTab } from "./views/TodayView.tsx";
import { UnifiedRightSidebar, type UnifiedRightUpperTab } from "./views/UnifiedRightSidebar.tsx";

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

function resolveRouteLabel(input: {
  readonly settingsOpen: boolean;
  readonly hasNote: boolean;
  readonly hasCanvas: boolean;
  readonly hasFile: boolean;
  readonly destination: PrimaryDestination;
}): string {
  if (input.settingsOpen) return "设置";
  if (input.hasNote) return "动态笔记";
  if (input.hasCanvas) return "无边画布";
  if (input.hasFile) return "原件预览";
  if (input.destination === "chat") return "思岚对话";
  if (input.destination === "bots") return "协作";
  if (input.destination === "today") return "今天";
  if (input.destination === "artifacts") return "成果";
  if (input.destination === "knowledge") return "知识库";
  if (input.destination === "shared-spaces") return "共享空间";
  return "空间文件夹";
}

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
  const [rightSidebarOpen, setRightSidebarOpen] = useState(true);
  const [rightUpperOpen, setRightUpperOpen] = useState(false);
  const [rightUpperTab, setRightUpperTab] = useState<UnifiedRightUpperTab>("context");
  const [miniChatOpen, setMiniChatOpen] = useState(false);
  const [workQueueRefreshTick, setWorkQueueRefreshTick] = useState(0);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [searchHits, setSearchHits] = useState<GlobalSearchHit[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | undefined>(undefined);
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [activeDrawer, setActiveDrawer] = useState<SpaceDrawerKind | null>(null);

  useEffect(() => installDiagnosticsCollector(), []);

  const openSettings = useCallback((nextTab?: SettingsTab) => {
    setSettingsTab(nextTab);
    setSettingsOpen(true);
  }, []);
  const openSpaceGovernanceInRightSidebar = useCallback((drawer: SpaceDrawerKind | null) => {
    setActiveDrawer(drawer);
    setRightSidebarOpen(true);
    setRightUpperOpen(true);
    setRightUpperTab("space");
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

  const currentRouteLabel = useMemo(
    () => resolveRouteLabel({
      settingsOpen,
      hasNote: Boolean(editor.note),
      hasCanvas: Boolean(workspace.activeCanvasId),
      hasFile: Boolean(workspace.activeFilePath),
      destination,
    }),
    [destination, editor.note, settingsOpen, workspace.activeCanvasId, workspace.activeFilePath],
  );
  useEffect(() => { setDiagnosticsRouteTag(currentRouteLabel); }, [currentRouteLabel]);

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
    usePersonalGlobalChat: true,
    contextLabel: dockContext.label ?? null,
    contextPromptPrefix: dockContext.prefix,
    resolveModelLabel: workspace.resolveModelLabel,
    onArtifactsChanged: handleArtifactsChanged,
    onToast: showToast,
  });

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
    onBotsChanged: workspace.refreshBots,
    onWorkQueueEvent: () => setWorkQueueRefreshTick((v) => v + 1),
    onCollaborationEvent: dock.applyRealtimeCollaborationEvent,
    onToast: showToast,
  });

  const handleDockModeChange = useCallback((nextMode: typeof dock.mode) => {
    if (nextMode === "docked") {
      setRightSidebarOpen(true);
      setMiniChatOpen(true);
      dock.setMode("pill");
      return;
    }
    if (nextMode === "pill" && miniChatOpen) setMiniChatOpen(false);
    dock.setMode(nextMode);
  }, [dock, miniChatOpen]);

  const openNote = useCallback(async (note: NoteDocument) => {
    workspace.clearActiveItems();
    setRightUpperTab("context");
    await editor.openNote(note);
  }, [editor, workspace]);

  const openNoteById = useCallback((noteId: string) => {
    const found = workspace.spaceNotes.find((n) => n.id === noteId) ?? workspace.allNotes.find((n) => n.id === noteId);
    if (found) void openNote(found);
    else if (workspace.activeSpaceId) {
      void silanApi.getNote(workspace.activeSpaceId, noteId).then((res) => void openNote(res.note)).catch(() => showToast("未找到该笔记"));
    }
  }, [openNote, showToast, workspace.activeSpaceId, workspace.allNotes, workspace.spaceNotes]);

  const openCanvas = useCallback((canvas: CanvasDocument) => {
    editor.closeNote();
    workspace.closeMountedFile();
    setRightUpperTab("context");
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

  const handleTogglePinNote = useCallback(async (spaceId: string, noteId: string, nextPinned?: boolean) => {
    const updated = await workspace.togglePinNote(spaceId, noteId, nextPinned);
    if (updated && editor.note?.id === updated.id) await editor.refreshActive([updated.id]);
    return updated;
  }, [editor, workspace]);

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

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFeedbackOpen((v) => !v);
        return;
      }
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
    if (!q.trim()) { setSearchHits([]); return; }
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
        onOpenConversationHistory: () => { clearStudioViews(); setDestination("chat"); },
        onOpenSpaceCognition: () => openSpaceGovernanceInRightSidebar("cognition"),
        onOpenSpaceAuthority: () => openSpaceGovernanceInRightSidebar("authority"),
        onOpenSpaceAutomation: () => openSpaceGovernanceInRightSidebar("automation"),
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
    [clearStudioViews, dock, handleCreateCanvas, handleCreateNote, handleSelectSpace, labMode, openCanvas, openNote, openNoteById, openSettings, openSpaceGovernanceInRightSidebar, paletteQuery, searchHits, showToast, workspace.activeSpace, workspace.allCanvases, workspace.allNotes, workspace.spaces],
  );

  const normalizedDockTurns = useMemo<SilanDockTurn[]>(
    () => dock.turns.map((turn) => (turn.approval ? { ...turn, approval: normalizeApprovalDiffs(turn.approval) ?? undefined } : turn)),
    [dock.turns],
  );
  const normalizedActiveApproval = useMemo(() => normalizeApprovalDiffs(dock.activeApproval), [dock.activeApproval]);

  if (workspace.booting) {
    return (
      <TooltipProvider>
        <DesktopWindowControls />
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
        <DesktopWindowControls />
        <Toaster position="top-right" />
        <Suspense fallback={<div className="h-full w-full bg-studio" />}>
          <LazyWelcomeView onSignedIn={workspace.handleSignedIn} hosted={hosted.isHosted ? hosted : undefined} />
        </Suspense>
      </TooltipProvider>
    );
  }

  const pendingCount = (workspace.spaceActivity?.pendingApprovals.length ?? 0) + (dock.activeApproval ? 1 : 0);
  const handleCopySilanMessage = (content: string) => {
    void navigator.clipboard?.writeText(content);
    showToast("已复制回复内容");
  };
  const isStudioMode = Boolean(editor.note || workspace.activeCanvasId || workspace.activeFilePath);

  const sharedDockProps = {
    onModeChange: handleDockModeChange,
    status: dock.status,
    statusSummary: dock.statusSummary,
    contextLabel: dockContext.label,
    contextAttached: dock.contextAttached,
    onToggleContext: dock.toggleContext,
    draft: dock.draft,
    onDraftChange: dock.setDraft,
    modelLabel: workspace.modelLabel,
    providerOptions: workspace.promptProviders,
    selectedProviderId: dock.selectedProviderId,
    onSelectProvider: dock.setSelectedProviderId,
    selectedModelId: dock.selectedModelId,
    onSelectModel: dock.setSelectedModelId,
    thinkingEffort: dock.thinkingEffort,
    onThinkingEffortChange: dock.setThinkingEffort,
    attachments: dock.attachments,
    onAttachFiles: (files: readonly File[]) => void dock.attachFiles(files),
    onRemoveAttachment: dock.removeAttachment,
    turns: normalizedDockTurns,
    tasks: dock.tasks,
    activeApproval: normalizedActiveApproval,
    latestReceipt: dock.latestReceipt,
    busyAction: dock.busyAction,
    onSubmit: (p: string) => void dock.submitPrompt(p),
    onSteer: (instruction: string) => void dock.steer(instruction),
    onStop: dock.stop,
    onDecideApproval: (id: string, approve: boolean, note?: string) => void dock.decideApproval(id, approve, note),
    onApproveWithGrant: (id: string, reason?: string, grantDecision?: ApprovalGrantDecision) => void dock.approveWithGrant(id, reason, grantDecision),
    onApproveAndContinue: (id: string, note?: string) => void dock.decideApproval(id, true, { reason: note, continueRun: true }),
    onUndoReceipt: (id: string) => void dock.undoReceipt(id),
    onOpenArtifact: (id: string) => openNoteById(id),
    onClearConversation: dock.clearConversation,
    onCopyMessage: handleCopySilanMessage,
  };

  const bottomSilanDock = <SilanDock {...sharedDockProps} mode={dock.mode} hideMobileBar={!isStudioMode} />;
  const embeddedRightMiniChat = (
    <SilanDock
      {...sharedDockProps}
      mode="docked"
      embedded
      onModeChange={(next) => {
        if (next === "pill") setMiniChatOpen(false);
        else if (next === "full") { setMiniChatOpen(false); dock.setMode("full"); }
      }}
    />
  );

  const suppressBottomDock =
    miniChatOpen || (!isStudioMode && (destination === "chat" || (destination === "bots" && botWorkbenchOpen)));

  const inlineGovernanceNode = activeDrawer ? (
    <SpaceGovernanceDrawers
      activeDrawer={activeDrawer}
      onClose={() => setActiveDrawer(null)}
      space={workspace.activeSpace}
      labMode={labMode}
      activeConversationId={dock.activeConversationId ?? null}
      onSelectConversation={(convId) => { void dock.selectConversation(convId); setActiveDrawer(null); }}
      onStartNewConversation={() => { dock.startNewConversation(); setActiveDrawer(null); }}
      onDeletedConversation={(convId) => {
        if (dock.activeConversationId === convId) dock.startNewConversation();
        void dock.refreshConversations();
      }}
      onResumeRecovery={({ conversationId }) => { void dock.selectConversation(conversationId); setActiveDrawer(null); }}
      onOpenNoteId={openNoteById}
      onApplyDelegationPrompt={(prompt) => dock.askAboutSelection(prompt)}
      onSpaceUpdated={handleSpaceLifecycleUpdated}
      onSpaceImported={handleSpaceRecipeImported}
      onToast={showToast}
    />
  ) : null;

  return (
    <TooltipProvider>
      <DesktopWindowControls />
      <Toaster position="top-right" />
      <RightRailHostProvider value={rightRailHost}>
        <div className="h-full w-full flex overflow-hidden text-ink bg-surface md:bg-studio">
          <AppSidebar
            spaces={workspace.spaces}
            archivedSpaces={workspace.archivedSpaces}
            activeSpace={workspace.activeSpace}
            destination={destination}
            allNotes={workspace.allNotes}
            allCanvases={workspace.allCanvases}
            activeNoteId={editor.note?.id ?? null}
            activeCanvasId={workspace.activeCanvasId}
            bots={workspace.bots}
            botCount={workspace.bots.length}
            pendingCount={pendingCount}
            silanStatus={dock.status}
            conversations={dock.conversations}
            activeConversationId={dock.activeConversationId}
            onStartNewConversation={dock.startNewConversation}
            onSelectConversation={(convId) => void dock.selectConversation(convId)}
            onDeleteConversation={(convId) => void dock.deleteConversation(convId)}
            onSummonBot={(bot) => { clearStudioViews(); setDestination("chat"); dock.setDraft(`@${bot.handle} `); }}
            principalName={workspace.sessionPrincipal}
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
            onOpenQuickCapture={() => setQuickCaptureOpen(true)}
            onOpenNote={openNoteById}
            onOpenCanvas={openCanvasById}
            onViewAllSpaceArtifacts={(spaceId) => { setArtifactsSpaceId(spaceId); setDestination("artifacts"); clearStudioViews(); }}
            onOpenSearch={() => setPaletteOpen(true)}
            onOpenSettings={() => openSettings("models")}
            onOpenFeedback={() => setFeedbackOpen(true)}
            connectedDeviceLabel={hosted.activeDevice?.label ?? null}
            onSwitchDevice={hosted.isHosted ? hosted.switchDevice : undefined}
          />

          <div className="flex-1 min-w-0 h-full flex flex-col relative overflow-hidden">
            {!isStudioMode ? (
              <header className="hidden md:flex lg:hidden h-11 px-3 bg-studio items-center justify-between shrink-0">
                <button
                  type="button" aria-label="打开导航" onClick={() => setMobileNavOpen(true)}
                  className="size-8 rounded-sm text-ink-secondary hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Icon name="menu" size="md" />
                </button>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button" aria-label="搜索" onClick={() => setPaletteOpen(true)}
                    className="size-8 rounded-sm text-ink-secondary hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <Icon name="search" size="md" />
                  </button>
                  <button
                    type="button" aria-label="设置" onClick={() => openSettings("models")}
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
                              .then((updated) => { if (updated) showToast(updated.tags?.includes("pinned") ? "已置顶该笔记" : "已取消置顶"); })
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
                  onRetryFile={() => { if (workspace.activeFilePath) void openMountedFile(workspace.activeFilePath); }}
                  onCreateAnnotationNote={(f) => {
                    const name = f.path.split("/").pop() ?? f.path;
                    void handleCreateNote({
                      title: `批注 · ${name}`,
                      blocks: [{ kind: "quote", content: `关联本机原件：${f.path}` }, { kind: "paragraph", content: "" }],
                    });
                  }}
                  onAskSilan={dock.askAboutSelection}
                  onEditorFocus={() => { if (dock.mode === "sheet" && dock.status === "idle") dock.setMode("pill"); }}
                  onToast={showToast}
                />
              ) : destination === "chat" ? (
                <SilanDock {...sharedDockProps} mode="page" onMobileBack={() => setDestination(returnDest)} />
              ) : destination === "today" ? (
                <Suspense fallback={<div className="h-full w-full bg-studio" />}>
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
                    onTogglePinNote={async (spaceId, noteId, nextPinned) => { await handleTogglePinNote(spaceId, noteId, nextPinned); }}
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
                    standalone open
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
                    onCreateWikiNote={() => void handleCreateNote({ title: "未命名 Wiki 词条", tags: ["wiki"] })}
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
                    onSelectSpace={(spaceId) => { handleSelectSpace(spaceId); setMobileSpaceDrilled(true); }}
                    onCreateSpace={handleCreateSpace}
                    onOpenArtifacts={() => { setArtifactsSpaceId(null); setDestination("artifacts"); }}
                    onOpenKnowledge={() => setDestination("knowledge")}
                    onOpenSharedSpaces={() => setDestination("shared-spaces")}
                    onOpenNote={(n) => void openNote(n)}
                    onOpenCanvas={openCanvas}
                    onCreateNote={() => void handleCreateNote()}
                    onCreateCanvas={() => void handleCreateCanvas()}
                    onOpenSearch={() => setPaletteOpen(true)}
                    onOpenSettings={() => openSettings("models")}
                    onOpenPending={() => { setReturnDest("space"); setDestination("chat"); }}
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
                    onMountFolder={(folderPath) =>
                      workspace.activeSpace ? workspace.mountFolder(workspace.activeSpace.id, folderPath) : Promise.resolve()
                    }
                    onRefresh={() => { if (workspace.activeSpace) void workspace.loadSpaceData(workspace.activeSpace); }}
                    onSpaceUpgraded={() => { void workspace.bootstrapWorkspace(workspace.activeSpaceId ?? undefined); }}
                    onOpenSpaceDetails={() => { setRightSidebarOpen(true); setRightUpperOpen(true); setRightUpperTab("space"); }}
                    onToast={showToast}
                    onMobileBackHome={() => setMobileSpaceDrilled(false)}
                    activeDrawer={activeDrawer}
                    onOpenDrawer={(drawer) => openSpaceGovernanceInRightSidebar(drawer)}
                    onInspectApproval={() => {
                      if (isMobileViewport) { setReturnDest("space"); setDestination("chat"); }
                      else dock.setMode("sheet");
                    }}
                  />
                )
              ) : workspace.startupError ? (
                <div className="h-full overflow-y-auto bg-surface md:bg-studio flex items-center justify-center p-6">
                  <div className="w-full max-w-[460px] rounded-card bg-surface p-6 space-y-4 md:shadow-[var(--shadow-paper)]">
                    <ErrorBanner title="无法连接工作区" message={workspace.startupError} onRetry={workspace.retryBootstrap} retryLabel="重新连接" />
                    {hosted.isHosted ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button variant="secondary" size="sm" onClick={hosted.switchDevice}>切换其他设备</Button>
                        <Button variant="ghost" size="sm" onClick={() => void hosted.signOutCloud()}>退出账号</Button>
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
                onOpenSilan={() => { setReturnDest(destination); setDestination("chat"); clearStudioViews(); }}
              />
            ) : null}
            {!suppressBottomDock ? bottomSilanDock : null}
          </div>

          <UnifiedRightSidebar
            open={rightSidebarOpen}
            onOpenChange={setRightSidebarOpen}
            upperOpen={rightUpperOpen}
            onUpperOpenChange={setRightUpperOpen}
            upperTab={rightUpperTab}
            onUpperTabChange={setRightUpperTab}
            miniChatOpen={miniChatOpen}
            onMiniChatOpenChange={setMiniChatOpen}
            destination={destination}
            isStudioMode={isStudioMode}
            activeSpace={workspace.activeSpace}
            spaceActivity={workspace.spaceActivity}
            activeDrawer={activeDrawer}
            onSelectSpaceGovernance={(drawer) => setActiveDrawer(drawer)}
            dockStatus={dock.status}
            dockStatusSummary={dock.statusSummary}
            dockTasks={dock.tasks}
            activeApproval={normalizedActiveApproval}
            workQueueRefreshTick={workQueueRefreshTick}
            onInspectApproval={() => { if (destination !== "chat" && !miniChatOpen) dock.setMode("sheet"); }}
            onOpenNoteById={openNoteById}
            onOpenCanvasById={openCanvasById}
            onRightRailHostRef={setRightRailHost}
            governanceContent={inlineGovernanceNode}
            dockedChatElement={embeddedRightMiniChat}
          />

          <AppShellOverlays
            activeSpace={workspace.activeSpace}
            activeSpaceId={workspace.activeSpaceId}
            spaces={workspace.spaces}
            labMode={labMode}
            renderMobileGovernanceDrawers={isMobileViewport}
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
            feedbackOpen={feedbackOpen}
            onFeedbackOpenChange={setFeedbackOpen}
            currentRouteLabel={currentRouteLabel}
            onToast={showToast}
          />
        </div>
      </RightRailHostProvider>
    </TooltipProvider>
  );
}
