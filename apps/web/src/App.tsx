import { useCallback, useMemo, useRef, useState } from "react";
import { Group, Panel, Separator, usePanelRef } from "react-resizable-panels";
import { AppOverlays } from "@/components/AppOverlays";
import { AppTopbar } from "@/components/AppTopbar";
import { AuthGateScreen } from "@/components/AuthGateScreen";
import { ExpandedNavigation, NavigationRail, type SidebarSharedProps } from "@/components/Sidebar";
import { WorkspaceStage } from "@/components/WorkspaceStage";
import { FolderWorkbench } from "@/features/space/FolderWorkbench";
import type { FolderWorkbenchTab } from "@/features/space/SpaceHomeView";
import { useSilanSession } from "@/hooks/useSilanSession";
import { useViewportAndShortcuts } from "@/hooks/useViewportAndShortcuts";
import type { DaemonSpaceBot, DaemonWorkstream } from "@/api/silanTypes";
import { OverlaySheet } from "@/ui/OverlaySheet";
import type { Persona, SpaceCommitment, SpaceDeliberation, SpaceNote } from "@/types/domain";

const EMPTY_NOTES: SpaceNote[] = [];
const EMPTY_WORKSTREAMS: DaemonWorkstream[] = [];
const EMPTY_COMMITS: SpaceCommitment[] = [];
const EMPTY_DELIBS: SpaceDeliberation[] = [];
const EMPTY_SPACE_BOTS: DaemonSpaceBot[] = [];

