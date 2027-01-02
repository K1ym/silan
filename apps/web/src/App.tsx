import { useMemo, useState, useCallback, useEffect, useRef, lazy, Suspense } from "react";
import type { Space } from "@silan/contracts";
import {
  ErrorBanner,
  ResizeHandle,
  Toaster,
  TooltipProvider,
  toast,
} from "@silan/ui/components";
import { useArtifactNavigation } from "./hooks/useArtifactNavigation.ts";
import { useHostedConnection } from "./hooks/useHostedConnection.ts";
import { useIsMobileViewport } from "./hooks/useIsMobileViewport.ts";
import { usePaperEditor } from "./hooks/usePaperEditor.ts";
import { useSilanDock } from "./hooks/useSilanDock.ts";
import { useWorkspaceData } from "./hooks/useWorkspaceData.ts";
import { useWorkspaceRealtime } from "./hooks/useWorkspaceRealtime.ts";
import { installDiagnosticsCollector, setDiagnosticsRouteTag } from "./lib/diagnostics-collector.ts";
import { applyThemeChoice, buildDockContext, loadThemeChoice } from "./lib/dock-context.ts";
import { useLabMode } from "./lib/lab-mode.ts";
import { useShellResizableLayout } from "./lib/shell-layout.ts";
import {
  readPersistedWorkspaceRoute,
  readWorkspaceRouteFromLocation,
  resolveRouteLabel,
} from "./lib/workspace-route.ts";
import { silanApi, type WorkQueueWaitingItem } from "./transport/api.ts";
import { AppShellOverlays } from "./views/AppShellOverlays.tsx";
import { AppSidebar, type PrimaryDestination } from "./views/AppSidebar.tsx";
import {
  buildInlineGovernanceNode,
  saveTurnMarkdownAsNote,
  usePersistentPersonalConversations,
  useSilanDockSurfaces,
} from "./views/AppSilanDockBridge.tsx";
import { AppWorkspaceStage } from "./views/AppWorkspaceStage.tsx";
import type { ArtifactMutationBridge } from "./views/ArtifactContextMenuHelper.ts";
import { DesktopWindowControls, isTauriDesktopRuntime } from "./views/DesktopWindowControls.tsx";
import type { KnowledgeTab } from "./views/KnowledgeSpaceView.tsx";
import { MobileBottomNav } from "./views/MobileBottomNav.tsx";
import {
  RightRailHostProvider,
  RightRailShellChromeProvider,
  RightRailTabsRegistryProvider,
  type RightRailPortalRegistration,
  type RightRailShellChrome,
} from "./views/RightRailPortal.tsx";
import type { SettingsTab, ThemeChoice } from "./views/SettingsDialogView.tsx";
import type { SpaceDrawerKind } from "./views/SpaceGovernanceDrawers.tsx";
import type { TodayTab } from "./views/TodayView.tsx";
import { UnifiedRightSidebar, type UnifiedRightUpperTab } from "./views/UnifiedRightSidebar.tsx";
import { useShellCommandPalette } from "./views/useShellCommandPalette.ts";

const LazyWelcomeView = lazy(() =>
  import("./views/WelcomeView.tsx").then((m) => ({ default: m.WelcomeView })),
);

