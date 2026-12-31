import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Space } from "@silan/contracts";
import { Badge, Button, EmptyState, Icon, Tooltip } from "@silan/ui/components";
import type { SilanDockApproval, SilanDockStatus, SilanDockTask } from "@silan/ui/ai";
import { formatRelativeTime } from "../lib/note-ops.ts";
import {
  silanApi,
  type SpaceActivityViewModel,
  type WorkQueueCompletedItem,
  type WorkQueueRunningItem,
  type WorkQueueSnapshot,
  type WorkQueueWaitingItem,
} from "../transport/api.ts";
import type { PrimaryDestination } from "./AppSidebar.tsx";
import type { RightRailPortalRegistration } from "./RightRailPortal.tsx";
import type { SpaceDrawerKind } from "./SpaceGovernanceDrawers.tsx";

export type UnifiedRightUpperTab = "context" | "queue" | "space";

export interface UnifiedRightSidebarProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly upperOpen: boolean;
  readonly onUpperOpenChange: (open: boolean) => void;
  readonly upperTab: UnifiedRightUpperTab;
  readonly onUpperTabChange: (tab: UnifiedRightUpperTab) => void;
  readonly miniChatOpen: boolean;
  readonly onMiniChatOpenChange: (open: boolean) => void;
  readonly destination: PrimaryDestination;
  readonly isStudioMode: boolean;
  readonly authReady?: boolean;
  readonly portalTabs?: RightRailPortalRegistration | null;
  readonly activeSpace: Space | null;
  readonly spaceActivity: SpaceActivityViewModel | null;
  readonly activeDrawer: SpaceDrawerKind | null;
  readonly onSelectSpaceGovernance: (drawer: SpaceDrawerKind | null) => void;
  readonly dockStatus: SilanDockStatus;
  readonly dockStatusSummary?: string;
  readonly dockTasks: readonly SilanDockTask[];
  readonly activeApproval: SilanDockApproval | null;
  readonly workQueueRefreshTick: number;
  readonly onInspectApproval: () => void;
  readonly onOpenNoteById: (noteId: string) => void;
  readonly onOpenCanvasById: (canvasId: string) => void;
  readonly onRightRailHostRef: (el: HTMLDivElement | null) => void;
  readonly governanceContent?: ReactNode;
  readonly dockedChatElement: ReactNode;
}