export function App() {
  const s = useSilanSession();
  const streamScrollRef = useRef<HTMLDivElement>(null);
  const mobileMenuBtnRef = useRef<HTMLButtonElement>(null);
  const railExpandBtnRef = useRef<HTMLButtonElement>(null);
  const navSheetRef = useRef<HTMLDivElement>(null);
  const workbenchBtnRef = useRef<HTMLButtonElement>(null);
  const globalWbPanelRef = usePanelRef();
  const [globalWbWide, setGlobalWbWide] = useState(false);
  const toggleGlobalWbWide = useCallback(() => {
    setGlobalWbWide((prev) => {
      const next = !prev;
      globalWbPanelRef.current?.resize(next ? 560 : 380);
      return next;
    });
  }, [globalWbPanelRef]);

  const extraModalOpen = s.allSpacesOpen || s.settingsModalOpen;
  const topModalOpen = extraModalOpen || s.commandOpen;

  const {
    tier,
    isDesktop,
    isOverlayWorkbench,
    dark,
    themeMode,
    setThemeMode,
    toggleDark,
    closeNavSheet,
  } = useViewportAndShortcuts({
    navSheetOpen: s.navSheetOpen,
    setNavSheetOpen: s.setNavSheetOpen,
    workbenchOpen: s.workbenchOpen,
    toggleWorkbench: s.toggleWorkbench,
    extraModalOpen,
    commandOpen: s.commandOpen,
    setCommandOpen: s.setCommandOpen,
    settingsModalOpen: s.settingsModalOpen,
    setSettingsModalOpen: s.setSettingsModalOpen,
    setFocusTrigger: s.setFocusTrigger,
    mobileMenuBtnRef,
    railExpandBtnRef,
  });

  const backgroundInert = s.navSheetOpen || isOverlayWorkbench || topModalOpen;

  const closeWorkbench = useCallback(() => {
    s.setWorkbenchOpen(false);
    if (!isDesktop) window.requestAnimationFrame(() => workbenchBtnRef.current?.focus());
  }, [isDesktop, s.setWorkbenchOpen]);

  const onNewChat = useCallback(() => s.startFreshSession({ preserveSpace: true }), [s.startFreshSession]);
  const onOpenAllSpacesNav = useCallback(() => { s.setNavSheetOpen(false); s.setAllSpacesOpen(true); }, [s.setNavSheetOpen, s.setAllSpacesOpen]);
  const onOpenCommandNav = useCallback(() => { s.setNavSheetOpen(false); s.setCommandOpen(true); }, [s.setNavSheetOpen, s.setCommandOpen]);
  const onOpenSettingsModal = useCallback(() => { s.setNavSheetOpen(false); s.setSettingsModalOpen(true); }, [s.setNavSheetOpen, s.setSettingsModalOpen]);
  const onCloseSettingsModal = useCallback(() => s.setSettingsModalOpen(false), [s.setSettingsModalOpen]);
  const onSelectSessionThreadNav = useCallback((t: Parameters<typeof s.handleSelectSessionThread>[0]) => { void s.handleSelectSessionThread(t); }, [s.handleSelectSessionThread]);
  const onDeleteSessionThreadNav = useCallback((t: Parameters<typeof s.handleDeleteSessionThread>[0]) => { void s.handleDeleteSessionThread(t); }, [s.handleDeleteSessionThread]);
  const onOpenMobileMenu = useCallback(() => s.setNavSheetOpen(true), [s.setNavSheetOpen]);
  const onOpenActiveSpaceStudio = useCallback(() => { if (s.activeSpace) s.handleOpenSpaceStudio(s.activeSpace.id); }, [s.activeSpace, s.handleOpenSpaceStudio]);
  const onOpenCitations = useCallback(() => s.openWorkbench({ kind: "context" }), [s.openWorkbench]);
  const onRetryDaemon = useCallback(() => {
    void s.store.refreshFromDaemon().then((ok) => s.setToast(ok ? "已重新连接本地宿主" : "仍无法连接本地宿主"));
  }, [s.store.refreshFromDaemon, s.setToast]);
  const onExpandRail = useCallback(() => { if (tier === "tablet") s.setNavSheetOpen(true); else s.setDesktopCollapsed(false); }, [tier, s.setNavSheetOpen, s.setDesktopCollapsed]);
  const onCollapseDesktop = useCallback(() => s.setDesktopCollapsed(true), [s.setDesktopCollapsed]);
  const onCloseCommand = useCallback(() => s.setCommandOpen(false), [s.setCommandOpen]);
  const onCloseAllSpaces = useCallback(() => s.setAllSpacesOpen(false), [s.setAllSpacesOpen]);
  const onSelectSpaceOverlay = useCallback((id: string | null) => (id ? s.handleOpenSpaceStudio(id) : s.handleSelectSpaceFromChin(null)), [s.handleOpenSpaceStudio, s.handleSelectSpaceFromChin]);
  const onSelectPersonaOverlay = useCallback((p: Persona) => s.startFreshSession({ nextPersona: p, preserveSpace: true }), [s.startFreshSession]);

  const sharedNav = useMemo<SidebarSharedProps>(
    () => ({
      activeView: s.activeView,
      settingsOpen: s.settingsModalOpen,
      spaces: s.store.sidebarSpaces,
      activeSpaceId: s.effectiveSpaceId,
      sessionThreads: s.sessionThreads,
      activeSessionId: s.activeSessionId,
      isFreshHome: s.isFreshHome,
      pendingCount: s.store.pendingNowCount,
      dark,
      onToggleDark: toggleDark,
      onNewChat,
      onNavigateView: s.navigateView,
      onOpenSettings: onOpenSettingsModal,
      onSelectSpace: s.handleOpenSpaceStudio,
      onPrefetchSpace: s.store.prefetchSpaceSnapshot,
      onOpenAllSpaces: onOpenAllSpacesNav,
      onSelectSessionThread: onSelectSessionThreadNav,
      onDeleteSessionThread: onDeleteSessionThreadNav,
      onOpenCommand: onOpenCommandNav,
    }),
    [
      s.activeView, s.settingsModalOpen, s.store.sidebarSpaces, s.effectiveSpaceId,
      s.sessionThreads, s.activeSessionId, s.isFreshHome, s.store.pendingNowCount,
      dark, toggleDark, onNewChat, s.navigateView, onOpenSettingsModal,
      s.handleOpenSpaceStudio, s.store.prefetchSpaceSnapshot, onOpenAllSpacesNav,
      onSelectSessionThreadNav, onDeleteSessionThreadNav, onOpenCommandNav,
    ],
  );

  const latestAgentCitations = (() => {
    for (let i = s.turns.length - 1; i >= 0; i -= 1) {
      if (s.turns[i].role === "agent") return (s.turns[i] as Extract<(typeof s.turns)[number], { role: "agent" }>).citations.length;
    }
    return 0;
  })();

  const isSpaceOwnedWorkbench = s.activeView === "space" && Boolean(s.activeSpace);
  const documentSpaceId =
    s.workbenchTarget.kind === "note" || s.workbenchTarget.kind === "file"
      ? s.workbenchTarget.spaceId
      : s.workbenchTarget.kind === "document-index" && s.workbenchTarget.spaceId
        ? s.workbenchTarget.spaceId
        : s.effectiveSpaceId ?? s.store.activeSpaces[0]?.id ?? null;
  const documentSpace = s.store.spaces.find((sp) => sp.id === documentSpaceId) ?? null;
  const contextSpace = s.effectiveSpaceId ? (s.store.spaces.find((sp) => sp.id === s.effectiveSpaceId) ?? null) : null;

  const handleGlobalFolderTab = useCallback(
    (tab: FolderWorkbenchTab) => {
      s.setFolderTab(tab);
      if (tab === "files" && documentSpace) s.openWorkbench({ kind: "file", spaceId: documentSpace.id });
      else if (tab === "notes" && documentSpace) s.openWorkbench({ kind: "document-index", spaceId: documentSpace.id, subMode: "notes" });
      else if (tab === "context") s.openWorkbench({ kind: "context" });
      else if (tab === "execution") s.openWorkbench({ kind: "execution" });
      else s.setWorkbenchOpen(true);
    },
    [documentSpace, s.openWorkbench, s.setFolderTab, s.setWorkbenchOpen],
  );

  if (s.store.daemonState === "unauthenticated") {
    return <AuthGateScreen daemonVersion={s.store.daemonVersion} onLogin={s.store.loginSession} />;
  }

  const topbarEl = (
    <AppTopbar
      activeView={s.activeView}
      isFreshHome={s.isFreshHome}
      persona={s.persona}
      activeSpace={s.activeSpace}
      daemonState={s.store.daemonState}
      citationCount={latestAgentCitations}
      navSheetOpen={s.navSheetOpen}
      workbenchOpen={s.workbenchOpen}
      mobileMenuBtnRef={mobileMenuBtnRef}
      workbenchBtnRef={workbenchBtnRef}
      onOpenMobileMenu={onOpenMobileMenu}
      onOpenSpaceStudio={onOpenActiveSpaceStudio}
      onOpenCitations={onOpenCitations}
      onToggleWorkbench={s.toggleWorkbench}
      onRetryDaemon={onRetryDaemon}
    />
  );

  const stageEl = (
    <WorkspaceStage
      store={s.store}
      activeView={s.activeView}
      isFreshHome={s.isFreshHome}
      sessionKey={s.sessionKey}
      persona={s.persona}
      activeSpaceId={s.activeSpaceId}
      effectiveSpaceId={s.effectiveSpaceId}
      activeSpace={s.activeSpace}
      turns={s.turns}
      activeThreadId={s.activeThreadId}
      sessionThreads={s.sessionThreads}
      inFlight={s.inFlight}
      isBusy={s.isBusy}
      flowerState={s.flowerMotionState}
      isDesktop={isDesktop}
      topbarEl={isSpaceOwnedWorkbench ? topbarEl : undefined}
      workbenchOpen={s.workbenchOpen}
      folderTab={s.folderTab}
      workbenchTarget={s.workbenchTarget}
      knowledgeJump={s.knowledgeJump}
      rulingJump={s.rulingJump}
      commitJump={s.commitJump}
      focusTrigger={s.focusTrigger}
      dismissOverlaySignal={s.dismissOverlaySignal}
      draftRestore={s.draftRestore}
      onClearDraftRestore={s.clearDraftRestore}
      heroOverlayOpen={s.heroOverlayOpen}
      streamScrollRef={streamScrollRef}
      onSelectPersona={s.setPersona}
      onSelectSpaceFromChin={s.handleSelectSpaceFromChin}
      onOpenSpaceStudio={s.handleOpenSpaceStudio}
      onReturnToSpaceHome={s.returnToSpaceHome}
      onSelectSessionThread={onSelectSessionThreadNav}
      onSetWorkbenchOpen={s.setWorkbenchOpen}
      onSelectFolderTab={s.setFolderTab}
      onSelectWorkbenchTarget={s.openWorkbench}
      onOpenAllSpaces={() => s.setAllSpacesOpen(true)}
      onOpenWorkbenchNote={(spId, noteId) => {
        const chosenId = noteId ?? (s.store.notesBySpace[spId] ?? [])[0]?.id;
        if (chosenId) s.openWorkbench({ kind: "note", spaceId: spId, noteId: chosenId });
        else s.openWorkbench({ kind: "file", spaceId: spId });
      }}
      onOpenWorkbenchFiles={(spId) => s.openWorkbench({ kind: "file", spaceId: spId })}
      onOpenWorkbenchCitations={(turnId) => s.openWorkbench({ kind: "context", turnId })}
      onOpenWorkbenchDefault={() => s.switchWorkbenchTab("document")}
      onOverlayChange={s.setHeroOverlayOpen}
      onSendPrompt={s.sendPrompt}
      onLaunchCompare={s.launchCompareSession}
      onStartFreshWithPersona={(p, spId) =>
        s.startFreshSession({ nextPersona: p, ...(spId !== undefined ? { nextSpaceId: spId } : { preserveSpace: true }) })
      }
      onSaveTurnToNote={s.saveTurnToNote}
      onRecordRuling={s.recordChatRuling}
      onRecordMemory={s.recordChatMemory}
      onOpenSettings={onOpenSettingsModal}
      onNotify={s.setToast}
    />
  );

  const globalWorkbenchNode = !isSpaceOwnedWorkbench && (
    <FolderWorkbench
      open={s.workbenchOpen}
      activeTab={s.folderTab}
      target={s.workbenchTarget}
      documentSpace={documentSpace}
      contextSpace={contextSpace}
      notes={documentSpace ? (s.store.notesBySpace[documentSpace.id] ?? EMPTY_NOTES) : EMPTY_NOTES}
      commitments={documentSpace ? s.store.commitments.filter((c) => c.spaceId === documentSpace.id) : EMPTY_COMMITS}
      deliberations={documentSpace ? (s.store.delibsBySpace[documentSpace.id] ?? EMPTY_DELIBS) : EMPTY_DELIBS}
      spaceBots={documentSpace ? (s.store.spaceBotsBySpace[documentSpace.id] ?? EMPTY_SPACE_BOTS) : EMPTY_SPACE_BOTS}
      workstreams={contextSpace ? (s.store.workstreamsBySpace[contextSpace.id] ?? EMPTY_WORKSTREAMS) : EMPTY_WORKSTREAMS}
      persona={s.persona}
      bots={s.store.bots}
      inFlight={s.inFlight}
      turns={s.turns}
      memories={s.store.memories}
      effects={s.store.effects}
      spendSummary={s.store.spendSummary}
      providerOverview={s.store.providerOverview}
      sectionErrors={s.store.sectionErrors}
      onSelectTab={handleGlobalFolderTab}
      onSelectTarget={s.openWorkbench}
      onCreateNote={s.store.createSpaceNote}
      onUpdateNoteBlocks={s.store.updateNoteBlocks}
      onDeleteNote={s.store.deleteSpaceNote}
      onUpdateMountedFolders={s.store.updateSpaceMountedFolders}
      onToggleCommitment={s.store.toggleCommitmentDone}
      onDecideEffect={s.store.decideEffect}
      onOpenSettings={onOpenSettingsModal}
      isWide={globalWbWide}
      onToggleWide={isDesktop ? toggleGlobalWbWide : undefined}
      onClose={closeWorkbench}
      onNotify={s.setToast}
    />
  );

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-page text-ink">
      <OverlaySheet
        open={s.navSheetOpen && !isDesktop}
        side="left"
        label="Silan 主导航"
        containerRef={navSheetRef}
        onClose={closeNavSheet}
      >
        <ExpandedNavigation {...sharedNav} isOverlaySheet onCollapse={closeNavSheet} />
      </OverlaySheet>

      {tier !== "phone" && (
        <div className="shrink-0" inert={backgroundInert}>
          {tier === "tablet" || s.desktopCollapsed ? (
            <NavigationRail {...sharedNav} expandBtnRef={railExpandBtnRef} onExpand={onExpandRail} />
          ) : (
            <ExpandedNavigation {...sharedNav} onCollapse={onCollapseDesktop} />
          )}
        </div>
      )}

      <main className="relative flex min-w-0 flex-1 flex-col bg-page" inert={backgroundInert}>
        <Group orientation="horizontal" className="min-h-0 flex-1 overflow-hidden">
          <Panel id="global-main" minSize="45%" className="flex min-h-0 min-w-0 flex-col">
            {!isSpaceOwnedWorkbench && topbarEl}
            {stageEl}
          </Panel>
          {!isSpaceOwnedWorkbench && isDesktop && s.workbenchOpen && (
            <>
              <Separator
                aria-label="调整右侧工作面宽度"
                onDoubleClick={() => { setGlobalWbWide(false); globalWbPanelRef.current?.resize(380); }}
                className="silan-resize-sep shrink-0"
              />
              <Panel
                id="global-workbench"
                panelRef={globalWbPanelRef}
                defaultSize={380}
                minSize={304}
                maxSize={620}
                groupResizeBehavior="preserve-pixel-size"
                className="flex min-h-0 min-w-0 flex-col py-2.5 pr-2.5 pl-0.5"
              >
                <div className="mat-sheet flex h-full min-h-0 flex-col overflow-hidden rounded-sheet">{globalWorkbenchNode}</div>
              </Panel>
            </>
          )}
        </Group>
        {!isSpaceOwnedWorkbench && !isDesktop && (
          <OverlaySheet open={s.workbenchOpen} side="right" label="右侧工作面" className="w-[356px] max-w-[90vw]" onClose={closeWorkbench}>
            <div className="mat-sheet h-full overflow-hidden rounded-sheet">{globalWorkbenchNode}</div>
          </OverlaySheet>
        )}
      </main>

      <AppOverlays
        commandOpen={s.commandOpen}
        allSpacesOpen={s.allSpacesOpen}
        settingsModalOpen={s.settingsModalOpen}
        activeSpaceId={s.effectiveSpaceId}
        spaces={s.store.spaces}
        bots={s.store.bots}
        pinnedSpaceIds={s.store.pinnedSpaceIds}
        memories={s.store.memories}
        notesBySpace={s.store.notesBySpace}
        delibsBySpace={s.store.delibsBySpace}
        commitments={s.store.commitments}
        dark={dark}
        themeMode={themeMode}
        daemonState={s.store.daemonState}
        daemonStatus={s.store.daemonStatus}
        daemonVersion={s.store.daemonVersion}
        authSession={s.store.authSession}
        privacyAudit={s.store.privacyAudit}
        spendSummary={s.store.spendSummary}
        providerOverview={s.store.providerOverview}
        modelSettings={s.store.modelSettings}
        sectionErrors={s.store.sectionErrors}
        vaultKeys={s.store.vaultKeys}
        pairedDevices={s.store.pairedDevices}
        onCloseCommand={onCloseCommand}
        onCloseAllSpaces={onCloseAllSpaces}
        onOpenSettings={onOpenSettingsModal}
        onCloseSettings={onCloseSettingsModal}
        onChangeThemeMode={setThemeMode}
        onSelectSpace={onSelectSpaceOverlay}
        onCreateSpace={s.store.createSpaceRecord}
        onTogglePinSpace={s.store.togglePinSpace}
        onArchiveOrWakeSpace={s.store.archiveOrWakeSpace}
        onSelectPersona={onSelectPersonaOverlay}
        onJumpEntity={s.handleJumpEntity}
        onSaveModelSettings={s.store.saveModelSettings}
        onShredCompartment={s.store.shredCompartment}
        onRefreshDaemon={s.store.refreshFromDaemon}
        onLogout={s.store.logoutSession}
        onNewChat={onNewChat}
        onToggleDark={toggleDark}
        onNotify={s.setToast}
      />
    </div>
  );
}
