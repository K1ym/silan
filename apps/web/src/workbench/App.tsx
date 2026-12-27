import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { CompartmentShreddedError } from "@silan/contracts";
import {
  Button,
  DEFAULT_MOBILE_THUMB_ITEMS,
  Dialog,
  MobileBottomThumbDock,
  MobileCleanHeader,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  Sheet,
  SheetPopup,
  SidebarInset,
  SidebarProvider,
  ToastProvider,
  Tooltip,
  toastManager,
  useSidebar,
} from "@silan/ui";
import { describeDaemonError } from "../transport/live-actions.ts";
import { DaemonApiError } from "../transport/types.ts";
import { createW5W6Client } from "../transport/w5w6-client.ts";
import { WorkspaceController } from "../transport/workspace-controller.ts";
import { AuthGate } from "./AuthGate.tsx";
import { BottomCommandDock } from "./BottomCommandDock.tsx";
import { CenterTopbar } from "./CenterTopbar.tsx";
import { ConversationStream } from "./ConversationStream.tsx";
import { OverlaysAndModals } from "./OverlaysAndModals.tsx";
import { RightWorkbench } from "./RightWorkbench.tsx";
import { SecondaryViews } from "./SecondaryViews.tsx";
import { WorkbenchSidebar } from "./WorkbenchSidebar.tsx";
import type { PrimaryNavTabId } from "./types.ts";

function MobileTopHeader({
  spaceName,
  onOpenSpaces,
}: {
  spaceName: string;
  onOpenSpaces: () => void;
}) {
  const { setOpenMobile } = useSidebar();
  return (
    <MobileCleanHeader
      spaceName={spaceName}
      onSpaceClick={onOpenSpaces}
      onMoreClick={() => setOpenMobile(true)}
      moreLabel="打开导航与空间抽屉"
    />
  );
}

const MultimodalUploadDialog = lazy(() =>
  import("../features/connectors-backup/MultimodalUploadDialog.tsx").then((m) => ({
    default: m.MultimodalUploadDialog,
  })),
);

const PersonalSoftwareEvolutionPanel = lazy(() =>
  import("../features/personal-software/PersonalSoftwareEvolutionPanel.tsx").then((m) => ({
    default: m.PersonalSoftwareEvolutionPanel,
  })),
);

const SpaceMediaVoiceSection = lazy(() =>
  import("../features/spaces/SpaceMediaVoiceSection.tsx").then((m) => ({
    default: m.SpaceMediaVoiceSection,
  })),
);

export interface SilanWorkbenchAppProps {
  controller: WorkspaceController;
}

const DESKTOP_DOCK_MIN_PX = 1024;
const MOBILE_NAV_MAX_PX = 767;
const PRIMARY_TAB_KEYS: readonly PrimaryNavTabId[] = ["chat", "feed", "memory", "spaces", "tasks"];