export function App() {
  const initialRouteRef = useRef(readPersistedWorkspaceRoute());
  const isMobileViewport = useIsMobileViewport();
  const isTauriDesktop = isTauriDesktopRuntime();
  const [labMode] = useLabMode();
  const [theme, setTheme] = useState<ThemeChoice>(loadThemeChoice);
  const [destination, setDestination] = useState<PrimaryDestination>(
    () => initialRouteRef.current?.destination ?? "space",
  );
  const [returnDest, setReturnDest] = useState<PrimaryDestination>("space");
  const [todayInitialTab, setTodayInitialTab] = useState<TodayTab | undefined>(undefined);
  const [knowledgeInitialTab, setKnowledgeInitialTab] = useState<KnowledgeTab | undefined>(undefined);
  const [artifactsSpaceId, setArtifactsSpaceId] = useState<string | null>(null);
  const [mobileSpaceDrilled, setMobileSpaceDrilled] = useState(false);
  const [botWorkbenchOpen, setBotWorkbenchOpen] = useState(false);

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [rightRailHost, setRightRailHost] = useState<HTMLDivElement | null>(null);
  const [rightRailPortalTabs, setRightRailPortalTabs] = useState<RightRailPortalRegistration | null>(null);
  const [rightRailHasPortalChildren, setRightRailHasPortalChildren] = useState(false);
  const [rightSidebarOpen, setRightSidebarOpen] = useState(true);
  const [rightUpperOpen, setRightUpperOpen] = useState(false);
  const [rightUpperTab, setRightUpperTab] = useState<UnifiedRightUpperTab>("context");
  const [miniChatOpen, setMiniChatOpen] = useState(false);
  const [splitFromChatActive, setSplitFromChatActive] = useState(false);
  const [workQueueRefreshTick, setWorkQueueRefreshTick] = useState(0);

  const [externalMountOpenTick, setExternalMountOpenTick] = useState(0);
  const [externalInviteOpenTick, setExternalInviteOpenTick] = useState(0);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | undefined>(undefined);
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [activeDrawer, setActiveDrawer] = useState<SpaceDrawerKind | null>(null);

  const snapCloseRightSidebar = useCallback(() => setRightSidebarOpen(false), []);
  const {
    sidebarCollapsed,
    toggleSidebarCollapsed,
    rightSplitPct,
    handleSplitRatioChange,
    handleSplitRatioReset,
    shellCssVars,
    leftSplitterHandlers,
    rightSplitterHandlers,
  } = useShellResizableLayout(snapCloseRightSidebar);

  useEffect(() => installDiagnosticsCollector(), []);

  const openSettings = useCallback((nextTab?: SettingsTab) => {
    setSettingsTab(nextTab);
    setSettingsOpen(true);
  }, []);
  const openSpaceGovernanceInRightSidebar = useCallback((drawer: SpaceDrawerKind | null) => {
    if (drawer !== null) setRightSidebarOpen(false);
    setActiveDrawer(drawer);
  }, []);
  const showToast = useCallback((msg: string) => toast(msg), []);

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
    initialPreferredSpaceId: initialRouteRef.current?.spaceId,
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

  useEffect(() => applyThemeChoice(theme), [theme]);

  const currentRouteLabel = useMemo(
    () =>
      resolveRouteLabel({
        settingsOpen,
        hasNote: Boolean(editor.note),
        hasCanvas: Boolean(workspace.activeCanvasId),
        hasFile: Boolean(workspace.activeFilePath),
        destination,
      }),
    [destination, editor.note, settingsOpen, workspace.activeCanvasId, workspace.activeFilePath],
  );
  useEffect(() => setDiagnosticsRouteTag(currentRouteLabel), [currentRouteLabel]);

  const dockContext = useMemo(
    () =>
      buildDockContext({
        activeNote: editor.note,
        activeNoteTitle: editor.title,
        activeCanvasId: workspace.activeCanvasId,
        activeCanvas: workspace.activeCanvas,
        activeFilePath: workspace.activeFilePath,
        fileView: workspace.fileView,
        activeSpace: workspace.activeSpace,
        destination,
      }),
    [
      destination,
      editor.note,
      editor.title,
      workspace.activeCanvas,
      workspace.activeCanvasId,
      workspace.activeFilePath,
      workspace.activeSpace,
      workspace.fileView,
    ],
  );

  const handleArtifactsChanged = useCallback(
    async (modifiedNoteIds: readonly string[]) => {
      if (workspace.activeSpace) await workspace.loadSpaceData(workspace.activeSpace);
      await editor.refreshActive(modifiedNoteIds);
    },
    [editor, workspace],
  );

  const isStudioMode = Boolean(editor.note || workspace.activeCanvasId || workspace.activeFilePath);
  // ONE unified conversation stream across all destinations and Studio modes.
  const usePersonalGlobalChat = true;

  const dock = useSilanDock({
    activeSpaceId: workspace.activeSpaceId,
    contextSpaceId: workspace.activeSpaceId,
    spaces: workspace.spaces,
    usePersonalGlobalChat,
    authReady: workspace.authReady,
    defaultThinkingEffort: workspace.defaultThinkingEffort,
    contextLabel: dockContext.label ?? null,
    contextPromptPrefix: dockContext.prefix,
    resolveModelLabel: workspace.resolveModelLabel,
    onArtifactsChanged: handleArtifactsChanged,
    onToast: showToast,
  });

  const {
    sidebarConversations,
    selectSidebarConversation,
    renameSidebarConversation,
    deleteSidebarConversation,
  } = usePersistentPersonalConversations(dock, usePersonalGlobalChat, workspace.authReady);

  useWorkspaceRealtime({
    enabled: !workspace.booting && !workspace.needsAuth && !workspace.startupError,
    endpointKey: hosted.activeEndpointKey,
    activeSpace: workspace.activeSpace,
    activeCanvas: workspace.activeCanvas,
    activeNoteId: editor.note?.id ?? null,
    onLockWorkspace: () => {
      editor.closeNote();
      workspace.lockWorkspace();
    },
    onActiveSpaceShredded: () => {
      editor.closeNote();
      workspace.clearActiveItems();
    },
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

  const enterSplitFromChat = useCallback(() => {
    setSplitFromChatActive(true);
    setRightSidebarOpen(true);
    setMiniChatOpen(true);
  }, []);

  const {
    openNote,
    openNoteById,
    openCanvas,
    openCanvasById,
    handleOpenArtifact,
    openMountedFile,
    clearStudioViews,
    restoreRouteFromPopstate,
    handleCreateSpace,
    handleSelectSpace,
    handleCreateNote,
    handleCreateCanvas,
    handleTogglePinNote,
    handleForgetSpace,
  } = useArtifactNavigation({
    initialRoute: initialRouteRef.current,
    destination,
    setDestination,
    setRightUpperTab,
    onEnterSplitFromChat: enterSplitFromChat,
    onExitSplitFromChat: () => setSplitFromChatActive(false),
    isSplitFromChat: splitFromChatActive,
    showToast,
    workspace,
    editor,
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handlePopState = () => {
      const route = readWorkspaceRouteFromLocation();
      void restoreRouteFromPopstate(route);
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [restoreRouteFromPopstate]);

  const returnToFullChat = useCallback(() => {
    clearStudioViews();
    setSplitFromChatActive(false);
    setMiniChatOpen(false);
    setDestination("chat");
  }, [clearStudioViews]);

  const hasRightPortalContext = rightRailHasPortalChildren || Boolean(rightRailPortalTabs);
  const rightRailEffectiveOpen =
    rightSidebarOpen &&
    (rightUpperOpen || miniChatOpen || hasRightPortalContext || activeDrawer !== null);

  const toggleRightRail = useCallback(() => {
    if (rightRailEffectiveOpen) {
      setRightSidebarOpen(false);
      if (activeDrawer) setActiveDrawer(null);
      return;
    }
    setRightSidebarOpen(true);
    if (!rightUpperOpen && !miniChatOpen && !hasRightPortalContext) {
      setRightUpperOpen(true);
      setRightUpperTab(hasRightPortalContext ? "context" : "queue");
    }
  }, [
    activeDrawer,
    destination,
    hasRightPortalContext,
    isStudioMode,
    miniChatOpen,
    rightRailEffectiveOpen,
    rightUpperOpen,
  ]);

  const openRightRail = useCallback(
    (opts?: { readonly upperTab?: UnifiedRightUpperTab; readonly miniChat?: boolean }) => {
      setRightSidebarOpen(true);
      if (opts?.upperTab) {
        setRightUpperOpen(true);
        setRightUpperTab(opts.upperTab);
      } else if (opts?.miniChat === true && !hasRightPortalContext) {
        setRightUpperOpen(false);
      }
      if (opts?.miniChat !== undefined) setMiniChatOpen(opts.miniChat);
    },
    [hasRightPortalContext],
  );

  const shellChromeValue = useMemo<RightRailShellChrome>(
    () => ({
      rightRailEffectiveOpen,
      toggleRightRail,
      openRightRail,
      reserveCenterWindowControlsInset: isTauriDesktop && !rightRailEffectiveOpen,
      splitFromChatActive,
      returnToFullChat,
    }),
    [
      isTauriDesktop,
      openRightRail,
      returnToFullChat,
      rightRailEffectiveOpen,
      splitFromChatActive,
      toggleRightRail,
    ],
  );

  const mutationBridge = useMemo<ArtifactMutationBridge>(
    () => ({
      spaces: workspace.spaces,
      upsertNote: workspace.upsertNote,
      removeNote: workspace.removeNote,
      upsertCanvas: workspace.upsertCanvas,
      removeCanvas: workspace.removeCanvas,
      togglePinNote: handleTogglePinNote,
      onToast: showToast,
    }),
    [
      handleTogglePinNote,
      showToast,
      workspace.removeCanvas,
      workspace.removeNote,
      workspace.spaces,
      workspace.upsertCanvas,
      workspace.upsertNote,
    ],
  );

  const handleSaveTurnAsNote = useCallback(
    (markdown: string, turnId?: string) => {
      const targetSpaceId = workspace.activeSpaceId ?? workspace.spaces[0]?.id;
      const targetSpaceName =
        workspace.spaces.find((s) => s.id === targetSpaceId)?.name ?? null;
      void saveTurnMarkdownAsNote({
        markdown,
        targetSpaceId,
        targetSpaceName,
        turnId,
        upsertNote: workspace.upsertNote,
        onOpenArtifact: handleOpenArtifact,
        onNoteSavedReceipt: dock.attachSavedNoteReceiptToTurn,
        showToast,
      });
    },
    [
      dock.attachSavedNoteReceiptToTurn,
      handleOpenArtifact,
      showToast,
      workspace.activeSpaceId,
      workspace.spaces,
      workspace.upsertNote,
    ],
  );

  const { paletteOpen, setPaletteOpen, paletteItems, handlePaletteQueryChange } =
    useShellCommandPalette({
      activeSpace: workspace.activeSpace,
      spaces: workspace.spaces,
      allNotes: workspace.allNotes,
      allCanvases: workspace.allCanvases,
      labMode,
      dock,
      onToggleSidebarCollapsed: toggleSidebarCollapsed,
      onToggleFeedbackOpen: () => setFeedbackOpen((v) => !v),
      onClearSplitFromChat: () => setSplitFromChatActive(false),
      onClearStudioViews: clearStudioViews,
      onSetDestination: setDestination,
      onSetArtifactsSpaceId: setArtifactsSpaceId,
      onSetTodayInitialTab: setTodayInitialTab,
      onSetKnowledgeInitialTab: setKnowledgeInitialTab,
      onSelectSpace: handleSelectSpace,
      onCreateNote: () => void handleCreateNote(),
      onCreateCanvas: () => void handleCreateCanvas(),
      onOpenQuickCapture: () => setQuickCaptureOpen(true),
      onOpenSpaceGovernance: openSpaceGovernanceInRightSidebar,
      onOpenSettings: openSettings,
      onOpenNote: (n) => void openNote(n),
      onOpenNoteById: openNoteById,
      onOpenCanvas: openCanvas,
      showToast,
    });

  const {
    normalizedActiveApproval,
    bottomSilanDock,
    fullPageChatElement,
    embeddedRightMiniChat,
  } = useSilanDockSurfaces({
    dock,
    workspace,
    contextLabel: dockContext.label,
    hasActiveNote: Boolean(editor.note),
    hasActiveCanvas: Boolean(workspace.activeCanvas),
    isStudioMode,
    isTauriDesktop,
    rightRailEffectiveOpen,
    miniChatOpen,
    splitFromChatActive,
    onToggleRightRail: toggleRightRail,
    onSetMiniChatOpen: setMiniChatOpen,
    onOpenRightSidebar: () => setRightSidebarOpen(true),
    onReturnToFullChat: returnToFullChat,
    onMobileBackFromChat: () => setDestination(returnDest),
    onOpenProviderSettings: () => openSettings("models"),
    onSaveTurnAsNote: handleSaveTurnAsNote,
    onOpenArtifact: handleOpenArtifact,
    showToast,
  });

  const handleLogout = useCallback(async () => {
    editor.closeNote();
    setSettingsOpen(false);
    setActiveDrawer(null);
    await workspace.handleLogout();
  }, [editor, workspace]);

  const handleSpaceLifecycleUpdated = useCallback(
    (updated: Space) => {
      if (updated.lifecycleState === "archived") {
        clearStudioViews();
        setActiveDrawer(null);
        void workspace.bootstrapWorkspace();
      } else {
        void workspace.bootstrapWorkspace(updated.id);
      }
    },
    [clearStudioViews, workspace],
  );

  const handleSpaceRecipeImported = useCallback(
    (imported: Space) => {
      clearStudioViews();
      setDestination("space");
      void workspace.bootstrapWorkspace(imported.id);
    },
    [clearStudioViews, workspace],
  );

  const pendingCount = useMemo(() => {
    const ids = new Set<string>();
    for (const p of workspace.spaceActivity?.pendingApprovals ?? []) {
      const rec = p as unknown as {
        readonly id?: string;
        readonly entryId?: string;
        readonly fiberId?: string;
        readonly outcome?: string;
      };
      if (!rec.outcome || rec.outcome === "pending_approval" || rec.outcome === "pending") {
        const key = String(rec.fiberId ?? rec.id ?? rec.entryId ?? "").trim();
        if (key) ids.add(key);
      }
    }
    if (dock.activeApproval && dock.activeApproval.status === "pending") {
      const key = String(dock.activeApproval.id ?? "").trim();
      if (key) ids.add(key);
    }
    return ids.size;
  }, [dock.activeApproval, workspace.spaceActivity?.pendingApprovals]);

  if (workspace.booting || workspace.needsAuth) {
    return (
      <TooltipProvider>
        <div className="h-full w-full flex overflow-hidden bg-studio">
          <DesktopWindowControls />
          <Toaster position="bottom-right" />
          {workspace.booting ? (
            <div className="flex-1 min-h-0 w-full flex items-center justify-center text-sm text-ink-muted">
              正在载入工作区…
            </div>
          ) : (
            <div className="flex-1 min-h-0 w-full overflow-hidden">
              <Suspense fallback={<div className="h-full w-full bg-studio" />}>
                <LazyWelcomeView
                  onSignedIn={workspace.handleSignedIn}
                  hosted={hosted.isHosted ? hosted : undefined}
                />
              </Suspense>
            </div>
          )}
        </div>
      </TooltipProvider>
    );
  }

  const isFirstSpaceOnboarding =
    !workspace.activeSpace && !workspace.startupError && workspace.spaces.length === 0;
  const suppressBottomDock =
    isFirstSpaceOnboarding ||
    (rightRailEffectiveOpen && miniChatOpen) ||
    (!isStudioMode && (destination === "chat" || (destination === "bots" && botWorkbenchOpen)));

  const centerViewHasOwnRightRailButton = Boolean(
    isStudioMode ||
      (!isStudioMode && destination === "chat") ||
      (!isStudioMode && destination === "space" && workspace.activeSpace && !isMobileViewport) ||
      (!isStudioMode && destination === "bots"),
  );

  const inlineGovernanceNode = buildInlineGovernanceNode({
    activeDrawer,
    onCloseDrawer: () => setActiveDrawer(null),
    space: workspace.activeSpace,
    labMode,
    dock,
    onOpenNoteId: openNoteById,
    onSpaceUpdated: handleSpaceLifecycleUpdated,
    onSpaceImported: handleSpaceRecipeImported,
    onForgetSpace: async (spaceId) => {
      setActiveDrawer(null);
      await handleForgetSpace(spaceId);
    },
    showToast,
  });

  return (
    <TooltipProvider>
      <div
        style={shellCssVars}
        data-testid="floating-trio-desk"
        className="h-full w-full flex overflow-hidden text-ink bg-surface md:bg-studio md:p-2.5 relative"
      >
        {/* Frameless window top drag strip across the studio margin */}
        <div
          data-tauri-drag-region=""
          aria-hidden="true"
          className="hidden md:block fixed top-0 left-0 right-[138px] h-2.5 z-20"
        />
        <DesktopWindowControls />
        <Toaster position="bottom-right" />
        <RightRailHostProvider value={rightRailHost}>
          <RightRailTabsRegistryProvider value={setRightRailPortalTabs}>
            <RightRailShellChromeProvider value={shellChromeValue}>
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
                conversations={sidebarConversations}
                activeConversationId={dock.activeConversationId}
                onStartNewConversation={() => {
                  clearStudioViews();
                  setSplitFromChatActive(false);
                  setMiniChatOpen(false);
                  setDestination("chat");
                  dock.startNewConversation();
                }}
                onSelectConversation={(convId) => {
                  clearStudioViews();
                  setSplitFromChatActive(false);
                  setMiniChatOpen(false);
                  setDestination("chat");
                  selectSidebarConversation(convId);
                }}
                onRenameConversation={renameSidebarConversation}
                onDeleteConversation={deleteSidebarConversation}
                onSummonBot={(bot) => {
                  clearStudioViews();
                  setSplitFromChatActive(false);
                  setDestination("chat");
                  dock.setDraft(`@${bot.handle} `);
                }}
                principalName={workspace.sessionPrincipal}
                modelLabel={workspace.modelLabel}
                modelConfigured={workspace.modelConfigured}
                theme={theme}
                collapsedDesktop={sidebarCollapsed}
                mobileOpen={mobileNavOpen}
                onMobileOpenChange={setMobileNavOpen}
                onToggleDesktopCollapse={toggleSidebarCollapsed}
                onToggleTheme={() => setTheme((cur) => (cur === "dark" ? "light" : "dark"))}
                onSelectDestination={(dest) => {
                  if (dest !== "chat") setReturnDest(dest);
                  if (dest === "artifacts") setArtifactsSpaceId(null);
                  if (dest !== "space") setActiveDrawer(null);
                  setSplitFromChatActive(false);
                  setDestination(dest);
                  clearStudioViews();
                }}
                onSelectSpace={(spaceId) => {
                  setSplitFromChatActive(false);
                  handleSelectSpace(spaceId);
                }}
                onCreateSpace={handleCreateSpace}
                onRenameSpace={async (spaceId, nextName) => {
                  await workspace.renameSpace(spaceId, nextName);
                }}
                onArchiveOrForgetSpace={workspace.archiveSpace}
                onRequestMountSpaceFolder={() => setExternalMountOpenTick((v) => v + 1)}
                onRequestInviteSpace={() => setExternalInviteOpenTick((v) => v + 1)}
                onWakeSpace={workspace.wakeArchivedSpace}
                onCreateNote={(spaceId) => void handleCreateNote(spaceId ? { spaceId } : undefined)}
                onCreateCanvas={(spaceId) => void handleCreateCanvas(spaceId)}
                onOpenQuickCapture={() => setQuickCaptureOpen(true)}
                onOpenNote={(noteId) => {
                  setSplitFromChatActive(false);
                  openNoteById(noteId);
                }}
                onOpenCanvas={(canvasId) => {
                  setSplitFromChatActive(false);
                  openCanvasById(canvasId);
                }}
                onOpenSplitWithSilan={(kind, id, spaceId) => {
                  if (kind === "canvas") openCanvasById(id, spaceId);
                  else openNoteById(id, spaceId);
                  setRightSidebarOpen(true);
                  setMiniChatOpen(true);
                }}
                onViewAllSpaceArtifacts={(spaceId) => {
                  setArtifactsSpaceId(spaceId);
                  setSplitFromChatActive(false);
                  setDestination("artifacts");
                  clearStudioViews();
                }}
                onSpacesChanged={() =>
                  void workspace.bootstrapWorkspace(workspace.activeSpaceId ?? undefined)
                }
                mutationBridge={mutationBridge}
                onOpenSearch={() => setPaletteOpen(true)}
                onOpenSettings={() => openSettings("models")}
                onOpenFeedback={() => setFeedbackOpen(true)}
                connectedDeviceLabel={hosted.activeDevice?.label ?? null}
                onSwitchDevice={hosted.isHosted ? hosted.switchDevice : undefined}
              />

              {!sidebarCollapsed ? (
                <ResizeHandle
                  orientation="vertical"
                  ariaLabel="调整左侧栏宽度"
                  className="hidden md:flex md:mx-1"
                  {...leftSplitterHandlers}
                />
              ) : null}

              {/* Detached Center Floating Stage (`DESIGN.md §4` Three-Column Floating Trio) */}
              <div
                data-testid="center-floating-stage"
                className="flex-1 min-w-0 h-full flex flex-col relative overflow-hidden bg-surface md:rounded-card md:shadow-[var(--shadow-card)] md:border md:border-hairline"
              >
                {workspace.startupError && workspace.spaces.length > 0 ? (
                  <div className="px-4 pt-3 shrink-0">
                    <ErrorBanner
                      title="无法连接工作区"
                      message={workspace.startupError}
                      onRetry={() =>
                        void workspace.bootstrapWorkspace(workspace.activeSpaceId ?? undefined)
                      }
                      onDismiss={() => workspace.setStartupError(null)}
                    />
                  </div>
                ) : null}

                <main className="flex-1 min-h-0 overflow-hidden relative">
                  <AppWorkspaceStage
                    isStudioMode={isStudioMode}
                    isMobileViewport={isMobileViewport}
                    mobileSpaceDrilled={mobileSpaceDrilled}
                    destination={destination}
                    returnDest={returnDest}
                    todayInitialTab={todayInitialTab}
                    knowledgeInitialTab={knowledgeInitialTab}
                    artifactsSpaceId={artifactsSpaceId}
                    pendingCount={pendingCount}
                    labMode={labMode}
                    splitFromChatActive={splitFromChatActive}
                    externalMountOpenTick={externalMountOpenTick}
                    externalInviteOpenTick={externalInviteOpenTick}
                    activeDrawer={activeDrawer}
                    workspace={workspace}
                    editor={editor}
                    hosted={hosted}
                    mutationBridge={mutationBridge}
                    fullPageChatElement={fullPageChatElement}
                    onReturnToFullChat={returnToFullChat}
                    onSetDestination={setDestination}
                    onSetReturnDest={setReturnDest}
                    onSetArtifactsSpaceId={setArtifactsSpaceId}
                    onSetMobileSpaceDrilled={setMobileSpaceDrilled}
                    onSetMobileNavOpen={setMobileNavOpen}
                    onSetBotWorkbenchOpen={setBotWorkbenchOpen}
                    onOpenNote={openNote}
                    onOpenNoteById={openNoteById}
                    onOpenCanvas={openCanvas}
                    onOpenCanvasById={openCanvasById}
                    onOpenMountedFile={openMountedFile}
                    onOpenSplitWithSilan={(kind, id, spId) => {
                      if (kind === "canvas") openCanvasById(id, spId);
                      else openNoteById(id, spId);
                      setRightSidebarOpen(true);
                      setMiniChatOpen(true);
                    }}
                    onSelectSpace={handleSelectSpace}
                    onCreateSpace={handleCreateSpace}
                    onCreateNote={handleCreateNote}
                    onCreateCanvas={handleCreateCanvas}
                    onTogglePinNote={handleTogglePinNote}
                    onOpenSpaceDetails={() => openSpaceGovernanceInRightSidebar("details")}
                    onOpenGovernanceDrawer={(drawer) => openSpaceGovernanceInRightSidebar(drawer)}
                    onOpenSearch={() => setPaletteOpen(true)}
                    onOpenSettings={() => openSettings("models")}
                    onSummonBot={(bot) => dock.askAboutSelection(`@${bot.handle} `)}
                    onAskSilan={dock.askAboutSelection}
                    onEditorFocus={() => {
                      if (dock.mode === "sheet" && dock.status === "idle") dock.setMode("pill");
                    }}
                    onInspectApprovalOnSpace={() => {
                      if (isMobileViewport) {
                        setReturnDest("space");
                        setDestination("chat");
                      } else dock.setMode("sheet");
                    }}
                    showToast={showToast}
                  />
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
                {!suppressBottomDock ? bottomSilanDock : null}
              </div>

              {rightRailEffectiveOpen ? (
                <ResizeHandle
                  orientation="vertical"
                  ariaLabel="调整右侧栏宽度"
                  className="hidden md:flex md:mx-1"
                  {...rightSplitterHandlers}
                />
              ) : null}

              {/* Detached Floating Right Companion (`DESIGN.md §4` Three-Column Floating Trio) */}
              <UnifiedRightSidebar
                open={rightSidebarOpen}
                onOpenChange={setRightSidebarOpen}
                upperOpen={rightUpperOpen}
                onUpperOpenChange={setRightUpperOpen}
                upperTab={rightUpperTab}
                onUpperTabChange={setRightUpperTab}
                miniChatOpen={miniChatOpen}
                onMiniChatOpenChange={setMiniChatOpen}
                splitRatioPct={rightSplitPct}
                onSplitRatioChange={handleSplitRatioChange}
                onSplitRatioReset={handleSplitRatioReset}
                suppressCollapsedTrigger={centerViewHasOwnRightRailButton || activeDrawer !== null}
                onPortalPresenceChange={setRightRailHasPortalChildren}
                destination={destination}
                isStudioMode={isStudioMode}
                authReady={workspace.authReady}
                portalTabs={rightRailPortalTabs}
                activeSpace={workspace.activeSpace}
                spaceActivity={workspace.spaceActivity}
                activeDrawer={activeDrawer}
                onSelectSpaceGovernance={(drawer) => setActiveDrawer(drawer)}
                onForgetSpace={handleForgetSpace}
                dockStatus={dock.status}
                dockStatusSummary={dock.statusSummary}
                dockTasks={dock.tasks}
                activeApproval={normalizedActiveApproval}
                workQueueRefreshTick={workQueueRefreshTick}
                onStopRun={(runId) => {
                  dock.stop();
                  const spId = workspace.activeSpaceId ?? "personal";
                  if (runId !== "foreground_turn" && !runId.startsWith("tsk_")) {
                    void silanApi.stopRun(spId, runId).catch(() => undefined);
                  }
                  setWorkQueueRefreshTick((v) => v + 1);
                }}
                onApproveWaitingItem={(item: WorkQueueWaitingItem) => {
                  const targetFiberId = item.fiberId ?? item.id;
                  if (dock.activeApproval?.id === targetFiberId) {
                    void dock.decideApproval(targetFiberId, true, { continueRun: true });
                  } else {
                    const spId = item.spaceId ?? workspace.activeSpaceId ?? "personal";
                    void silanApi
                      .resumeFiber(spId, targetFiberId, { approved: true, continueRun: true })
                      .then(() => {
                        showToast("已批准该操作");
                        setWorkQueueRefreshTick((v) => v + 1);
                      })
                      .catch((err) =>
                        showToast(
                          `批准失败：${err instanceof Error ? err.message : "未知错误"}`,
                        ),
                      );
                  }
                }}
                onFocusChat={() => {
                  if (destination === "chat" && !isStudioMode) return;
                  setRightSidebarOpen(true);
                  setMiniChatOpen(true);
                }}
                onInspectApproval={() => {
                  if (destination !== "chat" && !miniChatOpen) dock.setMode("sheet");
                }}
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
                activeDrawer={activeDrawer}
                onCloseDrawer={() => setActiveDrawer(null)}
                onSelectDrawer={setActiveDrawer}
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
                onSpacesChanged={() =>
                  void workspace.bootstrapWorkspace(workspace.activeSpaceId ?? undefined)
                }
                onLogout={workspace.sessionAuthenticated ? handleLogout : undefined}
                connectedDeviceLabel={hosted.activeDevice?.label ?? null}
                onSwitchDevice={hosted.isHosted ? hosted.switchDevice : undefined}
                onSignOutCloud={hosted.isHosted ? hosted.signOutCloud : undefined}
                feedbackOpen={feedbackOpen}
                onFeedbackOpenChange={setFeedbackOpen}
                currentRouteLabel={currentRouteLabel}
                onToast={showToast}
              />
            </RightRailShellChromeProvider>
          </RightRailTabsRegistryProvider>
        </RightRailHostProvider>
      </div>
    </TooltipProvider>
  );
}