function formatElapsedSeconds(startedAtMs: number, nowMs: number): string {
  const sec = Math.max(1, Math.floor((nowMs - startedAtMs) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}m ${rem}s`;
}

/**
 * Global Unified Composite Right Sidebar (Module 3):
 * - Works across ALL views (including "思岚对话" main view, Notes, Canvas, Space, Today).
 * - Never destroys the active view's `RightRailPortal` context panel when switching upper tabs.
 * - Supports a clean Top / Bottom vertical split between Upper Context Zone and Lower "思岚小对话".
 * - Strictly ZERO fine-grained text/block formatting controls.
 */
export function UnifiedRightSidebar({
  open,
  onOpenChange,
  upperOpen,
  onUpperOpenChange,
  upperTab,
  onUpperTabChange,
  miniChatOpen,
  onMiniChatOpenChange,
  destination,
  isStudioMode,
  authReady = true,
  portalTabs = null,
  activeSpace,
  spaceActivity,
  activeDrawer,
  onSelectSpaceGovernance,
  dockStatus,
  dockStatusSummary,
  dockTasks,
  activeApproval,
  workQueueRefreshTick,
  onInspectApproval,
  onOpenNoteById,
  onOpenCanvasById,
  onRightRailHostRef,
  governanceContent,
  dockedChatElement,
}: UnifiedRightSidebarProps) {
  const [hostNode, setHostNode] = useState<HTMLDivElement | null>(null);
  const [hasPortalChildren, setHasPortalChildren] = useState(false);
  const [workQueue, setWorkQueue] = useState<WorkQueueSnapshot | null>(null);
  const [loadingQueue, setLoadingQueue] = useState(false);
  const [nowTickMs, setNowTickMs] = useState(() => Date.now());

  const handleHostRef = useCallback(
    (node: HTMLDivElement | null) => {
      setHostNode(node);
      onRightRailHostRef(node);
    },
    [onRightRailHostRef],
  );

  useEffect(() => {
    if (!hostNode) {
      setHasPortalChildren(false);
      return;
    }
    const sync = () => setHasPortalChildren(hostNode.childElementCount > 0);
    sync();
    if (typeof MutationObserver !== "function") return;
    const observer = new MutationObserver(sync);
    observer.observe(hostNode, { childList: true });
    return () => observer.disconnect();
  }, [hostNode]);

  const fetchQueue = useCallback(async () => {
    setLoadingQueue(true);
    try {
      const snap = await silanApi.getWorkQueue({ spaceId: activeSpace?.id });
      setWorkQueue(snap);
    } catch {
      // Gracefully synthesize from live local runtime state when /api/work-queue is unavailable
    } finally {
      setLoadingQueue(false);
    }
  }, [activeSpace?.id]);

  useEffect(() => {
    if (!authReady || !open || !upperOpen || upperTab !== "queue") return;
    void fetchQueue();
  }, [authReady, fetchQueue, open, upperOpen, upperTab, workQueueRefreshTick]);

  const mergedRunning = useMemo<readonly WorkQueueRunningItem[]>(() => {
    const map = new Map<string, WorkQueueRunningItem>();
    for (const item of workQueue?.running ?? []) {
      map.set(item.id, item);
    }
    if (dockStatus === "running") {
      const localRun = dockTasks.find((t) => t.status === "running");
      const id = localRun?.id ?? "foreground_turn";
      if (!map.has(id)) {
        map.set(id, {
          id,
          title: localRun?.title ?? dockStatusSummary ?? "正在处理你的委托",
          detail: localRun?.detail,
          actorLabel: "思岚",
          startedAtMs: Date.now() - 2000,
          deviceLabel: localRun?.deviceLabel ?? "本机",
        });
      }
    }
    for (const run of spaceActivity?.activeRuns ?? []) {
      if (run.runStatus === "running" && !map.has(run.runId)) {
        map.set(run.runId, {
          id: run.runId,
          title: "空间后台协作执行中",
          actorLabel: "思岚",
          startedAtMs: run.startedAtMs,
          deviceLabel: "本机",
        });
      }
    }
    return [...map.values()];
  }, [dockStatus, dockStatusSummary, dockTasks, spaceActivity?.activeRuns, workQueue?.running]);

  const mergedWaiting = useMemo<readonly WorkQueueWaitingItem[]>(() => {
    const map = new Map<string, WorkQueueWaitingItem>();
    for (const item of workQueue?.waitingConfirmation ?? []) {
      map.set(item.id, item);
    }
    if (activeApproval && activeApproval.status === "pending" && !map.has(activeApproval.id)) {
      map.set(activeApproval.id, {
        id: activeApproval.id,
        fiberId: activeApproval.id,
        title: activeApproval.title,
        scopeText: activeApproval.summary,
        updatedAtMs: Date.now(),
      });
    }
    for (const p of spaceActivity?.pendingApprovals ?? []) {
      if (!map.has(p.id)) {
        map.set(p.id, {
          id: p.id,
          fiberId: p.fiberId,
          title: p.label,
          updatedAtMs: p.updatedAtMs,
        });
      }
    }
    return [...map.values()];
  }, [activeApproval, spaceActivity?.pendingApprovals, workQueue?.waitingConfirmation]);

  const mergedCompleted = useMemo<readonly WorkQueueCompletedItem[]>(() => {
    const map = new Map<string, WorkQueueCompletedItem>();
    for (const item of workQueue?.recentCompleted ?? []) {
      map.set(item.id, item);
    }
    for (const doneTask of dockTasks.filter((t) => t.status === "done").slice(0, 5)) {
      if (!map.has(doneTask.id)) {
        map.set(doneTask.id, {
          id: doneTask.id,
          title: doneTask.title,
          outcomeLabel: doneTask.detail,
          completedAtMs: Date.now(),
        });
      }
    }
    for (const entry of (spaceActivity?.recentEntries ?? []).slice(0, 5)) {
      if (entry.outcome === "applied" && !map.has(entry.id)) {
        map.set(entry.id, {
          id: entry.id,
          title: entry.label,
          targetNoteId: entry.targetNoteId,
          targetCanvasId: entry.targetCanvasId,
          completedAtMs: entry.updatedAtMs,
        });
      }
    }
    return [...map.values()].slice(0, 8);
  }, [dockTasks, spaceActivity?.recentEntries, workQueue?.recentCompleted]);

  useEffect(() => {
    if (mergedRunning.length === 0 || !open) return;
    const timer = window.setInterval(() => setNowTickMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [mergedRunning.length, open]);

  const liveBadgeCount = mergedRunning.length + mergedWaiting.length;
  const hasPortalContext = hasPortalChildren || Boolean(portalTabs);
  const effectiveOpen =
    open && (upperOpen || miniChatOpen || hasPortalContext || activeDrawer !== null);

  const renderWorkQueueZone = () => {
    const isEmpty =
      mergedRunning.length === 0 && mergedWaiting.length === 0 && mergedCompleted.length === 0;
    return (
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-5" aria-label="思岚正在做什么">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-heading font-semibold text-ink">思岚正在做什么</h3>
          <Button
            variant="ghost"
            size="icon"
            aria-label="刷新工作动态"
            disabled={loadingQueue}
            onClick={() => void fetchQueue()}
          >
            <Icon name="refresh" size="sm" />
          </Button>
        </div>

        {isEmpty ? (
          <EmptyState
            compact
            icon="sparkles"
            title="思岚当前处于待命状态"
          />
        ) : (
          <>
            {mergedRunning.length > 0 ? (
              <section className="space-y-2" aria-label="正在执行">
                <div className="text-micro font-semibold text-ink-muted">正在执行</div>
                {mergedRunning.map((item) => (
                  <div key={item.id} className="rounded-control bg-recessed p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2 min-w-0 text-caption font-medium text-ink">
                        <span className="size-2 rounded-pill bg-accent shrink-0" aria-hidden="true" />
                        <span className="truncate">{item.title}</span>
                      </span>
                      <span
                        className="text-micro text-accent-text tabular-nums shrink-0"
                        style={{ fontFamily: "var(--font-mono)" }}
                      >
                        {formatElapsedSeconds(item.startedAtMs, nowTickMs)}
                      </span>
                    </div>
                    {item.detail ? (
                      <p className="text-micro text-ink-secondary line-clamp-2">{item.detail}</p>
                    ) : null}
                  </div>
                ))}
              </section>
            ) : null}

            {mergedWaiting.length > 0 ? (
              <section className="space-y-2" aria-label="等待你确认">
                <div className="text-micro font-semibold text-confirm">等待你确认</div>
                {mergedWaiting.map((item) => (
                  <div key={item.id} className="rounded-control bg-confirm-surface p-3 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-caption font-medium text-ink">{item.title}</span>
                      <Badge tone="confirm" size="xs" dot>
                        待确认
                      </Badge>
                    </div>
                    {item.scopeText ? (
                      <p className="text-micro text-ink-secondary line-clamp-2">{item.scopeText}</p>
                    ) : null}
                    <div className="flex justify-end">
                      <Button variant="secondary" size="xs" onClick={onInspectApproval}>
                        去确认
                      </Button>
                    </div>
                  </div>
                ))}
              </section>
            ) : null}

            {mergedCompleted.length > 0 ? (
              <section className="space-y-2" aria-label="近期完成">
                <div className="text-micro font-semibold text-ink-muted">近期完成</div>
                <div className="divide-y divide-hairline">
                  {mergedCompleted.map((item) => (
                    <div key={item.id} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-caption text-ink truncate">{item.title}</div>
                        <div className="text-micro text-ink-muted">
                          {item.outcomeLabel
                            ? `${item.outcomeLabel} · ${formatRelativeTime(item.completedAtMs)}`
                            : formatRelativeTime(item.completedAtMs)}
                        </div>
                      </div>
                      {item.targetNoteId ? (
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => onOpenNoteById(item.targetNoteId!)}
                        >
                          打开
                        </Button>
                      ) : item.targetCanvasId ? (
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => onOpenCanvasById(item.targetCanvasId!)}
                        >
                          打开
                        </Button>
                      ) : null}
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
          </>
        )}
      </div>
    );
  };

  const renderSpaceDetailsZone = () => {
    if (!activeSpace) {
      return (
        <div className="flex-1 min-h-0 flex items-center justify-center p-6">
          <EmptyState compact icon="folder" title="当前未选中空间文件夹" />
        </div>
      );
    }

    return (
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        <div className="px-4 pt-3 pb-2 border-b border-hairline flex flex-wrap items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onSelectSpaceGovernance(null)}
            className={`h-7 px-2.5 rounded-pill text-micro font-medium transition-colors cursor-pointer ${
              activeDrawer === null
                ? "bg-accent-soft text-accent-text"
                : "bg-recessed text-ink-secondary hover:text-ink"
            }`}
          >
            概览
          </button>
          <button
            type="button"
            onClick={() => onSelectSpaceGovernance("cognition")}
            className={`h-7 px-2.5 rounded-pill text-micro font-medium transition-colors cursor-pointer ${
              activeDrawer === "cognition"
                ? "bg-accent-soft text-accent-text"
                : "bg-recessed text-ink-secondary hover:text-ink"
            }`}
          >
            摘要与复盘
          </button>
          <button
            type="button"
            onClick={() => onSelectSpaceGovernance("authority")}
            className={`h-7 px-2.5 rounded-pill text-micro font-medium transition-colors cursor-pointer ${
              activeDrawer === "authority"
                ? "bg-accent-soft text-accent-text"
                : "bg-recessed text-ink-secondary hover:text-ink"
            }`}
          >
            权限与边界
          </button>
          <button
            type="button"
            onClick={() => onSelectSpaceGovernance("automation")}
            className={`h-7 px-2.5 rounded-pill text-micro font-medium transition-colors cursor-pointer ${
              activeDrawer === "automation"
                ? "bg-accent-soft text-accent-text"
                : "bg-recessed text-ink-secondary hover:text-ink"
            }`}
          >
            常用流程
          </button>
        </div>

        {activeDrawer && governanceContent ? (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden [&>aside]:!w-full [&>aside]:!m-0 [&>aside]:!rounded-none [&>aside]:!shadow-none [&>aside]:flex-1 [&>aside]:min-h-0">
            {governanceContent}
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
            <div className="rounded-control bg-recessed p-4 space-y-2">
              <div className="text-ui font-semibold text-ink">{activeSpace.name}</div>
              {activeSpace.description ? (
                <p className="text-caption text-ink-secondary">{activeSpace.description}</p>
              ) : null}
              <div className="flex items-center justify-between text-micro text-ink-muted pt-1">
                <span>类型</span>
                <span>{activeSpace.spaceKind === "shared" ? "共享空间" : "个人文件夹"}</span>
              </div>
              <div className="flex items-center justify-between text-micro text-ink-muted">
                <span>关联本地文件夹</span>
                <span className="tabular-nums">{activeSpace.mountedFolders?.length ?? 0} 个</span>
              </div>
            </div>

            {(spaceActivity?.recentEntries.length ?? 0) > 0 ? (
              <div className="space-y-2">
                <div className="text-micro font-semibold text-ink-muted">近期空间记录</div>
                <div className="divide-y divide-hairline">
                  {spaceActivity!.recentEntries.slice(0, 10).map((entry) => (
                    <div key={entry.id} className="py-2 flex items-center justify-between gap-2">
                      <span className="text-caption text-ink truncate">{entry.label}</span>
                      <span className="text-micro text-ink-muted shrink-0">
                        {formatRelativeTime(entry.updatedAtMs)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>
    );
  };

  const contextSectionActive = upperOpen || (!miniChatOpen && hasPortalContext);
  const showSpaceTab = Boolean(activeSpace && !portalTabs?.suppressSpaceTab);

  return (
    <>
      {/* Subtle floating trigger inside workspace row (below h-[32px] DesktopWindowControls safe-zone) */}
      {!effectiveOpen ? (
        <div className="hidden md:flex absolute top-3 right-4 z-30">
          <Tooltip content="展开右侧协作栏" side="left">
            <button
              type="button"
              aria-label="展开右侧协作栏"
              onClick={() => {
                onOpenChange(true);
                if (!upperOpen && !miniChatOpen) {
                  onUpperOpenChange(true);
                  onUpperTabChange(
                    hasPortalChildren ? "context" : destination === "space" ? "space" : "queue",
                  );
                }
              }}
              className="h-9 px-2.5 rounded-pill bg-surface text-ink-secondary hover:text-ink inline-flex items-center gap-1.5 text-micro font-medium transition-colors cursor-pointer"
              style={{ boxShadow: "var(--shadow-card)" }}
            >
              <Icon name="panelRight" size="sm" />
              {liveBadgeCount > 0 ? (
                <Badge tone="confirm" size="xs" dot className="tabular-nums">
                  {liveBadgeCount}
                </Badge>
              ) : null}
            </button>
          </Tooltip>
        </div>
      ) : null}

      {/* Unified Right Sidebar Container (Keep rightRailHost ALWAYS mounted so active view panels never lose state!) */}
      <aside
        aria-label="全局右侧协作栏"
        className={
          effectiveOpen
            ? "hidden md:flex shrink-0 self-stretch w-[300px] xl:w-[360px] my-3 mr-3 rounded-card bg-surface overflow-hidden flex-col"
            : "hidden"
        }
        style={{ boxShadow: "var(--shadow-paper)" }}
      >
        {/* Single-Tier Contextual Top Bar (eliminating the 2-row 7-tab stack) */}
        <header className="h-11 px-3 border-b border-hairline flex items-center justify-between gap-1.5 shrink-0 select-none">
          <div className="flex items-center gap-1 min-w-0 overflow-x-auto">
            {portalTabs && portalTabs.items.length > 0 ? (
              portalTabs.items.map((tab) => {
                const isActive =
                  contextSectionActive && upperTab === "context" && portalTabs.activeId === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      onUpperOpenChange(true);
                      onUpperTabChange("context");
                      portalTabs.onSelect(tab.id);
                    }}
                    className={`h-7 px-2.5 rounded-pill text-micro font-medium inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0 ${
                      isActive
                        ? "bg-recessed text-ink"
                        : "text-ink-muted hover:text-ink hover:bg-surface-hover"
                    }`}
                  >
                    <span>{tab.label}</span>
                    {typeof tab.count === "number" && tab.count > 0 ? (
                      <span className="text-micro text-ink-muted tabular-nums">{tab.count}</span>
                    ) : null}
                  </button>
                );
              })
            ) : hasPortalChildren || isStudioMode ? (
              <button
                type="button"
                onClick={() => {
                  onUpperOpenChange(true);
                  onUpperTabChange("context");
                }}
                className={`h-7 px-2.5 rounded-pill text-micro font-medium transition-colors cursor-pointer shrink-0 ${
                  contextSectionActive && upperTab === "context"
                    ? "bg-recessed text-ink"
                    : "text-ink-muted hover:text-ink hover:bg-surface-hover"
                }`}
              >
                {destination === "today" ? "日程" : "视图"}
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => {
                onUpperOpenChange(true);
                onUpperTabChange("queue");
              }}
              className={`h-7 px-2.5 rounded-pill text-micro font-medium inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0 ${
                contextSectionActive && upperTab === "queue"
                  ? "bg-recessed text-ink"
                  : "text-ink-muted hover:text-ink hover:bg-surface-hover"
              }`}
            >
              <span>动态</span>
              {liveBadgeCount > 0 ? (
                <span className="text-micro text-accent-text tabular-nums">{liveBadgeCount}</span>
              ) : null}
            </button>

            {showSpaceTab ? (
              <button
                type="button"
                onClick={() => {
                  onUpperOpenChange(true);
                  onUpperTabChange("space");
                }}
                className={`h-7 px-2.5 rounded-pill text-micro font-medium transition-colors cursor-pointer shrink-0 ${
                  contextSectionActive && upperTab === "space"
                    ? "bg-recessed text-ink"
                    : "text-ink-muted hover:text-ink hover:bg-surface-hover"
                }`}
              >
                空间
              </button>
            ) : null}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {destination !== "chat" ? (
              <Tooltip
                content={miniChatOpen ? "收起分屏思岚" : "分屏开启思岚"}
                side="bottom"
              >
                <button
                  type="button"
                  aria-label={miniChatOpen ? "收起思岚" : "开启思岚"}
                  onClick={() => onMiniChatOpenChange(!miniChatOpen)}
                  className={`size-7 min-w-[24px] min-h-[24px] rounded-sm inline-flex items-center justify-center transition-colors cursor-pointer ${
                    miniChatOpen
                      ? "bg-accent-soft text-accent-text"
                      : "text-ink-muted hover:text-ink hover:bg-surface-hover"
                  }`}
                >
                  <Icon name="message" size="sm" />
                </button>
              </Tooltip>
            ) : null}
            <Tooltip content="收起右侧栏" side="bottom">
              <button
                type="button"
                aria-label="收起右侧协作栏"
                onClick={() => {
                  onOpenChange(false);
                  if (activeDrawer) onSelectSpaceGovernance(null);
                }}
                className="size-7 min-w-[24px] min-h-[24px] rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <Icon name="x" size="sm" />
              </button>
            </Tooltip>
          </div>
        </header>

        {/* Upper Context Zone */}
        <div
          className={
            contextSectionActive
              ? "flex-1 min-h-0 flex flex-col overflow-hidden"
              : "hidden"
          }
        >
          {/* Persistent Portal Host — NEVER unmounted so Note/Canvas/Today inspectors preserve state! */}
          <div
            ref={handleHostRef}
            className={
              upperTab === "context"
                ? "flex-1 min-h-0 flex flex-col overflow-hidden [&>aside]:!w-full [&>aside]:!m-0 [&>aside]:!rounded-none [&>aside]:!shadow-none [&>aside]:flex-1 [&>aside]:min-h-0"
                : "hidden"
            }
          />
          {upperTab === "context" && !hasPortalChildren ? renderWorkQueueZone() : null}
          {upperTab === "queue" ? renderWorkQueueZone() : null}
          {upperTab === "space" ? renderSpaceDetailsZone() : null}
        </div>

        {/* Lower Docked Zone ("思岚" — Clean Top / Bottom Vertical Split) */}
        {miniChatOpen ? (
          <div
            className={
              contextSectionActive
                ? "h-[52%] min-h-[268px] border-t border-hairline flex flex-col overflow-hidden shrink-0"
                : "flex-1 min-h-0 flex flex-col overflow-hidden"
            }
          >
            {dockedChatElement}
          </div>
        ) : null}
      </aside>
    </>
  );
}