export function SilanWorkbenchApp({ controller }: SilanWorkbenchAppProps) {
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280,
  );
  const [authBypassedForPreview, setAuthBypassedForPreview] = useState(false);
  const [uploadDialogOpen, setUploadDialogOpen] = useState(false);
  const [voiceDialogOpen, setVoiceDialogOpen] = useState(false);
  const [c1EvolutionOpen, setC1EvolutionOpen] = useState(false);
  const [createSpaceOpen, setCreateSpaceOpen] = useState(false);
  const [mobileNoteMode, setMobileNoteMode] = useState(false);
  const [desktopDockHeightPx, setDesktopDockHeightPx] = useState(140);
  const [mobileDockHeightPx, setMobileDockHeightPx] = useState(152);
  const mobileDockRef = useRef<HTMLDivElement | null>(null);
  const mobilePaneWrapRef = useRef<HTMLDivElement | null>(null);
  const lastToastSeqRef = useRef<number>(state.toastSeq ?? 0);

  const canDockRight = viewportWidth >= DESKTOP_DOCK_MIN_PX;
  const isMobileViewport = viewportWidth <= MOBILE_NAV_MAX_PX;

  useEffect(() => {
    if (!isMobileViewport && mobileNoteMode) {
      setMobileNoteMode(false);
    }
  }, [isMobileViewport, mobileNoteMode]);

  useLayoutEffect(() => {
    if (!isMobileViewport) return;
    const el = mobileDockRef.current;
    if (!el) return;
    const measure = () => {
      const h = Math.round(el.getBoundingClientRect().height);
      if (h > 0) setMobileDockHeightPx(h);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isMobileViewport, mobileNoteMode, state.activePrimaryTab, state.liveActivity.visible]);

  useLayoutEffect(() => {
    const pane = mobilePaneWrapRef.current;
    if (!pane) return;
    if (!isMobileViewport) {
      pane.style.removeProperty("padding-bottom");
      return;
    }
    pane.style.setProperty("padding-bottom", `${Math.max(84, mobileDockHeightPx)}px`);
  }, [isMobileViewport, mobileDockHeightPx, mobileNoteMode, state.activePrimaryTab]);

  // Keep DOM theme, micro-accent & motion attributes synchronized + persisted
  useEffect(() => {
    document.documentElement.dataset.theme = state.theme;
    document.documentElement.dataset.accent = state.accent;
    document.documentElement.dataset.motion = state.motion;
    try {
      window.localStorage.setItem("silan.ui.theme", state.theme);
      window.localStorage.setItem("silan.ui.accent", state.accent);
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  }, [state.theme, state.accent, state.motion]);

  // Reset offline bypass automatically if connection becomes live again
  useEffect(() => {
    if (state.connectionMode === "live" && authBypassedForPreview) {
      setAuthBypassedForPreview(false);
    }
  }, [state.connectionMode, authBypassedForPreview]);

  // Bridge WorkspaceController toasts into @silan/ui ToastProvider/toastManager
  useEffect(() => {
    const seq = state.toastSeq ?? 0;
    if (state.toastMessage && seq > lastToastSeqRef.current) {
      lastToastSeqRef.current = seq;
      toastManager.add({
        title: state.toastMessage,
        type: "info",
        data: { rootProps: { "data-wb-toast": "" } },
      });
    }
  }, [state.toastSeq, state.toastMessage]);

  // Track responsive viewport width
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Global keyboard shortcuts (⌘K, ⌘., ⌘I, ⌘N, ⌘1-5, Esc; ⌘B handled natively by SidebarProvider)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();

      if (mod && key === "k") {
        event.preventDefault();
        controller.setCommandPaletteOpen(!controller.getSnapshot().commandPaletteOpen);
        return;
      }
      if (mod && event.key === ".") {
        event.preventDefault();
        controller.toggleRightWorkbench();
        return;
      }
      if (mod && key === "i") {
        event.preventDefault();
        controller.setContextPopoverOpen(!controller.getSnapshot().contextPopoverOpen);
        return;
      }
      if (mod && key === "n") {
        event.preventDefault();
        controller.createNewSidechat();
        window.requestAnimationFrame(() => {
          document.querySelector<HTMLElement>('textarea[aria-label="给 Silan 发消息"]')?.focus();
        });
        return;
      }
      if (mod && ["1", "2", "3", "4", "5"].includes(key)) {
        event.preventDefault();
        const idx = Number(key) - 1;
        const tab = PRIMARY_TAB_KEYS[idx];
        if (tab) controller.setPrimaryTab(tab);
        return;
      }
      if (event.key === "Escape") {
        if (event.defaultPrevented) return;
        const snap = controller.getSnapshot();
        if (
          snap.commandPaletteOpen ||
          snap.settingsOpen ||
          snap.authModalOpen ||
          snap.forgetDialogSpaceId !== null ||
          uploadDialogOpen ||
          voiceDialogOpen ||
          c1EvolutionOpen ||
          createSpaceOpen
        ) {
          return;
        }
        if (snap.contextPopoverOpen) {
          controller.setContextPopoverOpen(false);
        } else if (!canDockRight && snap.rightWorkbenchOpen) {
          controller.toggleRightWorkbench(false);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [controller, canDockRight, uploadDialogOpen, voiceDialogOpen, c1EvolutionOpen, createSpaceOpen]);

  const activeThread = controller.getActiveThread();
  const activeSpace = controller.getActiveSpace();
  const contextSnapshot = controller.getContextWindowSnapshot();

  const pendingApprovalsCount = state.threads.reduce((acc, thread) => {
    const pendingInThread = thread.messages.filter(
      (m) => m.approval && (state.fiberDecisions[m.approval.fiberId] ?? "pending") === "pending",
    ).length;
    return acc + pendingInThread;
  }, 0);

  const firstActiveGrant = state.grants.find(
    (g) => g.spaceId === (activeSpace?.id ?? "") && g.status === "active",
  );

  const forgetDialogSpace = state.forgetDialogSpaceId
    ? (state.spaces.find((s) => s.id === state.forgetDialogSpaceId) ?? null)
    : null;

  const handleTogglePrimaryTab = useCallback(
    (tab: PrimaryNavTabId) => {
      setMobileNoteMode(false);
      controller.setPrimaryTab(tab);
    },
    [controller],
  );

  const handleSelectThread = useCallback(
    (threadId: string) => {
      setMobileNoteMode(false);
      controller.selectThread(threadId);
    },
    [controller],
  );

  const handleOpenRightTabAdaptive = useCallback(
    (tabId: string) => {
      controller.openRightTab(tabId);
      if (isMobileViewport) {
        controller.toggleRightWorkbench(false);
        setMobileNoteMode(true);
      }
    },
    [controller, isMobileViewport],
  );

  const handleOpenNoteById = useCallback(
    (noteId: string) => {
      controller.openNoteById(noteId);
      if (isMobileViewport) {
        controller.toggleRightWorkbench(false);
        setMobileNoteMode(true);
      }
    },
    [controller, isMobileViewport],
  );

  const handleShredded410 = useCallback(
    (
      shredded: CompartmentShreddedError,
      hint?: { readonly spaceId?: string; readonly compartmentId?: string },
    ) => {
      controller.ledger.reconcileShredded410(shredded, hint);
    },
    [controller],
  );

  const w5w6Client = useMemo(
    () =>
      createW5W6Client(controller.client, {
        onShredded410: (s, h) => handleShredded410(s, h),
      }),
    [controller.client, handleShredded410],
  );

  const isLiveRunning =
    state.liveActivity.visible &&
    (state.liveActivity.status === "thinking" || state.liveActivity.status === "working") &&
    !state.liveActivity.paused;

  const mobileThumbItems = useMemo(
    () =>
      DEFAULT_MOBILE_THUMB_ITEMS.map((item) =>
        item.id === "today" ? { ...item, badge: pendingApprovalsCount > 0 } : item,
      ),
    [pendingApprovalsCount],
  );

  const handleWriteUploadSummaryToNote = useCallback(
    async (title: string, summaryText: string) => {
      if (state.connectionMode === "live" && activeSpace) {
        try {
          await controller.client.sendJson(
            "POST",
            `/api/spaces/${encodeURIComponent(activeSpace.id)}/notes`,
            {
              body: {
                title: `附件摘要 · ${title}`,
                blocks: [{ kind: "paragraph", content: summaryText }],
                tags: ["attachment"],
              },
            },
          );
          controller.showToast(`已将「${title}」解析摘要写入空间新笔记。`);
        } catch (err) {
          if (err instanceof DaemonApiError && err.shredded410) {
            handleShredded410(err.shredded410, { spaceId: activeSpace.id });
          }
          controller.showToast(describeDaemonError(err, "写入动态笔记失败"));
        }
        return;
      }
      const firstNote = Object.values(state.notes)[0];
      const firstPara = firstNote?.blocks.find((b) => b.kind === "paragraph");
      if (firstNote && firstPara) {
        void controller.saveNoteParagraph(
          firstNote.id,
          firstPara.id,
          `${firstPara.content}\n\n${summaryText}`,
          firstNote.revision,
        );
        handleOpenNoteById(firstNote.id);
      } else {
        controller.showToast(`已整理「${title}」摘要，随时可写入动态笔记。`);
      }
    },
    [activeSpace, controller, handleOpenNoteById, handleShredded410, state.connectionMode, state.notes],
  );

  const isOfflineDemo = state.connectionMode === "offline_demo";
  const mountedFolderRaw = activeSpace?.mountedFolders[0] ?? "";
  const mountedFolderLabel =
    mountedFolderRaw.split(/[\\/]/).filter(Boolean).pop() || activeSpace?.name || "当前空间目录";

  const showFullPageAuthGate =
    state.connectionMode === "auth_required" && !authBypassedForPreview;

  const rightWorkbenchNode = (
    <RightWorkbench
      open={state.rightWorkbenchOpen || (isMobileViewport && mobileNoteMode)}
      isOfflineDemo={isOfflineDemo}
      connectionMode={state.connectionMode}
      daemonClient={controller.client}
      onShredded410={handleShredded410}
      activeSpace={activeSpace}
      contextSnapshot={contextSnapshot}
      craftInspectorOpen={state.craftInspectorOpen}
      onToggleCraftInspector={(open) =>
        controller.setCraftInspectorOpen(open ?? !state.craftInspectorOpen)
      }
      mountedFolderLabel={mountedFolderLabel}
      tabs={state.rightTabs}
      activeTabId={state.activeRightTabId}
      notes={state.notes}
      artifact={state.artifact}
      files={state.files}
      selectedFileId={state.selectedFileId}
      browser={state.browser}
      liveActivity={state.liveActivity}
      liveViewLayer={state.liveViewLayer}
      liveTerminalExpanded={state.liveTerminalExpanded}
      activeGrantTermLabel={firstActiveGrant?.termLabel ?? null}
      onSelectTab={(tabId) => controller.openRightTab(tabId)}
      onAddTab={(kind) => controller.addRightTab(kind)}
      onOpenNoteById={handleOpenNoteById}
      onCloseTab={(tabId) => controller.closeRightTab(tabId)}
      onCloseWorkbench={() => {
        setMobileNoteMode(false);
        controller.toggleRightWorkbench(false);
      }}
      onNoteSubTabChange={(noteId, tab) => controller.setNoteSubTab(noteId, tab)}
      onSaveNoteOperations={(noteId, ops, baseRevision) =>
        void controller.saveNoteOperations(noteId, ops, baseRevision)
      }
      onAcknowledgeNoteReread={(noteId) => controller.acknowledgeNoteReread(noteId)}
      onUpdateSurfaceQty={(noteId, blockId, delta) =>
        controller.updateNoteSurfaceQuantity(noteId, blockId, delta)
      }
      onTriggerSampleConflict={(noteId) => controller.triggerSample409Conflict(noteId)}
      onResolveConflict={(noteId, blockId, choice, mergedText) =>
        controller.resolveNoteConflict(noteId, blockId, choice, mergedText)
      }
      onArtifactFilterChange={(filter) => controller.setArtifactFilter(filter)}
      onWriteArtifactToNote={() => void controller.appendArtifactSummaryToNote()}
      onRevokeGrant={(grantId) => void controller.revokeGrantDirectly(grantId)}
      onOpenPersonalSoftwareEvolution={() => setC1EvolutionOpen(true)}
      onNotify={(message) => controller.showToast(message)}
      onSelectFile={(fileId) => void controller.selectFile(fileId)}
      onToggleBrowserTakeover={() => controller.toggleBrowserTakeover()}
      onTakeoverLiveControl={() => void controller.takeoverLiveControl()}
      onLiveViewLayerChange={(layer) => controller.setLiveViewLayer(layer)}
      onToggleLiveTerminal={() => controller.toggleLiveTerminalExpanded()}
      onUndockLiveToBottom={() => controller.setLiveDockMode("collapsed")}
      onStopActiveRun={() => void controller.stopActiveRun()}
    />
  );

  const centerColumnNode = (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
      {isMobileViewport ? (
        <MobileTopHeader
          spaceName={activeSpace?.name ?? "Silan"}
          onOpenSpaces={() => {
            setMobileNoteMode(false);
            controller.setPrimaryTab("spaces");
          }}
        />
      ) : (
        <CenterTopbar
          activePrimaryTab={state.activePrimaryTab}
          spaceName={activeSpace?.name ?? "Silan"}
          threadTitle={activeThread?.title ?? "对话协同"}
          isMainInbox={activeThread?.kind === "main_inbox"}
          isMobile={viewportWidth < 640}
          connectionMode={state.connectionMode}
          observerDisconnected={state.observerDisconnected}
          rightWorkbenchOpen={state.rightWorkbenchOpen}
          onSelectSpaceHome={() => controller.setPrimaryTab("spaces")}
          onOpenCommandPalette={() => controller.setCommandPaletteOpen(true)}
          onToggleRightWorkbench={() => controller.toggleRightWorkbench()}
          onOpenAuthOrReconnect={() => {
            if (state.connectionMode === "live") {
              controller.retryObserverConnection();
            } else if (state.connectionMode === "auth_required") {
              setAuthBypassedForPreview(false);
            } else {
              controller.setAuthModalOpen(true);
            }
          }}
        />
      )}

      {isMobileViewport && mobileNoteMode ? (
        <div
          ref={mobilePaneWrapRef}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {rightWorkbenchNode}
        </div>
      ) : state.activePrimaryTab === "chat" ? (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          <ConversationStream
            thread={activeThread}
            activeRightTabId={state.activeRightTabId}
            rightWorkbenchOpen={state.rightWorkbenchOpen}
            isOfflineDemo={isOfflineDemo}
            observerDisconnected={state.observerDisconnected}
            fiberDecisions={state.fiberDecisions}
            bottomInsetPx={isMobileViewport ? mobileDockHeightPx : desktopDockHeightPx}
            onRetryConnection={() => controller.retryObserverConnection()}
            onOpenRightTab={handleOpenRightTabAdaptive}
            onUpdateApprovalPreset={(fiberId, preset, customMs) =>
              controller.updateApprovalTermPreset(fiberId, preset, customMs)
            }
            onDecideApproval={(fiberId, approved, opts) =>
              void controller.decideApproval(fiberId, approved, opts)
            }
            onQuickPrompt={(prompt) => void controller.submitPrompt(prompt)}
            onNotify={(message) => controller.showToast(message)}
            onScrollStateChange={() => {}}
          />

          {/* HARD REDLINE: PromptBar / Composer ONLY appears on the `chat` view! */}
          {!isMobileViewport ? (
            <BottomCommandDock
              promptDraft={state.promptDraft}
              activeExecutorId={state.activeExecutorId}
              activeSpaceName={activeSpace?.name ?? "Silan"}
              notes={state.notes}
              liveActivity={state.liveActivity}
              liveDockMode={state.liveDockMode}
              canDockRight={canDockRight}
              contextPopoverOpen={state.contextPopoverOpen}
              contextSnapshot={contextSnapshot}
              onHeightChange={setDesktopDockHeightPx}
              onPromptDraftChange={(v) => controller.setPromptDraft(v)}
              onSelectExecutor={(id) => {
                controller.setActiveExecutor(id);
                controller.showToast(`已切换当前会话执行器：${id}`);
              }}
              onSubmitPrompt={(text) => void controller.submitPrompt(text)}
              onStopActiveRun={() => void controller.stopActiveRun()}
              onLiveDockModeChange={(mode) => controller.setLiveDockMode(mode)}
              onDismissLiveActivity={() => controller.dismissLiveActivity()}
              onOpenArtifactTab={handleOpenRightTabAdaptive}
              onOpenRightTabByKind={(kind) => controller.openRightTabByKind(kind)}
              onOpenMultimodalUpload={() => setUploadDialogOpen(true)}
              onNewSidechat={() => controller.createNewSidechat()}
              onContextPopoverOpenChange={(open) => controller.setContextPopoverOpen(open)}
              onInspectGrantScope={() => controller.openRightTabByKind("files")}
              onRevokeGrant={(grantId) => void controller.revokeGrantDirectly(grantId)}
            />
          ) : null}
        </div>
      ) : (
        <div
          ref={mobilePaneWrapRef}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <SecondaryViews
            tab={state.activePrimaryTab}
            connectionMode={state.connectionMode}
            daemonClient={controller.client}
            activeSpace={activeSpace}
            spaces={state.spaces}
            threads={state.threads}
            fiberDecisions={state.fiberDecisions}
            feedReceipts={state.feedReceipts}
            memories={state.memories}
            commitments={state.commitments}
            grants={state.grants}
            notes={state.notes}
            files={state.files}
            theme={state.theme}
            accent={state.accent}
            motion={state.motion}
            sessionPrincipal={state.sessionPrincipal}
            liveRunning={state.liveActivity.status === "working" && !state.liveActivity.paused}
            onOpenReceipt={(threadId, tabId) => {
              setMobileNoteMode(false);
              controller.selectThread(threadId);
              if (tabId) handleOpenRightTabAdaptive(tabId);
            }}
            onOpenRightTab={handleOpenRightTabAdaptive}
            onOpenNoteById={handleOpenNoteById}
            onSaveNoteOperations={(noteId, ops, baseRevision) =>
              void controller.saveNoteOperations(noteId, ops, baseRevision)
            }
            onCreateQuickNote={(title, spaceId) => controller.createQuickNote(title, spaceId)}
            onToggleCommitment={(id) => controller.toggleCommitment(id)}
            onSelectSpace={(spaceId) => {
              setMobileNoteMode(false);
              controller.selectSpace(spaceId);
            }}
            onSelectSpaceKeepTab={(spaceId) =>
              controller.selectSpace(spaceId, { keepPrimaryTab: true })
            }
            onCreatePersonalSpace={(input) => controller.createPersonalSpace(input)}
            onRefreshSpaces={() => controller.refreshSpaces()}
            onRevokeGrant={(grantId) => void controller.revokeGrantDirectly(grantId)}
            onStopActiveRun={() => void controller.stopActiveRun()}
            onRequestUndoDemo={() => void controller.undoLastBatch()}
            onOpenForgetSpace={(spaceId) => controller.openForgetSpaceDialog(spaceId)}
            onThemeChange={(theme) => controller.setTheme(theme)}
            onAccentChange={(accent) => controller.setAccent(accent)}
            onMotionChange={(motion) => controller.setMotion(motion)}
            onUpdateApprovalPreset={(fiberId, preset, customMs) =>
              controller.updateApprovalTermPreset(fiberId, preset, customMs)
            }
            onDecideApproval={(fiberId, approved, opts) =>
              void controller.decideApproval(fiberId, approved, opts)
            }
            onLogoutSession={() => {
              setAuthBypassedForPreview(false);
              if (state.connectionMode === "live") {
                void controller.logoutSession();
              } else {
                controller.setAuthModalOpen(true);
              }
            }}
            onShredded410={handleShredded410}
            onNotify={(message) => controller.showToast(message)}
            onReturnToChat={() => handleTogglePrimaryTab("chat")}
          />
        </div>
      )}
    </div>
  );

  return (
    <Tooltip.Provider delay={180} timeout={250}>
      <ToastProvider position="top-center">
        {showFullPageAuthGate ? (
          <AuthGate
            connectionMessage={state.connectionMessage}
            connectionError={state.connectionError}
            onSubmitToken={(token) => controller.connectToDaemon(token)}
            onEnterOfflinePreview={() => setAuthBypassedForPreview(true)}
          />
        ) : (
          <div
            data-wb-shell=""
            data-theme-mode={state.theme}
            className="flex h-full w-full overflow-hidden bg-surface-app text-foreground"
          >
            <SidebarProvider
              contained
              enableShortcut
              open={state.leftListOpen}
              onOpenChange={(open) => controller.toggleLeftList(open)}
              className="h-full min-h-0 w-full"
            >
              <WorkbenchSidebar
                activePrimaryTab={state.activePrimaryTab}
                activeSpaceId={state.activeSpaceId}
                activeThreadId={state.activeThreadId}
                spaces={state.spaces}
                threads={state.threads}
                fiberDecisions={state.fiberDecisions}
                hasUnreadFeed={pendingApprovalsCount > 0}
                theme={state.theme}
                accent={state.accent}
                connectionMode={state.connectionMode}
                observerDisconnected={state.observerDisconnected}
                onSelectPrimaryTab={handleTogglePrimaryTab}
                onSelectSpace={(spaceId) => controller.selectSpace(spaceId)}
                onSelectThread={handleSelectThread}
                onNewSidechat={() => controller.createNewSidechat()}
                onCreateSpaceQuick={() => setCreateSpaceOpen(true)}
                onToggleTheme={() =>
                  controller.setTheme(state.theme === "dark" ? "light" : "dark")
                }
                onOpenSettings={() => controller.setSettingsOpen(true)}
                onLockOrLogout={() => {
                  setAuthBypassedForPreview(false);
                  if (state.connectionMode === "live") {
                    void controller.logoutSession();
                  } else {
                    controller.setAuthModalOpen(true);
                  }
                }}
              />

              <SidebarInset className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
                <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
                  {canDockRight && state.rightWorkbenchOpen ? (
                    <ResizablePanelGroup
                      orientation="horizontal"
                      className="min-h-0 min-w-0 flex-1"
                    >
                      <ResizablePanel defaultSize="54%" minSize="38%">
                        {centerColumnNode}
                      </ResizablePanel>
                      <ResizableHandle withHandle />
                      <ResizablePanel defaultSize="46%" minSize="30%" maxSize="64%">
                        {rightWorkbenchNode}
                      </ResizablePanel>
                    </ResizablePanelGroup>
                  ) : (
                    <>
                      {centerColumnNode}
                      {canDockRight ? (
                        <div
                          data-right-workbench=""
                          data-open="false"
                          aria-hidden="true"
                          hidden
                        />
                      ) : isMobileViewport ? (
                        !mobileNoteMode ? (
                          <div
                            data-right-workbench=""
                            data-open="false"
                            aria-hidden="true"
                            hidden
                          />
                        ) : null
                      ) : (
                        <>
                          {!state.rightWorkbenchOpen ? (
                            <div
                              data-right-workbench=""
                              data-open="false"
                              aria-hidden="true"
                              hidden
                            />
                          ) : null}
                          <Sheet
                            open={state.rightWorkbenchOpen}
                            onOpenChange={(open) => controller.toggleRightWorkbench(open)}
                          >
                            <SheetPopup
                              side="bottom"
                              showCloseButton={false}
                              className="h-[86%] overflow-hidden rounded-t-2xl p-0"
                            >
                              {rightWorkbenchNode}
                            </SheetPopup>
                          </Sheet>
                        </>
                      )}
                    </>
                  )}
                </div>

                {isMobileViewport ? (
                  <MobileBottomThumbDock
                    ref={mobileDockRef}
                    items={mobileThumbItems}
                    className="absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-background via-background/80 to-transparent pt-5"
                    activeTab={
                      mobileNoteMode
                        ? "note"
                        : state.activePrimaryTab === "chat"
                          ? "chat"
                          : state.activePrimaryTab === "memory"
                            ? "docs"
                            : state.activePrimaryTab === "feed"
                              ? "today"
                              : ""
                    }
                    showComposer={!mobileNoteMode && state.activePrimaryTab === "chat"}
                    isRunning={isLiveRunning}
                    runningLabel={state.liveActivity.stepLabel || state.liveActivity.title || "正在后台整理…"}
                    onStopClick={() => void controller.stopActiveRun()}
                    onOpenLiveClick={() => {
                      controller.openRightTabByKind("live_view");
                      controller.toggleRightWorkbench(false);
                      setMobileNoteMode(true);
                    }}
                    promptValue={state.promptDraft}
                    promptPlaceholder="向 Silan 提问..."
                    onPromptChange={(v) => controller.setPromptDraft(v)}
                    onPromptSubmit={(text) => void controller.submitPrompt(text)}
                    onVoiceClick={() => setVoiceDialogOpen(true)}
                    onTabChange={(tabId) => {
                      if (tabId === "note") {
                        setMobileNoteMode(true);
                        return;
                      }
                      setMobileNoteMode(false);
                      if (tabId === "chat") controller.setPrimaryTab("chat");
                      else if (tabId === "docs") controller.setPrimaryTab("memory");
                      else if (tabId === "today") controller.setPrimaryTab("feed");
                    }}
                    onSettingsClick={() => {
                      setMobileNoteMode(false);
                      controller.setPrimaryTab("tasks");
                    }}
                  />
                ) : null}
              </SidebarInset>
            </SidebarProvider>

            <OverlaysAndModals
              isOfflineDemo={isOfflineDemo}
              daemonClient={controller.client}
              onShredded410={handleShredded410}
              activeSpaceId={activeSpace?.id}
              onNotify={(message) => controller.showToast(message)}
              commandPaletteOpen={state.commandPaletteOpen}
              settingsOpen={state.settingsOpen}
              authModalOpen={state.authModalOpen}
              createSpaceOpen={createSpaceOpen}
              forgetDialogSpace={forgetDialogSpace}
              connectionMode={state.connectionMode}
              connectionMessage={state.connectionMessage}
              sessionPrincipal={state.sessionPrincipal}
              theme={state.theme}
              accent={state.accent}
              motion={state.motion}
              threads={state.threads}
              notes={state.notes}
              spaces={state.spaces}
              devices={state.devices}
              revokedDeviceReceipt={state.revokedDeviceReceipt}
              spendSummaryMonthlyLabel={state.spendSummaryMonthlyLabel}
              onCloseCommandPalette={() => controller.setCommandPaletteOpen(false)}
              onCloseSettings={() => controller.setSettingsOpen(false)}
              onCloseAuthModal={() => controller.setAuthModalOpen(false)}
              onCloseCreateSpace={() => setCreateSpaceOpen(false)}
              onSelectPrimaryTab={handleTogglePrimaryTab}
              onSelectThread={handleSelectThread}
              onOpenNoteById={handleOpenNoteById}
              onSelectSpace={(spaceId) => controller.selectSpace(spaceId)}
              onCreatePersonalSpace={(input) => controller.createPersonalSpace(input)}
              onNewSidechat={() => controller.createNewSidechat()}
              onToggleRightWorkbench={() => controller.toggleRightWorkbench()}
              onTriggerSampleConflict={() => controller.triggerSample409Conflict()}
              onOpenSettings={() => controller.setSettingsOpen(true)}
              onThemeChange={(theme) => controller.setTheme(theme)}
              onAccentChange={(accent) => controller.setAccent(accent)}
              onMotionChange={(motion) => controller.setMotion(motion)}
              onRevokeDevice={(deviceId) => void controller.revokeAuthorizedDevice(deviceId)}
              onArchiveForgetSpace={(spaceId) => void controller.archiveSpaceById(spaceId)}
              onConfirmForgetSpace={(spaceId) => void controller.confirmForgetSpace(spaceId)}
              onCancelForgetSpace={() => controller.openForgetSpaceDialog(null)}
              onSubmitAuthToken={(token) => controller.connectToDaemon(token)}
              onRetryDaemonConnect={() => controller.connectToDaemon()}
              onLogoutSession={() => {
                controller.setSettingsOpen(false);
                setAuthBypassedForPreview(false);
                void controller.logoutSession();
              }}
            />

            {uploadDialogOpen ? (
              <Suspense fallback={null}>
                <MultimodalUploadDialog
                  open={true}
                  connectionMode={state.connectionMode}
                  daemonClient={controller.client}
                  onShredded410={handleShredded410}
                  onClose={() => setUploadDialogOpen(false)}
                  onInsertIntoPrompt={(summaryText) => {
                    const next = state.promptDraft.trim()
                      ? `${state.promptDraft.trim()}\n\n${summaryText}`
                      : summaryText;
                    controller.setPromptDraft(next);
                    controller.setPrimaryTab("chat");
                    controller.showToast("已将解析摘要带入对话输入框。");
                  }}
                  onWriteToNote={(title, summaryText) => {
                    void handleWriteUploadSummaryToNote(title, summaryText);
                  }}
                  onNotify={(message) => controller.showToast(message)}
                />
              </Suspense>
            ) : null}

            {voiceDialogOpen ? (
              <Dialog.Root open={true} onOpenChange={(o) => !o && setVoiceDialogOpen(false)}>
                <Dialog.Portal>
                  <Dialog.Content aria-label="语音备忘录入" data-mobile-voice-dialog="">
                    <Dialog.Header>
                      <div>
                        <Dialog.Title>语音备忘</Dialog.Title>
                        <Dialog.Description>
                          录制或上传语音备忘至「{activeSpace?.name ?? "当前空间"}」。
                        </Dialog.Description>
                      </div>
                    </Dialog.Header>
                    <Dialog.Body>
                      <Suspense fallback={null}>
                        <SpaceMediaVoiceSection
                          connectionMode={state.connectionMode}
                          w5w6Client={w5w6Client}
                          activeSpace={activeSpace}
                          files={state.files}
                          mode="voice"
                          onNotify={(message) => controller.showToast(message)}
                        />
                      </Suspense>
                    </Dialog.Body>
                    <Dialog.Footer>
                      <Button size="sm" variant="secondary" onClick={() => setVoiceDialogOpen(false)}>
                        关闭
                      </Button>
                    </Dialog.Footer>
                  </Dialog.Content>
                </Dialog.Portal>
              </Dialog.Root>
            ) : null}

            {c1EvolutionOpen ? (
              <Suspense fallback={null}>
                <PersonalSoftwareEvolutionPanel
                  open={true}
                  connectionMode={state.connectionMode}
                  daemonClient={controller.client}
                  onShredded410={handleShredded410}
                  spaceId={activeSpace?.id ?? ""}
                  spaceName={activeSpace?.name ?? "当前空间"}
                  onClose={() => setC1EvolutionOpen(false)}
                  onNotify={(message) => controller.showToast(message)}
                />
              </Suspense>
            ) : null}
          </div>
        )}
      </ToastProvider>
    </Tooltip.Provider>
  );
}
