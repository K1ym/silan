import { useCallback, useMemo, useRef, useState } from "react";
import { AppOverlays } from "@/components/AppOverlays";
import { AppTopbar } from "@/components/AppTopbar";
import { AuthGateScreen } from "@/components/AuthGateScreen";
import { ExpandedNavigation, NavigationRail, type SidebarSharedProps } from "@/components/Sidebar";
import { WorkspaceStage } from "@/components/WorkspaceStage";
import { FolderWorkbench } from "@/features/space/FolderWorkbench";
import type { SettingsTabId } from "@/features/settings/SettingsModal";
import type { SharedSpaceForgetReceiptPayload } from "@/features/shared/SharedSpaceForgetModal";
import type { FolderWorkbenchTab } from "@/features/space/SpaceHomeView";
import { WorkbenchSplitShell } from "@/features/space/SpaceWorkspace";
import { useSilanSession } from "@/hooks/useSilanSession";
import { useViewportAndShortcuts } from "@/hooks/useViewportAndShortcuts";
import type { DaemonSpaceBot, DaemonWorkstream } from "@/api/silanTypes";
import { OverlaySheet } from "@/ui/OverlaySheet";
import { SilanMotionProvider } from "@/ui/SilanMotionProvider";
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
  const [highlightedRulingId, setHighlightedRulingId] = useState<string | null>(null);
  const [forgetReceipt, setForgetReceipt] = useState<SharedSpaceForgetReceiptPayload | null>(null);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTabId>("general");

  const extraModalOpen = s.allSpacesOpen || s.settingsModalOpen || Boolean(forgetReceipt);
  const topModalOpen = extraModalOpen || s.commandOpen;

  const onNewChat = useCallback(() => s.startFreshSession({ preserveSpace: true }), [s.startFreshSession]);
  const onOpenShortcuts = useCallback(() => {
    s.setCommandOpen(false);
    s.setNavSheetOpen(false);
    setSettingsInitialTab("shortcuts");
    s.setSettingsModalOpen(true);
  }, [s.setCommandOpen, s.setNavSheetOpen, s.setSettingsModalOpen]);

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
    onNavigateView: s.navigateView,
    onNewChat,
    onOpenShortcuts,
    mobileMenuBtnRef,
    railExpandBtnRef,
  });

  const backgroundInert = s.navSheetOpen || isOverlayWorkbench || topModalOpen;

  const closeWorkbench = useCallback(() => {
    s.setWorkbenchOpen(false);
    if (!isDesktop) window.requestAnimationFrame(() => workbenchBtnRef.current?.focus());
  }, [isDesktop, s.setWorkbenchOpen]);
  const onOpenAllSpacesNav = useCallback(() => { s.setNavSheetOpen(false); s.setAllSpacesOpen(true); }, [s.setNavSheetOpen, s.setAllSpacesOpen]);
  const onOpenAllSpacesDirect = useCallback(() => s.setAllSpacesOpen(true), [s.setAllSpacesOpen]);
  const onOpenCommandNav = useCallback(() => { s.setNavSheetOpen(false); s.setCommandOpen(true); }, [s.setNavSheetOpen, s.setCommandOpen]);
  const onOpenSettingsModal = useCallback(() => { s.setNavSheetOpen(false); setSettingsInitialTab("general"); s.setSettingsModalOpen(true); }, [s.setNavSheetOpen, s.setSettingsModalOpen]);
  const onCloseSettingsModal = useCallback(() => { s.setSettingsModalOpen(false); setSettingsInitialTab("general"); }, [s.setSettingsModalOpen]);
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
  const onCloseForgetReceipt = useCallback(() => setForgetReceipt(null), []);
  const onSelectSpaceOverlay = useCallback((id: string | null) => (id ? s.handleOpenSpaceStudio(id) : s.handleSelectSpaceFromChin(null)), [s.handleOpenSpaceStudio, s.handleSelectSpaceFromChin]);
  const onSelectPersonaOverlay = useCallback((p: Persona) => s.startFreshSession({ nextPersona: p, preserveSpace: true }), [s.startFreshSession]);
  const onOpenWorkbenchNote = useCallback(
    (spId: string, noteId?: string) => {
      const chosenId = noteId ?? (s.store.notesBySpace[spId] ?? EMPTY_NOTES)[0]?.id;
      if (chosenId) s.openWorkbench({ kind: "note", spaceId: spId, noteId: chosenId });
      else s.openWorkbench({ kind: "file", spaceId: spId });
    },
    [s.openWorkbench, s.store.notesBySpace],
  );
  const onOpenWorkbenchFiles = useCallback((spId: string) => s.openWorkbench({ kind: "file", spaceId: spId }), [s.openWorkbench]);
  const onOpenWorkbenchCitations = useCallback((turnId: string) => s.openWorkbench({ kind: "context", turnId }), [s.openWorkbench]);
  const onOpenWorkbenchDefault = useCallback(() => s.switchWorkbenchTab("document"), [s.switchWorkbenchTab]);
  const onStartFreshWithPersona = useCallback(
    (p: Persona, spId?: string | null) =>
      s.startFreshSession({ nextPersona: p, ...(spId !== undefined ? { nextSpaceId: spId } : { preserveSpace: true }) }),
    [s.startFreshSession],
  );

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

  const latestAgentCitations = useMemo(() => {
    for (let i = s.turns.length - 1; i >= 0; i -= 1) {
      if (s.turns[i].role === "agent") return (s.turns[i] as Extract<(typeof s.turns)[number], { role: "agent" }>).citations.length;
    }
    return 0;
  }, [s.turns]);

  const isSpaceView = s.activeView === "space" && Boolean(s.activeSpace);
  const documentSpaceId = isSpaceView
    ? s.activeSpace!.id
    : s.workbenchTarget.kind === "note" || s.workbenchTarget.kind === "file"
      ? s.workbenchTarget.spaceId
      : s.workbenchTarget.kind === "document-index" && s.workbenchTarget.spaceId
        ? s.workbenchTarget.spaceId
        : s.effectiveSpaceId ?? s.store.activeSpaces[0]?.id ?? null;
  const documentSpace = useMemo(() => s.store.spaces.find((sp) => sp.id === documentSpaceId) ?? null, [s.store.spaces, documentSpaceId]);
  const contextSpace = useMemo(
    () => (isSpaceView ? s.activeSpace : s.effectiveSpaceId ? (s.store.spaces.find((sp) => sp.id === s.effectiveSpaceId) ?? null) : null),
    [isSpaceView, s.activeSpace, s.effectiveSpaceId, s.store.spaces],
  );
  const docCommitments = useMemo(
    () => (documentSpace ? s.store.commitments.filter((c) => c.spaceId === documentSpace.id) : EMPTY_COMMITS),
    [documentSpace, s.store.commitments],
  );

  const handleWorkbenchTab = useCallback(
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
    return (
      <SilanMotionProvider>
        <AuthGateScreen daemonVersion={s.store.daemonVersion} onLogin={s.store.loginSession} />
      </SilanMotionProvider>
    );
  }

  return (
    <SilanMotionProvider>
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
          <WorkbenchSplitShell
            isDesktop={isDesktop}
            workbenchOpen={s.workbenchOpen}
            onCloseWorkbench={closeWorkbench}
            mainContent={
              <>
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
                <WorkspaceStage
                  store={s.store}
                  activeView={s.activeView}
                  isFreshHome={s.isFreshHome}
                  sessionKey={s.sessionKey}
                  spaceResetNonce={s.spaceResetNonce}
                  persona={s.persona}
                  activeSpaceId={s.activeSpaceId}
                  effectiveSpaceId={s.effectiveSpaceId}
                  activeSpace={s.activeSpace}
                  turns={s.turns}
                  activeThreadId={s.activeThreadId}
                  sessionThreads={s.sessionThreads}
                  inFlight={s.inFlight}
                  loadingThread={s.loadingThread}
                  isBusy={s.isBusy}
                  steering={s.steering}
                  flowerState={s.flowerMotionState}
                  knowledgeJump={s.knowledgeJump}
                  rulingJump={s.rulingJump}
                  commitJump={s.commitJump}
                  focusTrigger={s.focusTrigger}
                  dismissOverlaySignal={s.dismissOverlaySignal}
                  draftRestore={s.draftRestore}
                  onClearDraftRestore={s.clearDraftRestore}
                  thinkingCapability={s.thinkingCapability}
                  thinkingEffort={s.thinkingEffort}
                  onChangeThinkingEffort={s.setThinkingEffort}
                  onStopGeneration={s.stopGeneration}
                  onRetryTurn={s.retryTurn}
                  selectionQuote={s.selectionQuote}
                  onClearSelectionQuote={s.clearSelectionQuote}
                  onQuoteSelection={s.handleQuoteSelection}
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
                  onHighlightRuling={setHighlightedRulingId}
                  onOpenAllSpaces={onOpenAllSpacesDirect}
                  onOpenWorkbenchNote={onOpenWorkbenchNote}
                  onOpenWorkbenchFiles={onOpenWorkbenchFiles}
                  onOpenWorkbenchCitations={onOpenWorkbenchCitations}
                  onOpenWorkbenchDefault={onOpenWorkbenchDefault}
                  onOverlayChange={s.setHeroOverlayOpen}
                  onSendPrompt={s.sendPrompt}
                  onLaunchCompare={s.launchCompareSession}
                  onStartFreshWithPersona={onStartFreshWithPersona}
                  onSaveTurnToNote={s.saveTurnToNote}
                  onRecordRuling={s.recordChatRuling}
                  onRecordMemory={s.recordChatMemory}
                  onOpenSettings={onOpenSettingsModal}
                  onForgetReceipt={setForgetReceipt}
                  onNotify={s.setToast}
                />
              </>
            }
            renderWorkbench={({ isWide, onToggleWide }) => (
              <FolderWorkbench
                open={s.workbenchOpen}
                activeTab={s.folderTab}
                target={s.workbenchTarget}
                documentSpace={documentSpace}
                contextSpace={contextSpace}
                notes={documentSpace ? (s.store.notesBySpace[documentSpace.id] ?? EMPTY_NOTES) : EMPTY_NOTES}
                commitments={docCommitments}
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
                highlightedRulingId={highlightedRulingId}
                onSelectTab={handleWorkbenchTab}
                onSelectTarget={s.openWorkbench}
                onCreateNote={s.store.createSpaceNote}
                onUpdateNoteBlocks={s.store.updateNoteBlocks}
                onDeleteNote={s.store.deleteSpaceNote}
                onUpdateMountedFolders={s.store.updateSpaceMountedFolders}
                onToggleCommitment={s.store.toggleCommitmentDone}
                onDecideEffect={s.store.decideEffect}
                onOpenSettings={onOpenSettingsModal}
                isWide={isWide}
                onToggleWide={onToggleWide}
                onClose={closeWorkbench}
                onNotify={s.setToast}
              />
            )}
          />
        </main>

        <AppOverlays
          commandOpen={s.commandOpen}
          allSpacesOpen={s.allSpacesOpen}
          settingsModalOpen={s.settingsModalOpen}
          settingsInitialTab={settingsInitialTab}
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
          autoRuleReceipt={s.store.autoRuleReceipt}
          onDismissAutoRuleReceipt={s.store.dismissAutoRuleReceipt}
          executorFailover={s.store.executorFailover}
          onDismissExecutorFailover={s.store.dismissExecutorFailover}
          forgetReceipt={forgetReceipt}
          onCloseForgetReceipt={onCloseForgetReceipt}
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
    </SilanMotionProvider>
  );
}
