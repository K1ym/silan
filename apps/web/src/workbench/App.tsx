import { Suspense, lazy, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { CompartmentShreddedError } from "@silan/contracts";
import { Button, Tooltip, cx } from "@silan/ui";
import { describeDaemonError } from "../transport/live-actions.ts";
import { DaemonApiError } from "../transport/types.ts";
import { WorkspaceController } from "../transport/workspace-controller.ts";
import { BottomCommandDock } from "./BottomCommandDock.tsx";
import { CenterTopbar } from "./CenterTopbar.tsx";
import { ConversationStream } from "./ConversationStream.tsx";
import { NavigationRail } from "./NavigationRail.tsx";
import { OverlaysAndModals } from "./OverlaysAndModals.tsx";
import { RightWorkbench } from "./RightWorkbench.tsx";
import { SecondaryViews } from "./SecondaryViews.tsx";
import { SidebarList } from "./SidebarList.tsx";
import type { PrimaryNavTabId } from "./types.ts";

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

export interface SilanWorkbenchAppProps {
  controller: WorkspaceController;
}

const DESKTOP_DOCK_MIN_PX = 1024;
const PRIMARY_TAB_KEYS: readonly PrimaryNavTabId[] = ["chat", "feed", "memory", "tasks", "spaces"];

/**
 * Silan Main Workbench React 19 Shell (Stage 5 Locked #S1–#S4 = AAAA + Meta Muse Dual-Platform Fusion):
 * - Far-left 48px 5-Tab icon rail (desktop) 100% isomorphic to bottom 5-icon floating pill (mobile 390px)
 * - Collapsible 216px light list column (desktop) / slide-over drawer (tablet & mobile)
 * - Center 680px quiet conversation canvas with strictly 2 topbar right controls (Context Ring + PanelRight)
 * - Craft 3.7.4 cool-mineral multi-tab Right Workbench (collapsed by default, 340–640px resizable, Bottom Sheet on mobile)
 */
export function SilanWorkbenchApp({ controller }: SilanWorkbenchAppProps) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1280,
  );
  const [mobileLeftOpen, setMobileLeftOpen] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [streamScrolled, setStreamScrolled] = useState(false);
  const [uploadDialogOpen, setUploadDialogOpen] = useState(false);
  const [c1EvolutionOpen, setC1EvolutionOpen] = useState(false);

  const canDockRight = viewportWidth >= DESKTOP_DOCK_MIN_PX;

  // Keep DOM theme & motion attributes synchronized with controller preferences
  useEffect(() => {
    document.documentElement.dataset.theme = state.theme;
    document.documentElement.dataset.motion = state.motion;
  }, [state.theme, state.motion]);

  // Track responsive viewport width for docking eligibility (desktop >= 1024px)
  useEffect(() => {
    const onResize = () => {
      const next = window.innerWidth;
      setViewportWidth(next);
      if (next >= DESKTOP_DOCK_MIN_PX) {
        setMobileLeftOpen(false);
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Global keyboard shortcuts (⌘B, ⌘1-5, ⌘., ⌘I, ⌘N, ⌘K, Esc)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();

      if (mod && key === "k") {
        event.preventDefault();
        controller.setCommandPaletteOpen(!controller.getSnapshot().commandPaletteOpen);
        return;
      }
      if (mod && key === "b") {
        event.preventDefault();
        if (canDockRight) {
          controller.toggleLeftList();
        } else {
          setMobileLeftOpen((prev) => !prev);
        }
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
        // [m-5]: Never pierce through higher-layer dialogs/menus that handled Escape
        if (event.defaultPrevented) return;
        const snap = controller.getSnapshot();
        if (
          snap.commandPaletteOpen ||
          snap.settingsOpen ||
          snap.authModalOpen ||
          snap.forgetDialogSpaceId !== null ||
          uploadDialogOpen ||
          c1EvolutionOpen
        ) {
          return;
        }
        if (mobileLeftOpen) {
          setMobileLeftOpen(false);
        } else if (snap.contextPopoverOpen) {
          controller.setContextPopoverOpen(false);
        } else if (!canDockRight && snap.rightWorkbenchOpen) {
          controller.toggleRightWorkbench(false);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [controller, canDockRight, mobileLeftOpen, uploadDialogOpen, c1EvolutionOpen]);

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
    ? state.spaces.find((s) => s.id === state.forgetDialogSpaceId) ?? null
    : null;

  const handleTogglePrimaryTab = useCallback(
    (tab: PrimaryNavTabId) => {
      controller.setPrimaryTab(tab);
      setMobileLeftOpen(false);
    },
    [controller],
  );

  const handleSelectThread = useCallback(
    (threadId: string) => {
      controller.selectThread(threadId);
      setMobileLeftOpen(false);
    },
    [controller],
  );

  const handleResizeRight = useCallback(
    (nextWidthPx: number) => {
      controller.resizeRightWorkbench(nextWidthPx, viewportWidth);
    },
    [controller, viewportWidth],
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

  const handleWriteUploadSummaryToNote = useCallback(
    async (title: string, summaryText: string) => {
      if (state.connectionMode === "live" && activeSpace) {
        try {
          await controller.client.sendJson("POST", `/api/spaces/${encodeURIComponent(activeSpace.id)}/notes`, {
            body: {
              title: `附件摘要 · ${title}`,
              blocks: [{ kind: "paragraph", content: summaryText }],
              tags: ["attachment"],
            },
          });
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
        controller.openRightTab(`tab_note_${firstNote.id}`);
      } else {
        controller.showToast(`已整理「${title}」摘要，随时可写入动态笔记。`);
      }
    },
    [activeSpace, controller, handleShredded410, state.connectionMode, state.notes],
  );

  const showScrim = !canDockRight && (mobileLeftOpen || state.rightWorkbenchOpen);
  const showConnectionBanner =
    !bannerDismissed &&
    (state.connectionMode === "auth_required" || state.connectionMode === "offline_demo") &&
    state.connectionMessage !== null;

  const primaryTabTitle: Record<Exclude<PrimaryNavTabId, "chat">, string> = {
    feed: "今日与动态",
    memory: "灵感与记忆",
    tasks: "待办与治理",
    spaces: "空间与协作者",
  };

  const isOfflineDemo = state.connectionMode === "offline_demo";
  const mountedFolderRaw = activeSpace?.mountedFolders[0] ?? "";
  const mountedFolderLabel =
    mountedFolderRaw.split(/[\\/]/).filter(Boolean).pop() || activeSpace?.name || "当前空间目录";
  const mainInboxThread = state.threads.find((t) => t.kind === "main_inbox") ?? state.threads[0] ?? null;

  return (
    <Tooltip.Provider delay={450} timeout={300}>
      <div
        className={cx(
          "wb-shell",
          !state.leftListOpen && "left-collapsed",
          state.rightWorkbenchOpen && "right-open",
          mobileLeftOpen && "mobile-left-open",
        )}
        data-wb-shell=""
        data-theme-mode={state.theme}
      >
        <div
          className={cx("wb-scrim", showScrim && "is-open")}
          aria-hidden={!showScrim}
          onClick={() => {
            setMobileLeftOpen(false);
            if (!canDockRight && state.rightWorkbenchOpen) {
              controller.toggleRightWorkbench(false);
            }
          }}
        />

        <NavigationRail
          activeTab={state.activePrimaryTab}
          hasUnreadFeed={pendingApprovalsCount > 0}
          onSelectTab={handleTogglePrimaryTab}
          onGoMainChat={() => {
            if (mainInboxThread) controller.selectThread(mainInboxThread.id);
            else controller.setPrimaryTab("chat");
          }}
          onNewSidechat={() => controller.createNewSidechat()}
          onOpenSettings={() => controller.setSettingsOpen(true)}
        />

        <SidebarList
          searchQuery={state.searchQuery}
          channelsExpanded={state.channelsExpanded}
          activeSpaceId={state.activeSpaceId}
          activeThreadId={state.activeThreadId}
          spaces={state.spaces}
          threads={state.threads}
          channels={state.channels}
          fiberDecisions={state.fiberDecisions}
          onSearchChange={(q) => controller.setSearchQuery(q)}
          onToggleCollapse={() => {
            if (canDockRight) controller.toggleLeftList(false);
            else setMobileLeftOpen(false);
          }}
          onToggleChannels={() => controller.toggleChannelsExpanded()}
          onSelectSpace={(spaceId) => {
            controller.selectSpace(spaceId);
            setMobileLeftOpen(false);
          }}
          onSelectThread={handleSelectThread}
          onNewSidechat={() => {
            controller.createNewSidechat();
            setMobileLeftOpen(false);
          }}
          onOpenCommandPalette={() => {
            setMobileLeftOpen(false);
            controller.setCommandPaletteOpen(true);
          }}
          onOpenSettings={() => {
            setMobileLeftOpen(false);
            controller.setSettingsOpen(true);
          }}
        />

        <div className="wb-center">
          <CenterTopbar
            activePrimaryTab={state.activePrimaryTab}
            spaceName={activeSpace?.name ?? "Silan"}
            threadTitle={
              state.activePrimaryTab === "chat"
                ? (activeThread?.title ?? "主对话")
                : primaryTabTitle[state.activePrimaryTab]
            }
            isMainInbox={activeThread?.kind === "main_inbox"}
            scrolled={streamScrolled}
            rightWorkbenchOpen={state.rightWorkbenchOpen}
            contextPopoverOpen={state.contextPopoverOpen}
            contextSnapshot={contextSnapshot}
            onExpandLeftDesktop={() => controller.toggleLeftList(true)}
            onOpenMobileDrawer={() => setMobileLeftOpen(true)}
            onContextPopoverOpenChange={(open) => controller.setContextPopoverOpen(open)}
            onToggleRightWorkbench={() => controller.toggleRightWorkbench()}
            onStartFreshThread={() => controller.createNewSidechat()}
            onInspectGrantScope={() => controller.openRightTabByKind("files")}
            onRevokeGrant={(grantId) => void controller.revokeGrantDirectly(grantId)}
          />

          {showConnectionBanner ? (
            <div className="wb-conn-banner" role="status" data-connection-banner={state.connectionMode}>
              <span>{state.connectionMessage}</span>
              <div className="wb-ctx-grant-actions">
                {state.connectionMode === "auth_required" ? (
                  <Button size="sm" variant="secondary" onClick={() => controller.setAuthModalOpen(true)}>
                    登录本机
                  </Button>
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => void controller.connectToDaemon()}>
                    重试连接
                  </Button>
                )}
                <button
                  type="button"
                  className="wb-link-neutral"
                  aria-label="收起连接提示"
                  onClick={() => setBannerDismissed(true)}
                >
                  知道了
                </button>
              </div>
            </div>
          ) : null}

          {state.activePrimaryTab === "chat" ? (
            <ConversationStream
              thread={activeThread}
              isOfflineDemo={isOfflineDemo}
              observerDisconnected={state.observerDisconnected}
              fiberDecisions={state.fiberDecisions}
              onRetryConnection={() => controller.retryObserverConnection()}
              onOpenRightTab={(tabId) => controller.openRightTab(tabId)}
              onUpdateApprovalPreset={(fiberId, preset, customMs) =>
                controller.updateApprovalTermPreset(fiberId, preset, customMs)
              }
              onDecideApproval={(fiberId, approved, opts) =>
                void controller.decideApproval(fiberId, approved, opts)
              }
              onQuickPrompt={(prompt) => void controller.submitPrompt(prompt)}
              onScrollStateChange={setStreamScrolled}
            />
          ) : (
            <SecondaryViews
              tab={state.activePrimaryTab}
              connectionMode={state.connectionMode}
              daemonClient={controller.client}
              activeSpace={activeSpace}
              spaces={state.spaces}
              feedReceipts={state.feedReceipts}
              memories={state.memories}
              commitments={state.commitments}
              grants={state.grants}
              notes={state.notes}
              liveRunning={state.liveActivity.status === "working" && !state.liveActivity.paused}
              onOpenReceipt={(threadId, tabId) => {
                controller.selectThread(threadId);
                if (tabId) controller.openRightTab(tabId);
              }}
              onOpenRightTab={(tabId) => controller.openRightTab(tabId)}
              onToggleCommitment={(id) => controller.toggleCommitment(id)}
              onSelectSpace={(spaceId) => controller.selectSpace(spaceId)}
              onCreatePersonalSpace={(input) => controller.createPersonalSpace(input)}
              onRefreshSpaces={() => controller.refreshSpaces()}
              onRevokeGrant={(grantId) => void controller.revokeGrantDirectly(grantId)}
              onStopActiveRun={() => void controller.stopActiveRun()}
              onRequestUndoDemo={() => void controller.undoLastBatch()}
              onOpenForgetSpace={(spaceId) => controller.openForgetSpaceDialog(spaceId)}
              onShredded410={handleShredded410}
              onNotify={(message) => controller.showToast(message)}
              onReturnToChat={() => controller.setPrimaryTab("chat")}
            />
          )}

          <BottomCommandDock
            promptDraft={state.promptDraft}
            promptModeLabel={state.promptModeLabel}
            promptRouteLabel={state.promptRouteLabel}
            activeSpaceName={activeSpace?.name ?? "Silan"}
            liveActivity={state.liveActivity}
            liveDockMode={state.liveDockMode}
            canDockRight={canDockRight}
            activePrimaryTab={state.activePrimaryTab}
            hasUnreadFeed={pendingApprovalsCount > 0}
            onPromptDraftChange={(v) => controller.setPromptDraft(v)}
            onSubmitPrompt={(text) => void controller.submitPrompt(text)}
            onStopActiveRun={() => void controller.stopActiveRun()}
            onLiveDockModeChange={(mode) => controller.setLiveDockMode(mode)}
            onDismissLiveActivity={() => controller.dismissLiveActivity()}
            onOpenArtifactTab={(tabId) => controller.openRightTab(tabId)}
            onOpenRightTabByKind={(kind) => controller.openRightTabByKind(kind)}
            onOpenMultimodalUpload={() => setUploadDialogOpen(true)}
            onSelectPromptMode={(modeLabel) => controller.setPromptOptions({ modeLabel })}
            onSelectPromptRoute={(routeLabel) => controller.setPromptOptions({ routeLabel })}
            onNewSidechat={() => controller.createNewSidechat()}
            onVoiceHint={() => controller.showToast("本机语音转写已就绪，点击麦克风即可开始口述。")}
            onSelectPrimaryTab={handleTogglePrimaryTab}
          />
        </div>

        <RightWorkbench
          open={state.rightWorkbenchOpen}
          canDockRight={canDockRight}
          isOfflineDemo={isOfflineDemo}
          connectionMode={state.connectionMode}
          daemonClient={controller.client}
          onShredded410={handleShredded410}
          activeSpace={activeSpace}
          mountedFolderLabel={mountedFolderLabel}
          widthPx={state.rightWorkbenchWidthPx}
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
          onResize={handleResizeRight}
          onSelectTab={(tabId) => controller.openRightTab(tabId)}
          onAddTab={(kind) => controller.addRightTab(kind)}
          onCloseTab={(tabId) => controller.closeRightTab(tabId)}
          onCloseWorkbench={() => controller.toggleRightWorkbench(false)}
          onNoteSubTabChange={(noteId, tab) => controller.setNoteSubTab(noteId, tab)}
          onSaveNoteParagraph={(noteId, blockId, content, baseRevision) =>
            void controller.saveNoteParagraph(noteId, blockId, content, baseRevision)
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

        <OverlaysAndModals
          isOfflineDemo={isOfflineDemo}
          daemonClient={controller.client}
          onShredded410={handleShredded410}
          activeSpaceId={activeSpace?.id}
          onNotify={(message) => controller.showToast(message)}
          commandPaletteOpen={state.commandPaletteOpen}
          settingsOpen={state.settingsOpen}
          authModalOpen={state.authModalOpen}
          forgetDialogSpace={forgetDialogSpace}
          connectionMode={state.connectionMode}
          connectionMessage={state.connectionMessage}
          sessionPrincipal={state.sessionPrincipal}
          theme={state.theme}
          motion={state.motion}
          threads={state.threads}
          spaces={state.spaces}
          devices={state.devices}
          revokedDeviceReceipt={state.revokedDeviceReceipt}
          spendSummaryMonthlyLabel={state.spendSummaryMonthlyLabel}
          onCloseCommandPalette={() => controller.setCommandPaletteOpen(false)}
          onCloseSettings={() => controller.setSettingsOpen(false)}
          onCloseAuthModal={() => controller.setAuthModalOpen(false)}
          onSelectThread={handleSelectThread}
          onSelectSpace={(spaceId) => controller.selectSpace(spaceId)}
          onNewSidechat={() => controller.createNewSidechat()}
          onToggleRightWorkbench={() => controller.toggleRightWorkbench()}
          onTriggerSampleConflict={() => controller.triggerSample409Conflict()}
          onOpenSettings={() => controller.setSettingsOpen(true)}
          onThemeChange={(theme) => controller.setTheme(theme)}
          onMotionChange={(motion) => controller.setMotion(motion)}
          onRevokeDevice={(deviceId) => void controller.revokeAuthorizedDevice(deviceId)}
          onArchiveForgetSpace={(spaceId) => void controller.archiveSpaceById(spaceId)}
          onConfirmForgetSpace={(spaceId) => void controller.confirmForgetSpace(spaceId)}
          onCancelForgetSpace={() => controller.openForgetSpaceDialog(null)}
          onSubmitAuthToken={(token) => controller.connectToDaemon(token)}
          onRetryDaemonConnect={() => controller.connectToDaemon()}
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

        {state.toastMessage ? (
          <div className="wb-toast" role="status" aria-live="polite" data-wb-toast="">
            {state.toastMessage}
          </div>
        ) : null}
      </div>
    </Tooltip.Provider>
  );
}
