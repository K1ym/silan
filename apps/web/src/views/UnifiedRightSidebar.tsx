import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Space } from "@silan/contracts";
import { Badge, Button, EmptyState, Icon, ResizeHandle, Tooltip } from "@silan/ui/components";
import type { SilanDockApproval, SilanDockStatus, SilanDockTask } from "@silan/ui/ai";
import { formatRelativeTime } from "../lib/note-ops.ts";
import {
  DEFAULT_RIGHT_SPLIT_PCT,
  SHORT_WINDOW_ACCORDION_HEIGHT,
  clampRightSplitPct,
} from "../lib/shell-layout.ts";
import {
  silanApi,
  type SpaceActivityViewModel,
  type WorkQueueCompletedItem,
  type WorkQueueRunningItem,
  type WorkQueueSnapshot,
  type WorkQueueWaitingItem,
} from "../transport/api.ts";
import type { PrimaryDestination } from "./AppSidebar.tsx";
import { isTauriDesktopRuntime } from "./DesktopWindowControls.tsx";
import { useRightRailShellChrome, type RightRailPortalRegistration } from "./RightRailPortal.tsx";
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
  readonly splitRatioPct?: number;
  readonly onSplitRatioChange?: (pct: number) => void;
  readonly onSplitRatioReset?: () => void;
  readonly suppressCollapsedTrigger?: boolean;
  readonly onPortalPresenceChange?: (hasChildren: boolean) => void;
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
  readonly onStopRun?: (runId: string) => void;
  readonly onApproveWaitingItem?: (item: WorkQueueWaitingItem) => void;
  readonly onFocusChat?: () => void;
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
 * Global Unified Composite Right Sidebar:
 * - Embedded inside the Single Inset Sheet (`bg-inspector border-l border-hairline`, zero competing card shadow).
 * - `40px` top drag-region header reserving `pr-[140px]` when `isTauriDesktopRuntime()` is true.
 * - Resizable Top / Bottom split via `<ResizeHandle orientation="horizontal" />` (`[24%, 76%]`),
 *   with automatic `< 460px` short-window mutually-exclusive accordion fallback.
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
  splitRatioPct = DEFAULT_RIGHT_SPLIT_PCT,
  onSplitRatioChange,
  onSplitRatioReset,
  suppressCollapsedTrigger = false,
  onPortalPresenceChange,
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
  onStopRun,
  onApproveWaitingItem,
  onFocusChat,
  onInspectApproval,
  onOpenNoteById,
  onOpenCanvasById,
  onRightRailHostRef,
  governanceContent,
  dockedChatElement,
}: UnifiedRightSidebarProps) {
  const shellChrome = useRightRailShellChrome();
  const isTauriDesktop = isTauriDesktopRuntime();

  const asideRef = useRef<HTMLElement | null>(null);
  const splitStartPctRef = useRef<number>(splitRatioPct);
  const [containerHeightPx, setContainerHeightPx] = useState<number>(() =>
    typeof window !== "undefined" && window.innerHeight > 0 ? window.innerHeight : 800,
  );
  const [shortWindowActiveSection, setShortWindowActiveSection] = useState<"upper" | "chat">("chat");

  const [hostNode, setHostNode] = useState<HTMLDivElement | null>(null);
  const [hasPortalChildren, setHasPortalChildren] = useState(false);
  const [workQueue, setWorkQueue] = useState<WorkQueueSnapshot | null>(null);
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
      onPortalPresenceChange?.(false);
      return;
    }
    const sync = () => {
      const hasAny = hostNode.childElementCount > 0;
      setHasPortalChildren(hasAny);
      onPortalPresenceChange?.(hasAny);
    };
    sync();
    if (typeof MutationObserver !== "function") return;
    const observer = new MutationObserver(sync);
    observer.observe(hostNode, { childList: true });
    return () => observer.disconnect();
  }, [hostNode, onPortalPresenceChange]);

  useEffect(() => {
    const el = asideRef.current;
    if (!el || typeof window === "undefined") return;
    const syncHeight = () => {
      const rectH = el.getBoundingClientRect().height;
      setContainerHeightPx(rectH > 0 ? rectH : window.innerHeight || 800);
    };
    syncHeight();
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(syncHeight);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", syncHeight);
    return () => window.removeEventListener("resize", syncHeight);
  }, [open, upperOpen, miniChatOpen]);

  const fetchQueue = useCallback(async () => {
    try {
      const snap = await silanApi.getWorkQueue({ spaceId: activeSpace?.id });
      setWorkQueue(snap);
    } catch {
      // Gracefully synthesize from live local runtime state when /api/work-queue is unavailable
    }
  }, [activeSpace?.id]);

  useEffect(() => {
    if (!authReady || !open || (!upperOpen && upperTab !== "queue")) return;
    void fetchQueue();
  }, [authReady, fetchQueue, open, upperOpen, upperTab, workQueueRefreshTick]);

  const mergedRunning = useMemo<readonly WorkQueueRunningItem[]>(() => {
    const map = new Map<string, WorkQueueRunningItem>();
    for (const item of workQueue?.running ?? []) map.set(item.id, item);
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
    for (const item of workQueue?.waitingConfirmation ?? []) map.set(item.id, item);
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
    for (const item of workQueue?.recentCompleted ?? []) map.set(item.id, item);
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
  const contextSectionActive = upperOpen || activeDrawer !== null || (!miniChatOpen && hasPortalContext);
  const bothZonesOpen = contextSectionActive && miniChatOpen;
  const isShortWindowAccordion = bothZonesOpen && containerHeightPx < SHORT_WINDOW_ACCORDION_HEIGHT;
  const showSpaceTab = Boolean(activeSpace && !portalTabs?.suppressSpaceTab);

  const renderWorkQueueZone = () => {
    const isEmpty =
      mergedRunning.length === 0 && mergedWaiting.length === 0 && mergedCompleted.length === 0;
    return (
      <div className="flex-1 min-h-0 overflow-y-auto p-3.5 space-y-4" aria-label="思岚正在做什么">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-caption font-semibold text-ink">思岚正在做什么</h3>
          {liveBadgeCount > 0 ? (
            <Badge tone="accent" size="xs" className="tabular-nums">
              {liveBadgeCount} 项活跃
            </Badge>
          ) : null}
        </div>

        {isEmpty ? (
          <EmptyState compact icon="sparkles" title="思岚当前处于待命状态" />
        ) : (
          <>
            {mergedRunning.length > 0 ? (
              <section className="space-y-1.5" aria-label="正在执行">
                <div className="text-micro font-medium text-ink-muted">正在执行</div>
                <div className="rounded-card border border-hairline bg-surface divide-y divide-hairline">
                  {mergedRunning.map((item) => (
                    <div key={item.id} className="p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onFocusChat?.()}
                          className="flex-1 min-w-0 inline-flex items-center gap-2 text-left text-caption font-medium text-ink hover:text-accent-text transition-colors cursor-pointer"
                        >
                          <span className="size-1.5 rounded-pill bg-accent shrink-0" aria-hidden="true" />
                          <span className="truncate">{item.title}</span>
                        </button>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="font-mono text-micro text-accent-text tabular-nums">
                            {formatElapsedSeconds(item.startedAtMs, nowTickMs)}
                          </span>
                          {onStopRun ? (
                            <Button
                              variant="secondary"
                              size="xs"
                              onClick={() => onStopRun(item.id)}
                            >
                              停止
                            </Button>
                          ) : null}
                        </div>
                      </div>
                      {item.detail ? (
                        <p className="text-micro text-ink-secondary line-clamp-2">{item.detail}</p>
                      ) : null}
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {mergedWaiting.length > 0 ? (
              <section className="space-y-1.5" aria-label="等待你确认">
                <div className="text-micro font-medium text-confirm">等待你确认</div>
                <div className="rounded-card border border-hairline bg-confirm-surface divide-y divide-hairline">
                  {mergedWaiting.map((item) => (
                    <div key={item.id} className="p-2.5 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-caption font-medium text-ink">{item.title}</span>
                        <Badge tone="confirm" size="xs" dot>
                          待确认
                        </Badge>
                      </div>
                      {item.scopeText ? (
                        <p className="text-micro text-ink-secondary line-clamp-2">{item.scopeText}</p>
                      ) : null}
                      <div className="flex items-center justify-end gap-1.5">
                        <Button variant="ghost" size="xs" onClick={onInspectApproval}>
                          查看详情
                        </Button>
                        {onApproveWaitingItem ? (
                          <Button
                            variant="primary"
                            size="xs"
                            onClick={() => onApproveWaitingItem(item)}
                          >
                            批准
                          </Button>
                        ) : (
                          <Button variant="secondary" size="xs" onClick={onInspectApproval}>
                            去确认
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {mergedCompleted.length > 0 ? (
              <section className="space-y-1.5" aria-label="近期完成">
                <div className="text-micro font-medium text-ink-muted">近期完成</div>
                <div className="rounded-card border border-hairline bg-surface divide-y divide-hairline">
                  {mergedCompleted.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        if (item.targetNoteId) onOpenNoteById(item.targetNoteId);
                        else if (item.targetCanvasId) onOpenCanvasById(item.targetCanvasId);
                        else onFocusChat?.();
                      }}
                      className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-surface-hover transition-colors cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-caption text-ink truncate">{item.title}</div>
                        <div className="text-micro text-ink-muted">
                          {item.outcomeLabel
                            ? `${item.outcomeLabel} · ${formatRelativeTime(item.completedAtMs)}`
                            : formatRelativeTime(item.completedAtMs)}
                        </div>
                      </div>
                      <Icon
                        name={item.targetNoteId ? "fileText" : item.targetCanvasId ? "layers" : "arrowRight"}
                        size="sm"
                        className="text-ink-muted shrink-0"
                      />
                    </button>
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
        <div className="px-3 py-2 border-b border-hairline flex flex-wrap items-center gap-1 shrink-0">
          {(
            [
              { id: null, label: "概览" },
              { id: "cognition", label: "摘要与复盘" },
              { id: "authority", label: "权限与边界" },
              { id: "automation", label: "常用流程" },
            ] as const
          ).map((pill) => (
            <button
              key={pill.id ?? "overview"}
              type="button"
              onClick={() => onSelectSpaceGovernance(pill.id)}
              className={`h-7 px-2 rounded-sm text-micro font-medium transition-colors cursor-pointer ${
                activeDrawer === pill.id
                  ? "bg-nav-active text-ink"
                  : "text-ink-secondary hover:bg-nav-hover hover:text-ink"
              }`}
            >
              {pill.label}
            </button>
          ))}
        </div>

        {activeDrawer && governanceContent ? (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden [&>aside]:!w-full [&>aside]:!m-0 [&>aside]:!rounded-none [&>aside]:!shadow-none [&>aside]:flex-1 [&>aside]:min-h-0">
            {governanceContent}
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto p-3.5 space-y-4">
            <div className="rounded-card border border-hairline bg-surface divide-y divide-hairline">
              <div className="px-3.5 py-2.5 space-y-1">
                <div className="text-caption font-semibold text-ink">{activeSpace.name}</div>
                {activeSpace.description ? (
                  <p className="text-micro text-ink-secondary">{activeSpace.description}</p>
                ) : null}
              </div>
              <div className="px-3.5 py-2 flex items-center justify-between text-micro text-ink-secondary">
                <span>类型</span>
                <span className="text-ink">{activeSpace.spaceKind === "shared" ? "共享空间" : "个人文件夹"}</span>
              </div>
              <div className="px-3.5 py-2 flex items-center justify-between text-micro text-ink-secondary">
                <span>关联本地文件夹</span>
                <span className="text-ink tabular-nums">{activeSpace.mountedFolders?.length ?? 0} 个</span>
              </div>
            </div>

            {(spaceActivity?.recentEntries.length ?? 0) > 0 ? (
              <div className="space-y-1.5">
                <div className="text-micro font-medium text-ink-muted">近期空间记录</div>
                <div className="rounded-card border border-hairline bg-surface divide-y divide-hairline">
                  {spaceActivity!.recentEntries.slice(0, 10).map((entry) => (
                    <div key={entry.id} className="px-3 py-2 flex items-center justify-between gap-2">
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

  const tabClass = (active: boolean) =>
    `h-7 px-2 rounded-sm text-micro font-medium inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0 ${
      active ? "bg-nav-active text-ink" : "text-ink-muted hover:text-ink hover:bg-nav-hover"
    }`;

  return (
    <>
      {!effectiveOpen && !suppressCollapsedTrigger ? (
        <div
          className={`hidden md:flex absolute top-1.5 z-30 ${
            isTauriDesktop ? "right-[144px]" : "right-2.5"
          }`}
        >
          <Tooltip content="展开右侧协作栏" side="left">
            <Button
              variant="ghost"
              size="iconSm"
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
            >
              <Icon name="panelRight" size="sm" />
            </Button>
          </Tooltip>
        </div>
      ) : null}

      <aside
        ref={asideRef}
        aria-label="全局右侧协作栏"
        onContextMenu={(e) => {
          const target = e.target as HTMLElement | null;
          if (target && !target.closest("input, textarea, [contenteditable='true'], .silan-prose")) {
            e.preventDefault();
          }
        }}
        className={
          effectiveOpen
            ? "hidden md:flex shrink-0 self-stretch w-[var(--right-rail-w)] bg-inspector border-l border-hairline overflow-hidden flex-col"
            : "hidden"
        }
      >
        <header
          data-tauri-drag-region=""
          className={`h-10 px-3 border-b border-hairline flex items-center justify-between gap-1 shrink-0 select-none ${
            isTauriDesktop ? "md:pr-[140px]" : ""
          }`}
        >
          <div className="flex items-center gap-0.5 min-w-0 overflow-x-auto">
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
                    className={tabClass(isActive)}
                  >
                    <span>{tab.label}</span>
                    {typeof tab.count === "number" && tab.count > 0 ? (
                      <span className="text-micro text-ink-muted tabular-nums">{tab.count}</span>
                    ) : null}
                  </button>
                );
              })
            ) : hasPortalContext ? (
              <button
                type="button"
                onClick={() => {
                  onUpperOpenChange(true);
                  onUpperTabChange("context");
                }}
                className={tabClass(contextSectionActive && upperTab === "context")}
              >
                {destination === "today" ? "日程" : "当前视图"}
              </button>
            ) : null}

            <button
              type="button"
              onClick={() => {
                onUpperOpenChange(true);
                onUpperTabChange("queue");
              }}
              className={tabClass(contextSectionActive && upperTab === "queue")}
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
                className={tabClass(contextSectionActive && upperTab === "space")}
              >
                空间
              </button>
            ) : null}
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            {destination !== "chat" || isStudioMode ? (
              <Tooltip content={miniChatOpen ? "收起分屏思岚" : "分屏开启思岚"} side="bottom">
                <button
                  type="button"
                  aria-label={miniChatOpen ? "收起思岚" : "开启思岚"}
                  onClick={() => onMiniChatOpenChange(!miniChatOpen)}
                  className={`h-7 px-2 rounded-sm text-micro font-medium inline-flex items-center gap-1 transition-colors cursor-pointer ${
                    miniChatOpen
                      ? "bg-accent-soft text-accent-text"
                      : "text-ink-secondary hover:text-ink hover:bg-nav-hover"
                  }`}
                >
                  <Icon name="message" size={13} />
                  <span>思岚</span>
                </button>
              </Tooltip>
            ) : null}
            <Tooltip content="收起右侧栏" side="bottom">
              <Button
                variant="ghost"
                size="iconSm"
                aria-label="收起右侧协作栏"
                onClick={() => {
                  onOpenChange(false);
                  if (activeDrawer) onSelectSpaceGovernance(null);
                }}
              >
                <Icon name="panelRight" size="sm" />
              </Button>
            </Tooltip>
          </div>
        </header>

        {isShortWindowAccordion ? (
          <div
            data-testid="right-rail-short-accordion"
            className="px-3 py-1.5 border-b border-hairline flex items-center gap-1 shrink-0 bg-surface"
          >
            <button
              type="button"
              onClick={() => setShortWindowActiveSection("upper")}
              className={tabClass(shortWindowActiveSection === "upper")}
            >
              上下文面板
            </button>
            <button
              type="button"
              onClick={() => setShortWindowActiveSection("chat")}
              className={tabClass(shortWindowActiveSection === "chat")}
            >
              思岚对话
            </button>
          </div>
        ) : null}

        {/* Upper Context Zone — Persistent Portal Host stays mounted across switches */}
        <div
          style={
            bothZonesOpen && !isShortWindowAccordion
              ? { height: "var(--right-split-ratio)" }
              : undefined
          }
          className={
            contextSectionActive && (!isShortWindowAccordion || shortWindowActiveSection === "upper")
              ? bothZonesOpen && !isShortWindowAccordion
                ? "shrink-0 min-h-[120px] flex flex-col overflow-hidden"
                : "flex-1 min-h-0 flex flex-col overflow-hidden"
              : "hidden"
          }
        >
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

        {bothZonesOpen && !isShortWindowAccordion ? (
          <ResizeHandle
            orientation="horizontal"
            ariaLabel="调整右侧上下分屏比例"
            onDragStart={() => {
              splitStartPctRef.current = splitRatioPct;
            }}
            onDragDelta={(deltaY) => {
              const usableH = Math.max(240, containerHeightPx - 40);
              const nextPct = clampRightSplitPct(
                splitStartPctRef.current + (deltaY / usableH) * 100,
              );
              onSplitRatioChange?.(nextPct);
            }}
            onDragEnd={(deltaY) => {
              const usableH = Math.max(240, containerHeightPx - 40);
              const nextPct = clampRightSplitPct(
                splitStartPctRef.current + (deltaY / usableH) * 100,
              );
              onSplitRatioChange?.(nextPct);
            }}
            onDoubleClickReset={() => onSplitRatioReset?.()}
          />
        ) : null}

        {/* Lower Docked Silan Chat */}
        {miniChatOpen && (!isShortWindowAccordion || shortWindowActiveSection === "chat") ? (
          <div
            className={
              contextSectionActive && !isShortWindowAccordion
                ? "flex-1 min-h-[140px] border-t border-hairline flex flex-col overflow-hidden"
                : "flex-1 min-h-0 flex flex-col overflow-hidden"
            }
          >
            {shellChrome.splitFromChatActive && shellChrome.returnToFullChat ? (
              <div className="h-8 px-3 border-b border-hairline bg-surface flex items-center justify-between shrink-0">
                <button
                  type="button"
                  onClick={shellChrome.returnToFullChat}
                  className="inline-flex items-center gap-1 text-micro font-medium text-accent-text hover:underline cursor-pointer"
                >
                  <Icon name="arrowLeft" size={12} />
                  <span>返回全屏对话</span>
                </button>
              </div>
            ) : null}
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">{dockedChatElement}</div>
          </div>
        ) : null}
      </aside>
    </>
  );
}
